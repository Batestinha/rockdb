-- Companion-backed semantic claims were never deployed. Refuse to reinterpret
-- any such intake as native Mergin evidence: an operator must discard the
-- pre-production ledger or explicitly reconstruct it from immutable upstream
-- project versions before this migration can proceed.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM rockdev.intake_batches
    WHERE provenance_kind = 'ROCKDEV_VERSION_COMPANION_V1'
       OR payload ->> 'provenanceKind' = 'ROCKDEV_VERSION_COMPANION_V1'
  ) THEN
    RAISE EXCEPTION
      '014_mergin_native_geopackage_provenance refuses ROCKDEV_VERSION_COMPANION_V1 history; reconstruct native Mergin GeoPackage provenance before retrying';
  END IF;
END;
$$;

CREATE TYPE rockdev.mergin_source_change_kind AS ENUM (
  'ADDED',
  'UPDATED',
  'UNCHANGED'
);

ALTER TABLE rockdev.intake_batches
  ADD COLUMN version_manifest_sha256 text,
  ADD COLUMN source_geopackage_path text,
  ADD COLUMN source_geopackage_size bigint,
  ADD COLUMN source_geopackage_sha1 text,
  ADD COLUMN source_geopackage_sha256 text,
  ADD COLUMN source_change_kind rockdev.mergin_source_change_kind,
  ADD COLUMN native_changeset_sha256 text;

UPDATE rockdev.intake_batches
SET version_manifest_sha256 = payload ->> 'versionManifestSha256'
WHERE provenance_kind = 'MERGIN_NATIVE_EMPTY_V0';

ALTER TABLE rockdev.intake_batches
  ALTER COLUMN version_manifest_sha256 SET NOT NULL,
  ADD CONSTRAINT rockdev_intake_batch_version_manifest_sha256_check
    CHECK (version_manifest_sha256 ~ '^[a-f0-9]{64}$'),
  ADD CONSTRAINT rockdev_intake_batch_source_geopackage_path_check
    CHECK (source_geopackage_path IS NULL OR source_geopackage_path = 'rockdev.gpkg'),
  ADD CONSTRAINT rockdev_intake_batch_source_geopackage_size_check
    CHECK (source_geopackage_size IS NULL OR source_geopackage_size > 0),
  ADD CONSTRAINT rockdev_intake_batch_source_geopackage_sha1_check
    CHECK (source_geopackage_sha1 IS NULL OR source_geopackage_sha1 ~ '^[a-f0-9]{40}$'),
  ADD CONSTRAINT rockdev_intake_batch_source_geopackage_sha256_check
    CHECK (source_geopackage_sha256 IS NULL OR source_geopackage_sha256 ~ '^[a-f0-9]{64}$'),
  ADD CONSTRAINT rockdev_intake_batch_native_changeset_sha256_check
    CHECK (native_changeset_sha256 IS NULL OR native_changeset_sha256 ~ '^[a-f0-9]{64}$');

