-- Catalog media had not shipped before this boundary. Refuse to reinterpret
-- any pre-release object keys or topo rows as Catalog-owned verified copies.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM catalog.media_assets)
     OR EXISTS (SELECT 1 FROM catalog.topos)
     OR EXISTS (SELECT 1 FROM catalog.topo_lines)
     OR EXISTS (
       SELECT 1
       FROM catalog.publication_proposals AS proposal
       CROSS JOIN LATERAL jsonb_array_elements(
         CASE
           WHEN jsonb_typeof(proposal.payload->'changes') = 'array'
             THEN proposal.payload->'changes'
           ELSE '[]'::jsonb
         END
       ) AS change(value)
       WHERE change.value->>'entityKind' = 'TOPO'
     ) THEN
    RAISE EXCEPTION
      '022_catalog_media_import requires an empty pre-release Catalog media/topo ledger; explicit verified proposal replay is required';
  END IF;
END;
$$;

INSERT INTO iam.permissions (key, description)
VALUES (
  'catalog.media_import',
  'Import and verify immutable source media into Catalog-owned object storage'
)
ON CONFLICT (key) DO NOTHING;

INSERT INTO iam.role_permissions (role_id, permission_key)
SELECT roles.id, 'catalog.media_import'
FROM iam.roles AS roles
WHERE roles.application_key = 'catalog'
  AND roles.key IN ('curator', 'admin')
ON CONFLICT DO NOTHING;

CREATE TYPE catalog.media_import_asset_role AS ENUM (
  'ROCKDEV_PHOTO',
  'DRAWPILE_TOPO_PNG'
);

ALTER TABLE catalog.media_assets
  DROP COLUMN rights_statement,
  ADD COLUMN canonical_pixel_sha256 text NOT NULL
    CHECK (canonical_pixel_sha256 ~ '^[a-f0-9]{64}$'),
  ADD COLUMN pixel_decoder_sha256 text NOT NULL
    CHECK (pixel_decoder_sha256 ~ '^[a-f0-9]{64}$'),
  ADD CONSTRAINT catalog_media_asset_catalog_object_key CHECK (
    object_key = 'catalog/sha256/' || left(sha256, 2) || '/' || sha256
  ),
  ADD CONSTRAINT catalog_media_asset_raster_shape CHECK (
    width IS NOT NULL
    AND height IS NOT NULL
    AND mime_type IN ('image/jpeg', 'image/png', 'image/webp')
  );

CREATE TRIGGER catalog_media_asset_immutable
BEFORE UPDATE OR DELETE ON catalog.media_assets
FOR EACH ROW EXECUTE FUNCTION catalog.reject_immutable_row_change();

CREATE TRIGGER catalog_media_asset_reject_truncate
BEFORE TRUNCATE ON catalog.media_assets
FOR EACH STATEMENT EXECUTE FUNCTION catalog.reject_immutable_row_change();

CREATE TABLE catalog.media_import_receipts (
  id uuid PRIMARY KEY,
  proposal_id uuid NOT NULL UNIQUE
    REFERENCES catalog.publication_proposals(id) ON DELETE RESTRICT,
  schema_version integer NOT NULL CHECK (schema_version = 1),
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 255),
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  result jsonb NOT NULL CHECK (jsonb_typeof(result) = 'object'),
  result_sha256 text NOT NULL CHECK (result_sha256 ~ '^[a-f0-9]{64}$'),
  imported_by uuid NOT NULL REFERENCES iam.users(id) ON DELETE RESTRICT,
  imported_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (proposal_id, idempotency_key),
  UNIQUE (id, proposal_id)
);

CREATE TRIGGER catalog_media_import_receipt_immutable
BEFORE UPDATE OR DELETE ON catalog.media_import_receipts
FOR EACH ROW EXECUTE FUNCTION catalog.reject_immutable_row_change();

CREATE TRIGGER catalog_media_import_receipt_reject_truncate
BEFORE TRUNCATE ON catalog.media_import_receipts
FOR EACH STATEMENT EXECUTE FUNCTION catalog.reject_immutable_row_change();

