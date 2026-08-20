import { createHash } from "node:crypto";
import {
  MediaCleanupPurgeRequestSchema,
  RockdevProtectedPhotoMimeTypeSchema,
} from "@topomare/contracts";
import Fastify, {
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
  LogController,
} from "fastify";
import { z, ZodError } from "zod";
import { capabilityMac, constantTimeTextEqual } from "./capability.js";
import { registerCatalogMediaRoutes } from "./catalog-media-routes.js";
import { CatalogMediaStore } from "./catalog-media-store.js";
import type { MediaGatewayConfig } from "./config.js";
import { GatewayHttpError } from "./http-error.js";
import {
  decodeImageEvidence,
  pixelDecoderSha256,
  verifyPixelDecoderKnownAnswer,
} from "./decoder.js";
import {
  MediaStore,
  MediaStoreError,
  rejectedUploadReceiptSha256,
  type FinalizedUploadRecord,
  type RejectedUploadRecord,
  type UploadAuthorizationRecord,
} from "./store.js";
import { registerSourceImageRoutes } from "./source-image-routes.js";
import { SourceImageStore } from "./source-image-store.js";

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
    expectedWidth: z.number().int().positive().max(2_147_483_647),
    expectedHeight: z.number().int().positive().max(2_147_483_647),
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
const JSON_BODY_LIMIT = 16_384;

function terminalRejectionError(receipt: RejectedUploadRecord): GatewayHttpError {
  return new GatewayHttpError(422, receipt.reason, {
    rejectionReceipt: receipt,
    rejectionReceiptSha256: rejectedUploadReceiptSha256(receipt),
  });
}

class CapacityGate {
  #active = 0;

  constructor(
    private readonly capacity: number,
    private readonly rejectionCode: string,
  ) {}

  acquire(): () => void {
    if (this.#active >= this.capacity) {
      throw new GatewayHttpError(503, this.rejectionCode);
    }
    this.#active += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.#active -= 1;
    };
  }

  async run<T>(operation: () => Promise<T>): Promise<T> {
    const release = this.acquire();
    try {
      return await operation();
    } finally {
      release();
    }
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
  sourceImageStore?: SourceImageStore;
  catalogMediaStore?: CatalogMediaStore;
  now?: () => Date;
  reportOperationalError?: (code: string) => void;
}

