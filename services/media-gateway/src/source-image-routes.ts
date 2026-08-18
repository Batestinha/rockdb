import { createHash } from "node:crypto";
import {
  canonicalJson,
  SourceImageInventoryRequestV1Schema,
  SourceImageInventoryResponseV1Schema,
  SourceImageReadRequestV1Schema,
  SourceImageWriteRequestV1Schema,
  type SourceImageReceiptV1,
  type SourceImageWriteRequestV1,
  type SourceImageWriterAuthority,
} from "@topomare/contracts";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { MediaGatewayConfig } from "./config.js";
import { decodeImageEvidence } from "./decoder.js";
import { GatewayHttpError } from "./http-error.js";
import {
  SourceImageStore,
  type SourceImageObjectState,
} from "./source-image-store.js";
import { MediaStoreError } from "./store.js";
import { constantTimeTextEqual } from "./capability.js";

const UuidSchema = z.string().regex(
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
);
const EncodedSourceRequestSchema = z
  .string()
  .min(1)
  .max(16_384)
  .regex(/^[A-Za-z0-9_-]+$/u);
const SourceRequestPathSchema = z.object({ requestId: UuidSchema }).strict();
const SOURCE_REQUEST_HEADER = "x-topomare-source-request";

class SourceCapacityGate {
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

export interface SourceImageRouteOptions {
  server: FastifyInstance;
  config: MediaGatewayConfig;
  store: SourceImageStore;
  now?: () => Date;
}

export async function registerSourceImageRoutes(options: SourceImageRouteOptions): Promise<void> {
  const { server, config, store } = options;
  const now = options.now ?? (() => new Date());
  const writeCapacity = new SourceCapacityGate(
    config.maxConcurrentSourceWrites,
    "source_write_capacity_exhausted",
  );
  const readCapacity = new SourceCapacityGate(
    config.maxConcurrentSourceReads,
    "source_read_capacity_exhausted",
  );

  registerWriteRoute(
    server,
    "/v1/source-images/mergin-import/:requestId",
    "MERGIN_IMPORT",
    config.merginImportToken,
    config,
    store,
    writeCapacity,
    now,
  );
  registerWriteRoute(
    server,
    "/v1/source-images/drawpile-export/:requestId",
    "DRAWPILE_EXPORT_WRITE",
    config.drawpileExportWriteToken,
    config,
    store,
    writeCapacity,
    now,
  );

  server.post("/v1/source-images/read", {
    onRequest: async (request) => {
      requireToken(request, config.catalogSourceReadToken);
    },
  }, async (request, reply) => {
    const input = SourceImageReadRequestV1Schema.parse(request.body);
    const verified = await readCapacity.run(() =>
      readReceiptBoundSourceImage(store, input, config.maxPixels),
    );
    reply.header("content-type", verified.receipt.object.mimeType);
    reply.header("content-length", String(verified.bytes.length));
    reply.header("etag", `\"sha256-${verified.receipt.object.sha256}\"`);
    reply.header("content-disposition", `attachment; filename=\"${verified.receipt.object.sha256}\"`);
    reply.header("x-topomare-source-receipt-sha256", verified.receipt.receiptSha256);
    return reply.send(verified.bytes);
  });

  server.post("/v1/source-images/inventory", {
    onRequest: async (request) => {
      requireToken(request, config.catalogSourceReadToken);
    },
  }, async (request) => {
    const input = SourceImageInventoryRequestV1Schema.parse(request.body);
    return readCapacity.run(async () => {
      const results = [];
      for (const check of input.checks) {
        if (check.kind === "REQUEST") {
          const record = await store.readRequest(check.authority, check.requestId);
          results.push({
            ...check,
            state: record ? "PRESENT" as const : "ABSENT" as const,
            request: record ?? null,
          });
          continue;
        }
        if (check.kind === "RECEIPT") {
          const receipt = await store.readReceipt(check.authority, check.requestId);
          results.push({
            ...check,
            state: receipt ? "PRESENT" as const : "ABSENT" as const,
            receipt: receipt ?? null,
          });
          continue;
        }
        const state = await store.inspectObject(check.sha256);
        results.push(inventoryObjectResult(check.sha256, state));
      }
      return SourceImageInventoryResponseV1Schema.parse({ schemaVersion: 1, results });
    });
  });
}

function registerWriteRoute(
  server: FastifyInstance,
  url: string,
  authority: SourceImageWriterAuthority,
  token: string,
  config: MediaGatewayConfig,
  store: SourceImageStore,
  capacity: SourceCapacityGate,
  now: () => Date,
): void {
  const permitReleases = new WeakMap<FastifyRequest, () => void>();
  const releasePermit = (request: FastifyRequest): void => {
    permitReleases.get(request)?.();
    permitReleases.delete(request);
  };
  server.put(url, {
    bodyLimit: config.maxUploadBytes,
    onRequest: async (request) => {
      requireToken(request, token);
      permitReleases.set(request, capacity.acquire());
    },
    onError: async (request) => releasePermit(request),
    onResponse: async (request) => releasePermit(request),
  }, async (request, reply) => {
    const path = SourceRequestPathSchema.parse(request.params);
    const sourceRequest = parseSourceRequestHeader(request);
    if (
      sourceRequest.authority !== authority ||
      sourceRequest.requestId !== path.requestId
    ) {
      throw new GatewayHttpError(409, "source_request_echo_mismatch");
    }
    if (
      request.headers["content-type"] !== "application/octet-stream" ||
      !Buffer.isBuffer(request.body)
    ) {
      throw new GatewayHttpError(422, "source_bytes_rejected");
    }
    const bytes = request.body;
    const retained = await store.readRequest(authority, path.requestId);
    if (retained && canonicalJson(retained) !== canonicalJson(sourceRequest)) {
      throw new GatewayHttpError(409, "source_request_conflict");
    }
    const observedSha256 = createHash("sha256").update(bytes).digest("hex");
    if (
      bytes.length <= 0 ||
      bytes.length > config.maxUploadBytes ||
      bytes.length !== sourceRequest.expectedByteSize ||
      observedSha256 !== sourceRequest.expectedSha256 ||
      (request.headers["content-length"] !== undefined &&
        Number(request.headers["content-length"]) !== sourceRequest.expectedByteSize)
    ) {
      throw new GatewayHttpError(
        retained ? 409 : 422,
        retained ? "source_request_conflict" : "source_bytes_rejected",
      );
    }
    if (
      sourceRequest.sourceBinding.kind === "MERGIN_ATTACHMENT" &&
      createHash("sha1").update(bytes).digest("hex") !==
        sourceRequest.sourceBinding.manifestFileSha1
    ) {
      throw new GatewayHttpError(
        retained ? 409 : 422,
        retained ? "source_request_conflict" : "source_binding_rejected",
      );
    }
    let evidence;
    try {
      evidence = await decodeImageEvidence(bytes, config.maxPixels);
    } catch {
      if (retained) throw new MediaStoreError("corrupt");
      throw new GatewayHttpError(422, "source_image_decode_rejected");
    }
    if (
      evidence.pixelDecoderSha256 !== config.pixelDecoderSha256 ||
      (sourceRequest.sourceBinding.kind === "DRAWPILE_EXPORT" &&
        evidence.mimeType !== "image/png")
    ) {
      if (retained) throw new MediaStoreError("corrupt");
      throw new GatewayHttpError(422, "source_image_kind_rejected");
    }
    const receipt = await store.put(sourceRequest, bytes, evidence, now);
    await verifyStoredReceipt(store, sourceRequest, receipt, config.maxPixels);
    return reply.send(receipt);
  });
}

function parseSourceRequestHeader(request: FastifyRequest): SourceImageWriteRequestV1 {
  const encoded = EncodedSourceRequestSchema.parse(request.headers[SOURCE_REQUEST_HEADER]);
  let decoded: Buffer;
  let value: unknown;
  try {
    decoded = Buffer.from(encoded, "base64url");
    if (decoded.toString("base64url") !== encoded) throw new Error("non-canonical base64url");
    value = JSON.parse(decoded.toString("utf8")) as unknown;
  } catch {
    throw new GatewayHttpError(400, "invalid_source_request_header");
  }
  const parsed = SourceImageWriteRequestV1Schema.parse(value);
  if (decoded.toString("utf8") !== canonicalJson(parsed)) {
    throw new GatewayHttpError(400, "noncanonical_source_request_header");
  }
  return parsed;
}

export async function verifyStoredReceipt(
  store: SourceImageStore,
  request: SourceImageWriteRequestV1,
  receipt: SourceImageReceiptV1,
  maximumPixels: number,
): Promise<{ receipt: SourceImageReceiptV1; bytes: Buffer }> {
  store.assertReceiptMatchesRequest(receipt, request);
  const { object, bytes } = await store.readVerifiedObject(receipt.object.sha256);
  if (canonicalJson(object) !== canonicalJson(receipt.object)) {
    throw new MediaStoreError("corrupt");
  }
  let evidence;
  try {
    evidence = await decodeImageEvidence(bytes, maximumPixels);
  } catch {
    throw new MediaStoreError("corrupt");
  }
  if (
    evidence.mimeType !== object.mimeType ||
    evidence.width !== object.width ||
    evidence.height !== object.height ||
    evidence.canonicalPixelSha256 !== object.canonicalPixelSha256 ||
    evidence.pixelDecoderSha256 !== object.pixelDecoderSha256 ||
    (request.sourceBinding.kind === "MERGIN_ATTACHMENT" &&
      (bytes.length !== request.sourceBinding.manifestFileByteSize ||
        createHash("sha1").update(bytes).digest("hex") !==
          request.sourceBinding.manifestFileSha1)) ||
    (request.sourceBinding.kind === "DRAWPILE_EXPORT" && object.mimeType !== "image/png")
  ) {
    throw new MediaStoreError("corrupt");
  }
  return { receipt, bytes };
}

export function assertReadRequestMatchesReceipt(
  request: z.infer<typeof SourceImageReadRequestV1Schema>,
  receipt: SourceImageReceiptV1,
): void {
  if (
    request.authority !== receipt.authority ||
    request.requestId !== receipt.requestId ||
    request.requestSha256 !== receipt.requestSha256 ||
    request.sourceBindingSha256 !== receipt.sourceBindingSha256 ||
    request.objectKey !== receipt.object.objectKey ||
    request.sha256 !== receipt.object.sha256 ||
    request.receiptSha256 !== receipt.receiptSha256
  ) {
    throw new GatewayHttpError(409, "source_receipt_conflict");
  }
}

export async function readReceiptBoundSourceImage(
  store: SourceImageStore,
  input: z.infer<typeof SourceImageReadRequestV1Schema>,
  maximumPixels: number,
): Promise<{ receipt: SourceImageReceiptV1; bytes: Buffer }> {
  const request = SourceImageReadRequestV1Schema.parse(input);
  const sourceRequest = await store.readRequest(request.authority, request.requestId);
  const receipt = await store.readReceipt(request.authority, request.requestId);
  if (!sourceRequest || !receipt) {
    throw new GatewayHttpError(404, "source_receipt_not_found");
  }
  assertReadRequestMatchesReceipt(request, receipt);
  return verifyStoredReceipt(store, sourceRequest, receipt, maximumPixels);
}

function inventoryObjectResult(
  digest: string,
  state: SourceImageObjectState,
): Record<string, unknown> {
  if (state.state === "VERIFIED") {
    return { kind: "OBJECT", sha256: digest, state: "VERIFIED", object: state.object };
  }
  return { kind: "OBJECT", sha256: digest, state: state.state, object: null };
}

function requireToken(request: FastifyRequest, token: string): void {
  const authorization = request.headers.authorization;
  if (
    typeof authorization !== "string" ||
    !constantTimeTextEqual(authorization, `Bearer ${token}`)
  ) {
    throw new GatewayHttpError(401, "service_authorization_required");
  }
}
