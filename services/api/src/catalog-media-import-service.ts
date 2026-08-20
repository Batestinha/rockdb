import { createHash } from "node:crypto";
import {
  canonicalJson,
  CatalogMediaCopyReceiptV1Schema,
  CatalogMediaCopyRequestV1Schema,
  CatalogProposalEnvelopeV1Schema,
  CatalogRockdevMediaImportRequestV1Schema,
  CatalogRockdevMediaImportResultV1Schema,
  UuidSchema,
  type CatalogMediaCopyReceiptV1,
  type CatalogMediaCopyRequestV1,
  type CatalogRockdevPhotoSourceLocator,
  type CatalogProposalEnvelopeV1,
  type CatalogRockdevMediaImportRequestV1,
  type CatalogRockdevMediaImportResultV1,
} from "@topomare/contracts";
import type { PoolClient } from "pg";
import { z } from "zod";
import { AccessService } from "./access-service.js";
import type { DatabasePool } from "./database.js";

export interface CatalogMediaObjectImporter {
  copy(request: CatalogMediaCopyRequestV1): Promise<CatalogMediaCopyReceiptV1>;
}

export type CatalogMediaImportErrorCode =
  | "permission_denied"
  | "importer_unavailable"
  | "proposal_not_found"
  | "proposal_not_importable"
  | "idempotency_conflict"
  | "source_evidence_invalid"
  | "media_copy_failed"
  | "copy_receipt_invalid"
  | "media_asset_conflict"
  | "media_import_receipt_invalid";

export class CatalogMediaImportError extends Error {
  constructor(
    readonly code: CatalogMediaImportErrorCode,
    message: string,
    readonly accessReason?: string,
  ) {
    super(message);
  }
}

type TopoChange = Extract<
  CatalogProposalEnvelopeV1["changes"][number],
  { entityKind: "TOPO" }
>;

interface ProposalRow {
  id: string;
  source_system: string;
  source_record_id: string;
  source_version: string;
  idempotency_key: string;
  schema_version: number;
  submitted_by: string;
  state: string;
  payload: unknown;
  payload_sha256: string;
}

interface SourceTopoRow {
  snapshot_id: string;
  protected_photo_id: string;
  blob_id: string;
  photo_object_key: string;
  photo_sha256: string;
  photo_byte_size: string;
  photo_mime_type: string;
  photo_width: number;
  photo_height: number;
  background_pixel_sha256: string;
  photo_pixel_decoder_sha256: string;
  photo_source_kind: "DIRECT" | "MERGIN";
  photo_upload_intent_id: string | null;
  photo_upload_intent_state: string | null;
  photo_mergin_import_id: string | null;
  photo_mergin_import_state: string | null;
  drawing_document_id: string;
  drawing_export_bundle_id: string;
  export_bundle_sha256: string;
  export_manifest_sha256: string;
  export_artifact_id: string;
  export_object_key: string;
  export_artifact_sha256: string;
  export_byte_size: string;
  export_mime_type: string;
}

interface SourceLineRow {
  line_id: string;
  semantic_layer_id: string;
  drawpile_layer_id: string;
  label: string;
}

interface LineEvidence {
  rockdevLineId: string;
  semanticLayerId: string;
  drawpileLayerId: number;
  problem:
    | { kind: "SOURCE"; localRef: string }
    | { kind: "CATALOG"; catalogEntityId: string };
  label: string;
  sortOrder: number;
}

interface SourceTopoEvidence {
  change: TopoChange;
  source: SourceTopoRow;
  lines: LineEvidence[];
  lineMappingSha256: string;
  photoRightsStatement: string;
  exportRightsStatement: string;
}

interface CopiedTopoEvidence extends SourceTopoEvidence {
  photoRequest: CatalogMediaCopyRequestV1;
  photoReceipt: CatalogMediaCopyReceiptV1;
  exportRequest: CatalogMediaCopyRequestV1;
  exportReceipt: CatalogMediaCopyReceiptV1;
}

interface StoredImportResult {
  schemaVersion: 1;
  proposalId: string;
  requestSha256: string;
  importedByUserId: string;
  importedAt: string;
  checkpoints: CatalogRockdevMediaImportResultV1["checkpoints"];
}

const StoredImportResultSchema = CatalogRockdevMediaImportResultV1Schema.omit({
  resultSha256: true,
  created: true,
});

const ReceiptRowSchema = z
  .object({
    request_sha256: z.string().regex(/^[a-f0-9]{64}$/u),
    result: z.unknown(),
    result_sha256: z.string().regex(/^[a-f0-9]{64}$/u),
    computed_result_sha256: z.string().regex(/^[a-f0-9]{64}$/u),
  })
  .strict();