export async function createMediaGatewayServer(
  options: MediaGatewayServerOptions,
): Promise<FastifyInstance> {
  const { config } = options;
  const store = options.store ?? new MediaStore(config.dataRoot, config.maxUploadBytes);
  const sourceImageStore =
    options.sourceImageStore ?? new SourceImageStore(config.dataRoot, config.maxUploadBytes);
  const catalogMediaStore =
    options.catalogMediaStore ?? new CatalogMediaStore(
      config.dataRoot,
      config.maxUploadBytes,
      config.maxPixels,
    );
  const now = options.now ?? (() => new Date());
  const reportOperationalError = options.reportOperationalError ?? ((code: string) => {
    process.stderr.write(`media-gateway operational error: ${code}\n`);
  });
  const uploadCapacity = new CapacityGate(
    config.maxConcurrentUploads,
    "upload_capacity_exhausted",
  );
  const finalizeCapacity = new CapacityGate(
    config.maxConcurrentFinalizations,
    "finalize_capacity_exhausted",
  );
  const readCapacity = new CapacityGate(config.maxConcurrentReads, "read_capacity_exhausted");
  const cleanupCapacity = new CapacityGate(1, "cleanup_capacity_exhausted");
  const uploadRecords = new WeakMap<FastifyRequest, UploadAuthorizationRecord>();
  const uploadPermitReleases = new WeakMap<FastifyRequest, () => void>();
  await verifyPixelDecoderKnownAnswer();
  await store.initialize();
  await sourceImageStore.initialize();
  await catalogMediaStore.initialize();

  const server = Fastify({
    logger: false,
    bodyLimit: JSON_BODY_LIMIT,
    logController: new LogController({ disableRequestLogging: true }),
  });
  server.addContentTypeParser(
    acceptedUploadTypes,
    { parseAs: "buffer", bodyLimit: config.maxUploadBytes },
    (_request, body, done) => done(null, body),
  );
  server.addContentTypeParser(
    "application/octet-stream",
    { parseAs: "buffer", bodyLimit: config.maxUploadBytes },
    (_request, body, done) => done(null, body),
  );

  const releaseUploadPermit = (request: FastifyRequest): void => {
    uploadPermitReleases.get(request)?.();
    uploadPermitReleases.delete(request);
  };
  server.addHook("onError", async (request) => releaseUploadPermit(request));
  server.addHook("onResponse", async (request) => releaseUploadPermit(request));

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
      await sourceImageStore.assertReady();
      await catalogMediaStore.assertReady();
      if (pixelDecoderSha256() !== config.pixelDecoderSha256) throw new Error("decoder drift");
      return { status: "ready", pixelDecoderSha256: config.pixelDecoderSha256 };
    } catch {
      return reply.code(503).send({ status: "unavailable" });
    }
  });

  const serviceRouteOptions = {
    bodyLimit: JSON_BODY_LIMIT,
    onRequest: async (request: FastifyRequest) => {
      requireServiceAuthorization(request, config.serviceToken);
    },
  };

  await registerSourceImageRoutes({
    server,
    config,
    store: sourceImageStore,
    protectedStore: store,
    now,
  });
  await registerCatalogMediaRoutes({
    server,
    config,
    protectedStore: store,
    sourceStore: sourceImageStore,
    catalogStore: catalogMediaStore,
    now,
  });

  server.post("/v1/upload-authorizations", serviceRouteOptions, async (request, reply) => {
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
    await store.withUploadLock(record.uploadId, async () => {
      if (await store.readFinalized(record.uploadId) || await store.readRejected(record.uploadId)) {
        throw new GatewayHttpError(409, "upload_terminal");
      }
      await store.saveAuthorization(record);
    });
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

  server.put("/v1/uploads/:uploadId/content", {
    bodyLimit: config.maxUploadBytes,
    onRequest: async (request) => {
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
      assertUploadHeaders(request, uploadId, record);
      const release = uploadCapacity.acquire();
      uploadPermitReleases.set(request, release);
      uploadRecords.set(request, record);
    },
  }, async (request, reply) => {
    const { uploadId } = UploadParametersSchema.parse(request.params);
    const { cap } = UploadCapabilityQuerySchema.parse(request.query);
    const record = uploadRecords.get(request);
    if (!record) throw new GatewayHttpError(500, "upload_precondition_missing");
    if (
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
    await store.withUploadLock(uploadId, async () => {
      if (await store.readFinalized(uploadId) || await store.readRejected(uploadId)) {
        throw new GatewayHttpError(409, "upload_terminal");
      }
      const current = await store.readAuthorization(uploadId);
      if (
        new Date(current.expiresAt).getTime() <= now().getTime() ||
        !constantTimeTextEqual(
          cap,
          capabilityMac(config.capabilityHmacKey, UPLOAD_CAPABILITY_DOMAIN, current),
        )
      ) {
        throw new GatewayHttpError(410, "upload_capability_expired");
      }
      assertUploadHeaders(request, uploadId, current);
      await store.putStaged(uploadId, body);
    });
    applyUploadCors(reply, config.rockdevOrigin);
    return reply.code(204).send();
  });

  server.post("/v1/uploads/:uploadId/finalize", serviceRouteOptions, async (request, reply) => {
    const { uploadId: pathUploadId } = UploadParametersSchema.parse(request.params);
    const input = FinalizeUploadRequestSchema.parse(request.body);
    if (input.uploadId !== pathUploadId || input.stagedObjectKey !== `staged/rockdev/${pathUploadId}`) {
      throw new GatewayHttpError(409, "upload_echo_mismatch");
    }
    const finalized = await finalizeCapacity.run(() =>
      store.withUploadLock(pathUploadId, async () => {
        const rejected = await store.readRejected(pathUploadId);
        if (rejected) {
          if (rejected.stagedObjectKey !== input.stagedObjectKey) {
            throw new GatewayHttpError(409, "upload_echo_mismatch");
          }
          throw terminalRejectionError(rejected);
        }
        const replay = await store.readVerifiedFinalizedWhileUploadLocked(pathUploadId);
        if (replay) {
          if (replay.stagedObjectKey !== input.stagedObjectKey) {
            throw new GatewayHttpError(409, "upload_echo_mismatch");
          }
          return replay;
        }
        const record = await store.readAuthorization(pathUploadId);
        if (
          record.stagedObjectKey !== input.stagedObjectKey ||
          new Date(record.expiresAt).getTime() <= now().getTime()
        ) {
          throw new GatewayHttpError(409, "upload_not_finalizable");
        }
        const bytes = await store.readStaged(pathUploadId);
        const observedSha256 = createHash("sha256").update(bytes).digest("hex");
        if (bytes.length !== record.expectedByteSize || observedSha256 !== record.expectedSha256) {
          const rejection = await store.rejectUpload({
            schemaVersion: 1,
            uploadId: pathUploadId,
            stagedObjectKey: record.stagedObjectKey,
            expectedSha256: record.expectedSha256,
            expectedByteSize: record.expectedByteSize,
            expectedMimeType: record.expectedMimeType,
            expectedWidth: record.expectedWidth,
            expectedHeight: record.expectedHeight,
            observedSha256,
            observedByteSize: bytes.length,
            pixelDecoderSha256: config.pixelDecoderSha256,
            observedImageEvidence: null,
            reason: "upload_bytes_rejected",
            rejectedAt: now().toISOString(),
          });
          throw terminalRejectionError(rejection);
        }
        let evidence;
        try {
          evidence = await decodeImageEvidence(bytes, config.maxPixels);
        } catch {
          const rejection = await store.rejectUpload({
            schemaVersion: 1,
            uploadId: pathUploadId,
            stagedObjectKey: record.stagedObjectKey,
            expectedSha256: record.expectedSha256,
            expectedByteSize: record.expectedByteSize,
            expectedMimeType: record.expectedMimeType,
            expectedWidth: record.expectedWidth,
            expectedHeight: record.expectedHeight,
            observedSha256,
            observedByteSize: bytes.length,
            pixelDecoderSha256: config.pixelDecoderSha256,
            observedImageEvidence: null,
            reason: "image_decode_rejected",
            rejectedAt: now().toISOString(),
          });
          throw terminalRejectionError(rejection);
        }
        if (
          evidence.mimeType !== record.expectedMimeType ||
          evidence.width !== record.expectedWidth ||
          evidence.height !== record.expectedHeight ||
          evidence.pixelDecoderSha256 !== config.pixelDecoderSha256
        ) {
          const rejection = await store.rejectUpload({
            schemaVersion: 1,
            uploadId: pathUploadId,
            stagedObjectKey: record.stagedObjectKey,
            expectedSha256: record.expectedSha256,
            expectedByteSize: record.expectedByteSize,
            expectedMimeType: record.expectedMimeType,
            expectedWidth: record.expectedWidth,
            expectedHeight: record.expectedHeight,
            observedSha256,
            observedByteSize: bytes.length,
            pixelDecoderSha256: config.pixelDecoderSha256,
            observedImageEvidence: {
              mimeType: evidence.mimeType,
              width: evidence.width,
              height: evidence.height,
              canonicalPixelSha256: evidence.canonicalPixelSha256,
            },
            reason: "image_evidence_rejected",
            rejectedAt: now().toISOString(),
          });
          throw terminalRejectionError(rejection);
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
      }),
    );
    return reply.send(finalizedResponse(finalized));
  });

  server.post("/v1/photos/:photoId/read-authorizations", serviceRouteOptions, async (request, reply) => {
    const path = z.object({ photoId: UuidSchema }).strict().parse(request.params);
    const input = AuthorizeReadRequestSchema.parse(request.body);
    if (path.photoId !== input.photoId) throw new GatewayHttpError(409, "photo_echo_mismatch");
    const { metadata } = await readCapacity.run(() => store.readVerifiedObject(input.sha256));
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

  server.post("/v1/media-cleanup/:cleanupRequestId/purge", {
    bodyLimit: JSON_BODY_LIMIT,
    onRequest: async (request) => {
      requireServiceAuthorization(request, config.retentionServiceToken);
    },
  }, async (request, reply) => {
    const path = z.object({ cleanupRequestId: UuidSchema }).strict().parse(request.params);
    const input = MediaCleanupPurgeRequestSchema.parse(request.body);
    if (path.cleanupRequestId !== input.cleanupRequestId) {
      throw new GatewayHttpError(409, "cleanup_request_echo_mismatch");
    }
    const receipt = await cleanupCapacity.run(() =>
      store.purgeCleanupTarget(input, now),
    );
    return reply.send(receipt);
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
    const { metadata, bytes } = await readCapacity.run(() => store.readVerifiedObject(sha256));
    reply.header("content-type", metadata.mimeType);
    reply.header("content-length", String(bytes.length));
    reply.header("etag", `\"sha256-${sha256}\"`);
    reply.header("content-disposition", `inline; filename=\"${sha256}\"`);
    reply.header("cross-origin-resource-policy", "cross-origin");
    return reply.send(bytes);
  });

  server.setErrorHandler((error, request, reply) => {
    if (
      request.headers.origin === config.rockdevOrigin &&
      (request.method === "PUT" || request.method === "OPTIONS") &&
      /^\/v1\/uploads\/[^/]+\/content(?:\?|$)/u.test(request.url)
    ) {
      applyUploadCors(reply, config.rockdevOrigin);
    }
    if (error instanceof GatewayHttpError) {
      void reply.code(error.statusCode).send({ error: error.code, ...error.detail });
      return;
    }
    if (error instanceof ZodError) {
      void reply.code(400).send({ error: "invalid_request" });
      return;
    }
    if (error instanceof MediaStoreError) {
      if (error.code === "corrupt") {
        reportOperationalError("storage_integrity_failure");
        void reply.code(503).send({ error: "storage_unavailable" });
        return;
      }
      const status = error.code === "not_found" ? 404 : 409;
      void reply.code(status).send({ error: `storage_${error.code}` });
      return;
    }
    if ((error as { code?: string }).code === "FST_ERR_CTP_BODY_TOO_LARGE") {
      void reply.code(413).send({ error: "upload_too_large" });
      return;
    }
    reportOperationalError("unhandled_request_failure");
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

function assertUploadHeaders(
  request: FastifyRequest,
  uploadId: string,
  record: UploadAuthorizationRecord,
): void {
  if (
    request.headers["content-type"] !== record.expectedMimeType ||
    request.headers["x-topomare-content-sha256"] !== record.expectedSha256 ||
    request.headers["x-topomare-upload-id"] !== uploadId ||
    (request.headers["content-length"] !== undefined &&
      Number(request.headers["content-length"]) !== record.expectedByteSize)
  ) {
    throw new GatewayHttpError(422, "upload_headers_rejected");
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
