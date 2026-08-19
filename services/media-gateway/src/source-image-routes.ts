import { createHash } from "node:crypto";
import {
  canonicalJson,
  MerginProtectedPromotionIntentV1Schema,
  MerginProtectedPromotionOutcomeV1Schema,
  MerginProtectedPromotionRejectionV1Schema,
  MerginProtectedPromotionReceiptV1Schema,
  SourceImageInventoryRequestV1Schema,
  SourceImageInventoryResponseV1Schema,
  SourceImageReadRequestV1Schema,
  SourceImageWriteRequestV1Schema,
  type MerginProtectedPromotionIntentV1,
  type MerginProtectedPromotionOutcomeV1,
  type MerginProtectedPromotionReceiptV1,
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
import {
  MediaStore,
  MediaStoreError,
  type FinalizedUploadRecord,
  type ProtectedObjectTombstoneEvidence,
} from "./store.js";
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
const PROMOTION_INTENT_HEADER = "x-topomare-promotion-intent";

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
  protectedStore: MediaStore;
  now?: () => Date;
}

export async function registerSourceImageRoutes(options: SourceImageRouteOptions): Promise<void> {
  const { server, config, store, protectedStore } = options;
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

  server.post("/v1/source-images/mergin-import/:requestId/reconcile", {
    onRequest: async (request) => {
      requireToken(request, config.merginImportToken);
    },
  }, async (request, reply) => {
    const path = SourceRequestPathSchema.parse(request.params);
    const sourceRequest = parseSourceRequestHeader(request);
    if (
      sourceRequest.authority !== "MERGIN_IMPORT" ||
      sourceRequest.requestId !== path.requestId
    ) {
      throw new GatewayHttpError(409, "source_request_echo_mismatch");
    }
    const receipt = await writeCapacity.run(() =>
      store.reconcileMerginRequest(
        sourceRequest,
        (bytes) => decodeImageEvidence(bytes, config.maxPixels),
        now,
      )
    );
    if (!receipt) throw new GatewayHttpError(404, "source_receipt_not_found");
    await verifyStoredReceipt(store, sourceRequest, receipt, config.maxPixels);
    if (receipt.object.pixelDecoderSha256 !== config.pixelDecoderSha256) {
      throw new MediaStoreError("corrupt");
    }
    return reply.send(receipt);
  });

  server.post("/v1/source-images/mergin-import/:requestId/promote", {
    onRequest: async (request) => {
      requireToken(request, config.merginProtectedPromotionToken);
    },
  }, async (request, reply) => {
    const path = SourceRequestPathSchema.parse(request.params);
    const intent = parsePromotionIntentHeader(request);
    if (intent.requestId !== path.requestId) {
      throw new GatewayHttpError(409, "promotion_intent_echo_mismatch");
    }
    const receipt = await writeCapacity.run(() =>
      promoteRetainedMerginSource(store, protectedStore, intent)
    );
    if (receipt.outcome === "REJECTED") reply.code(409);
    return reply.send(receipt);
  });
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

async function promoteRetainedMerginSource(
  sourceStore: SourceImageStore,
  protectedStore: MediaStore,
  intent: MerginProtectedPromotionIntentV1,
): Promise<MerginProtectedPromotionOutcomeV1> {
  const sourceRequest = await sourceStore.readRequest("MERGIN_IMPORT", intent.requestId);
  const sourceReceipt = await sourceStore.readReceipt("MERGIN_IMPORT", intent.requestId);
  if (!sourceRequest || !sourceReceipt) {
    throw new GatewayHttpError(404, "source_receipt_not_found");
  }
  sourceStore.assertReceiptMatchesRequest(sourceReceipt, sourceRequest);
  if (
    intent.sourceRequestSha256 !== sourceReceipt.requestSha256 ||
    intent.sourceBindingSha256 !== sourceReceipt.sourceBindingSha256 ||
    intent.sourceReceiptSha256 !== sourceReceipt.receiptSha256 ||
    intent.sourceObjectSha256 !== sourceReceipt.object.sha256 ||
    intent.sourceObjectByteSize !== sourceReceipt.object.byteSize
  ) {
    throw new GatewayHttpError(409, "promotion_intent_conflict");
  }
  // Every promotion outcome remains transitively anchored in the append-only
  // source CAS. Verify its current bytes and exact stored evidence without
  // decoding before any outcome/finalized/tombstone fast path. The original
  // source PUT already fixed decoded evidence, so no post-intent replay depends
  // on the currently deployed decoder.
  const retainedSourceObject = await sourceStore.readVerifiedObject(
    sourceReceipt.object.sha256,
  );
  if (canonicalJson(retainedSourceObject.object) !== canonicalJson(sourceReceipt.object)) {
    throw new MediaStoreError("corrupt");
  }
  const retainedOutcome = await protectedStore.readMerginProtectedPromotionOutcome(
    intent.requestId,
  );
  if (retainedOutcome) {
    assertPromotionOutcomeMatchesIntent(retainedOutcome, intent, sourceReceipt);
    if (retainedOutcome.outcome === "PROMOTED") {
      // Validate any retained record's immutable request identity before the
      // tombstone fallback. A digest tombstone proves reviewed object removal;
      // it cannot legitimize a finalized record stored under the wrong request.
      const rawFinalized = await protectedStore.readFinalized(intent.requestId);
      if (!rawFinalized) throw new MediaStoreError("corrupt");
      assertProtectedFinalizedMatchesReceipt(rawFinalized, sourceReceipt);
      if (canonicalJson(rawFinalized.object) !== canonicalJson(retainedOutcome.object)) {
        throw new MediaStoreError("corrupt");
      }
      try {
        const retainedFinalized = await protectedStore.readVerifiedFinalized(
          intent.requestId,
        );
        if (
          !retainedFinalized ||
          canonicalJson(retainedFinalized.object) !== canonicalJson(retainedOutcome.object)
        ) {
          throw new MediaStoreError("corrupt");
        }
        assertProtectedFinalizedMatchesReceipt(retainedFinalized, sourceReceipt);
      } catch (error) {
        if (!(error instanceof MediaStoreError) || error.code !== "not_found") {
          throw error;
        }
        // A reviewed cleanup publishes its digest tombstone before unlinking
        // protected bytes. Re-read after verification fails so the cleanup
        // race has a stable historical-replay checkpoint; without that exact
        // digest tombstone, missing or corrupt primary storage is an integrity
        // failure and the durable outcome must not authorize a DB reference.
        const tombstone = await protectedStore.readProtectedObjectTombstoneEvidence(
          retainedOutcome.object.sha256,
        );
        if (!tombstone) throw new MediaStoreError("corrupt");
        assertProtectedTombstoneMatchesReceipt(tombstone, sourceReceipt);
      }
    } else {
      const tombstone = await protectedStore.readProtectedObjectTombstoneEvidence(
        intent.sourceObjectSha256,
      );
      if (
        !tombstone ||
        tombstone.cleanupRequestId !== retainedOutcome.cleanupRequestId ||
        tombstone.targetBindingSha256 !== retainedOutcome.targetBindingSha256
      ) {
        throw new MediaStoreError("corrupt");
      }
      assertProtectedTombstoneMatchesReceipt(tombstone, sourceReceipt);
    }
    return retainedOutcome;
  }
  const uploadId = sourceReceipt.requestId;
  const stagedObjectKey = `staged/rockdev/${uploadId}`;
  const retainedFinalized = await protectedStore.readFinalized(uploadId);
  if (retainedFinalized) {
    assertProtectedFinalizedMatchesReceipt(retainedFinalized, sourceReceipt);
    let verifiedFinalized: FinalizedUploadRecord | undefined;
    try {
      verifiedFinalized = await protectedStore.readVerifiedFinalized(uploadId);
    } catch (error) {
      if (!(error instanceof MediaStoreError) || error.code !== "not_found") {
        throw error;
      }
      const tombstone = await protectedStore.readProtectedObjectTombstoneEvidence(
        sourceReceipt.object.sha256,
      );
      if (tombstone) {
        assertProtectedTombstoneMatchesReceipt(tombstone, sourceReceipt);
        return saveProtectedPromotionRejection(
          protectedStore,
          intent,
          tombstone.cleanupRequestId,
          tombstone.targetBindingSha256,
        );
      }
      throw new MediaStoreError("corrupt");
    }
    if (!verifiedFinalized) throw new MediaStoreError("corrupt");
    assertProtectedFinalizedMatchesReceipt(verifiedFinalized, sourceReceipt);
    return saveProtectedPromotionReceipt(protectedStore, intent, verifiedFinalized);
  }
  // A tombstone is already the terminal protected-storage decision. Resolve
  // it from append-only evidence before the first protected write so a later
  // decoder release cannot strand an already-started DB intent.
  const retainedTombstone = await protectedStore.readProtectedObjectTombstoneEvidence(
    sourceReceipt.object.sha256,
  );
  if (retainedTombstone) {
    assertProtectedTombstoneMatchesReceipt(retainedTombstone, sourceReceipt);
    return saveProtectedPromotionRejection(
      protectedStore,
      intent,
      retainedTombstone.cleanupRequestId,
      retainedTombstone.targetBindingSha256,
    );
  }
  let finalized: FinalizedUploadRecord;
  try {
    finalized = await protectedStore.ensureSourceObjectFinalized({
      schemaVersion: 1,
      uploadId,
      stagedObjectKey,
      expectedSha256: sourceReceipt.object.sha256,
      expectedByteSize: sourceReceipt.object.byteSize,
      expectedMimeType: sourceReceipt.object.mimeType,
      expectedWidth: sourceReceipt.object.width,
      expectedHeight: sourceReceipt.object.height,
      // This authorization is deliberately not persisted. Its time field is
      // source-receipt-derived so every crash replay uses identical input.
      expiresAt: sourceReceipt.object.verifiedAt,
    }, sourceReceipt.object, retainedSourceObject.bytes);
  } catch (error) {
    if (error instanceof MediaStoreError && error.code === "tombstoned") {
      const tombstone = await protectedStore.readProtectedObjectTombstoneEvidence(
        sourceReceipt.object.sha256,
      );
      if (!tombstone) throw new MediaStoreError("corrupt");
      assertProtectedTombstoneMatchesReceipt(tombstone, sourceReceipt);
      return saveProtectedPromotionRejection(
        protectedStore,
        intent,
        tombstone.cleanupRequestId,
        tombstone.targetBindingSha256,
      );
    }
    throw error;
  }
  assertProtectedFinalizedMatchesReceipt(finalized, sourceReceipt);
  return saveProtectedPromotionReceipt(protectedStore, intent, finalized);
}

function saveProtectedPromotionRejection(
  protectedStore: MediaStore,
  intent: MerginProtectedPromotionIntentV1,
  cleanupRequestId: string,
  targetBindingSha256: string,
): Promise<MerginProtectedPromotionOutcomeV1> {
  const rejectionBody = {
    schemaVersion: 1 as const,
    authority: "MERGIN_PROTECTED_PROMOTION" as const,
    outcome: "REJECTED" as const,
    rejectionCode: "PROTECTED_DIGEST_TOMBSTONED" as const,
    requestId: intent.requestId,
    promotionIntentSha256: canonicalSha256(intent),
    sourceRequestSha256: intent.sourceRequestSha256,
    sourceBindingSha256: intent.sourceBindingSha256,
    sourceReceiptSha256: intent.sourceReceiptSha256,
    sourceObjectSha256: intent.sourceObjectSha256,
    cleanupRequestId,
    targetBindingSha256,
  };
  return protectedStore.saveMerginProtectedPromotionOutcome(
    MerginProtectedPromotionRejectionV1Schema.parse({
      ...rejectionBody,
      receiptSha256: canonicalSha256(rejectionBody),
    }),
  );
}

async function saveProtectedPromotionReceipt(
  protectedStore: MediaStore,
  intent: MerginProtectedPromotionIntentV1,
  finalized: FinalizedUploadRecord,
): Promise<MerginProtectedPromotionReceiptV1> {
  const receiptBody = {
    schemaVersion: 1 as const,
    authority: "MERGIN_PROTECTED_PROMOTION" as const,
    outcome: "PROMOTED" as const,
    requestId: intent.requestId,
    promotionIntentSha256: canonicalSha256(intent),
    sourceRequestSha256: intent.sourceRequestSha256,
    sourceBindingSha256: intent.sourceBindingSha256,
    sourceReceiptSha256: intent.sourceReceiptSha256,
    object: finalized.object,
  };
  return MerginProtectedPromotionReceiptV1Schema.parse(
    await protectedStore.saveMerginProtectedPromotionOutcome(
      MerginProtectedPromotionReceiptV1Schema.parse({
        ...receiptBody,
        receiptSha256: canonicalSha256(receiptBody),
      }),
    ),
  );
}

function assertPromotionOutcomeMatchesIntent(
  outcome: MerginProtectedPromotionOutcomeV1,
  intent: MerginProtectedPromotionIntentV1,
  sourceReceipt: SourceImageReceiptV1,
): void {
  if (
    outcome.requestId !== intent.requestId ||
    outcome.promotionIntentSha256 !== canonicalSha256(intent) ||
    outcome.sourceRequestSha256 !== intent.sourceRequestSha256 ||
    outcome.sourceBindingSha256 !== intent.sourceBindingSha256 ||
    outcome.sourceReceiptSha256 !== intent.sourceReceiptSha256 ||
    (outcome.outcome === "PROMOTED"
      ? (
          outcome.object.objectKey !== sourceReceipt.object.objectKey ||
          outcome.object.sha256 !== sourceReceipt.object.sha256 ||
          outcome.object.byteSize !== sourceReceipt.object.byteSize ||
          outcome.object.mimeType !== sourceReceipt.object.mimeType ||
          outcome.object.width !== sourceReceipt.object.width ||
          outcome.object.height !== sourceReceipt.object.height ||
          outcome.object.canonicalPixelSha256 !== sourceReceipt.object.canonicalPixelSha256
        )
      : outcome.sourceObjectSha256 !== sourceReceipt.object.sha256)
  ) {
    throw new MediaStoreError("corrupt");
  }
}

function assertProtectedFinalizedMatchesReceipt(
  finalized: FinalizedUploadRecord,
  receipt: SourceImageReceiptV1,
): void {
  const object = finalized.object;
  // Content-addressed protected objects retain the first verifier timestamp
  // and decoder digest when identical bytes were already present. Those two
  // provenance fields remain exact in the source receipt; immutable bytes and
  // decoded-pixel evidence must agree with the protected object.
  if (
    finalized.uploadId !== receipt.requestId ||
    finalized.stagedObjectKey !== `staged/rockdev/${receipt.requestId}` ||
    object.objectKey !== receipt.object.objectKey ||
    object.sha256 !== receipt.object.sha256 ||
    object.byteSize !== receipt.object.byteSize ||
    object.mimeType !== receipt.object.mimeType ||
    object.width !== receipt.object.width ||
    object.height !== receipt.object.height ||
    object.canonicalPixelSha256 !== receipt.object.canonicalPixelSha256
  ) {
    throw new MediaStoreError("corrupt");
  }
}

function assertProtectedTombstoneMatchesReceipt(
  tombstone: ProtectedObjectTombstoneEvidence,
  receipt: SourceImageReceiptV1,
): void {
  const object = tombstone.object;
  // An exact digest alone is insufficient for a terminal rejection: the
  // retained cleanup must describe the same decoded object. As with protected
  // deduplication, older verifier time/decoder provenance may legitimately be
  // stable, while byte and decoded-pixel identity may not vary.
  if (
    object.objectKey !== receipt.object.objectKey ||
    object.sha256 !== receipt.object.sha256 ||
    object.byteSize !== receipt.object.byteSize ||
    object.mimeType !== receipt.object.mimeType ||
    object.width !== receipt.object.width ||
    object.height !== receipt.object.height ||
    object.canonicalPixelSha256 !== receipt.object.canonicalPixelSha256
  ) {
    throw new MediaStoreError("corrupt");
  }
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

function parsePromotionIntentHeader(request: FastifyRequest): MerginProtectedPromotionIntentV1 {
  const value = parseCanonicalHeader(
    request.headers[PROMOTION_INTENT_HEADER],
    "invalid_promotion_intent_header",
    "noncanonical_promotion_intent_header",
  );
  return MerginProtectedPromotionIntentV1Schema.parse(value);
}

function parseCanonicalHeader(
  input: unknown,
  invalidCode: string,
  noncanonicalCode: string,
): unknown {
  const encoded = EncodedSourceRequestSchema.parse(input);
  let decoded: Buffer;
  let value: unknown;
  try {
    decoded = Buffer.from(encoded, "base64url");
    if (decoded.toString("base64url") !== encoded) throw new Error("non-canonical base64url");
    value = JSON.parse(decoded.toString("utf8")) as unknown;
  } catch {
    throw new GatewayHttpError(400, invalidCode);
  }
  if (decoded.toString("utf8") !== canonicalJson(value)) {
    throw new GatewayHttpError(400, noncanonicalCode);
  }
  return value;
}

function canonicalSha256(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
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
