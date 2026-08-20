import {
  canonicalJson,
  CatalogMediaCopyRequestIdSchema,
  CatalogMediaCopyReceiptV1Schema,
  CatalogMediaCopyRequestV1Schema,
  SourceImageReadRequestV1Schema,
  type CatalogMediaCopyRequestV1,
  type SourceImageReceiptV1,
  type SourceImageWriteRequestV1,
  type SourceImageWriterAuthority,
} from "@topomare/contracts";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { constantTimeTextEqual } from "./capability.js";
import {
  CatalogMediaStore,
  catalogMediaCopyReceiptSha256,
  catalogMediaCopyRequestSha256,
  type VerifiedCatalogSource,
} from "./catalog-media-store.js";
import type { MediaGatewayConfig } from "./config.js";
import { decodeImageEvidence } from "./decoder.js";
import { GatewayHttpError } from "./http-error.js";
import {
  readReceiptBoundSourceImage,
  verifyStoredReceipt,
} from "./source-image-routes.js";
import { SourceImageStore } from "./source-image-store.js";
import {
  MediaStore,
  MediaStoreError,
  type FinalizedUploadRecord,
} from "./store.js";

const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/u);
const CopyPathSchema = z.object({ requestId: CatalogMediaCopyRequestIdSchema }).strict();
const InventoryStateSchema = z.enum(["ABSENT", "MATCH", "CONFLICT", "CORRUPT"]);
const DatabaseStateSchema = z.enum(["NOT_SUPPLIED", "ABSENT", "MATCH", "CONFLICT"]);

const CatalogDatabaseAssetEvidenceSchema = z
  .object({
    objectKey: z.string().regex(/^catalog\/sha256\/[a-f0-9]{2}\/[a-f0-9]{64}$/u),
    sha256: Sha256Schema,
    byteSize: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    mimeType: z.enum(["image/jpeg", "image/png", "image/webp"]),
    width: z.number().int().positive().max(2_147_483_647),
    height: z.number().int().positive().max(2_147_483_647),
    canonicalPixelSha256: Sha256Schema,
    pixelDecoderSha256: Sha256Schema,
  })
  .strict();

const CatalogDatabaseVerificationEvidenceSchema = z
  .object({
    copyRequest: CatalogMediaCopyRequestV1Schema,
    copyRequestSha256: Sha256Schema,
    copyReceipt: CatalogMediaCopyReceiptV1Schema,
    copyReceiptSha256: Sha256Schema,
  })
  .strict();

const CatalogDatabaseEvidenceSchema = z
  .object({
    mediaAsset: CatalogDatabaseAssetEvidenceSchema.nullable(),
    mediaImportAssetVerification: CatalogDatabaseVerificationEvidenceSchema.nullable(),
  })
  .strict();

const CatalogMediaInventoryRequestSchema = z
  .object({
    schemaVersion: z.literal(1),
    checks: z
      .array(
        z
          .object({
            copyRequest: CatalogMediaCopyRequestV1Schema,
            databaseEvidence: CatalogDatabaseEvidenceSchema.optional(),
          })
          .strict(),
      )
      .min(1)
      .max(25),
  })
  .strict();

const CatalogMediaInventoryResultSchema = z
  .object({
    requestId: z.string().uuid(),
    sourceAuthority: z.enum([
      "DIRECT_PROTECTED_UPLOAD",
      "MERGIN_IMPORT",
      "DRAWPILE_EXPORT_WRITE",
    ]),
    sourceRequestId: z.string().uuid(),
    sourceRequest: InventoryStateSchema,
    sourceReceipt: InventoryStateSchema,
    copyRequest: InventoryStateSchema,
    copyReceipt: InventoryStateSchema,
    physicalObject: InventoryStateSchema,
    databaseMediaAsset: DatabaseStateSchema,
    databaseAssetVerification: DatabaseStateSchema,
    classification: z.enum([
      "SOURCE_INCOMPLETE",
      "READY_TO_COPY",
      "COPY_INCOMPLETE",
      "DATABASE_UNKNOWN",
      "UNREFERENCED_COPY",
      "DATABASE_INCOMPLETE",
      "CHECKPOINTED",
      "CONFLICT",
    ]),
  })
  .strict();

