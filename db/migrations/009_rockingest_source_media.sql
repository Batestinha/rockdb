-- Source media is an additive provider boundary. Drawpile checkpoints remain intact.
ALTER TYPE catalog.entity_kind ADD VALUE 'ACCESS_FEATURE';
ALTER TYPE catalog.entity_kind ADD VALUE 'ACCESS_MAP';
ALTER TYPE catalog.entity_kind ADD VALUE 'PLACE_CONTEXT';

ALTER TABLE catalog.media_assets ALTER COLUMN created_by DROP NOT NULL;
ALTER TABLE catalog.media_assets ADD COLUMN created_by_service text;
ALTER TABLE catalog.media_assets ADD CONSTRAINT catalog_media_creation_actor
  CHECK ((created_by IS NOT NULL AND created_by_service IS NULL)
    OR (created_by IS NULL AND created_by_service IS NOT DISTINCT FROM 'rockdb-media'));

CREATE TABLE catalog.source_evidence_verifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  proposal_id uuid NOT NULL REFERENCES catalog.publication_proposals(id) ON DELETE RESTRICT,
  local_ref text NOT NULL CHECK (length(local_ref) BETWEEN 1 AND 255),
  evidence jsonb NOT NULL CHECK (jsonb_typeof(evidence) = 'object'),
  evidence_sha256 text NOT NULL CHECK (evidence_sha256 ~ '^[a-f0-9]{64}$'
    AND evidence_sha256 = evidence->>'evidenceSha256'
    AND evidence_sha256 = catalog.canonical_json_sha256(evidence - 'evidenceSha256')),
  verified_by_service text NOT NULL CHECK (verified_by_service = 'rockdb-api'),
  verified_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (id, proposal_id, local_ref)
);
CREATE INDEX catalog_source_evidence_proposal_idx
  ON catalog.source_evidence_verifications(proposal_id, verified_at DESC);

CREATE TABLE catalog.source_media_checkpoints (
  id uuid PRIMARY KEY,
  proposal_id uuid NOT NULL REFERENCES catalog.publication_proposals(id) ON DELETE RESTRICT,
  local_ref text NOT NULL,
  evidence_verification_id uuid NOT NULL,
  asset_id uuid NOT NULL REFERENCES catalog.media_assets(id) ON DELETE RESTRICT,
  copy_request jsonb NOT NULL CHECK (jsonb_typeof(copy_request) = 'object'),
  copy_request_sha256 text NOT NULL CHECK (copy_request_sha256 ~ '^[a-f0-9]{64}$'
    AND copy_request_sha256 = catalog.canonical_json_sha256(copy_request)),
  copy_receipt jsonb NOT NULL CHECK (jsonb_typeof(copy_receipt) = 'object'),
  copy_receipt_sha256 text NOT NULL CHECK (copy_receipt_sha256 ~ '^[a-f0-9]{64}$'
    AND copy_receipt_sha256 = copy_receipt->>'receiptSha256'
    AND copy_receipt_sha256 = catalog.canonical_json_sha256(copy_receipt - 'receiptSha256')),
  checkpoint jsonb NOT NULL CHECK (jsonb_typeof(checkpoint) = 'object'),
  checkpoint_sha256 text NOT NULL CHECK (checkpoint_sha256 ~ '^[a-f0-9]{64}$'
    AND checkpoint_sha256 = checkpoint->>'checkpointSha256'
    AND checkpoint_sha256 = catalog.canonical_json_sha256(checkpoint - 'checkpointSha256')),
  copied_by_service text NOT NULL CHECK (copied_by_service = 'rockdb-media'),
  copied_at timestamptz NOT NULL,
  UNIQUE (proposal_id, local_ref),
  FOREIGN KEY (evidence_verification_id, proposal_id, local_ref)
    REFERENCES catalog.source_evidence_verifications(id, proposal_id, local_ref) ON DELETE RESTRICT
);

