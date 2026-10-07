import { createHash } from "node:crypto";
import {
  canonicalJson,
  catalogMediaReferenceIdentity,
  CatalogMediaCopyReceiptV1Schema,
  CatalogMediaCopyRequestV1Schema,
  CatalogProposalEnvelopeV2Schema,
  CatalogProposalEnvelopeV3Schema,
  CatalogProposalEnvelopeV4Schema,
  CatalogProposalEnvelopeV5Schema,
  CatalogProposalEnvelopeV6Schema,
  CatalogRockdevMediaImportRequestV1Schema,
  CatalogRockdevMediaImportResultV1Schema,
  RockdevCatalogEvidenceResponseV1Schema,
  UuidSchema,
  type CatalogMediaCopyReceiptV1,
  type CatalogMediaCopyRequestV1,
  type CatalogProposalEnvelopeV2,
  type CatalogProposalEnvelopeV3,
  type CatalogProposalEnvelopeV4,
  type CatalogProposalEnvelopeV5,
  type CatalogProposalEnvelopeV6,
  type CatalogRockdevMediaImportRequestV1,
  type CatalogRockdevMediaImportResultV1,
  type RockdevCatalogEvidenceResponseV1,
  type RockdevCatalogTopoEvidenceV1,
} from "@topomare/rockdb-contracts";
import type { PoolClient } from "pg";
import type { DatabasePool } from "./database.js";
import {
  RockdevEvidenceProviderError,
  type RockdevEvidenceProvider,
} from "./rockdev-evidence-provider.js";

export interface CatalogMediaObjectImporter {
  copy(request: CatalogMediaCopyRequestV1): Promise<CatalogMediaCopyReceiptV1>;
}

export type CatalogMediaImportErrorCode =
  | "archived_proposal"
  | "importer_unavailable"
  | "evidence_provider_unavailable"
  | "proposal_not_found"
  | "proposal_not_importable"
  | "idempotency_conflict"
  | "source_evidence_invalid"
  | "media_copy_failed"
  | "copy_receipt_invalid"
  | "media_asset_conflict"
  | "media_import_receipt_invalid";

export class CatalogMediaImportError extends Error {
  constructor(readonly code: CatalogMediaImportErrorCode, message: string) {
    super(message);
  }
}

type RockdevProposalEnvelope = CatalogProposalEnvelopeV2 | CatalogProposalEnvelopeV3 | CatalogProposalEnvelopeV4 | CatalogProposalEnvelopeV5 | CatalogProposalEnvelopeV6;
type TopoChange = Extract<
  RockdevProposalEnvelope["changes"][number],
  { entityKind: "TOPO"; origin: "ROCKDEV_DRAWPILE" }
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

const ACQUIRE_MEDIA_RECONCILIATION_LOCK_SQL =
  "SELECT pg_advisory_lock_shared(hashtextextended('catalog.media-assets-reconciliation.v1', 0))";
const RELEASE_MEDIA_RECONCILIATION_LOCK_SQL =
  "SELECT pg_advisory_unlock_shared(hashtextextended('catalog.media-assets-reconciliation.v1', 0)) AS unlocked";