const CatalogMediaInventoryResponseSchema = z
  .object({
    schemaVersion: z.literal(1),
    results: z.array(CatalogMediaInventoryResultSchema).min(1).max(25),
  })
  .strict();

class CatalogCapacityGate {
  #active = 0;

  constructor(private readonly capacity: number) {}

  async run<T>(operation: () => Promise<T>): Promise<T> {
    if (this.#active >= this.capacity) {
      throw new GatewayHttpError(503, "catalog_copy_capacity_exhausted");
    }
    this.#active += 1;
    try {
      return await operation();
    } finally {
      this.#active -= 1;
    }
  }
}

interface SourceLocator {
  authority: SourceImageWriterAuthority | "DIRECT_PROTECTED_UPLOAD";
  requestId: string;
}

export interface CatalogMediaRouteOptions {
  server: FastifyInstance;
  config: MediaGatewayConfig;
  protectedStore: MediaStore;
  sourceStore: SourceImageStore;
  catalogStore: CatalogMediaStore;
  now?: () => Date;
}

export async function registerCatalogMediaRoutes(options: CatalogMediaRouteOptions): Promise<void> {
  const { server, config, protectedStore, sourceStore, catalogStore } = options;
  const now = options.now ?? (() => new Date());
  const capacity = new CatalogCapacityGate(config.maxConcurrentCatalogCopies);

  server.post("/v1/catalog-media/copies/:requestId", {
    onRequest: async (request) => requireToken(request, config.catalogCopyToken),
  }, async (request, reply) => {
    const path = CopyPathSchema.parse(request.params);
    const copyRequest = CatalogMediaCopyRequestV1Schema.parse(request.body);
    if (path.requestId !== copyRequest.requestId) {
      throw new GatewayHttpError(409, "catalog_copy_request_echo_mismatch");
    }
    const receipt = await capacity.run(async () => {
      // The request is the first durable record. A missing exact producer
      // checkpoint then leaves a replayable, fail-closed request-only state.
      await catalogStore.prepareRequest(copyRequest);
      const source = await resolveCatalogSource(
        protectedStore,
        sourceStore,
        copyRequest,
        config.maxPixels,
      );
      return catalogStore.copyPrepared(
        copyRequest,
        source,
        config.catalogCopyVerifierId,
        now,
      );
    });
    return reply.send(receipt);
  });

  server.post("/v1/catalog-media/inventory", {
    onRequest: async (request) => requireToken(request, config.catalogCopyToken),
  }, async (request) => {
    const input = CatalogMediaInventoryRequestSchema.parse(request.body);
    const results = [];
    for (const check of input.checks) {
      results.push(await inventoryOne(
        protectedStore,
        sourceStore,
        catalogStore,
        check,
        config.maxPixels,
      ));
    }
    return CatalogMediaInventoryResponseSchema.parse({ schemaVersion: 1, results });
  });
}

export function catalogSourceLocator(request: CatalogMediaCopyRequestV1): SourceLocator {
  if (request.source.kind === "DRAWPILE_TOPO_PNG") {
    return { authority: "DRAWPILE_EXPORT_WRITE", requestId: request.source.exportArtifactId };
  }
  return request.source.sourceLocator.kind === "DIRECT_PROTECTED_UPLOAD"
    ? {
        authority: "DIRECT_PROTECTED_UPLOAD",
        requestId: request.source.sourceLocator.uploadId,
      }
    : {
        authority: "MERGIN_IMPORT",
        requestId: request.source.sourceLocator.requestId,
      };
}