CREATE TABLE catalog.rockdev_topo_media_checkpoints (
  id uuid PRIMARY KEY,
  import_receipt_id uuid NOT NULL,
  proposal_id uuid NOT NULL REFERENCES catalog.publication_proposals(id) ON DELETE RESTRICT,
  topo_local_ref text NOT NULL CHECK (length(topo_local_ref) BETWEEN 1 AND 255),
  source_snapshot_id uuid NOT NULL
    REFERENCES rockdev.promotion_snapshots(id) ON DELETE RESTRICT,
  protected_photo_id uuid NOT NULL
    REFERENCES rockdev.protected_photos(id) ON DELETE RESTRICT,
  photo_source_blob_id uuid NOT NULL
    REFERENCES rockdev.media_blobs(id) ON DELETE RESTRICT,
  drawing_document_id uuid NOT NULL
    REFERENCES rockdev.drawing_documents(id) ON DELETE RESTRICT,
  drawing_export_bundle_id uuid NOT NULL
    REFERENCES rockdev.drawing_export_bundles(id) ON DELETE RESTRICT,
  drawing_export_artifact_id uuid NOT NULL
    REFERENCES rockdev.drawing_export_artifacts(id) ON DELETE RESTRICT,
  photo_asset_id uuid NOT NULL REFERENCES catalog.media_assets(id) ON DELETE RESTRICT,
  export_asset_id uuid NOT NULL REFERENCES catalog.media_assets(id) ON DELETE RESTRICT,
  photo_blob_sha256 text NOT NULL CHECK (photo_blob_sha256 ~ '^[a-f0-9]{64}$'),
  background_pixel_sha256 text NOT NULL
    CHECK (background_pixel_sha256 ~ '^[a-f0-9]{64}$'),
  export_bundle_sha256 text NOT NULL CHECK (export_bundle_sha256 ~ '^[a-f0-9]{64}$'),
  export_manifest_sha256 text NOT NULL CHECK (export_manifest_sha256 ~ '^[a-f0-9]{64}$'),
  export_artifact_sha256 text NOT NULL CHECK (export_artifact_sha256 ~ '^[a-f0-9]{64}$'),
  line_mapping_sha256 text NOT NULL CHECK (line_mapping_sha256 ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (proposal_id, topo_local_ref),
  UNIQUE (import_receipt_id, topo_local_ref),
  UNIQUE (id, import_receipt_id),
  UNIQUE (id, proposal_id),
  FOREIGN KEY (import_receipt_id, proposal_id)
    REFERENCES catalog.media_import_receipts(id, proposal_id) ON DELETE RESTRICT
);

CREATE INDEX catalog_topo_media_checkpoint_photo_source_idx
ON catalog.rockdev_topo_media_checkpoints (photo_source_blob_id);

CREATE TABLE catalog.rockdev_topo_line_evidence (
  checkpoint_id uuid NOT NULL
    REFERENCES catalog.rockdev_topo_media_checkpoints(id) ON DELETE RESTRICT,
  rockdev_line_id uuid NOT NULL REFERENCES rockdev.topo_lines(id) ON DELETE RESTRICT,
  semantic_layer_id uuid NOT NULL,
  drawpile_layer_id bigint NOT NULL CHECK (drawpile_layer_id BETWEEN 1 AND 8388607),
  problem_reference_kind text NOT NULL
    CHECK (problem_reference_kind IN ('SOURCE', 'CATALOG')),
  problem_source_local_ref text
    CHECK (
      problem_source_local_ref IS NULL
      OR length(problem_source_local_ref) BETWEEN 1 AND 255
    ),
  problem_catalog_entity_id uuid,
  label text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 120),
  sort_order integer NOT NULL CHECK (sort_order BETWEEN 0 AND 999),
  PRIMARY KEY (checkpoint_id, rockdev_line_id),
  UNIQUE (checkpoint_id, semantic_layer_id),
  UNIQUE (checkpoint_id, drawpile_layer_id),
  UNIQUE (checkpoint_id, sort_order),
  CHECK (
    (
      problem_reference_kind = 'SOURCE'
      AND problem_source_local_ref IS NOT NULL
      AND problem_catalog_entity_id IS NULL
    )
    OR
    (
      problem_reference_kind = 'CATALOG'
      AND problem_source_local_ref IS NULL
      AND problem_catalog_entity_id IS NOT NULL
    )
  )
);

-- A Catalog asset is content-deduplicated, but every proposal import has its
-- own verified copy request and receipt. Keep that proposal-specific evidence
-- instead of silently treating the asset's first receipt as proof for reuse.
CREATE TABLE catalog.media_import_asset_verifications (
  checkpoint_id uuid NOT NULL,
  import_receipt_id uuid NOT NULL,
  media_role catalog.media_import_asset_role NOT NULL,
  asset_id uuid NOT NULL REFERENCES catalog.media_assets(id) ON DELETE RESTRICT,
  schema_version integer NOT NULL CHECK (schema_version = 1),
  rights_statement text NOT NULL
    CHECK (length(btrim(rights_statement)) BETWEEN 1 AND 2_000),
  copy_request jsonb NOT NULL CHECK (jsonb_typeof(copy_request) = 'object'),
  copy_request_sha256 text NOT NULL
    CHECK (copy_request_sha256 ~ '^[a-f0-9]{64}$'),
  copy_receipt jsonb NOT NULL CHECK (jsonb_typeof(copy_receipt) = 'object'),
  copy_receipt_sha256 text NOT NULL UNIQUE
    CHECK (copy_receipt_sha256 ~ '^[a-f0-9]{64}$'),
  copy_verifier_id text NOT NULL
    CHECK (
      length(copy_verifier_id) BETWEEN 1 AND 255
      AND copy_verifier_id ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$'
    ),
  verified_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (checkpoint_id, media_role),
  UNIQUE (copy_request_sha256),
  FOREIGN KEY (checkpoint_id, import_receipt_id)
    REFERENCES catalog.rockdev_topo_media_checkpoints(id, import_receipt_id)
    ON DELETE RESTRICT,
  CHECK (verified_at <= recorded_at)
);

CREATE OR REPLACE FUNCTION catalog.length_prefixed_utf8(value text)
RETURNS text
LANGUAGE sql
IMMUTABLE
STRICT
AS $$
  SELECT octet_length(convert_to(value, 'UTF8'))::text || ':' || value;
$$;

CREATE OR REPLACE FUNCTION catalog.rockdev_topo_line_evidence_sha256(target_checkpoint_id uuid)
RETURNS text
LANGUAGE sql
STABLE
AS $$
  SELECT encode(
    digest(
      convert_to(
        'TOPOMARE_CATALOG_TOPO_LINE_MAPPING_V1' || E'\n' || coalesce(
          string_agg(
            catalog.length_prefixed_utf8(line.sort_order::text) || '|' ||
            catalog.length_prefixed_utf8(line.rockdev_line_id::text) || '|' ||
            catalog.length_prefixed_utf8(line.semantic_layer_id::text) || '|' ||
            catalog.length_prefixed_utf8(line.drawpile_layer_id::text) || '|' ||
            catalog.length_prefixed_utf8(line.problem_reference_kind) || '|' ||
            catalog.length_prefixed_utf8(coalesce(
              line.problem_source_local_ref,
              line.problem_catalog_entity_id::text
            )) || '|' ||
            catalog.length_prefixed_utf8(line.label),
            E'\n' ORDER BY line.sort_order
          ),
          ''
        ),
        'UTF8'
      ),
      'sha256'
    ),
    'hex'
  )
  FROM catalog.rockdev_topo_line_evidence AS line
  WHERE line.checkpoint_id = target_checkpoint_id;
$$;

-- Match packages/contracts canonicalJson exactly for the strict evidence
-- shapes in this migration: object keys use UTF-8 byte order, arrays retain
-- order, strings use PostgreSQL's JSON encoder, and JSON numbers are emitted
-- without insignificant decimal scale.
CREATE OR REPLACE FUNCTION catalog.canonical_json(value jsonb)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
STRICT
AS $$
DECLARE
  result text;