function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function deterministicUuid(domain: string, value: string): string {
  const bytes = createHash("sha256").update(`${domain}\n${value}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function lengthPrefixed(value: string): string {
  return `${Buffer.byteLength(value, "utf8")}:${value}`;
}

function lineMappingDigest(lines: RockdevCatalogTopoEvidenceV1["lines"]): string {
  const serialized = [...lines]
    .sort((left, right) => left.sortOrder - right.sortOrder)
    .map((line) => [
      line.sortOrder.toString(),
      line.rockdevLineId,
      line.semanticLayerId,
      line.drawpileLayerId.toString(),
      line.problem.kind,
      line.problem.kind === "SOURCE" ? line.problem.localRef : line.problem.catalogEntityId,
      line.label,
    ].map(lengthPrefixed).join("|"))
    .join("\n");
  return sha256(`TOPOMARE_CATALOG_TOPO_LINE_MAPPING_V1\n${serialized}`);
}

function requestDigest(request: CatalogMediaCopyRequestV1): string {
  return sha256(canonicalJson(CatalogMediaCopyRequestV1Schema.parse(request)));
}

function receiptDigest(receipt: CatalogMediaCopyReceiptV1): string {
  const parsed = CatalogMediaCopyReceiptV1Schema.parse(receipt);
  const { receiptSha256: _receiptSha256, ...body } = parsed;
  return sha256(canonicalJson(body));
}

function evidenceDigest(evidence: RockdevCatalogEvidenceResponseV1): string {
  const parsed = RockdevCatalogEvidenceResponseV1Schema.parse(evidence);
  const { evidenceSha256: _evidenceSha256, ...body } = parsed;
  return sha256(canonicalJson(body));
}

function stableTextCompare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export class CatalogMediaImportService {
  constructor(
    private readonly pool: DatabasePool,
    private readonly importer: CatalogMediaObjectImporter,
    private readonly evidenceProvider: RockdevEvidenceProvider,
  ) {}

  async importRockdevProposal(
    actorUserIdInput: string,
    authorizationDecisionIdInput: string,
    proposalIdInput: string,
    requestInput: CatalogRockdevMediaImportRequestV1,
  ): Promise<CatalogRockdevMediaImportResultV1> {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const authorizationDecisionId = UuidSchema.parse(authorizationDecisionIdInput);
    const proposalId = UuidSchema.parse(proposalIdInput);
    const request = CatalogRockdevMediaImportRequestV1Schema.parse(requestInput);
    const normalizedRequest = {
      ...request,
      topos: [...request.topos].sort((left, right) => stableTextCompare(left.localRef, right.localRef)),
    };
    const requestSha256 = sha256(canonicalJson({ proposalId, ...normalizedRequest }));
    const replay = await this.loadReplay(this.pool, proposalId, requestSha256);
    if (replay) return replay;

    const proposal = await this.loadProposal(this.pool, proposalId);
    const envelope = this.validateProposal(proposal);
    const topology = this.validateRequestedTopos(envelope, normalizedRequest);

    let providerEvidence: RockdevCatalogEvidenceResponseV1;
    try {
      providerEvidence = await this.evidenceProvider.load({
        proposalId,
        proposalPayloadSha256: proposal.payload_sha256,
        importRequest: normalizedRequest,
      });
    } catch (error) {
      if (error instanceof RockdevEvidenceProviderError) {
        throw new CatalogMediaImportError(
          error.code === "unavailable"
            ? "evidence_provider_unavailable"
            : "source_evidence_invalid",
          error.message,
        );
      }
      throw error;
    }
    const evidence = this.validateProviderEvidence(providerEvidence, topology, normalizedRequest);

    // Keep reconciliation out of the external-copy-to-catalog-checkpoint interval.
    // The migration trigger takes the same shared lock transactionally for every
    // other catalog.media_assets writer.
    const reconciliationLockClient = await this.pool.connect();
    let reconciliationLockHeld = false;
    let destroyReconciliationLockClient = false;
    try {
      await reconciliationLockClient.query(ACQUIRE_MEDIA_RECONCILIATION_LOCK_SQL);
      reconciliationLockHeld = true;

    const copied: Array<{
      change: TopoChange;
      source: RockdevCatalogTopoEvidenceV1;
      photoRightsStatement: string;
      exportRightsStatement: string;
      photoRequest: CatalogMediaCopyRequestV1;
      exportRequest: CatalogMediaCopyRequestV1;
      photoReceipt: CatalogMediaCopyReceiptV1;
      exportReceipt: CatalogMediaCopyReceiptV1;
    }> = [];
    for (const entry of evidence) {
      const requestIdentity = `${proposalId}:${entry.change.localRef}`;
      const photoRequest = CatalogMediaCopyRequestV1Schema.parse({
        schemaVersion: 1,
        requestId: deterministicUuid("catalog-media-photo-copy-v1", requestIdentity),
        proposalId,
        topoLocalRef: entry.change.localRef,
        source: entry.source.photoSource,
      });
      const exportRequest = CatalogMediaCopyRequestV1Schema.parse({
        schemaVersion: 1,
        requestId: deterministicUuid("catalog-media-export-copy-v1", requestIdentity),
        proposalId,
        topoLocalRef: entry.change.localRef,
        source: entry.source.exportSource,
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
          "catalog media service could not copy and verify Rockdev objects",
        );
      }
      this.assertCopyReceipt(photoRequest, photoReceipt);
      this.assertCopyReceipt(exportRequest, exportReceipt);
      copied.push({ ...entry, photoRequest, exportRequest, photoReceipt, exportReceipt });
    }

    if (Date.parse(providerEvidence.expiresAt) <= Date.now()) {
      throw new CatalogMediaImportError(
        "source_evidence_invalid",
        "Rockdev evidence expired before the catalog checkpoint transaction",
      );
    }

    const client = reconciliationLockClient;
    try {
      await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      const concurrentReplay = await this.loadReplay(client, proposalId, requestSha256);
      if (concurrentReplay) {
        await client.query("COMMIT");
        return concurrentReplay;
      }
      const lockedProposal = await this.loadProposal(client, proposalId, true);
      if (canonicalJson(lockedProposal) !== canonicalJson(proposal)) {
        throw new CatalogMediaImportError(
          "source_evidence_invalid",
          "catalog proposal changed before media checkpoint commit",
        );
      }

      const importedAt = new Date(Math.max(
        Date.now(),
        ...copied.flatMap((entry) => [
          Date.parse(entry.photoReceipt.verifiedAt),
          Date.parse(entry.exportReceipt.verifiedAt),
        ]),
      )).toISOString();
      const importReceiptId = deterministicUuid("catalog-media-import-receipt-v1", proposalId);
      const checkpoints: StoredImportResult["checkpoints"] = [];
      const checkpointRows: Array<{
        checkpointId: string;
        photoAssetId: string;
        exportAssetId: string;
        entry: (typeof copied)[number];
      }> = [];

      for (const entry of copied) {
        const photoAssetId = await this.recordAsset(client, actorUserId, importedAt, entry.photoReceipt);
        const exportAssetId = await this.recordAsset(client, actorUserId, importedAt, entry.exportReceipt);
        const checkpointId = deterministicUuid(
          "catalog-rockdev-topo-media-checkpoint-v1",
          `${proposalId}:${entry.change.localRef}`,
        );
        checkpoints.push({
          checkpointId,
          localRef: entry.change.localRef,
          photoAssetId,
          exportAssetId,
          protectedPhotoId: entry.source.photoSource.protectedPhotoId,
          photoBlobSha256: entry.source.photoSource.sha256,
          backgroundPixelSha256: entry.source.photoSource.canonicalPixelSha256,
          drawingDocumentId: entry.source.exportSource.drawingDocumentId,
          drawingExportBundleId: entry.source.exportSource.drawingExportBundleId,
          exportBundleSha256: entry.source.exportSource.exportBundleSha256,
          exportManifestSha256: entry.source.exportSource.exportManifestSha256,
          exportArtifactSha256: entry.source.exportSource.sha256,
          lineMappingSha256: entry.source.lineMappingSha256,
          photoRightsStatement: entry.photoRightsStatement,
          exportRightsStatement: entry.exportRightsStatement,
        });
        checkpointRows.push({ checkpointId, photoAssetId, exportAssetId, entry });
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
      const resultSha256 = sha256(canonicalJson(storedResult));
      await client.query(
        `
          INSERT INTO catalog.media_import_receipts (
            id, proposal_id, schema_version, idempotency_key,
            request_sha256, result, result_sha256, imported_by, imported_at,
            authorization_decision_id, rockdev_evidence, rockdev_evidence_sha256
          ) VALUES ($1, $2, 1, $3, $4, $5::jsonb, $6, $7, $8, $9, $10::jsonb, $11)
        `,
        [
          importReceiptId,
          proposalId,
          normalizedRequest.idempotencyKey,
          requestSha256,
          canonicalJson(storedResult),
          resultSha256,
          actorUserId,
          importedAt,
          authorizationDecisionId,
          canonicalJson(providerEvidence),
          providerEvidence.evidenceSha256,
        ],
      );

      for (const row of checkpointRows) {
        const entry = row.entry;
        await client.query(
          `
            INSERT INTO catalog.topo_media_checkpoints (
              id, import_receipt_id, proposal_id, topo_local_ref,
              source_snapshot_id, protected_photo_id, photo_source_blob_id,
              drawing_document_id, drawing_export_bundle_id,
              drawing_export_artifact_id, photo_asset_id, export_asset_id,
              photo_blob_sha256, background_pixel_sha256,
              export_bundle_sha256, export_manifest_sha256,
              export_artifact_sha256, line_mapping_sha256,
              rockdev_evidence_sha256
            ) VALUES (
              $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
              $11, $12, $13, $14, $15, $16, $17, $18, $19
            )
          `,
          [
            row.checkpointId,
            importReceiptId,
            proposalId,
            entry.change.localRef,
            entry.source.sourceSnapshotId,
            entry.source.photoSource.protectedPhotoId,
            entry.source.photoSource.blobId,
            entry.source.exportSource.drawingDocumentId,
            entry.source.exportSource.drawingExportBundleId,
            entry.source.exportSource.exportArtifactId,
            row.photoAssetId,
            row.exportAssetId,
            entry.source.photoSource.sha256,
            entry.source.photoSource.canonicalPixelSha256,
            entry.source.exportSource.exportBundleSha256,
            entry.source.exportSource.exportManifestSha256,
            entry.source.exportSource.sha256,
            entry.source.lineMappingSha256,
            providerEvidence.evidenceSha256,
          ],
        );
        for (const line of entry.source.lines) {
          await client.query(
            `
              INSERT INTO catalog.topo_line_evidence (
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
            role: "ROCKDEV_PHOTO" as const,
            assetId: row.photoAssetId,
            rights: entry.photoRightsStatement,
            request: entry.photoRequest,
            receipt: entry.photoReceipt,
          },
          {
            role: "DRAWPILE_TOPO_PNG" as const,
            assetId: row.exportAssetId,
            rights: entry.exportRightsStatement,
            request: entry.exportRequest,
            receipt: entry.exportReceipt,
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
              ) VALUES ($1, $2, $3, $4, 1, $5, $6::jsonb, $7, $8::jsonb, $9, $10, $11, $12)
            `,
            [
              row.checkpointId,
              importReceiptId,
              verification.role,
              verification.assetId,
              verification.rights,
              canonicalJson(verification.request),
              requestDigest(verification.request),
              canonicalJson(verification.receipt),
              verification.receipt.receiptSha256,
              verification.receipt.verifierId,
              verification.receipt.verifiedAt,
              importedAt,
            ],
          );
        }
      }
      await client.query(
        `INSERT INTO catalog.outbox (topic, aggregate_id, payload)
         VALUES ('catalog.media.imported', $1, $2::jsonb)`,
        [proposalId, JSON.stringify({ proposalId, importReceiptId, requestSha256, resultSha256, checkpoints })],
      );
      await client.query(
        `INSERT INTO audit.events (
           actor_user_id, authorization_decision_id,
           action, target_type, target_id, detail
         ) VALUES ($1, $2, 'catalog.media.imported', 'catalog.proposal', $3, $4::jsonb)`,
        [
          actorUserId,
          authorizationDecisionId,
          proposalId,
          JSON.stringify({ importReceiptId, requestSha256, resultSha256, rockdevEvidenceSha256: providerEvidence.evidenceSha256 }),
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
      if (typeof error === "object" && error !== null && (error as { code?: unknown }).code === "23505") {
        const raced = await this.loadReplay(client, proposalId, requestSha256);
        if (raced) return raced;
        throw new CatalogMediaImportError("idempotency_conflict", "media import conflicts with retained evidence");
      }
      throw error;
    }
    } finally {
      let unlockFailure: unknown;
      if (reconciliationLockHeld) {
        try {
          const result = await reconciliationLockClient.query<{ unlocked: boolean }>(
            RELEASE_MEDIA_RECONCILIATION_LOCK_SQL,
          );
          if (result.rows[0]?.unlocked !== true) {
            throw new Error("catalog media reconciliation advisory lock was not held");
          }
        } catch (error) {
          destroyReconciliationLockClient = true;
          unlockFailure = error;
        }
      }
      reconciliationLockClient.release(destroyReconciliationLockClient);
      if (unlockFailure) throw unlockFailure;
    }
  }

  private async loadProposal(
    database: Pick<DatabasePool, "query"> | Pick<PoolClient, "query">,
    proposalId: string,
    forUpdate = false,
  ): Promise<ProposalRow> {
    const result = await database.query<ProposalRow>(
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
    const proposal = result.rows[0];
    if (!proposal) {
      throw new CatalogMediaImportError("proposal_not_found", "catalog proposal was not found");
    }
    return proposal;
  }

  private validateProposal(proposal: ProposalRow): RockdevProposalEnvelope {
    if (![2, 3, 4, 5, 6].includes(proposal.schema_version)) {
      throw new CatalogMediaImportError("archived_proposal", "Historical proposals are read-only; submit current changes from the source review.");
    }
    const parsed = proposal.schema_version === 2
      ? CatalogProposalEnvelopeV2Schema.safeParse(proposal.payload)
      : proposal.schema_version === 6 ? CatalogProposalEnvelopeV6Schema.safeParse(proposal.payload)
      : proposal.schema_version === 5 ? CatalogProposalEnvelopeV5Schema.safeParse(proposal.payload)
      : proposal.schema_version === 4 ? CatalogProposalEnvelopeV4Schema.safeParse(proposal.payload)
      : CatalogProposalEnvelopeV3Schema.safeParse(proposal.payload);
    if (!parsed.success || sha256(canonicalJson(parsed.data)) !== proposal.payload_sha256) {
      throw new CatalogMediaImportError("source_evidence_invalid", "proposal integrity validation failed");
    }
    const envelope = parsed.data;
    if (
      proposal.source_system !== envelope.sourceSystem ||
      proposal.source_record_id !== envelope.sourceRecordId ||
      proposal.source_version !== envelope.sourceVersion ||
      proposal.idempotency_key !== envelope.idempotencyKey ||
      proposal.schema_version !== envelope.schemaVersion ||
      proposal.submitted_by !== envelope.submittedByUserId
    ) {
      throw new CatalogMediaImportError("source_evidence_invalid", "proposal identity does not match its envelope");
    }
    if (
      envelope.sourceSystem !== "ROCKDEV" ||
      !["SUBMITTED", "IN_REVIEW"].includes(proposal.state)
    ) {
      throw new CatalogMediaImportError(
        "proposal_not_importable",
        "only reviewable Rockdev proposals can import catalog media",
      );
    }
    return envelope;
  }

  private validateRequestedTopos(
    envelope: RockdevProposalEnvelope,
    request: CatalogRockdevMediaImportRequestV1,
  ): Map<string, TopoChange> {
    const changes = envelope.changes.filter(
      (change): change is TopoChange => change.entityKind === "TOPO",
    );
    const map = new Map(changes.map((change) => [change.localRef, change]));
    if (
      changes.length === 0 ||
      request.topos.length !== changes.length ||
      request.topos.some((topo) => !map.has(topo.localRef))
    ) {
      throw new CatalogMediaImportError(
        "proposal_not_importable",
        "rights declarations must cover every proposed topo exactly once",
      );
    }
    return map;
  }

  private validateProviderEvidence(
    response: RockdevCatalogEvidenceResponseV1,
    changes: Map<string, TopoChange>,
    request: CatalogRockdevMediaImportRequestV1,
  ) {
    if (response.evidenceSha256 !== evidenceDigest(response)) {
      throw new CatalogMediaImportError("source_evidence_invalid", "Rockdev evidence digest is invalid");
    }
    const rights = new Map(request.topos.map((topo) => [topo.localRef, topo]));
    if (response.topos.length !== changes.size) {
      throw new CatalogMediaImportError("source_evidence_invalid", "Rockdev evidence topo set is incomplete");
    }
    return [...response.topos]
      .sort((left, right) => stableTextCompare(left.localRef, right.localRef))
      .map((source) => {
        const change = changes.get(source.localRef);
        const declaration = rights.get(source.localRef);
        if (!change || !declaration) {
          throw new CatalogMediaImportError("source_evidence_invalid", "Rockdev evidence contains an unexpected topo");
        }
        if (
          ("drawingRevision" in change && source.exportSource.sha256 !== change.drawingRevision.renderedPngSha256) ||
          source.photoSource.sha256 !== change.photoBlobSha256 ||
          source.photoSource.canonicalPixelSha256 !== change.backgroundPixelSha256 ||
          source.exportSource.drawingDocumentId !== change.drawingDocumentId ||
          source.exportSource.drawingExportBundleId !== change.drawingExportBundleId ||
          source.exportSource.exportBundleSha256 !== change.exportBundleSha256 ||
          source.exportSource.lineMappingSha256 !== source.lineMappingSha256 ||
          lineMappingDigest(source.lines) !== source.lineMappingSha256 ||
          source.lines.length !== change.lines.length
        ) {
          throw new CatalogMediaImportError("source_evidence_invalid", `Rockdev evidence for ${source.localRef} is not proposal-bound`);
        }
        const linesById = new Map(source.lines.map((line) => [line.semanticLayerId, line]));
        change.lines.forEach((line, sortOrder) => {
          const evidenceLine = linesById.get(line.layerId);
          if (
            !evidenceLine ||
            evidenceLine.sortOrder !== sortOrder ||
            evidenceLine.label !== line.label ||
            canonicalJson(evidenceLine.problem) !== canonicalJson(catalogMediaReferenceIdentity(line.problem))
          ) {
            throw new CatalogMediaImportError("source_evidence_invalid", `Rockdev line evidence for ${source.localRef} does not match`);
          }
        });
        return {
          change,
          source,
          photoRightsStatement: declaration.photoRightsStatement,
          exportRightsStatement: declaration.exportRightsStatement,
        };
      });
  }

  private assertCopyReceipt(
    request: CatalogMediaCopyRequestV1,
    receiptInput: CatalogMediaCopyReceiptV1,
  ): void {
    const parsed = CatalogMediaCopyReceiptV1Schema.safeParse(receiptInput);
    if (!parsed.success) {
      throw new CatalogMediaImportError("copy_receipt_invalid", "catalog media receipt is invalid");
    }
    const receipt = parsed.data;
    if (
      receipt.requestId !== request.requestId ||
      receipt.requestSha256 !== requestDigest(request) ||
      receipt.receiptSha256 !== receiptDigest(receipt) ||
      receipt.sha256 !== request.source.sha256 ||
      receipt.byteSize !== request.source.byteSize ||
      receipt.mimeType !== request.source.mimeType ||
      (request.source.kind === "ROCKDEV_PHOTO" && (
        receipt.width !== request.source.width ||
        receipt.height !== request.source.height ||
        receipt.canonicalPixelSha256 !== request.source.canonicalPixelSha256 ||
        receipt.pixelDecoderSha256 !== request.source.pixelDecoderSha256
      ))
    ) {
      throw new CatalogMediaImportError("copy_receipt_invalid", "catalog media receipt is not request-bound");
    }
  }

  private async recordAsset(
    client: PoolClient,
    actorUserId: string,
    recordedAt: string,
    receipt: CatalogMediaCopyReceiptV1,
  ): Promise<string> {
    const inserted = await client.query<{ id: string }>(
      `
        INSERT INTO catalog.media_assets (
          object_key, sha256, mime_type, byte_size, width, height,
          canonical_pixel_sha256, pixel_decoder_sha256, created_by, created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        ON CONFLICT (sha256) DO NOTHING
        RETURNING id
      `,
      [
        receipt.catalogObjectKey,
        receipt.sha256,
        receipt.mimeType,
        receipt.byteSize,
        receipt.width,
        receipt.height,
        receipt.canonicalPixelSha256,
        receipt.pixelDecoderSha256,
        actorUserId,
        recordedAt,
      ],
    );
    if (inserted.rows[0]) return inserted.rows[0].id;
    const existing = await client.query<{
      id: string;
      object_key: string;
      byte_size: string;
      mime_type: string;
      width: number;
      height: number;
      canonical_pixel_sha256: string;
      pixel_decoder_sha256: string;
    }>(
      `SELECT id, object_key, byte_size::text, mime_type, width, height,
              canonical_pixel_sha256, pixel_decoder_sha256
       FROM catalog.media_assets WHERE sha256 = $1`,
      [receipt.sha256],
    );
    const asset = existing.rows[0];
    if (
      !asset ||
      asset.object_key !== receipt.catalogObjectKey ||
      Number(asset.byte_size) !== receipt.byteSize ||
      asset.mime_type !== receipt.mimeType ||
      asset.width !== receipt.width ||
      asset.height !== receipt.height ||
      asset.canonical_pixel_sha256 !== receipt.canonicalPixelSha256 ||
      asset.pixel_decoder_sha256 !== receipt.pixelDecoderSha256
    ) {
      throw new CatalogMediaImportError("media_asset_conflict", "catalog media digest maps to conflicting evidence");
    }
    return asset.id;
  }

  private async loadReplay(
    database: Pick<DatabasePool, "query"> | Pick<PoolClient, "query">,
    proposalId: string,
    requestSha256: string,
  ): Promise<CatalogRockdevMediaImportResultV1 | undefined> {
    const result = await database.query<{
      request_sha256: string;
      result: unknown;
      result_sha256: string;
    }>(
      `SELECT request_sha256, result, result_sha256
       FROM catalog.media_import_receipts WHERE proposal_id = $1`,
      [proposalId],
    );
    const row = result.rows[0];
    if (!row) return undefined;
    if (row.request_sha256 !== requestSha256) {
      throw new CatalogMediaImportError("idempotency_conflict", "proposal already has a different media import");
    }
    const parsed = StoredImportResultSchema.safeParse(row.result);
    if (!parsed.success || sha256(canonicalJson(parsed.data)) !== row.result_sha256) {
      throw new CatalogMediaImportError("media_import_receipt_invalid", "retained media import receipt is invalid");
    }
    return CatalogRockdevMediaImportResultV1Schema.parse({
      ...parsed.data,
      resultSha256: row.result_sha256,
      created: false,
    });
  }
}