async function resolveCatalogSource(
  protectedStore: MediaStore,
  sourceStore: SourceImageStore,
  copyRequest: CatalogMediaCopyRequestV1,
  maximumPixels: number,
): Promise<VerifiedCatalogSource> {
  const locator = catalogSourceLocator(copyRequest);
  if (locator.authority === "DIRECT_PROTECTED_UPLOAD") {
    const direct = await readDirectProtectedSource(protectedStore, copyRequest, maximumPixels);
    if (!direct) throw new GatewayHttpError(409, "catalog_source_finalized_upload_required");
    return direct;
  }
  const sourceRequest = await sourceStore.readRequest(locator.authority, locator.requestId);
  const sourceReceipt = await sourceStore.readReceipt(locator.authority, locator.requestId);
  if (!sourceRequest || !sourceReceipt) {
    throw new GatewayHttpError(409, "catalog_source_receipt_required");
  }
  assertCatalogSourceBinding(copyRequest, sourceRequest, sourceReceipt);
  const readRequest = SourceImageReadRequestV1Schema.parse({
    schemaVersion: 1,
    authority: sourceReceipt.authority,
    requestId: sourceReceipt.requestId,
    requestSha256: sourceReceipt.requestSha256,
    sourceBindingSha256: sourceReceipt.sourceBindingSha256,
    objectKey: sourceReceipt.object.objectKey,
    sha256: sourceReceipt.object.sha256,
    receiptSha256: sourceReceipt.receiptSha256,
  });
  const verified = await readReceiptBoundSourceImage(sourceStore, readRequest, maximumPixels);
  return {
    bytes: verified.bytes,
    mimeType: verified.receipt.object.mimeType,
    width: verified.receipt.object.width,
    height: verified.receipt.object.height,
    canonicalPixelSha256: verified.receipt.object.canonicalPixelSha256,
    pixelDecoderSha256: verified.receipt.object.pixelDecoderSha256,
  };
}

async function readDirectProtectedSource(
  store: MediaStore,
  copyRequest: CatalogMediaCopyRequestV1,
  maximumPixels: number,
): Promise<VerifiedCatalogSource | undefined> {
  const source = copyRequest.source;
  if (
    source.kind !== "ROCKDEV_PHOTO" ||
    source.sourceLocator.kind !== "DIRECT_PROTECTED_UPLOAD"
  ) {
    throw new GatewayHttpError(409, "catalog_source_receipt_conflict");
  }
  const finalized = await store.readVerifiedFinalized(source.sourceLocator.uploadId);
  if (!finalized) return undefined;
  assertDirectFinalizedBinding(source, finalized);
  const object = await store.readVerifiedObject(finalized.object.sha256);
  let evidence;
  try {
    evidence = await decodeImageEvidence(object.bytes, maximumPixels);
  } catch {
    throw new MediaStoreError("corrupt");
  }
  if (
    object.metadata.objectKey !== finalized.object.objectKey ||
    object.metadata.sha256 !== finalized.object.sha256 ||
    object.metadata.byteSize !== finalized.object.byteSize ||
    object.metadata.mimeType !== finalized.object.mimeType ||
    object.metadata.width !== finalized.object.width ||
    object.metadata.height !== finalized.object.height ||
    object.metadata.canonicalPixelSha256 !== finalized.object.canonicalPixelSha256 ||
    object.metadata.pixelDecoderSha256 !== finalized.object.pixelDecoderSha256 ||
    evidence.mimeType !== finalized.object.mimeType ||
    evidence.width !== finalized.object.width ||
    evidence.height !== finalized.object.height ||
    evidence.canonicalPixelSha256 !== finalized.object.canonicalPixelSha256 ||
    evidence.pixelDecoderSha256 !== finalized.object.pixelDecoderSha256
  ) {
    throw new MediaStoreError("corrupt");
  }
  return {
    bytes: object.bytes,
    mimeType: evidence.mimeType,
    width: evidence.width,
    height: evidence.height,
    canonicalPixelSha256: evidence.canonicalPixelSha256,
    pixelDecoderSha256: evidence.pixelDecoderSha256,
  };
}