BEGIN
  CASE jsonb_typeof(value)
    WHEN 'null' THEN
      RETURN 'null';
    WHEN 'boolean' THEN
      RETURN value::text;
    WHEN 'number' THEN
      RETURN trim_scale((value #>> '{}')::numeric)::text;
    WHEN 'string' THEN
      RETURN to_json(value #>> '{}')::text;
    WHEN 'array' THEN
      SELECT '[' || coalesce(
        string_agg(catalog.canonical_json(element.value), ',' ORDER BY element.ordinal),
        ''
      ) || ']'
      INTO result
      FROM jsonb_array_elements(value) WITH ORDINALITY AS element(value, ordinal);
      RETURN result;
    WHEN 'object' THEN
      SELECT '{' || coalesce(
        string_agg(
          to_json(entry.key)::text || ':' || catalog.canonical_json(entry.value),
          ',' ORDER BY entry.key COLLATE "C"
        ),
        ''
      ) || '}'
      INTO result
      FROM jsonb_each(value) AS entry(key, value);
      RETURN result;
    ELSE
      RAISE EXCEPTION 'unsupported JSON value';
  END CASE;
END;
$$;

CREATE OR REPLACE FUNCTION catalog.canonical_json_sha256(value jsonb)
RETURNS text
LANGUAGE sql
IMMUTABLE
STRICT
AS $$
  SELECT encode(
    digest(convert_to(catalog.canonical_json(value), 'UTF8'), 'sha256'),
    'hex'
  );
$$;

CREATE OR REPLACE FUNCTION catalog.deterministic_uuid_v5(domain text, value text)
RETURNS uuid
LANGUAGE plpgsql
IMMUTABLE
STRICT
AS $$
DECLARE
  bytes bytea;
BEGIN
  bytes := digest(
    convert_to(domain, 'UTF8') || decode('00', 'hex') || convert_to(value, 'UTF8'),
    'sha256'
  );
  bytes := set_byte(bytes, 6, (get_byte(bytes, 6) & 15) | 80);
  bytes := set_byte(bytes, 8, (get_byte(bytes, 8) & 63) | 128);
  RETURN encode(substring(bytes FROM 1 FOR 16), 'hex')::uuid;
END;
$$;

-- Acquire the exact source rows under the migration owner without granting
-- the API role UPDATE on immutable evidence tables. The blob lock is the
-- shared serialization point with protected-media retention/purge work.
CREATE OR REPLACE FUNCTION catalog.lock_rockdev_media_import_source(
  target_proposal_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, catalog, rockdev
AS $$
BEGIN
  PERFORM proposal.id
  FROM catalog.publication_proposals AS proposal
  WHERE proposal.id = target_proposal_id
  FOR UPDATE;

  PERFORM submission.id
  FROM rockdev.catalog_submissions AS submission
  WHERE submission.proposal_id = target_proposal_id
  ORDER BY submission.id
  FOR UPDATE;

  PERFORM snapshot.id
  FROM rockdev.catalog_submissions AS submission
  JOIN rockdev.promotion_snapshots AS snapshot ON snapshot.id = submission.snapshot_id
  WHERE submission.proposal_id = target_proposal_id
  ORDER BY snapshot.id
  FOR UPDATE OF snapshot;

  PERFORM snapshot_blob.snapshot_id
  FROM rockdev.catalog_submissions AS submission
  JOIN rockdev.promotion_snapshot_blobs AS snapshot_blob
    ON snapshot_blob.snapshot_id = submission.snapshot_id
  WHERE submission.proposal_id = target_proposal_id
  ORDER BY snapshot_blob.blob_id
  FOR UPDATE OF snapshot_blob;

  PERFORM snapshot_export.snapshot_id
  FROM rockdev.catalog_submissions AS submission
  JOIN rockdev.promotion_snapshot_exports AS snapshot_export
    ON snapshot_export.snapshot_id = submission.snapshot_id
  WHERE submission.proposal_id = target_proposal_id
  ORDER BY snapshot_export.drawing_export_bundle_id
  FOR UPDATE OF snapshot_export;

  PERFORM blob.id
  FROM rockdev.catalog_submissions AS submission
  JOIN rockdev.promotion_snapshot_blobs AS snapshot_blob
    ON snapshot_blob.snapshot_id = submission.snapshot_id
  JOIN rockdev.media_blobs AS blob ON blob.id = snapshot_blob.blob_id
  WHERE submission.proposal_id = target_proposal_id
  ORDER BY blob.id
  FOR UPDATE OF blob;

  PERFORM photo.id
  FROM rockdev.catalog_submissions AS submission
  JOIN rockdev.promotion_snapshot_blobs AS snapshot_blob
    ON snapshot_blob.snapshot_id = submission.snapshot_id
  JOIN rockdev.protected_photos AS photo ON photo.blob_id = snapshot_blob.blob_id
  WHERE submission.proposal_id = target_proposal_id
  ORDER BY photo.id
  FOR UPDATE OF photo;

  PERFORM document.id
  FROM rockdev.catalog_submissions AS submission
  JOIN rockdev.promotion_snapshot_exports AS snapshot_export
    ON snapshot_export.snapshot_id = submission.snapshot_id
  JOIN rockdev.drawing_export_bundles AS bundle
    ON bundle.id = snapshot_export.drawing_export_bundle_id
  JOIN rockdev.drawing_documents AS document
    ON document.id = bundle.drawing_document_id
  WHERE submission.proposal_id = target_proposal_id
  ORDER BY document.id
  FOR UPDATE OF document;

  PERFORM job.id
  FROM rockdev.catalog_submissions AS submission
  JOIN rockdev.promotion_snapshot_exports AS snapshot_export
    ON snapshot_export.snapshot_id = submission.snapshot_id
  JOIN rockdev.drawing_export_bundles AS bundle
    ON bundle.id = snapshot_export.drawing_export_bundle_id
  JOIN rockdev.drawing_export_jobs AS job ON job.id = bundle.export_job_id
  WHERE submission.proposal_id = target_proposal_id
  ORDER BY job.id
  FOR UPDATE OF job;

  PERFORM bundle.id
  FROM rockdev.catalog_submissions AS submission
  JOIN rockdev.promotion_snapshot_exports AS snapshot_export
    ON snapshot_export.snapshot_id = submission.snapshot_id
  JOIN rockdev.drawing_export_bundles AS bundle
    ON bundle.id = snapshot_export.drawing_export_bundle_id
  WHERE submission.proposal_id = target_proposal_id
  ORDER BY bundle.id
  FOR UPDATE OF bundle;

  PERFORM artifact.id
  FROM rockdev.catalog_submissions AS submission
  JOIN rockdev.promotion_snapshot_exports AS snapshot_export
    ON snapshot_export.snapshot_id = submission.snapshot_id
  JOIN rockdev.drawing_export_artifacts AS artifact
    ON artifact.bundle_id = snapshot_export.drawing_export_bundle_id
  WHERE submission.proposal_id = target_proposal_id
  ORDER BY artifact.id
  FOR UPDATE OF artifact;

  PERFORM mapping.bundle_id
  FROM rockdev.catalog_submissions AS submission
  JOIN rockdev.promotion_snapshot_exports AS snapshot_export
    ON snapshot_export.snapshot_id = submission.snapshot_id
  JOIN rockdev.drawing_export_line_mappings AS mapping
    ON mapping.bundle_id = snapshot_export.drawing_export_bundle_id
  WHERE submission.proposal_id = target_proposal_id
  ORDER BY mapping.bundle_id, mapping.semantic_layer_id
  FOR UPDATE OF mapping;

  PERFORM line.id
  FROM rockdev.catalog_submissions AS submission
  JOIN rockdev.promotion_snapshot_exports AS snapshot_export
    ON snapshot_export.snapshot_id = submission.snapshot_id
  JOIN rockdev.drawing_export_line_mappings AS mapping
    ON mapping.bundle_id = snapshot_export.drawing_export_bundle_id
  JOIN rockdev.topo_lines AS line ON line.id = mapping.line_id
  WHERE submission.proposal_id = target_proposal_id
  ORDER BY line.id
  FOR UPDATE OF line;
END;
$$;

REVOKE ALL ON FUNCTION catalog.lock_rockdev_media_import_source(uuid) FROM PUBLIC;

CREATE TRIGGER catalog_topo_media_checkpoint_immutable
BEFORE UPDATE OR DELETE ON catalog.rockdev_topo_media_checkpoints
FOR EACH ROW EXECUTE FUNCTION catalog.reject_immutable_row_change();

CREATE TRIGGER catalog_topo_media_checkpoint_reject_truncate
BEFORE TRUNCATE ON catalog.rockdev_topo_media_checkpoints
FOR EACH STATEMENT EXECUTE FUNCTION catalog.reject_immutable_row_change();

CREATE TRIGGER catalog_topo_line_evidence_immutable
BEFORE UPDATE OR DELETE ON catalog.rockdev_topo_line_evidence
FOR EACH ROW EXECUTE FUNCTION catalog.reject_immutable_row_change();

CREATE TRIGGER catalog_topo_line_evidence_reject_truncate
BEFORE TRUNCATE ON catalog.rockdev_topo_line_evidence
FOR EACH STATEMENT EXECUTE FUNCTION catalog.reject_immutable_row_change();

CREATE TRIGGER catalog_media_import_asset_verification_immutable
BEFORE UPDATE OR DELETE ON catalog.media_import_asset_verifications
FOR EACH ROW EXECUTE FUNCTION catalog.reject_immutable_row_change();

CREATE TRIGGER catalog_media_import_asset_verification_reject_truncate
BEFORE TRUNCATE ON catalog.media_import_asset_verifications
FOR EACH STATEMENT EXECUTE FUNCTION catalog.reject_immutable_row_change();

CREATE OR REPLACE FUNCTION catalog.validate_rockdev_topo_media_checkpoint()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  proposal catalog.publication_proposals%ROWTYPE;
  topo_change jsonb;
  expected_line_count integer;
BEGIN
  SELECT * INTO proposal
  FROM catalog.publication_proposals
  WHERE id = NEW.proposal_id;

  IF proposal.source_system <> 'ROCKDEV'::catalog.proposal_source
     OR proposal.state NOT IN ('SUBMITTED', 'IN_REVIEW') THEN
    RAISE EXCEPTION 'media checkpoint requires a reviewable Rockdev proposal'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_media_checkpoint_rockdev_proposal';
  END IF;

  SELECT change.value INTO topo_change
  FROM jsonb_array_elements(proposal.payload->'changes') AS change(value)
  WHERE change.value->>'entityKind' = 'TOPO'
    AND change.value->>'localRef' = NEW.topo_local_ref;

  IF topo_change IS NULL
     OR topo_change->>'photoBlobSha256' <> NEW.photo_blob_sha256
     OR topo_change->>'backgroundPixelSha256' <> NEW.background_pixel_sha256
     OR topo_change->>'exportBundleSha256' <> NEW.export_bundle_sha256
     OR topo_change->>'drawingDocumentId' <> NEW.drawing_document_id::text
     OR topo_change->>'drawingExportBundleId' <> NEW.drawing_export_bundle_id::text THEN
    RAISE EXCEPTION 'media checkpoint does not match the immutable proposal topo'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_media_checkpoint_proposal_match';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM rockdev.catalog_submissions AS submission
    JOIN rockdev.promotion_snapshots AS snapshot
      ON snapshot.id = submission.snapshot_id
    JOIN rockdev.promotion_snapshot_blobs AS snapshot_blob
      ON snapshot_blob.snapshot_id = submission.snapshot_id
     AND snapshot_blob.blob_id = NEW.photo_source_blob_id
    JOIN rockdev.promotion_snapshot_exports AS snapshot_export
      ON snapshot_export.snapshot_id = submission.snapshot_id
     AND snapshot_export.drawing_export_bundle_id = NEW.drawing_export_bundle_id
    WHERE submission.proposal_id = NEW.proposal_id
      AND submission.snapshot_id = NEW.source_snapshot_id
      AND snapshot.canonical_payload->'envelope' = proposal.payload
      AND snapshot.canonical_payload->>'snapshotId' = snapshot.id::text
  ) THEN
    RAISE EXCEPTION 'media checkpoint source is not sealed by the submitted Rockdev snapshot'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_media_checkpoint_snapshot_evidence';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM rockdev.protected_photos AS photo
    JOIN rockdev.media_blobs AS blob ON blob.id = photo.blob_id
    JOIN rockdev.drawing_documents AS document
      ON document.photo_id = photo.id
     AND document.background_blob_id = blob.id
    JOIN rockdev.drawing_export_bundles AS bundle
      ON bundle.drawing_document_id = document.id
    JOIN rockdev.drawing_export_artifacts AS artifact
      ON artifact.bundle_id = bundle.id
     AND artifact.kind = 'PNG'
    JOIN catalog.media_assets AS photo_asset ON photo_asset.id = NEW.photo_asset_id
    JOIN catalog.media_assets AS export_asset ON export_asset.id = NEW.export_asset_id
    WHERE photo.id = NEW.protected_photo_id
      AND blob.id = NEW.photo_source_blob_id
      AND document.id = NEW.drawing_document_id
      AND bundle.id = NEW.drawing_export_bundle_id
      AND artifact.id = NEW.drawing_export_artifact_id
      AND photo.deleted_at IS NULL
      AND blob.purged_at IS NULL
      AND photo.freeze_state = 'FROZEN'
      AND blob.sha256 = NEW.photo_blob_sha256
      AND photo.canonical_pixel_sha256 = NEW.background_pixel_sha256
      AND document.background_pixel_sha256 = NEW.background_pixel_sha256
      AND bundle.background_blob_sha256 = NEW.photo_blob_sha256
      AND bundle.background_pixel_sha256 = NEW.background_pixel_sha256
      AND bundle.bundle_sha256 = NEW.export_bundle_sha256
      AND bundle.manifest_sha256 = NEW.export_manifest_sha256
      AND artifact.sha256 = NEW.export_artifact_sha256
      AND rockdev.export_bundle_is_promotion_usable(bundle.id)
      AND photo_asset.sha256 = blob.sha256
      AND photo_asset.byte_size = blob.byte_size
      AND photo_asset.mime_type = blob.mime_type
      AND photo_asset.width = blob.width
      AND photo_asset.height = blob.height
      AND photo_asset.canonical_pixel_sha256 = photo.canonical_pixel_sha256
      AND photo_asset.pixel_decoder_sha256 = photo.pixel_decoder_sha256
      AND export_asset.sha256 = artifact.sha256
      AND export_asset.byte_size = artifact.byte_size
      AND export_asset.mime_type = artifact.mime_type
  ) THEN
    RAISE EXCEPTION 'media checkpoint does not match verified source and Catalog copies'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_media_checkpoint_verified_objects';
  END IF;

  IF jsonb_typeof(topo_change->'lines') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'media checkpoint proposal lines must be a non-empty array'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_media_checkpoint_line_mapping';
  END IF;

  expected_line_count := jsonb_array_length(topo_change->'lines');
  IF expected_line_count < 1
     OR (SELECT count(*) FROM catalog.rockdev_topo_line_evidence
         WHERE checkpoint_id = NEW.id) <> expected_line_count
     OR NEW.line_mapping_sha256
          <> catalog.rockdev_topo_line_evidence_sha256(NEW.id)
     OR EXISTS (
       SELECT 1
       FROM jsonb_array_elements(topo_change->'lines') WITH ORDINALITY AS proposed(line, ordinal)
       WHERE NOT EXISTS (
         SELECT 1
         FROM catalog.rockdev_topo_line_evidence AS evidence
         JOIN rockdev.topo_lines AS source_line
           ON source_line.id = evidence.rockdev_line_id
         JOIN rockdev.drawing_export_line_mappings AS mapping
           ON mapping.bundle_id = NEW.drawing_export_bundle_id
          AND mapping.line_id = source_line.id
          AND mapping.semantic_layer_id = evidence.semantic_layer_id
          AND mapping.drawpile_layer_id = evidence.drawpile_layer_id
         WHERE evidence.checkpoint_id = NEW.id
           AND evidence.sort_order = proposed.ordinal - 1
           AND evidence.semantic_layer_id::text = proposed.line->>'layerId'
           AND evidence.label = proposed.line->>'label'
           AND source_line.drawing_document_id = NEW.drawing_document_id
           AND source_line.semantic_layer_id = evidence.semantic_layer_id
           AND source_line.drawpile_layer_id = evidence.drawpile_layer_id
           AND source_line.label = evidence.label
           AND source_line.state = 'ACTIVE'
           AND (
             (
               proposed.line#>>'{problem,kind}' = 'SOURCE'
               AND evidence.problem_reference_kind = 'SOURCE'
               AND evidence.problem_source_local_ref = proposed.line#>>'{problem,localRef}'
             )
             OR
             (
               proposed.line#>>'{problem,kind}' = 'CATALOG'
               AND evidence.problem_reference_kind = 'CATALOG'
               AND evidence.problem_catalog_entity_id::text = proposed.line#>>'{problem,catalogEntityId}'
             )
           )
       )
     ) THEN
    RAISE EXCEPTION 'media checkpoint line evidence is not the exact proposal/export mapping'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_media_checkpoint_line_mapping';
  END IF;

  RETURN NEW;
END;
$$;

CREATE CONSTRAINT TRIGGER catalog_topo_media_checkpoint_valid
AFTER INSERT ON catalog.rockdev_topo_media_checkpoints
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION catalog.validate_rockdev_topo_media_checkpoint();

CREATE OR REPLACE FUNCTION catalog.validate_media_import_asset_verification()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  checkpoint catalog.rockdev_topo_media_checkpoints%ROWTYPE;
  import_receipt catalog.media_import_receipts%ROWTYPE;
  asset catalog.media_assets%ROWTYPE;
  source_object jsonb;
  expected_request_id uuid;
  expected_request jsonb;
  expected_receipt jsonb;
  parsed_verified_at timestamptz;
BEGIN
  SELECT * INTO checkpoint
  FROM catalog.rockdev_topo_media_checkpoints
  WHERE id = NEW.checkpoint_id
    AND import_receipt_id = NEW.import_receipt_id;

  SELECT * INTO import_receipt
  FROM catalog.media_import_receipts
  WHERE id = NEW.import_receipt_id;

  SELECT * INTO asset
  FROM catalog.media_assets
  WHERE id = NEW.asset_id;

  expected_request_id := catalog.deterministic_uuid_v5(
    CASE NEW.media_role
      WHEN 'ROCKDEV_PHOTO' THEN 'catalog-media-photo-copy-v1'
      WHEN 'DRAWPILE_TOPO_PNG' THEN 'catalog-media-export-copy-v1'
    END,
    checkpoint.proposal_id::text || ':' || import_receipt.request_sha256 || ':' ||
      checkpoint.topo_local_ref
  );

  IF NEW.media_role = 'ROCKDEV_PHOTO' THEN
    SELECT jsonb_build_object(
      'kind', 'ROCKDEV_PHOTO',
      'protectedPhotoId', checkpoint.protected_photo_id::text,
      'blobId', blob.id::text,
      'objectKey', blob.object_key,
      'sha256', blob.sha256,
      'byteSize', blob.byte_size,
      'mimeType', blob.mime_type,
      'width', blob.width,
      'height', blob.height,
      'canonicalPixelSha256', photo.canonical_pixel_sha256,
      'pixelDecoderSha256', photo.pixel_decoder_sha256
    ) INTO source_object
    FROM rockdev.media_blobs AS blob
    JOIN rockdev.protected_photos AS photo
      ON photo.id = checkpoint.protected_photo_id
     AND photo.blob_id = blob.id
    WHERE blob.id = checkpoint.photo_source_blob_id;
  ELSE
    SELECT jsonb_build_object(
      'kind', 'DRAWPILE_TOPO_PNG',
      'drawingDocumentId', checkpoint.drawing_document_id::text,
      'drawingExportBundleId', checkpoint.drawing_export_bundle_id::text,
      'exportArtifactId', checkpoint.drawing_export_artifact_id::text,
      'objectKey', artifact.object_key,
      'sha256', artifact.sha256,
      'byteSize', artifact.byte_size,
      'mimeType', artifact.mime_type,
      'exportBundleSha256', bundle.bundle_sha256,
      'exportManifestSha256', bundle.manifest_sha256,
      'lineMappingSha256', checkpoint.line_mapping_sha256
    ) INTO source_object
    FROM rockdev.drawing_export_bundles AS bundle
    JOIN rockdev.drawing_export_artifacts AS artifact
      ON artifact.id = checkpoint.drawing_export_artifact_id
     AND artifact.bundle_id = bundle.id
     AND artifact.kind = 'PNG'
    WHERE bundle.id = checkpoint.drawing_export_bundle_id;
  END IF;

  expected_request := jsonb_build_object(
    'schemaVersion', NEW.schema_version,
    'requestId', expected_request_id::text,
    'proposalId', checkpoint.proposal_id::text,
    'topoLocalRef', checkpoint.topo_local_ref,
    'source', source_object
  );

  IF jsonb_typeof(NEW.copy_receipt->'verifiedAt') IS DISTINCT FROM 'string' THEN
    RAISE EXCEPTION 'media verification receipt has no verifiedAt timestamp'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_media_import_asset_verification_binding';
  END IF;

  BEGIN
    parsed_verified_at := (NEW.copy_receipt->>'verifiedAt')::timestamptz;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'media verification receipt verifiedAt is not a timestamp'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_media_import_asset_verification_binding';
  END;

  expected_receipt := jsonb_build_object(
    'schemaVersion', NEW.schema_version,
    'requestId', expected_request_id::text,
    'requestSha256', NEW.copy_request_sha256,
    'catalogObjectKey', asset.object_key,
    'sha256', asset.sha256,
    'byteSize', asset.byte_size,
    'mimeType', asset.mime_type,
    'width', asset.width,
    'height', asset.height,
    'canonicalPixelSha256', asset.canonical_pixel_sha256,
    'pixelDecoderSha256', asset.pixel_decoder_sha256,
    'verifierId', NEW.copy_verifier_id,
    'verifiedAt', NEW.copy_receipt->'verifiedAt',
    'receiptSha256', NEW.copy_receipt_sha256
  );

  IF checkpoint.id IS NULL
     OR import_receipt.id IS NULL
     OR asset.id IS NULL
     OR source_object IS NULL
     OR length(source_object->>'objectKey') NOT BETWEEN 1 AND 1_000
     OR source_object->>'objectKey' !~ '^[A-Za-z0-9][A-Za-z0-9._/-]*$'
     OR EXISTS (
       SELECT 1
       FROM unnest(string_to_array(source_object->>'objectKey', '/')) AS segment(value)
       WHERE segment.value IN ('', '.', '..')
     )
     OR NEW.copy_request IS DISTINCT FROM expected_request
     OR NEW.copy_request_sha256
          <> catalog.canonical_json_sha256(NEW.copy_request)
     OR NEW.copy_receipt IS DISTINCT FROM expected_receipt
     OR NEW.copy_receipt_sha256
          <> catalog.canonical_json_sha256(NEW.copy_receipt - 'receiptSha256')
     OR parsed_verified_at IS DISTINCT FROM NEW.verified_at
     OR NEW.copy_receipt->>'verifiedAt' IS DISTINCT FROM to_char(
       NEW.verified_at AT TIME ZONE 'UTC',
       'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
     )
     OR NEW.recorded_at IS DISTINCT FROM import_receipt.imported_at
     OR NEW.verified_at > NEW.recorded_at
     OR (NEW.media_role = 'ROCKDEV_PHOTO'
         AND NEW.asset_id <> checkpoint.photo_asset_id)
     OR (NEW.media_role = 'DRAWPILE_TOPO_PNG'
         AND (NEW.asset_id <> checkpoint.export_asset_id OR asset.mime_type <> 'image/png')) THEN
    RAISE EXCEPTION 'media verification is not the exact source request and Catalog receipt'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_media_import_asset_verification_binding';
  END IF;

  RETURN NEW;
END;
$$;

CREATE CONSTRAINT TRIGGER catalog_media_import_asset_verification_valid
AFTER INSERT ON catalog.media_import_asset_verifications
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION catalog.validate_media_import_asset_verification();

CREATE OR REPLACE FUNCTION catalog.validate_media_import_receipt()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  proposal catalog.publication_proposals%ROWTYPE;
  parsed_imported_at timestamptz;
  expected_checkpoints jsonb;
  expected_import_request jsonb;
  expected_result jsonb;
BEGIN
  SELECT * INTO proposal
  FROM catalog.publication_proposals
  WHERE id = NEW.proposal_id;

  IF proposal.source_system <> 'ROCKDEV'::catalog.proposal_source
     OR proposal.state NOT IN ('SUBMITTED', 'IN_REVIEW') THEN
    RAISE EXCEPTION 'media receipt requires a reviewable Rockdev proposal'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_media_import_receipt_binding';
  END IF;

  IF NEW.imported_at < proposal.submitted_at
     OR NEW.imported_at > clock_timestamp() + interval '1 minute'
     OR jsonb_typeof(NEW.result->'importedAt') IS DISTINCT FROM 'string' THEN
    RAISE EXCEPTION 'media receipt has an invalid import timestamp'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_media_import_receipt_binding';
  END IF;

  BEGIN
    parsed_imported_at := (NEW.result->>'importedAt')::timestamptz;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'media receipt importedAt is not a timestamp'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_media_import_receipt_binding';
  END;

  IF parsed_imported_at IS DISTINCT FROM NEW.imported_at THEN
    RAISE EXCEPTION 'media receipt importedAt does not match imported_at'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_media_import_receipt_binding';
  END IF;

  IF NEW.result->>'importedAt' IS DISTINCT FROM to_char(
    NEW.imported_at AT TIME ZONE 'UTC',
    'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
  ) THEN
    RAISE EXCEPTION 'media receipt importedAt is not canonical UTC millisecond ISO-8601'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_media_import_receipt_binding';
  END IF;

  SELECT coalesce(
    jsonb_agg(
      jsonb_build_object(
        'checkpointId', checkpoint.id::text,
        'localRef', checkpoint.topo_local_ref,
        'photoAssetId', checkpoint.photo_asset_id::text,
        'exportAssetId', checkpoint.export_asset_id::text,
        'protectedPhotoId', checkpoint.protected_photo_id::text,
        'photoBlobSha256', checkpoint.photo_blob_sha256,
        'backgroundPixelSha256', checkpoint.background_pixel_sha256,
        'drawingDocumentId', checkpoint.drawing_document_id::text,
        'drawingExportBundleId', checkpoint.drawing_export_bundle_id::text,
        'exportBundleSha256', checkpoint.export_bundle_sha256,
        'exportManifestSha256', checkpoint.export_manifest_sha256,
        'exportArtifactSha256', checkpoint.export_artifact_sha256,
        'lineMappingSha256', checkpoint.line_mapping_sha256,
        'photoRightsStatement', (
          SELECT verification.rights_statement
          FROM catalog.media_import_asset_verifications AS verification
          WHERE verification.checkpoint_id = checkpoint.id
            AND verification.media_role = 'ROCKDEV_PHOTO'
        ),
        'exportRightsStatement', (
          SELECT verification.rights_statement
          FROM catalog.media_import_asset_verifications AS verification
          WHERE verification.checkpoint_id = checkpoint.id
            AND verification.media_role = 'DRAWPILE_TOPO_PNG'
        )
      ) ORDER BY checkpoint.topo_local_ref COLLATE "C"
    ),
    '[]'::jsonb
  ) INTO expected_checkpoints
  FROM catalog.rockdev_topo_media_checkpoints AS checkpoint
  WHERE checkpoint.import_receipt_id = NEW.id
    AND checkpoint.proposal_id = NEW.proposal_id;

  SELECT jsonb_build_object(
    'proposalId', NEW.proposal_id::text,
    'schemaVersion', NEW.schema_version,
    'idempotencyKey', NEW.idempotency_key,
    'topos', coalesce(
      jsonb_agg(
        jsonb_build_object(
          'localRef', checkpoint.topo_local_ref,
          'photoRightsStatement', photo_verification.rights_statement,
          'exportRightsStatement', export_verification.rights_statement
        ) ORDER BY checkpoint.topo_local_ref COLLATE "C"
      ),
      '[]'::jsonb
    )
  ) INTO expected_import_request
  FROM catalog.rockdev_topo_media_checkpoints AS checkpoint
  JOIN catalog.media_import_asset_verifications AS photo_verification
    ON photo_verification.checkpoint_id = checkpoint.id
   AND photo_verification.media_role = 'ROCKDEV_PHOTO'
  JOIN catalog.media_import_asset_verifications AS export_verification
    ON export_verification.checkpoint_id = checkpoint.id
   AND export_verification.media_role = 'DRAWPILE_TOPO_PNG'
  WHERE checkpoint.import_receipt_id = NEW.id
    AND checkpoint.proposal_id = NEW.proposal_id;

  expected_result := jsonb_build_object(
    'schemaVersion', NEW.schema_version,
    'proposalId', NEW.proposal_id::text,
    'requestSha256', NEW.request_sha256,
    'importedByUserId', NEW.imported_by::text,
    'importedAt', NEW.result->'importedAt',
    'checkpoints', expected_checkpoints
  );

  IF jsonb_array_length(expected_checkpoints) < 1
     OR NEW.result IS DISTINCT FROM expected_result
     OR NEW.request_sha256
          <> catalog.canonical_json_sha256(expected_import_request)
     OR NEW.result_sha256 <> catalog.canonical_json_sha256(NEW.result)
     OR EXISTS (
       SELECT 1
       FROM catalog.rockdev_topo_media_checkpoints AS checkpoint
       WHERE checkpoint.import_receipt_id = NEW.id
         AND (
           NOT EXISTS (
             SELECT 1
             FROM catalog.media_import_asset_verifications AS verification
             WHERE verification.checkpoint_id = checkpoint.id
               AND verification.import_receipt_id = NEW.id
               AND verification.media_role = 'ROCKDEV_PHOTO'
               AND verification.asset_id = checkpoint.photo_asset_id
               AND verification.verified_at >= proposal.submitted_at
               AND verification.verified_at <= NEW.imported_at
           )
           OR NOT EXISTS (
             SELECT 1
             FROM catalog.media_import_asset_verifications AS verification
             WHERE verification.checkpoint_id = checkpoint.id
               AND verification.import_receipt_id = NEW.id
               AND verification.media_role = 'DRAWPILE_TOPO_PNG'
               AND verification.asset_id = checkpoint.export_asset_id
               AND verification.verified_at >= proposal.submitted_at
               AND verification.verified_at <= NEW.imported_at
           )
         )
     ) THEN
    RAISE EXCEPTION 'media receipt is not the exact digest-bound checkpoint result'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_media_import_receipt_binding';
  END IF;

  RETURN NEW;
END;
$$;

CREATE CONSTRAINT TRIGGER catalog_media_import_receipt_valid
AFTER INSERT ON catalog.media_import_receipts
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION catalog.validate_media_import_receipt();

CREATE OR REPLACE FUNCTION catalog.validate_imported_media_asset_is_checkpointed()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM catalog.rockdev_topo_media_checkpoints AS checkpoint
    WHERE checkpoint.photo_asset_id = NEW.id OR checkpoint.export_asset_id = NEW.id
  ) OR NOT EXISTS (
    SELECT 1
    FROM catalog.media_import_asset_verifications AS verification
    JOIN catalog.media_import_receipts AS receipt
      ON receipt.id = verification.import_receipt_id
    WHERE verification.asset_id = NEW.id
      AND verification.recorded_at = NEW.created_at
      AND receipt.imported_by = NEW.created_by
  ) THEN
    RAISE EXCEPTION 'Catalog media asset requires an immutable source checkpoint'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_media_asset_checkpoint_required';
  END IF;
  RETURN NEW;
END;
$$;

CREATE CONSTRAINT TRIGGER catalog_media_asset_checkpoint_required
AFTER INSERT ON catalog.media_assets
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION catalog.validate_imported_media_asset_is_checkpointed();

ALTER TABLE catalog.topos
  ADD COLUMN media_checkpoint_id uuid NOT NULL UNIQUE
    REFERENCES catalog.rockdev_topo_media_checkpoints(id) ON DELETE RESTRICT;

CREATE OR REPLACE FUNCTION catalog.validate_published_topo_media_checkpoint()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  checkpoint catalog.rockdev_topo_media_checkpoints%ROWTYPE;
  current_proposal_id uuid;
BEGIN
  SELECT * INTO checkpoint
  FROM catalog.rockdev_topo_media_checkpoints
  WHERE id = NEW.media_checkpoint_id;

  SELECT version.proposal_id INTO current_proposal_id
  FROM catalog.entities AS entity
  JOIN catalog.entity_versions AS version
    ON version.entity_id = entity.id
   AND version.version = entity.current_version
  WHERE entity.id = NEW.entity_id;

  IF checkpoint.id IS NULL
     OR current_proposal_id IS NULL
     OR checkpoint.proposal_id <> current_proposal_id
     OR checkpoint.photo_asset_id <> NEW.photo_asset_id
     OR checkpoint.export_asset_id <> NEW.export_asset_id
     OR checkpoint.background_pixel_sha256 <> NEW.background_sha256
     OR checkpoint.drawing_document_id <> NEW.drawing_document_id THEN
    RAISE EXCEPTION 'published topo does not match its Catalog media checkpoint'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_topo_media_checkpoint_match';
  END IF;

  IF (SELECT count(*) FROM catalog.topo_lines WHERE topo_entity_id = NEW.entity_id)
       <> (SELECT count(*) FROM catalog.rockdev_topo_line_evidence
           WHERE checkpoint_id = checkpoint.id)
     OR EXISTS (
       SELECT 1
       FROM catalog.rockdev_topo_line_evidence AS evidence
       WHERE evidence.checkpoint_id = checkpoint.id
         AND NOT EXISTS (
           SELECT 1
           FROM catalog.topo_lines AS line
           WHERE line.topo_entity_id = NEW.entity_id
             AND line.layer_id = evidence.semantic_layer_id::text
             AND line.label = evidence.label
             AND line.sort_order = evidence.sort_order
             AND line.problem_entity_id = CASE evidence.problem_reference_kind
               WHEN 'SOURCE' THEN (
                 SELECT link.entity_id
                 FROM catalog.proposal_entity_links AS link
                 WHERE link.proposal_id = checkpoint.proposal_id
                   AND link.source_entity_ref = evidence.problem_source_local_ref
               )
               WHEN 'CATALOG' THEN evidence.problem_catalog_entity_id
             END
         )
     ) THEN
    RAISE EXCEPTION 'published topo lines do not match the Catalog media checkpoint'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_topo_line_checkpoint_match';
  END IF;

  RETURN NEW;
END;
$$;

CREATE CONSTRAINT TRIGGER catalog_published_topo_media_checkpoint_valid
AFTER INSERT OR UPDATE ON catalog.topos
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION catalog.validate_published_topo_media_checkpoint();
