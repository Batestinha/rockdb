-- Managed topo renders must pass through the same verified Catalog copy
-- boundary as proposal media. The immutable receipt is retained per Catalog
-- version; a caller-supplied PNG digest is never sufficient publication proof.
CREATE TABLE catalog.managed_topo_media_versions(
  link_id uuid NOT NULL REFERENCES catalog.managed_source_links(id) ON DELETE RESTRICT,
  topo_entity_id uuid NOT NULL REFERENCES catalog.topos(entity_id) ON DELETE RESTRICT,
  entity_version integer NOT NULL CHECK(entity_version>0),
  source_revision text NOT NULL CHECK(length(source_revision) BETWEEN 1 AND 255),
  drawing_revision_id uuid NOT NULL,
  drawing_revision_number bigint NOT NULL CHECK(drawing_revision_number>0),
  copy_request jsonb NOT NULL CHECK(jsonb_typeof(copy_request)='object'),
  copy_request_sha256 text NOT NULL CHECK(copy_request_sha256~'^[a-f0-9]{64}$'
    AND copy_request_sha256=catalog.canonical_json_sha256(copy_request)),
  copy_receipt jsonb NOT NULL CHECK(jsonb_typeof(copy_receipt)='object'),
  copy_receipt_sha256 text NOT NULL CHECK(copy_receipt_sha256~'^[a-f0-9]{64}$'
    AND copy_receipt_sha256 IS NOT DISTINCT FROM copy_receipt->>'receiptSha256'
    AND copy_receipt_sha256=catalog.canonical_json_sha256(copy_receipt-'receiptSha256')),
  export_asset_id uuid NOT NULL REFERENCES catalog.media_assets(id) ON DELETE RESTRICT,
  rendered_png_sha256 text NOT NULL CHECK(rendered_png_sha256~'^[a-f0-9]{64}$'),
  verified_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(topo_entity_id,entity_version),
  UNIQUE(link_id,source_revision),
  FOREIGN KEY(topo_entity_id,entity_version)
    REFERENCES catalog.entity_versions(entity_id,version) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  CHECK(copy_receipt->>'requestSha256'=copy_request_sha256),
  CHECK(copy_receipt->>'sha256'=rendered_png_sha256),
  CHECK(copy_request->'source'->>'sha256'=rendered_png_sha256)
);
CREATE TRIGGER catalog_managed_topo_media_versions_immutable
BEFORE UPDATE OR DELETE ON catalog.managed_topo_media_versions
FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();

CREATE OR REPLACE FUNCTION catalog.validate_imported_media_asset_is_checkpointed()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.created_by_service = 'rockdb-media' AND EXISTS (
    SELECT 1 FROM catalog.source_media_checkpoints
    WHERE asset_id=NEW.id AND copied_at=NEW.created_at
  ) THEN RETURN NEW; END IF;
  IF NOT ((EXISTS(SELECT 1 FROM catalog.topo_media_checkpoints checkpoint
      WHERE checkpoint.photo_asset_id=NEW.id OR checkpoint.export_asset_id=NEW.id)
    AND EXISTS(SELECT 1 FROM catalog.media_import_asset_verifications verification
      JOIN catalog.media_import_receipts receipt ON receipt.id=verification.import_receipt_id
      WHERE verification.asset_id=NEW.id AND verification.recorded_at=NEW.created_at
        AND receipt.imported_at=NEW.created_at AND receipt.imported_by=NEW.created_by))
    OR EXISTS(SELECT 1 FROM catalog.managed_topo_media_versions managed
      JOIN catalog.managed_source_links link ON link.id=managed.link_id
      WHERE managed.export_asset_id=NEW.id AND managed.verified_at=NEW.created_at
        AND link.accepted_by=NEW.created_by AND managed.copy_receipt_sha256=managed.copy_receipt->>'receiptSha256')) THEN
    RAISE EXCEPTION 'catalog media asset requires immutable copy evidence'
      USING ERRCODE='23514',CONSTRAINT='catalog_media_asset_checkpoint_required';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION catalog.validate_published_topo_media_checkpoint()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  checkpoint catalog.topo_media_checkpoints%ROWTYPE;
  target_topo catalog.topos%ROWTYPE;
  target_version catalog.entity_versions%ROWTYPE;
  managed_link catalog.managed_source_links%ROWTYPE;
  managed_media catalog.managed_topo_media_versions%ROWTYPE;
  target_entity_id uuid;
  target_entity_ids uuid[];
  invalid boolean;