function assertDirectFinalizedBinding(
  source: Extract<CatalogMediaCopyRequestV1["source"], { kind: "ROCKDEV_PHOTO" }>,
  finalized: FinalizedUploadRecord,
): void {
  if (
    source.sourceLocator.kind !== "DIRECT_PROTECTED_UPLOAD" ||
    finalized.uploadId !== source.sourceLocator.uploadId ||
    finalized.stagedObjectKey !== `staged/rockdev/${source.sourceLocator.uploadId}` ||
    finalized.object.objectKey !== source.objectKey ||
    finalized.object.sha256 !== source.sha256 ||
    finalized.object.byteSize !== source.byteSize ||
    finalized.object.mimeType !== source.mimeType ||
    finalized.object.width !== source.width ||
    finalized.object.height !== source.height ||
    finalized.object.canonicalPixelSha256 !== source.canonicalPixelSha256 ||
    finalized.object.pixelDecoderSha256 !== source.pixelDecoderSha256
  ) {
    throw new GatewayHttpError(409, "catalog_source_receipt_conflict");
  }
}

function assertCatalogSourceBinding(
  copyRequest: CatalogMediaCopyRequestV1,
  sourceRequest: SourceImageWriteRequestV1,
  sourceReceipt: SourceImageReceiptV1,
): void {
  assertCatalogSourceRequestBinding(copyRequest, sourceRequest);
  assertCatalogSourceReceiptBinding(copyRequest, sourceReceipt);
}

function assertCatalogSourceRequestBinding(
  copyRequest: CatalogMediaCopyRequestV1,
  sourceRequest: SourceImageWriteRequestV1,
): void {
  const locator = catalogSourceLocator(copyRequest);
  const source = copyRequest.source;
  if (
    locator.authority === "DIRECT_PROTECTED_UPLOAD" ||
    sourceRequest.authority !== locator.authority ||
    sourceRequest.requestId !== locator.requestId ||
    sourceRequest.expectedSha256 !== source.sha256 ||
    sourceRequest.expectedByteSize !== source.byteSize ||
    (source.kind === "ROCKDEV_PHOTO" &&
      sourceRequest.sourceBinding.kind !== "MERGIN_ATTACHMENT") ||
    (source.kind === "DRAWPILE_TOPO_PNG" &&
      (sourceRequest.sourceBinding.kind !== "DRAWPILE_EXPORT" ||
        sourceRequest.sourceBinding.drawingDocumentId !== source.drawingDocumentId ||
        sourceRequest.sourceBinding.drawingExportBundleId !== source.drawingExportBundleId ||
        sourceRequest.sourceBinding.exportArtifactId !== source.exportArtifactId ||
        sourceRequest.sourceBinding.exportBundleSha256 !== source.exportBundleSha256 ||
        sourceRequest.sourceBinding.exportManifestSha256 !== source.exportManifestSha256 ||
        sourceRequest.sourceBinding.lineMappingSha256 !== source.lineMappingSha256))
  ) {
    throw new GatewayHttpError(409, "catalog_source_receipt_conflict");
  }
}

function assertCatalogSourceReceiptBinding(
  copyRequest: CatalogMediaCopyRequestV1,
  sourceReceipt: SourceImageReceiptV1,
): void {
  const locator = catalogSourceLocator(copyRequest);
  const source = copyRequest.source;
  if (
    locator.authority === "DIRECT_PROTECTED_UPLOAD" ||
    sourceReceipt.authority !== locator.authority ||
    sourceReceipt.requestId !== locator.requestId ||
    sourceReceipt.object.objectKey !== source.objectKey ||
    sourceReceipt.object.sha256 !== source.sha256 ||
    sourceReceipt.object.byteSize !== source.byteSize ||
    sourceReceipt.object.mimeType !== source.mimeType ||
    (source.kind === "ROCKDEV_PHOTO" &&
      (sourceReceipt.object.width !== source.width ||
        sourceReceipt.object.height !== source.height ||
        sourceReceipt.object.canonicalPixelSha256 !== source.canonicalPixelSha256 ||
        sourceReceipt.object.pixelDecoderSha256 !== source.pixelDecoderSha256))
  ) {
    throw new GatewayHttpError(409, "catalog_source_receipt_conflict");
  }
}