ALTER TABLE rockdev.intake_batches
  DROP CONSTRAINT rockdev_intake_batch_provenance_kind_check,
  ADD CONSTRAINT rockdev_intake_batch_provenance_kind_check CHECK (
    coalesce((
      provenance_kind = 'MERGIN_NATIVE_EMPTY_V0'
      AND project_version = 0
      AND outcome = 'APPLIED'
      AND change_count = 0
      AND applied_count = 0
      AND quarantined_count = 0
      AND source_geopackage_path IS NULL
      AND source_geopackage_size IS NULL
      AND source_geopackage_sha1 IS NULL
      AND source_geopackage_sha256 IS NULL
      AND source_change_kind IS NULL
      AND native_changeset_sha256 IS NULL
      AND payload ->> 'schemaVersion' = '1'
      AND payload ->> 'provenanceKind' = provenance_kind
      AND payload ->> 'versionManifestSha256' = version_manifest_sha256
      AND NOT payload ? 'fieldSchemaVersion'
      AND NOT payload ? 'sourceGeoPackagePath'
      AND NOT payload ? 'sourceGeoPackageSize'
      AND NOT payload ? 'sourceGeoPackageSha1'
      AND NOT payload ? 'sourceGeoPackageSha256'
      AND NOT payload ? 'sourceChangeKind'
      AND NOT payload ? 'nativeChangesetSha256'
      AND jsonb_typeof(payload -> 'changes') = 'array'
      AND jsonb_array_length(payload -> 'changes') = 0
    ), false)
    OR
    coalesce((
      provenance_kind = 'MERGIN_NATIVE_GPKG_V1'
      AND project_version > 0
      AND source_geopackage_path = 'rockdev.gpkg'
      AND source_geopackage_size > 0
      AND source_geopackage_sha1 IS NOT NULL
      AND source_geopackage_sha256 IS NOT NULL
      AND source_change_kind IS NOT NULL
      AND payload ->> 'schemaVersion' = '1'
      AND payload ->> 'provenanceKind' = provenance_kind
      AND payload ->> 'versionManifestSha256' = version_manifest_sha256
      AND payload ->> 'fieldSchemaVersion' = field_schema_version
      AND payload ->> 'merginAuthor' = mergin_author
      AND payload ->> 'sourceGeoPackagePath' = source_geopackage_path
      AND payload ->> 'sourceGeoPackageSize' = source_geopackage_size::text
      AND payload ->> 'sourceGeoPackageSha1' = source_geopackage_sha1
      AND payload ->> 'sourceGeoPackageSha256' = source_geopackage_sha256
      AND payload ->> 'sourceChangeKind' = source_change_kind::text
      AND payload ? 'nativeChangesetSha256'
      AND (payload ->> 'nativeChangesetSha256') IS NOT DISTINCT FROM native_changeset_sha256
      AND jsonb_typeof(payload -> 'changes') = 'array'
      AND (
        (
          source_change_kind = 'UPDATED'
          AND native_changeset_sha256 IS NOT NULL
        )
        OR
        (
          source_change_kind = 'ADDED'
          AND native_changeset_sha256 IS NULL
        )
        OR
        (
          source_change_kind = 'UNCHANGED'
          AND native_changeset_sha256 IS NULL
          AND jsonb_array_length(payload -> 'changes') = 0
        )
      )
    ), false)
  );

CREATE OR REPLACE FUNCTION rockdev.protect_mergin_intake_batch()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'reconciled Mergin intake batches cannot be deleted';
  END IF;
  IF OLD.finalized_at IS NOT NULL THEN
    RAISE EXCEPTION 'finalized Mergin intake batches are immutable';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.project_id IS DISTINCT FROM OLD.project_id
     OR NEW.project_version IS DISTINCT FROM OLD.project_version
     OR NEW.field_schema_version IS DISTINCT FROM OLD.field_schema_version
     OR NEW.changeset_sha256 IS DISTINCT FROM OLD.changeset_sha256
     OR NEW.version_manifest_sha256 IS DISTINCT FROM OLD.version_manifest_sha256
     OR NEW.source_geopackage_path IS DISTINCT FROM OLD.source_geopackage_path
     OR NEW.source_geopackage_size IS DISTINCT FROM OLD.source_geopackage_size
     OR NEW.source_geopackage_sha1 IS DISTINCT FROM OLD.source_geopackage_sha1
     OR NEW.source_geopackage_sha256 IS DISTINCT FROM OLD.source_geopackage_sha256
     OR NEW.source_change_kind IS DISTINCT FROM OLD.source_change_kind
     OR NEW.native_changeset_sha256 IS DISTINCT FROM OLD.native_changeset_sha256
     OR NEW.mergin_author IS DISTINCT FROM OLD.mergin_author
     OR NEW.actor_user_id IS DISTINCT FROM OLD.actor_user_id
     OR NEW.payload IS DISTINCT FROM OLD.payload
     OR NEW.provenance_kind IS DISTINCT FROM OLD.provenance_kind
     OR NEW.change_count IS DISTINCT FROM OLD.change_count
     OR NEW.reconciled_at IS DISTINCT FROM OLD.reconciled_at THEN
    RAISE EXCEPTION 'Mergin intake provenance cannot be changed during finalization';
  END IF;
  IF NEW.finalized_at IS NULL THEN
    RAISE EXCEPTION 'Mergin intake finalization must set finalized_at';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION rockdev.advance_mergin_project_cursor()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  registered_project rockdev.mergin_projects%ROWTYPE;
