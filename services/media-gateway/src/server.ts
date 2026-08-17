import { createHash } from "node:crypto";
import { RockdevProtectedPhotoMimeTypeSchema } from "@topomare/contracts";
import Fastify, {
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
  LogController,
} from "fastify";
import { z, ZodError } from "zod";
import { capabilityMac, constantTimeTextEqual } from "./capability.js";
import type { MediaGatewayConfig } from "./config.js";
import { decodeImageEvidence, pixelDecoderSha256 } from "./decoder.js";
import {
  MediaStore,
  MediaStoreError,
  type FinalizedUploadRecord,
  type UploadAuthorizationRecord,
} from "./store.js";

const UuidSchema = z.string().uuid();
const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/u);
const IsoDateTimeSchema = z.string().datetime({ offset: true });
const ObjectKeySchema = z.string().regex(/^sha256\/[a-f0-9]{2}\/[a-f0-9]{64}$/u);

const AuthorizeUploadRequestSchema = z
  .object({
    schemaVersion: z.literal(1),
    uploadId: UuidSchema,
    stagedObjectKey: z.string().regex(/^staged\/rockdev\/[0-9a-f-]{36}$/u),
    expectedSha256: Sha256Schema,
    expectedByteSize: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    expectedMimeType: RockdevProtectedPhotoMimeTypeSchema,
    expiresAt: IsoDateTimeSchema,
  })
  .strict()
  .superRefine((request, context) => {
    if (request.stagedObjectKey !== `staged/rockdev/${request.uploadId}`) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["stagedObjectKey"],
        message: "staged object key must match upload ID",
      });
    }
  });

const FinalizeUploadRequestSchema = z
  .object({
    schemaVersion: z.literal(1),
    uploadId: UuidSchema,
    stagedObjectKey: z.string().regex(/^staged\/rockdev\/[0-9a-f-]{36}$/u),
  })
  .strict();

const AuthorizeReadRequestSchema = z
  .object({
    schemaVersion: z.literal(1),
    photoId: UuidSchema,
    objectKey: ObjectKeySchema,
    sha256: Sha256Schema,
  })
  .strict()
  .superRefine((request, context) => {
    if (request.objectKey !== `sha256/${request.sha256.slice(0, 2)}/${request.sha256}`) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["objectKey"],
        message: "object key must match byte digest",
      });
    }
  });

const UploadParametersSchema = z.object({ uploadId: UuidSchema }).strict();
const ObjectParametersSchema = z.object({ sha256: Sha256Schema }).strict();
const UploadCapabilityQuerySchema = z.object({ cap: z.string().regex(/^[A-Za-z0-9_-]{43}$/u) }).strict();
const ReadCapabilityQuerySchema = z
  .object({
    photoId: UuidSchema,
    expiresAt: IsoDateTimeSchema,
    cap: z.string().regex(/^[A-Za-z0-9_-]{43}$/u),
  })
  .strict();

const UPLOAD_CAPABILITY_DOMAIN = "topomare.media-gateway.upload.v1";
const READ_CAPABILITY_DOMAIN = "topomare.media-gateway.read.v1";
const acceptedUploadTypes = ["image/jpeg", "image/png", "image/webp"];
const uploadHeaderNames = [
  "content-type",
  "x-topomare-content-sha256",
  "x-topomare-upload-id",
];

class GatewayHttpError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
  ) {
    super(code);
  }
}

function finalizedResponse(record: FinalizedUploadRecord) {
  return {
    ...record.object,
    uploadId: record.uploadId,
    stagedObjectKey: record.stagedObjectKey,
  };
}

export interface MediaGatewayServerOptions {
  config: MediaGatewayConfig;
  store?: MediaStore;
  now?: () => Date;
}