async function inventoryOne(
  protectedStore: MediaStore,
  sourceStore: SourceImageStore,
  catalogStore: CatalogMediaStore,
  check: z.infer<typeof CatalogMediaInventoryRequestSchema>["checks"][number],
  maximumPixels: number,
) {
  const request = check.copyRequest;
  const locator = catalogSourceLocator(request);
  let sourceRequestState: z.infer<typeof InventoryStateSchema> = "ABSENT";
  let sourceReceiptState: z.infer<typeof InventoryStateSchema> = "ABSENT";
  let copyRequestState: z.infer<typeof InventoryStateSchema> = "ABSENT";
  let copyReceiptState: z.infer<typeof InventoryStateSchema> = "ABSENT";
  let objectState: z.infer<typeof InventoryStateSchema> = "ABSENT";
  let sourceRequest: SourceImageWriteRequestV1 | undefined;
  let sourceReceipt: SourceImageReceiptV1 | undefined;
  let copyReceipt: z.infer<typeof CatalogMediaCopyReceiptV1Schema> | undefined;

  if (locator.authority === "DIRECT_PROTECTED_UPLOAD") {
    try {
      const direct = await readDirectProtectedSource(protectedStore, request, maximumPixels);
      if (direct) {
        // A finalized upload and its independently reverified object are the
        // two direct-source evidence halves represented by these legacy field
        // names. No source-image receipt is inferred or synthesized.
        sourceRequestState = "MATCH";
        sourceReceiptState = "MATCH";
      }
    } catch (error) {
      sourceRequestState = storageFailureState(error);
      sourceReceiptState = sourceRequestState;
    }
  } else {
    try {
      sourceRequest = await sourceStore.readRequest(locator.authority, locator.requestId);
      if (sourceRequest) {
        assertCatalogSourceRequestBinding(request, sourceRequest);
        sourceRequestState = "MATCH";
      }
    } catch (error) {
      sourceRequestState = storageFailureState(error);
    }
    try {
      sourceReceipt = await sourceStore.readReceipt(locator.authority, locator.requestId);
      if (sourceReceipt && sourceRequest) {
        assertCatalogSourceReceiptBinding(request, sourceReceipt);
        sourceStore.assertReceiptMatchesRequest(sourceReceipt, sourceRequest);
        await verifyStoredReceipt(sourceStore, sourceRequest, sourceReceipt, maximumPixels);
        sourceReceiptState = "MATCH";
      } else {
        sourceReceiptState = sourceReceipt ? "CONFLICT" : "ABSENT";
      }
    } catch (error) {
      sourceReceiptState = storageFailureState(error);
    }
  }
  try {
    const retained = await catalogStore.readRequest(request.requestId);
    copyRequestState = retained
      ? canonicalJson(retained) === canonicalJson(request) ? "MATCH" : "CONFLICT"
      : "ABSENT";
  } catch (error) {
    copyRequestState = storageFailureState(error);
  }
  try {
    copyReceipt = await catalogStore.readReceipt(request.requestId);
    if (copyReceipt) {
      catalogStore.assertReceiptMatchesRequest(copyReceipt, request);
      copyReceiptState = "MATCH";
    }
  } catch (error) {
    copyReceiptState = storageFailureState(error);
  }
  try {
    const object = await catalogStore.inspectObject(request.source.sha256);
    if (object.state === "PRESENT") {
      const evidence = await decodeImageEvidence(object.bytes, maximumPixels);
      const matchesRequest =
        object.bytes.length === request.source.byteSize &&
        evidence.mimeType === request.source.mimeType &&
        (request.source.kind !== "ROCKDEV_PHOTO" ||
          (evidence.width === request.source.width &&
            evidence.height === request.source.height &&
            evidence.canonicalPixelSha256 === request.source.canonicalPixelSha256 &&
            evidence.pixelDecoderSha256 === request.source.pixelDecoderSha256));
      const matchesReceipt =
        !copyReceipt ||
        (copyReceipt.width === evidence.width &&
          copyReceipt.height === evidence.height &&
          copyReceipt.canonicalPixelSha256 === evidence.canonicalPixelSha256 &&
          copyReceipt.pixelDecoderSha256 === evidence.pixelDecoderSha256);
      objectState = matchesRequest && matchesReceipt ? "MATCH" : "CONFLICT";
    }
  } catch (error) {
    objectState = storageFailureState(error);
  }

  const databaseMediaAsset = databaseAssetState(check.databaseEvidence, copyReceipt);
  const databaseAssetVerification = databaseVerificationState(
    check.databaseEvidence,
    request,
    copyReceipt,
  );
  const states = [
    sourceRequestState,
    sourceReceiptState,
    copyRequestState,
    copyReceiptState,
    objectState,
  ];
  const databaseStates = [databaseMediaAsset, databaseAssetVerification];
  let classification: z.infer<typeof CatalogMediaInventoryResultSchema>["classification"];
  if (states.some((state) => state === "CONFLICT" || state === "CORRUPT") ||
      databaseStates.includes("CONFLICT")) {
    classification = "CONFLICT";
  } else if (sourceRequestState !== "MATCH" || sourceReceiptState !== "MATCH") {
    classification = "SOURCE_INCOMPLETE";
  } else if (copyRequestState === "ABSENT" && copyReceiptState === "ABSENT" && objectState === "ABSENT") {
    classification = "READY_TO_COPY";
  } else if (copyRequestState !== "MATCH" || copyReceiptState !== "MATCH" || objectState !== "MATCH") {
    classification = "COPY_INCOMPLETE";
  } else if (databaseMediaAsset === "NOT_SUPPLIED") {
    classification = "DATABASE_UNKNOWN";
  } else if (databaseMediaAsset === "ABSENT" && databaseAssetVerification === "ABSENT") {
    classification = "UNREFERENCED_COPY";
  } else if (databaseMediaAsset !== "MATCH" || databaseAssetVerification !== "MATCH") {
    classification = "DATABASE_INCOMPLETE";
  } else {
    classification = "CHECKPOINTED";
  }

  return CatalogMediaInventoryResultSchema.parse({
    requestId: request.requestId,
    sourceAuthority: locator.authority,
    sourceRequestId: locator.requestId,
    sourceRequest: sourceRequestState,
    sourceReceipt: sourceReceiptState,
    copyRequest: copyRequestState,
    copyReceipt: copyReceiptState,
    physicalObject: objectState,
    databaseMediaAsset,
    databaseAssetVerification,
    classification,
  });
}