BEGIN
  SELECT * INTO registered_project
  FROM rockdev.mergin_projects
  WHERE id = NEW.project_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'unknown Mergin project %', NEW.project_id;
  END IF;
  IF NOT registered_project.enabled THEN
    RAISE EXCEPTION 'Mergin project % is disabled', NEW.project_id;
  END IF;
  IF NEW.field_schema_version <> registered_project.field_schema_version THEN
    RAISE EXCEPTION 'field schema version does not match registered project';
  END IF;
  IF NEW.payload ->> 'providerNamespace' IS DISTINCT FROM registered_project.provider_namespace
     OR NEW.payload ->> 'upstreamProjectId' IS DISTINCT FROM registered_project.upstream_project_id::text
     OR NEW.payload ->> 'projectPath' IS DISTINCT FROM registered_project.project_path
     OR NEW.payload ->> 'projectVersion' IS DISTINCT FROM NEW.project_version::text
     OR NEW.payload ->> 'versionManifestSha256' IS DISTINCT FROM NEW.version_manifest_sha256
     OR NEW.payload ->> 'merginAuthor' IS DISTINCT FROM NEW.mergin_author THEN
    RAISE EXCEPTION 'Mergin intake payload does not match registered project provenance';
  END IF;
  IF NEW.provenance_kind = 'MERGIN_NATIVE_GPKG_V1'
     AND NEW.payload ->> 'fieldSchemaVersion' IS DISTINCT FROM registered_project.field_schema_version THEN
    RAISE EXCEPTION 'Mergin native GeoPackage field schema does not match registration';
  END IF;
  IF NEW.project_version <> registered_project.last_reconciled_version + 1 THEN
    RAISE EXCEPTION 'Mergin project version gap: expected %, received %',
      registered_project.last_reconciled_version + 1, NEW.project_version;
  END IF;

  IF NEW.provenance_kind = 'MERGIN_NATIVE_EMPTY_V0' THEN
    IF NEW.actor_user_id <> registered_project.registrar_user_id THEN
      RAISE EXCEPTION 'native Mergin v0 baseline actor must be the Topomare project registrar';
    END IF;
  ELSIF NEW.provenance_kind = 'MERGIN_NATIVE_GPKG_V1' THEN
    IF NOT EXISTS (
      SELECT 1
      FROM rockdev.mergin_project_memberships AS membership
      JOIN rockdev.mergin_account_projections AS account
        ON account.mergin_username = membership.mergin_username
       AND account.user_id = membership.user_id
      WHERE membership.project_id = NEW.project_id
        AND membership.mergin_username = NEW.mergin_author
        AND membership.user_id = NEW.actor_user_id
        AND membership.active
        AND account.active
    ) THEN
      RAISE EXCEPTION 'Mergin author has no active project account projection';
    END IF;
  ELSE
    RAISE EXCEPTION 'unsupported Mergin intake provenance kind %', NEW.provenance_kind;
  END IF;

  UPDATE rockdev.mergin_projects
  SET last_reconciled_version = NEW.project_version,
      last_changeset_sha256 = NEW.changeset_sha256,
      last_reconciled_at = NEW.reconciled_at,
      last_reconciled_batch_id = NEW.id
  WHERE id = NEW.project_id;

  RETURN NEW;
END;
$$;