BEGIN
  IF TG_TABLE_NAME='topos' THEN
    target_entity_ids:=ARRAY[CASE WHEN TG_OP='DELETE' THEN OLD.entity_id ELSE NEW.entity_id END];
  ELSIF TG_TABLE_NAME='entities' THEN
    target_entity_ids:=ARRAY[NEW.id];
  ELSIF TG_TABLE_NAME='entity_versions' THEN
    target_entity_ids:=ARRAY[NEW.entity_id];
  ELSIF TG_OP='UPDATE' AND OLD.topo_entity_id<>NEW.topo_entity_id THEN
    target_entity_ids:=ARRAY[OLD.topo_entity_id,NEW.topo_entity_id];
  ELSE
    target_entity_ids:=ARRAY[CASE WHEN TG_OP='DELETE' THEN OLD.topo_entity_id ELSE NEW.topo_entity_id END];
  END IF;
  FOREACH target_entity_id IN ARRAY target_entity_ids LOOP
    target_topo:=NULL;checkpoint:=NULL;target_version:=NULL;managed_link:=NULL;managed_media:=NULL;
    SELECT * INTO target_topo FROM catalog.topos WHERE entity_id=target_entity_id;
    IF target_topo.entity_id IS NULL THEN CONTINUE; END IF;
    SELECT * INTO checkpoint FROM catalog.topo_media_checkpoints WHERE id=target_topo.media_checkpoint_id;
    SELECT version.* INTO target_version FROM catalog.entities entity
      JOIN catalog.entity_versions version ON version.entity_id=entity.id AND version.version=entity.current_version
      WHERE entity.id=target_topo.entity_id;
    invalid:=checkpoint.id IS NULL
      OR checkpoint.photo_asset_id<>target_topo.photo_asset_id
      OR checkpoint.background_pixel_sha256<>target_topo.background_sha256
      OR checkpoint.drawing_document_id<>target_topo.drawing_document_id
      OR NOT EXISTS(SELECT 1 FROM catalog.proposal_entity_links topo_link
        WHERE topo_link.proposal_id=checkpoint.proposal_id
          AND topo_link.source_entity_ref=checkpoint.topo_local_ref
          AND topo_link.entity_id=target_topo.entity_id);

    IF NOT invalid AND target_version.managed_link_id IS NULL THEN
      invalid:=target_version.proposal_id<>checkpoint.proposal_id
        OR checkpoint.export_asset_id<>target_topo.export_asset_id
        OR (SELECT count(*) FROM catalog.topo_lines WHERE topo_entity_id=target_topo.entity_id)
          <>(SELECT count(*) FROM catalog.topo_line_evidence WHERE checkpoint_id=checkpoint.id)
        OR EXISTS(SELECT 1 FROM catalog.topo_line_evidence evidence
          LEFT JOIN catalog.topo_lines line ON line.topo_entity_id=target_topo.entity_id
            AND line.layer_id=evidence.semantic_layer_id AND line.label=evidence.label AND line.sort_order=evidence.sort_order
          WHERE evidence.checkpoint_id=checkpoint.id AND (line.topo_entity_id IS NULL
            OR (evidence.problem_reference_kind='CATALOG' AND line.problem_entity_id<>evidence.problem_catalog_entity_id)
            OR (evidence.problem_reference_kind='SOURCE' AND NOT EXISTS(SELECT 1 FROM catalog.proposal_entity_links source_link
              WHERE source_link.proposal_id=checkpoint.proposal_id
                AND source_link.source_entity_ref=evidence.problem_source_local_ref
                AND source_link.entity_id=line.problem_entity_id))));
    ELSIF NOT invalid THEN
      SELECT * INTO managed_link FROM catalog.managed_source_links WHERE id=target_version.managed_link_id;
      SELECT * INTO managed_media FROM catalog.managed_topo_media_versions
        WHERE link_id=target_version.managed_link_id AND topo_entity_id=target_topo.entity_id
          AND entity_version<=target_version.version ORDER BY entity_version DESC LIMIT 1;
      invalid:=managed_link.id IS NULL OR managed_link.accepted_proposal_id<>checkpoint.proposal_id
        OR managed_link.topo_entity_id<>target_topo.entity_id
        OR (managed_media.link_id IS NULL AND checkpoint.export_asset_id<>target_topo.export_asset_id)
        OR (managed_media.link_id IS NOT NULL AND (managed_media.export_asset_id<>target_topo.export_asset_id
          OR managed_media.rendered_png_sha256<>target_topo.managed_rendered_png_sha256
          OR managed_media.drawing_revision_id<>target_topo.managed_drawing_revision_id
          OR managed_media.drawing_revision_number<>target_topo.managed_revision_number
          OR managed_media.verified_at<>target_topo.managed_render_verified_at))
        OR (SELECT count(*) FROM catalog.topo_lines WHERE topo_entity_id=target_topo.entity_id)
          <>(SELECT count(*) FROM catalog.managed_problem_mappings mapping
            JOIN catalog.entities entity ON entity.id=mapping.problem_entity_id
            WHERE mapping.link_id=managed_link.id AND entity.state='PUBLISHED')
        OR EXISTS(SELECT 1 FROM catalog.managed_problem_mappings mapping
          JOIN catalog.entities entity ON entity.id=mapping.problem_entity_id AND entity.state='PUBLISHED'
          LEFT JOIN catalog.topo_lines line ON line.topo_entity_id=target_topo.entity_id
            AND line.problem_entity_id=mapping.problem_entity_id AND line.layer_id=mapping.layer_id
            AND line.label=mapping.stable_code AND line.sort_order=mapping.sort_order
          WHERE mapping.link_id=managed_link.id AND line.topo_entity_id IS NULL);
    END IF;
    IF invalid THEN
      RAISE EXCEPTION 'published topo is not bound to exact catalog media evidence'
        USING ERRCODE='23514',CONSTRAINT='catalog_published_topo_media_checkpoint';
    END IF;
  END LOOP;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdb_api_write') THEN
    GRANT SELECT,INSERT ON catalog.managed_topo_media_versions TO rockdb_api_write;
    GRANT UPDATE(export_asset_id) ON catalog.topos TO rockdb_api_write;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdb_api_read') THEN
    GRANT SELECT ON catalog.managed_topo_media_versions TO rockdb_api_read;
  END IF;
END $$;