function databaseAssetState(
  evidence: z.infer<typeof CatalogDatabaseEvidenceSchema> | undefined,
  receipt: z.infer<typeof CatalogMediaCopyReceiptV1Schema> | undefined,
): z.infer<typeof DatabaseStateSchema> {
  if (!evidence) return "NOT_SUPPLIED";
  if (!evidence.mediaAsset) return "ABSENT";
  if (!receipt) return "CONFLICT";
  const asset = evidence.mediaAsset;
  return asset.objectKey === receipt.catalogObjectKey &&
    asset.sha256 === receipt.sha256 &&
    asset.byteSize === receipt.byteSize &&
    asset.mimeType === receipt.mimeType &&
    asset.width === receipt.width &&
    asset.height === receipt.height &&
    asset.canonicalPixelSha256 === receipt.canonicalPixelSha256 &&
    asset.pixelDecoderSha256 === receipt.pixelDecoderSha256
    ? "MATCH"
    : "CONFLICT";
}

function databaseVerificationState(
  evidence: z.infer<typeof CatalogDatabaseEvidenceSchema> | undefined,
  request: CatalogMediaCopyRequestV1,
  receipt: z.infer<typeof CatalogMediaCopyReceiptV1Schema> | undefined,
): z.infer<typeof DatabaseStateSchema> {
  if (!evidence) return "NOT_SUPPLIED";
  const verification = evidence.mediaImportAssetVerification;
  if (!verification) return "ABSENT";
  if (!receipt) return "CONFLICT";
  return verification.copyRequestSha256 === catalogMediaCopyRequestSha256(request) &&
    verification.copyReceiptSha256 === catalogMediaCopyReceiptSha256(receipt) &&
    canonicalJson(verification.copyRequest) === canonicalJson(request) &&
    canonicalJson(verification.copyReceipt) === canonicalJson(receipt)
    ? "MATCH"
    : "CONFLICT";
}

function storageFailureState(error: unknown): "CONFLICT" | "CORRUPT" {
  return error instanceof MediaStoreError && error.code === "corrupt" ? "CORRUPT" : "CONFLICT";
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