CREATE FUNCTION catalog.validate_source_evidence_verification()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE proposal catalog.publication_proposals%ROWTYPE; change jsonb; ev jsonb;
BEGIN
  SELECT * INTO proposal FROM catalog.publication_proposals WHERE id = NEW.proposal_id;
  change := proposal.payload->'changes'->0; ev := NEW.evidence;
  IF proposal.id IS NULL OR proposal.schema_version <> 2 OR proposal.source_system <> 'CLIMBING_INGEST'
    OR jsonb_array_length(proposal.payload->'changes') <> 1
    OR change->>'localRef' IS DISTINCT FROM NEW.local_ref
    OR ev->>'schemaVersion' IS DISTINCT FROM '1'
    OR ev->>'contract' IS DISTINCT FROM 'topomare.rockingest.catalog-evidence.v1'
    OR ev->>'proposalId' IS DISTINCT FROM NEW.proposal_id::text
    OR ev->>'proposalPayloadSha256' IS DISTINCT FROM proposal.payload_sha256
    OR ev->>'sourceRecordId' IS DISTINCT FROM proposal.source_record_id
    OR ev->>'sourceVersion' IS DISTINCT FROM proposal.source_version
    OR ev->>'localRef' IS DISTINCT FROM NEW.local_ref
    OR ev->'review' IS DISTINCT FROM change->'review'
    OR ev->'review'->>'reviewerId' IS DISTINCT FROM proposal.submitted_by::text
    OR change->>'visibility' IS DISTINCT FROM 'MEMBERS'
    OR (ev->>'expiresAt')::timestamptz <= NEW.verified_at
    OR (ev->>'generatedAt')::timestamptz > NEW.verified_at + interval '30 seconds'
    OR (ev->>'expiresAt')::timestamptz - (ev->>'generatedAt')::timestamptz NOT BETWEEN interval '0.001 seconds' AND interval '5 minutes'
    OR ((change ? 'raster') IS DISTINCT FROM (ev ? 'rasterSource'))
    OR (change ? 'raster' AND (
      (ev->'rasterSource') - ARRAY['kind','snapshotId','subjectId','interpretationStampId','proposalPayloadSha256','sealedEvidenceSha256','objectKey']
        IS DISTINCT FROM change->'raster'
      OR ev->'rasterSource'->>'kind' IS DISTINCT FROM 'ROCKINGEST_RASTER'
      OR ev->'rasterSource'->>'snapshotId' IS DISTINCT FROM ev->>'snapshotId'
      OR ev->'rasterSource'->>'subjectId' IS DISTINCT FROM change->'review'->>'subjectId'
      OR ev->'rasterSource'->>'interpretationStampId' IS DISTINCT FROM change->'review'->>'finalStampId'
      OR ev->'rasterSource'->>'proposalPayloadSha256' IS DISTINCT FROM proposal.payload_sha256
      OR ev->'rasterSource'->>'sealedEvidenceSha256' IS DISTINCT FROM ev->>'sealedEvidenceSha256'
    )) THEN
    RAISE EXCEPTION 'source evidence is not bound to the current proposal and human approval'
      USING ERRCODE='23514', CONSTRAINT='catalog_source_evidence_binding';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER catalog_source_evidence_valid BEFORE INSERT ON catalog.source_evidence_verifications
  FOR EACH ROW EXECUTE FUNCTION catalog.validate_source_evidence_verification();