function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function deterministicUuid(domain: string, value: string): string {
  const hex = sha256(`${domain}\0${value}`).slice(0, 32).split("");
  hex[12] = "5";
  hex[16] = ((Number.parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  return UuidSchema.parse(
    `${hex.slice(0, 8).join("")}-${hex.slice(8, 12).join("")}-${hex.slice(12, 16).join("")}-${hex.slice(16, 20).join("")}-${hex.slice(20).join("")}`,
  );
}

function safeInteger(value: string, label: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new CatalogMediaImportError(
      "source_evidence_invalid",
      `${label} is outside the supported integer range`,
    );
  }
  return parsed;
}

function stableTextCompare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function lengthPrefixedUtf8(value: string): string {
  return `${Buffer.byteLength(value, "utf8")}:${value}`;
}

function lineMappingDigest(lines: readonly LineEvidence[]): string {
  const rows = [...lines]
    .sort((left, right) => left.sortOrder - right.sortOrder)
    .map((line) => {
      const problemReference =
        line.problem.kind === "SOURCE"
          ? line.problem.localRef
          : line.problem.catalogEntityId.toLowerCase();
      return [
        String(line.sortOrder),
        line.rockdevLineId.toLowerCase(),
        line.semanticLayerId.toLowerCase(),
        String(line.drawpileLayerId),
        line.problem.kind,
        problemReference,
        line.label,
      ]
        .map(lengthPrefixedUtf8)
        .join("|");
    })
    .join("\n");
  return sha256(`TOPOMARE_CATALOG_TOPO_LINE_MAPPING_V1\n${rows}`);
}

export function deriveCatalogRockdevPhotoSourceLocator(input: {
  protectedPhotoId: string;
  sourceKind: string;
  uploadIntentId: string | null;
  uploadIntentState: string | null;
  merginImportId: string | null;
  merginImportState: string | null;
}): CatalogRockdevPhotoSourceLocator {
  if (
    input.sourceKind === "DIRECT" &&
    input.uploadIntentState === "COMPLETED" &&
    input.merginImportId === null &&
    input.merginImportState === null
  ) {
    const uploadId = UuidSchema.safeParse(input.uploadIntentId);
    if (uploadId.success) {
      return { kind: "DIRECT_PROTECTED_UPLOAD", uploadId: uploadId.data };
    }
  }
  if (
    input.sourceKind === "MERGIN" &&
    input.uploadIntentId === null &&
    input.uploadIntentState === null &&
    input.merginImportState === "COMPLETED"
  ) {
    const protectedPhotoId = UuidSchema.safeParse(input.protectedPhotoId);
    const requestId = UuidSchema.safeParse(input.merginImportId);
    if (
      protectedPhotoId.success &&
      requestId.success &&
      requestId.data === protectedPhotoId.data
    ) {
      return { kind: "MERGIN_IMPORT", requestId: requestId.data };
    }
  }
  throw new CatalogMediaImportError(
    "source_evidence_invalid",
    "Rockdev photo does not have one exact completed Catalog source locator",
  );
}

function requestDigest(request: CatalogMediaCopyRequestV1): string {
  return sha256(canonicalJson(request));
}

function receiptDigest(receipt: CatalogMediaCopyReceiptV1): string {
  const { receiptSha256: _receiptSha256, ...body } = receipt;
  return sha256(canonicalJson(body));
}

function iso(value: Date | string): string {
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

export class CatalogMediaImportService {
  readonly #access: AccessService;

  constructor(
    private readonly pool: DatabasePool,
    private readonly importer?: CatalogMediaObjectImporter,
    access?: AccessService,
  ) {
    this.#access = access ?? new AccessService(pool);
  }

  async importRockdevProposal(
    actorUserIdInput: string,
    proposalIdInput: string,
    requestInput: CatalogRockdevMediaImportRequestV1,
  ): Promise<CatalogRockdevMediaImportResultV1> {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const proposalId = UuidSchema.parse(proposalIdInput);
    const request = CatalogRockdevMediaImportRequestV1Schema.parse(requestInput);
    const normalizedRequest: CatalogRockdevMediaImportRequestV1 = {
      ...request,
      topos: [...request.topos].sort((left, right) =>
        stableTextCompare(left.localRef, right.localRef),
      ),
    };
    const requestSha256 = sha256(canonicalJson({ proposalId, ...normalizedRequest }));

    await this.assertPermission(actorUserId, proposalId);
    const replay = await this.loadReplay(this.pool, proposalId, requestSha256);
    if (replay) return replay;
    if (!this.importer) {
      throw new CatalogMediaImportError(
        "importer_unavailable",
        "Catalog media object importer is not configured",
      );
    }

    const initial = await this.loadSourceEvidence(
      this.pool,
      proposalId,
      normalizedRequest,
    );
    const copied: CopiedTopoEvidence[] = [];
    for (const evidence of initial.evidence) {
      const requestIdentity = `${proposalId}:${requestSha256}:${evidence.change.localRef}`;
      const photoRequest = CatalogMediaCopyRequestV1Schema.parse({
        schemaVersion: 1,
        requestId: deterministicUuid("catalog-media-photo-copy-v1", requestIdentity),
        proposalId,
        topoLocalRef: evidence.change.localRef,
        source: {
          kind: "ROCKDEV_PHOTO",
          protectedPhotoId: evidence.source.protected_photo_id,
          blobId: evidence.source.blob_id,
          sourceLocator: deriveCatalogRockdevPhotoSourceLocator({
            protectedPhotoId: evidence.source.protected_photo_id,
            sourceKind: evidence.source.photo_source_kind,
            uploadIntentId: evidence.source.photo_upload_intent_id,
            uploadIntentState: evidence.source.photo_upload_intent_state,
            merginImportId: evidence.source.photo_mergin_import_id,
            merginImportState: evidence.source.photo_mergin_import_state,
          }),
          objectKey: evidence.source.photo_object_key,
          sha256: evidence.source.photo_sha256,
          byteSize: safeInteger(evidence.source.photo_byte_size, "photo byte size"),
          mimeType: evidence.source.photo_mime_type,
          width: evidence.source.photo_width,
          height: evidence.source.photo_height,
          canonicalPixelSha256: evidence.source.background_pixel_sha256,
          pixelDecoderSha256: evidence.source.photo_pixel_decoder_sha256,
        },
      });
      const exportRequest = CatalogMediaCopyRequestV1Schema.parse({
        schemaVersion: 1,
        requestId: deterministicUuid("catalog-media-export-copy-v1", requestIdentity),
        proposalId,
        topoLocalRef: evidence.change.localRef,
        source: {
          kind: "DRAWPILE_TOPO_PNG",
          drawingDocumentId: evidence.source.drawing_document_id,
          drawingExportBundleId: evidence.source.drawing_export_bundle_id,
          exportArtifactId: evidence.source.export_artifact_id,
          objectKey: evidence.source.export_object_key,
          sha256: evidence.source.export_artifact_sha256,
          byteSize: safeInteger(evidence.source.export_byte_size, "export byte size"),
          mimeType: evidence.source.export_mime_type,
          exportBundleSha256: evidence.source.export_bundle_sha256,
          exportManifestSha256: evidence.source.export_manifest_sha256,
          lineMappingSha256: evidence.lineMappingSha256,
        },
      });
      let photoReceipt: CatalogMediaCopyReceiptV1;
      let exportReceipt: CatalogMediaCopyReceiptV1;
      try {
        [photoReceipt, exportReceipt] = await Promise.all([
          this.importer.copy(photoRequest),
          this.importer.copy(exportRequest),
        ]);
      } catch {
        throw new CatalogMediaImportError(
          "media_copy_failed",
          "Catalog media importer could not copy and verify the source objects",
        );
      }
      this.assertCopyReceipt(photoRequest, photoReceipt);
      this.assertCopyReceipt(exportRequest, exportReceipt);
      copied.push({ ...evidence, photoRequest, photoReceipt, exportRequest, exportReceipt });
    }

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      await this.assertPermissionInTransaction(client, actorUserId, proposalId);
      const concurrentReplay = await this.loadReplay(client, proposalId, requestSha256);
      if (concurrentReplay) {
        await client.query("COMMIT");
        return concurrentReplay;
      }
      await client.query(
        "SELECT catalog.lock_rockdev_media_import_source($1::uuid)",
        [proposalId],
      );
      const reloaded = await this.loadSourceEvidence(
        client,
        proposalId,
        normalizedRequest,
        true,
      );
      if (reloaded.fingerprint !== initial.fingerprint) {
        throw new CatalogMediaImportError(
          "source_evidence_invalid",
          "Rockdev source evidence changed before the Catalog checkpoint could be recorded",
        );
      }

      const importedAt = new Date(
        Math.max(
          Date.now(),
          ...copied.flatMap((evidence) => [
            Date.parse(evidence.photoReceipt.verifiedAt),
            Date.parse(evidence.exportReceipt.verifiedAt),
          ]),
        ),
      ).toISOString();
      const importReceiptId = deterministicUuid("catalog-media-import-receipt-v1", proposalId);
      const checkpoints: StoredImportResult["checkpoints"] = [];
      const checkpointRows: Array<{
        checkpointId: string;
        photoAssetId: string;
        exportAssetId: string;
        evidence: CopiedTopoEvidence;
      }> = [];

      for (const evidence of copied) {
        const photoAssetId = await this.recordAsset(client, {
          actorUserId,
          recordedAt: importedAt,
          receipt: evidence.photoReceipt,
        });
        const exportAssetId = await this.recordAsset(client, {
          actorUserId,
          recordedAt: importedAt,
          receipt: evidence.exportReceipt,
        });
        const checkpointId = deterministicUuid(
          "catalog-rockdev-topo-media-checkpoint-v1",
          `${proposalId}:${evidence.change.localRef}`,
        );
        checkpoints.push({
          checkpointId,
          localRef: evidence.change.localRef,
          photoAssetId,
          exportAssetId,
          protectedPhotoId: evidence.source.protected_photo_id,
          photoBlobSha256: evidence.source.photo_sha256,
          backgroundPixelSha256: evidence.source.background_pixel_sha256,
          drawingDocumentId: evidence.source.drawing_document_id,
          drawingExportBundleId: evidence.source.drawing_export_bundle_id,
          exportBundleSha256: evidence.source.export_bundle_sha256,
          exportManifestSha256: evidence.source.export_manifest_sha256,
          exportArtifactSha256: evidence.source.export_artifact_sha256,
          lineMappingSha256: evidence.lineMappingSha256,
          photoRightsStatement: evidence.photoRightsStatement,
          exportRightsStatement: evidence.exportRightsStatement,
        });
        checkpointRows.push({ checkpointId, photoAssetId, exportAssetId, evidence });
      }
      checkpoints.sort((left, right) => stableTextCompare(left.localRef, right.localRef));
      const storedResult: StoredImportResult = {
        schemaVersion: 1,
        proposalId,
        requestSha256,
        importedByUserId: actorUserId,
        importedAt,
        checkpoints,
      };
      const resultJson = canonicalJson(storedResult);
      const resultSha256 = sha256(resultJson);
      await client.query(
        `
          INSERT INTO catalog.media_import_receipts (
            id, proposal_id, schema_version, idempotency_key,
            request_sha256, result, result_sha256, imported_by, imported_at
          ) VALUES ($1, $2, 1, $3, $4, $5::jsonb, $6, $7, $8)
        `,
        [
          importReceiptId,
          proposalId,
          normalizedRequest.idempotencyKey,
          requestSha256,
          resultJson,
          resultSha256,
          actorUserId,
          importedAt,
        ],
      );
      for (const row of checkpointRows) {
        const { evidence } = row;
        await client.query(
          `
            INSERT INTO catalog.rockdev_topo_media_checkpoints (
              id, import_receipt_id, proposal_id, topo_local_ref,
              source_snapshot_id, protected_photo_id, photo_source_blob_id,
              drawing_document_id, drawing_export_bundle_id,
              drawing_export_artifact_id, photo_asset_id, export_asset_id,
              photo_blob_sha256, background_pixel_sha256,
              export_bundle_sha256, export_manifest_sha256,
              export_artifact_sha256, line_mapping_sha256
            ) VALUES (
              $1, $2, $3, $4, $5, $6, $7, $8, $9,
              $10, $11, $12, $13, $14, $15, $16, $17, $18
            )
          `,
          [
            row.checkpointId,
            importReceiptId,
            proposalId,
            evidence.change.localRef,
            evidence.source.snapshot_id,
            evidence.source.protected_photo_id,
            evidence.source.blob_id,
            evidence.source.drawing_document_id,
            evidence.source.drawing_export_bundle_id,
            evidence.source.export_artifact_id,
            row.photoAssetId,
            row.exportAssetId,
            evidence.source.photo_sha256,
            evidence.source.background_pixel_sha256,
            evidence.source.export_bundle_sha256,
            evidence.source.export_manifest_sha256,
            evidence.source.export_artifact_sha256,
            evidence.lineMappingSha256,
          ],
        );
        for (const line of evidence.lines) {
          await client.query(
            `
              INSERT INTO catalog.rockdev_topo_line_evidence (
                checkpoint_id, rockdev_line_id, semantic_layer_id,
                drawpile_layer_id, problem_reference_kind,
                problem_source_local_ref, problem_catalog_entity_id,
                label, sort_order
              ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
            `,
            [
              row.checkpointId,
              line.rockdevLineId,
              line.semanticLayerId,
              line.drawpileLayerId,
              line.problem.kind,
              line.problem.kind === "SOURCE" ? line.problem.localRef : null,
              line.problem.kind === "CATALOG" ? line.problem.catalogEntityId : null,
              line.label,
              line.sortOrder,
            ],
          );
        }
        for (const verification of [
          {
            kind: "ROCKDEV_PHOTO" as const,
            assetId: row.photoAssetId,
            rightsStatement: evidence.photoRightsStatement,
            request: evidence.photoRequest,
            receipt: evidence.photoReceipt,
          },
          {
            kind: "DRAWPILE_TOPO_PNG" as const,
            assetId: row.exportAssetId,
            rightsStatement: evidence.exportRightsStatement,
            request: evidence.exportRequest,
            receipt: evidence.exportReceipt,
          },
        ]) {
          await client.query(
            `
              INSERT INTO catalog.media_import_asset_verifications (
                checkpoint_id, import_receipt_id, media_role, asset_id,
                schema_version, rights_statement,
                copy_request, copy_request_sha256,
                copy_receipt, copy_receipt_sha256,
                copy_verifier_id, verified_at, recorded_at
              ) VALUES (
                $1, $2, $3, $4, 1, $5,
                $6::jsonb, $7, $8::jsonb, $9, $10, $11, $12
              )
            `,
            [
              row.checkpointId,
              importReceiptId,
              verification.kind,
              verification.assetId,
              verification.rightsStatement,
              canonicalJson(verification.request),
              requestDigest(verification.request),
              canonicalJson(verification.receipt),
              verification.receipt.receiptSha256,
              verification.receipt.verifierId,
              iso(verification.receipt.verifiedAt),
              importedAt,
            ],
          );
        }
      }
      await client.query(
        `
          INSERT INTO catalog.outbox (topic, aggregate_id, payload)
          VALUES ('catalog.media.imported', $1, $2::jsonb)
        `,
        [
          proposalId,
          JSON.stringify({
            schemaVersion: 1,
            proposalId,
            importReceiptId,
            requestSha256,
            resultSha256,
            checkpoints,
          }),
        ],
      );
      await client.query(
        `
          INSERT INTO audit.events (
            actor_user_id, action, target_type, target_id, detail
          ) VALUES ($1, 'catalog.media.imported', 'catalog.proposal', $2, $3::jsonb)
        `,
        [
          actorUserId,
          proposalId,
          JSON.stringify({
            schemaVersion: 1,
            importReceiptId,
            requestSha256,
            resultSha256,
            checkpointIds: checkpoints.map((checkpoint) => checkpoint.checkpointId),
          }),
        ],
      );
      await client.query("COMMIT");
      return CatalogRockdevMediaImportResultV1Schema.parse({
        ...storedResult,
        resultSha256,
        created: true,
      });
    } catch (error) {
      await client.query("ROLLBACK");
      if (
        typeof error === "object" &&
        error !== null &&
        (error as { code?: unknown }).code === "23505"
      ) {
        const raced = await this.loadReplay(this.pool, proposalId, requestSha256);
        if (raced) return raced;
        throw new CatalogMediaImportError(
          "idempotency_conflict",
          "Catalog media import conflicts with an existing checkpoint",
        );
      }
      throw error;
    } finally {
      client.release();
    }
  }

  private async assertPermission(userId: string, proposalId: string): Promise<void> {
    const access = await this.#access.check({
      userId,
      applicationKey: "catalog",
      permissionKey: "catalog.media_import",
      resourceType: "catalog.proposal",
      resourceId: proposalId,
    });
    if (!access.allowed) {
      throw new CatalogMediaImportError(
        "permission_denied",
        "catalog.media_import permission is required for this proposal",
        access.reason,
      );
    }
  }

  private async assertPermissionInTransaction(
    client: PoolClient,
    userId: string,
    proposalId: string,
  ): Promise<void> {
    const result = await client.query<{ effect: "ALLOW" | "DENY" }>(
      `
        WITH effective_principals(id) AS (
          SELECT users.id
          FROM iam.users AS users
          JOIN iam.applications AS applications ON applications.key = 'catalog'
          WHERE users.id = $1
            AND users.status = 'ACTIVE'
            AND applications.enabled = true
          UNION
          SELECT memberships.group_id
          FROM iam.group_memberships AS memberships
          JOIN iam.users AS users ON users.id = memberships.user_id
          JOIN iam.applications AS applications ON applications.key = 'catalog'
          WHERE memberships.user_id = $1
            AND users.status = 'ACTIVE'
            AND applications.enabled = true
        ), effects AS (
          SELECT grants.effect
          FROM iam.role_grants AS grants
          JOIN effective_principals AS principals ON principals.id = grants.principal_id
          JOIN iam.roles AS roles ON roles.id = grants.role_id
          JOIN iam.role_permissions AS permissions ON permissions.role_id = roles.id
          WHERE roles.application_key = 'catalog'
            AND permissions.permission_key = 'catalog.media_import'
            AND (grants.expires_at IS NULL OR grants.expires_at > clock_timestamp())
            AND (
              grants.resource_type IS NULL
              OR (grants.resource_type = 'catalog.proposal' AND grants.resource_id = $2)
            )
          UNION ALL
          SELECT overrides.effect
          FROM iam.permission_overrides AS overrides
          JOIN effective_principals AS principals ON principals.id = overrides.principal_id
          WHERE overrides.application_key = 'catalog'
            AND overrides.permission_key = 'catalog.media_import'
            AND (overrides.expires_at IS NULL OR overrides.expires_at > clock_timestamp())
            AND (
              overrides.resource_type IS NULL
              OR (overrides.resource_type = 'catalog.proposal' AND overrides.resource_id = $2)
            )
        )
        SELECT effect FROM effects
      `,
      [userId, proposalId],
    );
    if (
      result.rows.some((row) => row.effect === "DENY") ||
      !result.rows.some((row) => row.effect === "ALLOW")
    ) {
      throw new CatalogMediaImportError(
        "permission_denied",
        "catalog.media_import permission is required for this proposal",
      );
    }
  }

  private async loadSourceEvidence(
    database: Pick<DatabasePool, "query"> | Pick<PoolClient, "query">,
    proposalId: string,
    request: CatalogRockdevMediaImportRequestV1,
    forUpdate = false,
  ): Promise<{ evidence: SourceTopoEvidence[]; fingerprint: string }> {
    const proposalResult = await database.query<ProposalRow>(
      `
        SELECT id, source_system::text AS source_system, source_record_id,
               source_version, idempotency_key, schema_version, submitted_by,
               state::text AS state, payload, payload_sha256
        FROM catalog.publication_proposals
        WHERE id = $1
        ${forUpdate ? "FOR UPDATE" : ""}
      `,
      [proposalId],
    );
    const proposal = proposalResult.rows[0];
    if (!proposal) {
      throw new CatalogMediaImportError("proposal_not_found", "catalog proposal was not found");
    }
    const parsedEnvelope = CatalogProposalEnvelopeV1Schema.safeParse(proposal.payload);
    if (!parsedEnvelope.success || sha256(canonicalJson(parsedEnvelope.data)) !== proposal.payload_sha256) {
      throw new CatalogMediaImportError(
        "source_evidence_invalid",
        "catalog proposal payload failed immutable integrity validation",
      );
    }
    const envelope = parsedEnvelope.data;
    if (
      proposal.source_system !== envelope.sourceSystem ||
      proposal.source_record_id !== envelope.sourceRecordId ||
      proposal.source_version !== envelope.sourceVersion ||
      proposal.idempotency_key !== envelope.idempotencyKey ||
      proposal.schema_version !== envelope.schemaVersion ||
      proposal.submitted_by !== envelope.submittedByUserId
    ) {
      throw new CatalogMediaImportError(
        "source_evidence_invalid",
        "catalog proposal metadata does not match its immutable envelope",
      );
    }
    if (
      envelope.sourceSystem !== "ROCKDEV" ||
      !(proposal.state === "SUBMITTED" || proposal.state === "IN_REVIEW")
    ) {
      throw new CatalogMediaImportError(
        "proposal_not_importable",
        "only reviewable Rockdev proposals can import Catalog media",
      );
    }
    const topoChanges = envelope.changes.filter(
      (change): change is TopoChange => change.entityKind === "TOPO",
    );
    const rightsByRef = new Map(request.topos.map((topo) => [topo.localRef, topo]));
    if (
      topoChanges.length === 0 ||
      rightsByRef.size !== topoChanges.length ||
      topoChanges.some((change) => !rightsByRef.has(change.localRef))
    ) {
      throw new CatalogMediaImportError(
        "proposal_not_importable",
        "rights declarations must cover every proposed topo exactly once",
      );
    }

    const evidence: SourceTopoEvidence[] = [];
    for (const change of topoChanges.sort((left, right) =>
      stableTextCompare(left.localRef, right.localRef),
    )) {
      const sourceResult = await database.query<SourceTopoRow>(
        `
          SELECT snapshot.id AS snapshot_id,
                 photo.id AS protected_photo_id,
                 blob.id AS blob_id,
                 blob.object_key AS photo_object_key,
                 blob.sha256 AS photo_sha256,
                 blob.byte_size::text AS photo_byte_size,
                 blob.mime_type AS photo_mime_type,
                 blob.width AS photo_width,
                 blob.height AS photo_height,
                 photo.canonical_pixel_sha256 AS background_pixel_sha256,
                 photo.pixel_decoder_sha256 AS photo_pixel_decoder_sha256,
                 photo_submission.source_kind::text AS photo_source_kind,
                 photo_submission.upload_intent_id::text AS photo_upload_intent_id,
                 upload_intent.state::text AS photo_upload_intent_state,
                 attachment_import.id::text AS photo_mergin_import_id,
                 attachment_import.state::text AS photo_mergin_import_state,
                 document.id AS drawing_document_id,
                 bundle.id AS drawing_export_bundle_id,
                 bundle.bundle_sha256 AS export_bundle_sha256,
                 bundle.manifest_sha256 AS export_manifest_sha256,
                 artifact.id AS export_artifact_id,
                 artifact.object_key AS export_object_key,
                 artifact.sha256 AS export_artifact_sha256,
                 artifact.byte_size::text AS export_byte_size,
                 artifact.mime_type AS export_mime_type
          FROM rockdev.catalog_submissions AS catalog_submission
          JOIN rockdev.promotion_snapshots AS snapshot
            ON snapshot.id = catalog_submission.snapshot_id
          JOIN rockdev.promotion_snapshot_exports AS snapshot_export
            ON snapshot_export.snapshot_id = snapshot.id
          JOIN rockdev.drawing_export_bundles AS bundle
            ON bundle.id = snapshot_export.drawing_export_bundle_id
          JOIN rockdev.drawing_documents AS document
            ON document.id = bundle.drawing_document_id
          JOIN rockdev.protected_photos AS photo ON photo.id = document.photo_id
          JOIN rockdev.photo_submissions AS photo_submission
            ON photo_submission.id = photo.submission_id
          JOIN rockdev.media_blobs AS blob ON blob.id = photo.blob_id
          LEFT JOIN rockdev.photo_upload_intents AS upload_intent
            ON upload_intent.id = photo_submission.upload_intent_id
          LEFT JOIN rockdev.mergin_attachment_imports AS attachment_import
            ON attachment_import.id = photo.id
           AND attachment_import.photo_submission_id = photo_submission.id
          JOIN rockdev.promotion_snapshot_blobs AS snapshot_blob
            ON snapshot_blob.snapshot_id = snapshot.id
           AND snapshot_blob.blob_id = blob.id
          JOIN rockdev.drawing_export_artifacts AS artifact
            ON artifact.bundle_id = bundle.id
           AND artifact.kind = 'PNG'
          WHERE catalog_submission.proposal_id = $1
            AND document.id = $2
            AND bundle.id = $3
            AND blob.sha256 = $4
            AND photo.canonical_pixel_sha256 = $5
            AND bundle.bundle_sha256 = $6
            AND snapshot.canonical_payload->'envelope' = $7::jsonb
            AND snapshot.canonical_payload->>'snapshotId' = snapshot.id::text
            AND photo.deleted_at IS NULL
            AND blob.purged_at IS NULL
            AND photo.freeze_state = 'FROZEN'
            AND bundle.background_blob_sha256 = blob.sha256
            AND bundle.background_pixel_sha256 = photo.canonical_pixel_sha256
            AND rockdev.export_bundle_is_promotion_usable(bundle.id)
            AND (
              (
                photo_submission.source_kind = 'DIRECT'
                AND upload_intent.state = 'COMPLETED'
                AND upload_intent.completed_at IS NOT NULL
                AND upload_intent.expected_sha256 = blob.sha256
                AND upload_intent.expected_byte_size = blob.byte_size
                AND upload_intent.expected_mime_type = blob.mime_type
                AND upload_intent.expected_width = blob.width
                AND upload_intent.expected_height = blob.height
                AND attachment_import.id IS NULL
              )
              OR
              (
                photo_submission.source_kind = 'MERGIN'
                AND upload_intent.id IS NULL
                AND attachment_import.state = 'COMPLETED'
                AND attachment_import.completed_at IS NOT NULL
                AND attachment_import.id = photo.id
                AND attachment_import.derived_sha256 = blob.sha256
                AND attachment_import.derived_byte_size = blob.byte_size
                AND attachment_import.derived_mime_type = blob.mime_type
                AND attachment_import.derived_width = blob.width
                AND attachment_import.derived_height = blob.height
                AND attachment_import.canonical_pixel_sha256 = photo.canonical_pixel_sha256
                AND attachment_import.pixel_decoder_sha256 = photo.pixel_decoder_sha256
                AND attachment_import.source_gateway_receipt #>> '{requestId}' =
                    attachment_import.id::text
                AND attachment_import.source_gateway_receipt #>> '{object,objectKey}' =
                    blob.object_key
                AND attachment_import.source_gateway_receipt #>> '{object,sha256}' =
                    blob.sha256
              )
            )
        `,
        [
          proposalId,
          change.drawingDocumentId,
          change.drawingExportBundleId,
          change.photoBlobSha256,
          change.backgroundPixelSha256,
          change.exportBundleSha256,
          canonicalJson(envelope),
        ],
      );
      if (sourceResult.rows.length !== 1) {
        throw new CatalogMediaImportError(
          "source_evidence_invalid",
          `topo ${change.localRef} does not resolve to one sealed usable photo and PNG export`,
        );
      }
      const source = sourceResult.rows[0]!;
      if (source.export_mime_type !== "image/png") {
        throw new CatalogMediaImportError(
          "source_evidence_invalid",
          `topo ${change.localRef} export artifact is not an exact PNG`,
        );
      }
      const expectedExportObjectKey =
        `sha256/${source.export_artifact_sha256.slice(0, 2)}/${source.export_artifact_sha256}`;
      if (source.export_object_key !== expectedExportObjectKey) {
        throw new CatalogMediaImportError(
          "source_evidence_invalid",
          `topo ${change.localRef} export artifact is not in the canonical source CAS`,
        );
      }
      const lineResult = await database.query<SourceLineRow>(
        `
          SELECT line.id AS line_id,
                 line.semantic_layer_id::text AS semantic_layer_id,
                 mapping.drawpile_layer_id::text AS drawpile_layer_id,
                 line.label
          FROM rockdev.drawing_export_line_mappings AS mapping
          JOIN rockdev.topo_lines AS line ON line.id = mapping.line_id
          WHERE mapping.bundle_id = $1
            AND line.drawing_document_id = $2
            AND line.state = 'ACTIVE'
            AND line.semantic_layer_id = mapping.semantic_layer_id
            AND line.drawpile_layer_id = mapping.drawpile_layer_id
          ORDER BY line.semantic_layer_id
        `,
        [source.drawing_export_bundle_id, source.drawing_document_id],
      );
      if (lineResult.rows.length !== change.lines.length) {
        throw new CatalogMediaImportError(
          "source_evidence_invalid",
          `topo ${change.localRef} line count does not match its verified export`,
        );
      }
      const sourceLines = new Map(lineResult.rows.map((line) => [line.semantic_layer_id, line]));
      const lines: LineEvidence[] = change.lines.map((proposed, sortOrder) => {
        const line = sourceLines.get(proposed.layerId);
        const drawpileLayerId = line ? safeInteger(line.drawpile_layer_id, "Drawpile layer ID") : 0;
        if (!line || line.label !== proposed.label) {
          throw new CatalogMediaImportError(
            "source_evidence_invalid",
            `topo ${change.localRef} line ${proposed.layerId} is not the sealed source mapping`,
          );
        }
        return {
          rockdevLineId: line.line_id,
          semanticLayerId: line.semantic_layer_id,
          drawpileLayerId,
          problem: proposed.problem,
          label: line.label,
          sortOrder,
        };
      });
      const lineMappingSha256 = lineMappingDigest(lines);
      const rights = rightsByRef.get(change.localRef)!;
      evidence.push({
        change,
        source,
        lines,
        lineMappingSha256,
        photoRightsStatement: rights.photoRightsStatement,
        exportRightsStatement: rights.exportRightsStatement,
      });
    }
    return {
      evidence,
      fingerprint: sha256(canonicalJson({ proposalId, envelope, evidence })),
    };
  }

  private assertCopyReceipt(
    request: CatalogMediaCopyRequestV1,
    receiptInput: CatalogMediaCopyReceiptV1,
  ): void {
    const parsed = CatalogMediaCopyReceiptV1Schema.safeParse(receiptInput);
    if (!parsed.success) {
      throw new CatalogMediaImportError(
        "copy_receipt_invalid",
        "Catalog media importer returned an invalid copy receipt",
      );
    }
    const receipt = parsed.data;
    const source = request.source;
    const verifiedAt = Date.parse(receipt.verifiedAt);
    if (
      !Number.isFinite(verifiedAt) ||
      receipt.verifiedAt !== new Date(verifiedAt).toISOString() ||
      verifiedAt > Date.now() + 60_000 ||
      receipt.requestId !== request.requestId ||
      receipt.requestSha256 !== requestDigest(request) ||
      receipt.receiptSha256 !== receiptDigest(receipt) ||
      receipt.sha256 !== source.sha256 ||
      receipt.byteSize !== source.byteSize ||
      receipt.mimeType !== source.mimeType ||
      (source.kind === "ROCKDEV_PHOTO" &&
        (receipt.width !== source.width ||
          receipt.height !== source.height ||
          receipt.canonicalPixelSha256 !== source.canonicalPixelSha256 ||
          receipt.pixelDecoderSha256 !== source.pixelDecoderSha256))
    ) {
      throw new CatalogMediaImportError(
        "copy_receipt_invalid",
        "Catalog media copy receipt does not match its exact source request",
      );
    }
  }

  private async recordAsset(
    client: PoolClient,
    input: {
      actorUserId: string;
      recordedAt: string;
      receipt: CatalogMediaCopyReceiptV1;
    },
  ): Promise<string> {
    type AssetRow = {
      id: string;
      object_key: string;
      sha256: string;
      mime_type: string;
      byte_size: string;
      width: number;
      height: number;
      canonical_pixel_sha256: string;
      pixel_decoder_sha256: string;
    };
    const loadExisting = async () => client.query<AssetRow>(
      `
        SELECT id, object_key, sha256,
               mime_type, byte_size::text, width, height,
               canonical_pixel_sha256, pixel_decoder_sha256
        FROM catalog.media_assets
        WHERE sha256 = $1
      `,
      [input.receipt.sha256],
    );
    const validateExisting = (rows: AssetRow[]): string => {
      const row = rows[0];
      if (
        !row ||
        rows.length !== 1 ||
        row.object_key !== input.receipt.catalogObjectKey ||
        row.mime_type !== input.receipt.mimeType ||
        safeInteger(row.byte_size, "Catalog asset byte size") !== input.receipt.byteSize ||
        row.width !== input.receipt.width ||
        row.height !== input.receipt.height ||
        row.canonical_pixel_sha256 !== input.receipt.canonicalPixelSha256 ||
        row.pixel_decoder_sha256 !== input.receipt.pixelDecoderSha256
      ) {
        throw new CatalogMediaImportError(
          "media_asset_conflict",
          "content digest already has different Catalog media evidence",
        );
      }
      return row.id;
    };

    const existing = await loadExisting();
    const row = existing.rows[0];
    if (row) {
      return validateExisting(existing.rows);
    }

    const assetId = deterministicUuid("catalog-media-asset-v1", input.receipt.sha256);
    const inserted = await client.query<{ id: string }>(
      `
        INSERT INTO catalog.media_assets (
          id, object_key, sha256, mime_type, byte_size, width, height,
          created_by, created_at,
          canonical_pixel_sha256, pixel_decoder_sha256
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7,
          $8, $9, $10, $11
        )
        ON CONFLICT DO NOTHING
        RETURNING id
      `,
      [
        assetId,
        input.receipt.catalogObjectKey,
        input.receipt.sha256,
        input.receipt.mimeType,
        input.receipt.byteSize,
        input.receipt.width,
        input.receipt.height,
        input.actorUserId,
        input.recordedAt,
        input.receipt.canonicalPixelSha256,
        input.receipt.pixelDecoderSha256,
      ],
    );
    if (inserted.rows[0]) return inserted.rows[0].id;
    return validateExisting((await loadExisting()).rows);
  }

  private async loadReplay(
    database: Pick<DatabasePool, "query"> | Pick<PoolClient, "query">,
    proposalId: string,
    requestSha256: string,
  ): Promise<CatalogRockdevMediaImportResultV1 | undefined> {
    const result = await database.query(
      `
        SELECT request_sha256, result, result_sha256,
               catalog.canonical_json_sha256(result) AS computed_result_sha256
        FROM catalog.media_import_receipts
        WHERE proposal_id = $1
      `,
      [proposalId],
    );
    const raw = result.rows[0];
    if (!raw) return undefined;
    const row = ReceiptRowSchema.parse(raw);
    if (row.request_sha256 !== requestSha256) {
      throw new CatalogMediaImportError(
        "idempotency_conflict",
        "proposal already has a different Catalog media import checkpoint",
      );
    }
    const stored = StoredImportResultSchema.safeParse(row.result);
    if (
      !stored.success ||
      stored.data.proposalId !== proposalId ||
      stored.data.requestSha256 !== requestSha256 ||
      row.computed_result_sha256 !== row.result_sha256
    ) {
      throw new CatalogMediaImportError(
        "media_import_receipt_invalid",
        "Catalog media import receipt failed integrity validation",
      );
    }
    return CatalogRockdevMediaImportResultV1Schema.parse({
      ...stored.data,
      resultSha256: row.result_sha256,
      created: false,
    });
  }
}
