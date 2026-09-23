import { createHash, randomUUID } from "node:crypto";
import { canonicalJson, CatalogMediaCopyRequestV1Schema, CatalogMediaCopyReceiptV1Schema,
  CatalogProposalEnvelopeV2Schema, CatalogRockingestMediaCheckpointV1Schema,
  RockingestCatalogEvidenceResponseV1Schema, UuidSchema,
  catalogProposalFamiliesV2,
  type CatalogMediaCopyRequestV1, type CatalogMediaCopyReceiptV1,
  type CatalogRockingestMediaCheckpointV1, type CatalogProposalEnvelopeV2,
  type RockingestCatalogEvidenceResponseV1 } from "@topomare/rockdb-contracts";
import type { PoolClient } from "pg";
import type { DatabasePool } from "./database.js";
import type { CatalogMediaObjectImporter } from "./catalog-media-import-service.js";
import { rockingestEvidenceDigest, type RockingestEvidenceProvider } from "./rockingest-evidence-provider.js";

type SourceChange = Extract<CatalogProposalEnvelopeV2["changes"][number], { review: unknown }>;
const digest = (value: unknown) => createHash("sha256").update(canonicalJson(value)).digest("hex");
function copyRequestId(proposalId: string, localRef: string): string {
  const bytes = createHash("sha256").update(`rockdb-source-raster-v1\n${proposalId}\n${localRef}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50; bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
export class CatalogSourceMediaError extends Error {
  constructor(readonly code: "proposal_not_found" | "source_evidence_invalid" | "source_evidence_stale" |
    "source_media_unavailable" | "source_media_conflict" | "proposal_not_publishable", message: string) { super(message); }
}
export interface PreparedSourceEvidence {
  proposalId: string;
  proposalPayloadSha256: string;
  verificationId: string;
  evidence: RockingestCatalogEvidenceResponseV1;
  checkpoint?: CatalogRockingestMediaCheckpointV1;
}

/** No human identity parameter: importing source bytes is a bounded machine action. */
export class CatalogSourceMediaService {
  constructor(private readonly pool: DatabasePool, private readonly provider: RockingestEvidenceProvider,
    private readonly importer: CatalogMediaObjectImporter, private readonly now: () => Date = () => new Date(),
    private readonly enabledFamilies: string[] = ["ROCKINGEST_TOPO", "ACCESS_FEATURE", "ACCESS_MAP", "PLACE_CONTEXT"]) {}

  async prepare(proposalIdInput: string): Promise<PreparedSourceEvidence | undefined> {
    const proposalId = UuidSchema.parse(proposalIdInput);
    const row = (await this.pool.query<{ payload: unknown; payload_sha256: string; state: string; schema_version: number }>(
      "SELECT payload, payload_sha256, state, schema_version FROM catalog.publication_proposals WHERE id=$1", [proposalId])).rows[0];
    if (!row) throw new CatalogSourceMediaError("proposal_not_found", "proposal was not found");
    if (row.schema_version !== 2 || row.state === "ACCEPTED") return undefined;
    const envelope = CatalogProposalEnvelopeV2Schema.parse(row.payload);
    const change = envelope.changes[0];
    if (!change || !("review" in change)) return undefined;
    if (catalogProposalFamiliesV2(envelope).some(family => !this.enabledFamilies.includes(family))) {
      throw new CatalogSourceMediaError("source_evidence_invalid", "source publication family is not enabled");
    }
    if (envelope.changes.length !== 1 || envelope.sourceSystem !== "CLIMBING_INGEST" || digest(envelope) !== row.payload_sha256) {
      throw new CatalogSourceMediaError("source_evidence_invalid", "source proposal failed its immutable digest binding");
    }
    if (!["SUBMITTED", "IN_REVIEW"].includes(row.state)) throw new CatalogSourceMediaError("proposal_not_publishable", "proposal is not open for publication");
    const evidence = await this.provider.load({ proposalId, proposalPayloadSha256: row.payload_sha256,
      sourceRecordId: envelope.sourceRecordId, sourceVersion: envelope.sourceVersion, localRef: change.localRef });
    this.assertEvidence(evidence, proposalId, envelope, row.payload_sha256, change);
    const client = await this.pool.connect();
    let locked = false, transaction = false, destroyed = false;
    try {
      if ("raster" in change) {
        await client.query("SELECT pg_advisory_lock_shared(hashtextextended('catalog.media-assets-reconciliation.v1',0))");
        locked = true;
      }
      const existing = "raster" in change ? await this.loadCheckpoint(client, proposalId, change.localRef) : undefined;
      const copyRequest = evidence.rasterSource ? CatalogMediaCopyRequestV1Schema.parse({
        schemaVersion: 1, requestId: copyRequestId(proposalId, change.localRef), proposalId,
        topoLocalRef: change.localRef, source: evidence.rasterSource,
      }) : undefined;
      let receipt: CatalogMediaCopyReceiptV1 | undefined;
      if (copyRequest) {
        if (existing) {
          if (digest(existing.request) !== digest(copyRequest)) throw new CatalogSourceMediaError("source_media_conflict", "immutable source copy request changed");
          receipt = existing.checkpoint.copyReceipt;
        } else {
          try { receipt = await this.importer.copy(copyRequest); }
          catch { throw new CatalogSourceMediaError("source_media_unavailable", "Catalog media could not verify the source raster"); }
        }
        this.assertReceipt(copyRequest, receipt);
      }
      this.assertFresh(evidence);
      await client.query("BEGIN ISOLATION LEVEL READ COMMITTED"); transaction = true;
      const lockedProposal = (await client.query<{ payload_sha256: string; state: string }>(
        "SELECT payload_sha256,state FROM catalog.publication_proposals WHERE id=$1 FOR UPDATE", [proposalId])).rows[0];
      if (lockedProposal?.payload_sha256 !== row.payload_sha256 || !["SUBMITTED", "IN_REVIEW"].includes(lockedProposal.state)) {
        throw new CatalogSourceMediaError("source_evidence_invalid", "proposal changed during source verification");
      }
      const verifiedAt = this.now().toISOString();
      const verificationId = randomUUID();
      await client.query(`INSERT INTO catalog.source_evidence_verifications
        (id,proposal_id,local_ref,evidence,evidence_sha256,verified_by_service,verified_at)
        VALUES($1,$2,$3,$4::jsonb,$5,'rockdb-api',$6)`,
      [verificationId, proposalId, change.localRef, canonicalJson(evidence), evidence.evidenceSha256, verifiedAt]);
      let checkpoint = existing?.checkpoint;
      if (copyRequest && receipt && !checkpoint) {
        const concurrent = await this.loadCheckpoint(client, proposalId, change.localRef);
        if (concurrent) {
          if (digest(concurrent.request) !== digest(copyRequest)) throw new CatalogSourceMediaError("source_media_conflict", "concurrent source copy differs");
          checkpoint = concurrent.checkpoint;
        } else {
          const copiedAt = new Date(Math.max(this.now().getTime(), Date.parse(receipt.verifiedAt))).toISOString();
          const assetId = await this.recordAsset(client, receipt, copiedAt);
          const body = { schemaVersion: 1 as const, contract: "topomare.rockdb.source-media-checkpoint.v1" as const,
            checkpointId: randomUUID(), proposalId, localRef: change.localRef, assetId,
            sourceEvidenceSha256: evidence.evidenceSha256, copyReceipt: receipt,
            copiedByService: "rockdb-media" as const, copiedAt };
          checkpoint = CatalogRockingestMediaCheckpointV1Schema.parse({ ...body, checkpointSha256: digest(body) });
          await client.query(`INSERT INTO catalog.source_media_checkpoints
            (id,proposal_id,local_ref,evidence_verification_id,asset_id,copy_request,copy_request_sha256,
             copy_receipt,copy_receipt_sha256,checkpoint,checkpoint_sha256,copied_by_service,copied_at)
            VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8::jsonb,$9,$10::jsonb,$11,'rockdb-media',$12)`,
          [checkpoint.checkpointId, proposalId, change.localRef, verificationId, assetId,
            canonicalJson(copyRequest), digest(copyRequest), canonicalJson(receipt), receipt.receiptSha256,
            canonicalJson(checkpoint), checkpoint.checkpointSha256, copiedAt]);
          await client.query(`INSERT INTO audit.events(actor_service,action,target_type,target_id,detail)
            VALUES('rockdb-media','catalog.source_media.copied','catalog.proposal',$1,$2::jsonb)`,
          [proposalId, canonicalJson({ service: "rockdb-media", checkpointId: checkpoint.checkpointId,
            copyReceiptSha256: receipt.receiptSha256 })]);
        }
      }
      this.assertFresh(evidence);
      await client.query("COMMIT"); transaction = false;
      return { proposalId, proposalPayloadSha256: row.payload_sha256, verificationId, evidence,
        ...(checkpoint ? { checkpoint } : {}) };
    } catch (error) {
      if (transaction) await client.query("ROLLBACK");
      throw error;
    } finally {
      if (locked) {
        try { await client.query("SELECT pg_advisory_unlock_shared(hashtextextended('catalog.media-assets-reconciliation.v1',0))"); }
        catch { destroyed = true; }
      }
      client.release(destroyed);
    }
  }

  private assertFresh(evidence: RockingestCatalogEvidenceResponseV1): void {
    if (Date.parse(evidence.expiresAt) <= this.now().getTime() || Date.parse(evidence.generatedAt) > this.now().getTime() + 30_000) {
      throw new CatalogSourceMediaError("source_evidence_stale", "source review evidence expired during verification");
    }
  }
  private assertEvidence(input: RockingestCatalogEvidenceResponseV1, proposalId: string,
    envelope: CatalogProposalEnvelopeV2, proposalSha256: string, change: SourceChange): void {
    const evidence = RockingestCatalogEvidenceResponseV1Schema.parse(input);
    if (evidence.proposalId !== proposalId || evidence.proposalPayloadSha256 !== proposalSha256 ||
        evidence.sourceRecordId !== envelope.sourceRecordId || evidence.sourceVersion !== envelope.sourceVersion ||
        evidence.localRef !== change.localRef || canonicalJson(evidence.review) !== canonicalJson(change.review) ||
        evidence.evidenceSha256 !== rockingestEvidenceDigest(evidence) ||
        ("raster" in change) !== !!evidence.rasterSource) {
      throw new CatalogSourceMediaError("source_evidence_invalid", "provider evidence does not match the immutable proposal and Final Stamp");
    }
    if ("raster" in change && evidence.rasterSource) {
      const source = evidence.rasterSource;
      for (const key of ["assetId", "assetStampId", "sha256", "byteSize", "mimeType", "width", "height", "canonicalPixelSha256", "pixelDecoderSha256"] as const) {
        if (source[key] !== change.raster[key]) throw new CatalogSourceMediaError("source_evidence_invalid", "source raster no longer matches the Asset Stamp");
      }
    }
    this.assertFresh(evidence);
  }
  private assertReceipt(request: CatalogMediaCopyRequestV1, input: CatalogMediaCopyReceiptV1): void {
    const receipt = CatalogMediaCopyReceiptV1Schema.parse(input);
    const { receiptSha256, ...body } = receipt;
    const source = request.source;
    if (source.kind !== "ROCKINGEST_RASTER" || receipt.requestId !== request.requestId ||
        receipt.requestSha256 !== digest(request) || receiptSha256 !== digest(body) ||
        Date.parse(receipt.verifiedAt) > this.now().getTime() + 30_000) {
      throw new CatalogSourceMediaError("source_media_conflict", "source copy receipt is not request-bound");
    }
    for (const key of ["sha256", "byteSize", "mimeType", "width", "height", "canonicalPixelSha256", "pixelDecoderSha256"] as const) {
      if (receipt[key] !== source[key]) throw new CatalogSourceMediaError("source_media_conflict", "copied raster conflicts with source evidence");
    }
  }
  private async loadCheckpoint(client: PoolClient, proposalId: string, localRef: string) {
    const row = (await client.query<{ checkpoint: unknown; copy_request: unknown; checkpoint_sha256: string }>(
      "SELECT checkpoint,copy_request,checkpoint_sha256 FROM catalog.source_media_checkpoints WHERE proposal_id=$1 AND local_ref=$2",
      [proposalId, localRef])).rows[0];
    if (!row) return undefined;
    const checkpoint = CatalogRockingestMediaCheckpointV1Schema.parse(row.checkpoint);
    const { checkpointSha256, ...body } = checkpoint;
    if (checkpointSha256 !== digest(body) || checkpointSha256 !== row.checkpoint_sha256 || checkpoint.proposalId !== proposalId || checkpoint.localRef !== localRef) {
      throw new CatalogSourceMediaError("source_media_conflict", "stored source media checkpoint failed integrity validation");
    }
    return { checkpoint, request: CatalogMediaCopyRequestV1Schema.parse(row.copy_request) };
  }
  private async recordAsset(client: PoolClient, receipt: CatalogMediaCopyReceiptV1, copiedAt: string): Promise<string> {
    const id = randomUUID();
    await client.query(`INSERT INTO catalog.media_assets(id,object_key,sha256,mime_type,byte_size,width,height,
      canonical_pixel_sha256,pixel_decoder_sha256,created_by_service,created_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'rockdb-media',$10) ON CONFLICT(sha256) DO NOTHING`,
    [id, receipt.catalogObjectKey, receipt.sha256, receipt.mimeType, receipt.byteSize, receipt.width, receipt.height,
      receipt.canonicalPixelSha256, receipt.pixelDecoderSha256, copiedAt]);
    const row = (await client.query<{ id: string; matches: boolean }>(`SELECT id,
      object_key=$2 AND mime_type=$3 AND byte_size=$4 AND width=$5 AND height=$6
      AND canonical_pixel_sha256=$7 AND pixel_decoder_sha256=$8 AS matches
      FROM catalog.media_assets WHERE sha256=$1`, [receipt.sha256, receipt.catalogObjectKey, receipt.mimeType,
      receipt.byteSize, receipt.width, receipt.height, receipt.canonicalPixelSha256, receipt.pixelDecoderSha256])).rows[0];
    if (!row?.matches) throw new CatalogSourceMediaError("source_media_conflict", "Catalog asset for these bytes has different canonical pixels");
    return row.id;
  }
}