CREATE FUNCTION catalog.validate_source_media_checkpoint()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE asset catalog.media_assets%ROWTYPE; ev jsonb; source jsonb; receipt jsonb; cp jsonb;
BEGIN
  SELECT evidence INTO ev FROM catalog.source_evidence_verifications
    WHERE id=NEW.evidence_verification_id AND proposal_id=NEW.proposal_id AND local_ref=NEW.local_ref;
  SELECT * INTO asset FROM catalog.media_assets WHERE id=NEW.asset_id;
  source := NEW.copy_request->'source'; receipt := NEW.copy_receipt; cp := NEW.checkpoint;
  IF asset.id IS NULL OR ev IS NULL OR source IS DISTINCT FROM ev->'rasterSource'
    OR NEW.copy_request->>'schemaVersion' IS DISTINCT FROM '1'
    OR NEW.copy_request->>'proposalId' IS DISTINCT FROM NEW.proposal_id::text
    OR NEW.copy_request->>'topoLocalRef' IS DISTINCT FROM NEW.local_ref
    OR source->>'objectKey' IS DISTINCT FROM 'source-assets/' || (source->>'assetId') || '/' || (source->>'sha256')
    OR source->>'sha256' IS DISTINCT FROM asset.sha256
    OR source->>'canonicalPixelSha256' IS DISTINCT FROM asset.canonical_pixel_sha256
    OR source->>'pixelDecoderSha256' IS DISTINCT FROM asset.pixel_decoder_sha256
    OR source->>'mimeType' IS DISTINCT FROM asset.mime_type
    OR source->>'byteSize' IS DISTINCT FROM asset.byte_size::text
    OR source->>'width' IS DISTINCT FROM asset.width::text
    OR source->>'height' IS DISTINCT FROM asset.height::text
    OR receipt->>'schemaVersion' IS DISTINCT FROM '1'
    OR receipt->>'requestId' IS DISTINCT FROM NEW.copy_request->>'requestId'
    OR receipt->>'requestSha256' IS DISTINCT FROM NEW.copy_request_sha256
    OR receipt->>'catalogObjectKey' IS DISTINCT FROM asset.object_key
    OR receipt->>'sha256' IS DISTINCT FROM asset.sha256
    OR receipt->>'canonicalPixelSha256' IS DISTINCT FROM asset.canonical_pixel_sha256
    OR receipt->>'pixelDecoderSha256' IS DISTINCT FROM asset.pixel_decoder_sha256
    OR receipt->>'mimeType' IS DISTINCT FROM asset.mime_type
    OR receipt->>'byteSize' IS DISTINCT FROM asset.byte_size::text
    OR receipt->>'width' IS DISTINCT FROM asset.width::text
    OR receipt->>'height' IS DISTINCT FROM asset.height::text
    OR (receipt->>'verifiedAt')::timestamptz > NEW.copied_at
    OR (ev->>'expiresAt')::timestamptz <= NEW.copied_at
    OR cp->>'schemaVersion' IS DISTINCT FROM '1'
    OR cp->>'contract' IS DISTINCT FROM 'topomare.rockdb.source-media-checkpoint.v1'
    OR cp->>'checkpointId' IS DISTINCT FROM NEW.id::text
    OR cp->>'proposalId' IS DISTINCT FROM NEW.proposal_id::text
    OR cp->>'localRef' IS DISTINCT FROM NEW.local_ref
    OR cp->>'assetId' IS DISTINCT FROM NEW.asset_id::text
    OR cp->>'sourceEvidenceSha256' IS DISTINCT FROM ev->>'evidenceSha256'
    OR cp->'copyReceipt' IS DISTINCT FROM receipt
    OR cp->>'copiedByService' IS DISTINCT FROM NEW.copied_by_service
    OR (cp->>'copiedAt')::timestamptz IS DISTINCT FROM NEW.copied_at THEN
    RAISE EXCEPTION 'source media checkpoint does not bind verified source and catalog bytes'
      USING ERRCODE='23514', CONSTRAINT='catalog_source_media_checkpoint_binding';
  END IF;
  RETURN NEW;
END;
$$;
CREATE CONSTRAINT TRIGGER catalog_source_media_checkpoint_valid
  AFTER INSERT ON catalog.source_media_checkpoints DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION catalog.validate_source_media_checkpoint();

CREATE OR REPLACE FUNCTION catalog.validate_imported_media_asset_is_checkpointed()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.created_by_service = 'rockdb-media' AND EXISTS (
    SELECT 1 FROM catalog.source_media_checkpoints WHERE asset_id=NEW.id AND copied_at=NEW.created_at
  ) THEN RETURN NEW; END IF;
  IF NOT EXISTS (SELECT 1 FROM catalog.topo_media_checkpoints WHERE photo_asset_id=NEW.id OR export_asset_id=NEW.id)
    OR NOT EXISTS (
      SELECT 1 FROM catalog.media_import_asset_verifications verification
      JOIN catalog.media_import_receipts receipt ON receipt.id=verification.import_receipt_id
      WHERE verification.asset_id=NEW.id AND verification.recorded_at=NEW.created_at
        AND receipt.imported_at=NEW.created_at AND receipt.imported_by=NEW.created_by
    ) THEN
    RAISE EXCEPTION 'catalog media asset requires immutable copy evidence'
      USING ERRCODE='23514', CONSTRAINT='catalog_media_asset_checkpoint_required';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER catalog_source_evidence_immutable BEFORE UPDATE OR DELETE ON catalog.source_evidence_verifications
  FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER catalog_source_evidence_reject_truncate BEFORE TRUNCATE ON catalog.source_evidence_verifications
  FOR EACH STATEMENT EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER catalog_source_media_immutable BEFORE UPDATE OR DELETE ON catalog.source_media_checkpoints
  FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER catalog_source_media_reject_truncate BEFORE TRUNCATE ON catalog.source_media_checkpoints
  FOR EACH STATEMENT EXECUTE FUNCTION rockdb.reject_immutable_row_change();
REVOKE ALL ON catalog.source_evidence_verifications, catalog.source_media_checkpoints FROM PUBLIC;
GRANT SELECT ON catalog.source_evidence_verifications, catalog.source_media_checkpoints TO rockdb_api_read;
GRANT SELECT, INSERT ON catalog.source_evidence_verifications, catalog.source_media_checkpoints TO rockdb_api_write;
GRANT SELECT ON catalog.source_media_checkpoints TO rockdb_reconciliation;
REVOKE ALL ON FUNCTION catalog.validate_source_evidence_verification(), catalog.validate_source_media_checkpoint() FROM PUBLIC;