export async function createMediaGatewayServer(
  options: MediaGatewayServerOptions,
): Promise<FastifyInstance> {
  const { config } = options;
  const store = options.store ?? new MediaStore(config.dataRoot, config.maxUploadBytes);
  const now = options.now ?? (() => new Date());
  await store.initialize();

  const server = Fastify({
    logger: false,
    bodyLimit: config.maxUploadBytes,
    logController: new LogController({ disableRequestLogging: true }),
  });
  server.addContentTypeParser(
    acceptedUploadTypes,
    { parseAs: "buffer", bodyLimit: config.maxUploadBytes },
    (_request, body, done) => done(null, body),
  );

  server.addHook("onSend", async (_request, reply, payload) => {
    reply.header("x-content-type-options", "nosniff");
    reply.header("referrer-policy", "no-referrer");
    reply.header("cache-control", "no-store");
    return payload;
  });

  server.get("/health", async () => ({ status: "ok" }));
  server.get("/ready", async (_request, reply) => {
    try {
      await store.assertReady();
      if (pixelDecoderSha256() !== config.pixelDecoderSha256) throw new Error("decoder drift");
      return { status: "ready", pixelDecoderSha256: config.pixelDecoderSha256 };
    } catch {
      return reply.code(503).send({ status: "unavailable" });
    }
  });

  server.post("/v1/upload-authorizations", async (request, reply) => {
    requireServiceAuthorization(request, config.serviceToken);
    const input = AuthorizeUploadRequestSchema.parse(request.body);
    if (input.expectedByteSize > config.maxUploadBytes) {
      throw new GatewayHttpError(422, "upload_declaration_rejected");
    }
    const currentTime = now().getTime();
    const expiry = new Date(input.expiresAt).getTime();
    if (
      !Number.isFinite(expiry) ||
      expiry <= currentTime ||
      expiry > currentTime + config.maxUploadAuthorizationSeconds * 1_000
    ) {
      throw new GatewayHttpError(422, "upload_expiry_rejected");
    }
    const record: UploadAuthorizationRecord = { ...input };
    await store.saveAuthorization(record);
    const capability = capabilityMac(
      config.capabilityHmacKey,
      UPLOAD_CAPABILITY_DOMAIN,
      record,
    );
    const uploadUrl = new URL(`/v1/uploads/${input.uploadId}/content`, config.publicOrigin);
    uploadUrl.searchParams.set("cap", capability);
    return reply.send({
      schemaVersion: 1,
      uploadId: input.uploadId,
      stagedObjectKey: input.stagedObjectKey,
      uploadUrl: uploadUrl.toString(),
      uploadMethod: "PUT",
      requiredHeaders: {
        "content-type": input.expectedMimeType,
        "x-topomare-content-sha256": input.expectedSha256,
        "x-topomare-upload-id": input.uploadId,
      },
      expiresAt: input.expiresAt,
    });
  });

  server.options("/v1/uploads/:uploadId/content", async (request, reply) => {
    UploadParametersSchema.parse(request.params);
    requireRockdevOrigin(request, config.rockdevOrigin);
    if (request.headers["access-control-request-method"] !== "PUT") {
      throw new GatewayHttpError(403, "cors_request_rejected");
    }
    const requestedHeaders = new Set(
      String(request.headers["access-control-request-headers"] ?? "")
        .split(",")
        .map((header) => header.trim().toLowerCase())
        .filter(Boolean),
    );
    if (
      requestedHeaders.size !== uploadHeaderNames.length ||
      uploadHeaderNames.some((header) => !requestedHeaders.has(header))
    ) {
      throw new GatewayHttpError(403, "cors_request_rejected");
    }
    applyUploadCors(reply, config.rockdevOrigin);
    return reply.code(204).send();
  });

  server.put("/v1/uploads/:uploadId/content", async (request, reply) => {
    const { uploadId } = UploadParametersSchema.parse(request.params);
    const { cap } = UploadCapabilityQuerySchema.parse(request.query);
    requireRockdevOrigin(request, config.rockdevOrigin);
    const record = await store.readAuthorization(uploadId);
    const expectedCapability = capabilityMac(
      config.capabilityHmacKey,
      UPLOAD_CAPABILITY_DOMAIN,
      record,
    );
    if (!constantTimeTextEqual(cap, expectedCapability)) {
      throw new GatewayHttpError(403, "upload_capability_rejected");
    }
    if (new Date(record.expiresAt).getTime() <= now().getTime()) {
      throw new GatewayHttpError(410, "upload_capability_expired");
    }
    if (
      request.headers["content-type"] !== record.expectedMimeType ||
      request.headers["x-topomare-content-sha256"] !== record.expectedSha256 ||
      request.headers["x-topomare-upload-id"] !== uploadId ||
      (request.headers["content-length"] !== undefined &&
        Number(request.headers["content-length"]) !== record.expectedByteSize) ||
      !Buffer.isBuffer(request.body)
    ) {
      throw new GatewayHttpError(422, "upload_headers_rejected");
    }
    const body = request.body;
    if (
      body.length !== record.expectedByteSize ||
      createHash("sha256").update(body).digest("hex") !== record.expectedSha256
    ) {
      throw new GatewayHttpError(422, "upload_bytes_rejected");
    }
    await store.withUploadLock(uploadId, () => store.putStaged(uploadId, body));
    applyUploadCors(reply, config.rockdevOrigin);
    return reply.code(204).send();
  });

  server.post("/v1/uploads/:uploadId/finalize", async (request, reply) => {
    requireServiceAuthorization(request, config.serviceToken);
    const { uploadId: pathUploadId } = UploadParametersSchema.parse(request.params);
    const input = FinalizeUploadRequestSchema.parse(request.body);
    if (input.uploadId !== pathUploadId || input.stagedObjectKey !== `staged/rockdev/${pathUploadId}`) {
      throw new GatewayHttpError(409, "upload_echo_mismatch");
    }
    const existing = await store.readFinalized(pathUploadId);
    if (existing) {
      if (existing.stagedObjectKey !== input.stagedObjectKey) {
        throw new GatewayHttpError(409, "upload_echo_mismatch");
      }
      return reply.send(finalizedResponse(existing));
    }
    const record = await store.readAuthorization(pathUploadId);
    if (
      record.stagedObjectKey !== input.stagedObjectKey ||
      new Date(record.expiresAt).getTime() <= now().getTime()
    ) {
      throw new GatewayHttpError(409, "upload_not_finalizable");
    }
    const finalized = await store.withUploadLock(pathUploadId, async () => {
      const replay = await store.readFinalized(pathUploadId);
      if (replay) return replay;
      const bytes = await store.readStaged(pathUploadId);
      if (
        bytes.length !== record.expectedByteSize ||
        createHash("sha256").update(bytes).digest("hex") !== record.expectedSha256
      ) {
        throw new GatewayHttpError(422, "upload_bytes_rejected");
      }
      let evidence;
      try {
        evidence = await decodeImageEvidence(bytes, config.maxPixels);
      } catch {
        throw new GatewayHttpError(422, "image_decode_rejected");
      }
      if (
        evidence.mimeType !== record.expectedMimeType ||
        evidence.pixelDecoderSha256 !== config.pixelDecoderSha256
      ) {
        throw new GatewayHttpError(422, "image_evidence_rejected");
      }
      const verifiedAt = now().toISOString();
      return store.promote(record, {
        schemaVersion: 1,
        objectKey: `sha256/${record.expectedSha256.slice(0, 2)}/${record.expectedSha256}`,
        sha256: record.expectedSha256,
        byteSize: bytes.length,
        ...evidence,
        verifiedAt,
      });
    });
    return reply.send(finalizedResponse(finalized));
  });

  server.post("/v1/photos/:photoId/read-authorizations", async (request, reply) => {
    requireServiceAuthorization(request, config.serviceToken);
    const path = z.object({ photoId: UuidSchema }).strict().parse(request.params);
    const input = AuthorizeReadRequestSchema.parse(request.body);
    if (path.photoId !== input.photoId) throw new GatewayHttpError(409, "photo_echo_mismatch");
    const { metadata } = await store.readVerifiedObject(input.sha256);
    if (metadata.objectKey !== input.objectKey) {
      throw new GatewayHttpError(409, "object_echo_mismatch");
    }
    const expiresAt = new Date(now().getTime() + config.readAuthorizationSeconds * 1_000).toISOString();
    const capabilityPayload = {
      schemaVersion: 1 as const,
      photoId: input.photoId,
      objectKey: input.objectKey,
      sha256: input.sha256,
      expiresAt,
    };
    const url = new URL(`/v1/objects/${input.sha256}`, config.publicOrigin);
    url.searchParams.set("photoId", input.photoId);
    url.searchParams.set("expiresAt", expiresAt);
    url.searchParams.set(
      "cap",
      capabilityMac(config.capabilityHmacKey, READ_CAPABILITY_DOMAIN, capabilityPayload),
    );
    return reply.send({
      schemaVersion: 1,
      photoId: input.photoId,
      objectKey: input.objectKey,
      sha256: input.sha256,
      url: url.toString(),
      expiresAt,
    });
  });

  server.get("/v1/objects/:sha256", async (request, reply) => {
    const { sha256 } = ObjectParametersSchema.parse(request.params);
    const query = ReadCapabilityQuerySchema.parse(request.query);
    const expires = new Date(query.expiresAt).getTime();
    if (
      expires <= now().getTime() ||
      expires > now().getTime() + config.readAuthorizationSeconds * 1_000 + 5_000
    ) {
      throw new GatewayHttpError(410, "read_capability_expired");
    }
    const capabilityPayload = {
      schemaVersion: 1 as const,
      photoId: query.photoId,
      objectKey: `sha256/${sha256.slice(0, 2)}/${sha256}`,
      sha256,
      expiresAt: query.expiresAt,
    };
    if (
      !constantTimeTextEqual(
        query.cap,
        capabilityMac(config.capabilityHmacKey, READ_CAPABILITY_DOMAIN, capabilityPayload),
      )
    ) {
      throw new GatewayHttpError(403, "read_capability_rejected");
    }
    const { metadata, bytes } = await store.readVerifiedObject(sha256);
    reply.header("content-type", metadata.mimeType);
    reply.header("content-length", String(bytes.length));
    reply.header("etag", `\"sha256-${sha256}\"`);
    reply.header("content-disposition", `inline; filename=\"${sha256}\"`);
    reply.header("cross-origin-resource-policy", "cross-origin");
    return reply.send(bytes);
  });

  const sweepTimer = setInterval(() => {
    void store.sweepExpired(now()).catch(() => undefined);
  }, 60_000);
  sweepTimer.unref();
  server.addHook("onClose", async () => clearInterval(sweepTimer));

  server.setErrorHandler((error, _request, reply) => {
    if (error instanceof GatewayHttpError) {
      void reply.code(error.statusCode).send({ error: error.code });
      return;
    }
    if (error instanceof ZodError) {
      void reply.code(400).send({ error: "invalid_request" });
      return;
    }
    if (error instanceof MediaStoreError) {
      const status = error.code === "not_found" ? 404 : 409;
      void reply.code(status).send({ error: `storage_${error.code}` });
      return;
    }
    if ((error as { code?: string }).code === "FST_ERR_CTP_BODY_TOO_LARGE") {
      void reply.code(413).send({ error: "upload_too_large" });
      return;
    }
    void reply.code(500).send({ error: "internal_error" });
  });

  return server;
}

function requireServiceAuthorization(request: FastifyRequest, serviceToken: string): void {
  const authorization = request.headers.authorization;
  if (
    typeof authorization !== "string" ||
    !constantTimeTextEqual(authorization, `Bearer ${serviceToken}`)
  ) {
    throw new GatewayHttpError(401, "service_authorization_required");
  }
}

function requireRockdevOrigin(request: FastifyRequest, rockdevOrigin: string): void {
  if (request.headers.origin !== rockdevOrigin) {
    throw new GatewayHttpError(403, "origin_rejected");
  }
}

function applyUploadCors(
  reply: FastifyReply,
  rockdevOrigin: string,
): void {
  reply.header("access-control-allow-origin", rockdevOrigin);
  reply.header("access-control-allow-methods", "PUT, OPTIONS");
  reply.header("access-control-allow-headers", uploadHeaderNames.join(", "));
  reply.header("access-control-max-age", "300");
  reply.header("vary", "Origin");
}
