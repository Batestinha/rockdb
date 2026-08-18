-- This invariant trigger is shared by Rockdev intake and Catalog evidence
-- checkpoints.  Its FOR SHARE lock must run as the migration owner; otherwise
-- every caller would need UPDATE on rockdev.media_blobs merely to create a
-- reference.  Keep service roles out of that write-capable privilege entirely.
ALTER FUNCTION rockdev.reject_locked_or_purged_media_reference()
  SECURITY DEFINER;
ALTER FUNCTION rockdev.reject_locked_or_purged_media_reference()
  SET search_path = pg_catalog;

-- Aggregate revisions are database-maintained evidence.  Mergin may write the
-- exact intake columns that legitimately fire these triggers, but it must not
-- receive direct UPDATE on development_sites.aggregate_revision (or on every
-- site below a changed area).  Run only the trigger maintenance as the owner.
-- An ownership move changes both aggregates: bump the old site as well as the
-- new one so a snapshot of either site's child set becomes stale.
CREATE OR REPLACE FUNCTION rockdev.bump_site_for_child_change()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  old_site_id uuid;
  new_site_id uuid;
BEGIN
  IF TG_TABLE_NAME = 'scouting_visits' THEN
    new_site_id := NEW.site_id;
    IF TG_OP = 'UPDATE' THEN old_site_id := OLD.site_id; END IF;
  ELSIF TG_TABLE_NAME = 'boulders' THEN
    new_site_id := NEW.site_id;
    IF TG_OP = 'UPDATE' THEN old_site_id := OLD.site_id; END IF;
  ELSIF TG_TABLE_NAME = 'photo_submissions' THEN
    SELECT site_id INTO new_site_id
    FROM rockdev.boulders WHERE id = NEW.boulder_id;
    IF TG_OP = 'UPDATE' THEN
      SELECT site_id INTO old_site_id
      FROM rockdev.boulders WHERE id = OLD.boulder_id;
    END IF;
  ELSIF TG_TABLE_NAME = 'protected_photos' THEN
    SELECT boulder.site_id INTO new_site_id
    FROM rockdev.photo_submissions AS submission
    JOIN rockdev.boulders AS boulder ON boulder.id = submission.boulder_id
    WHERE submission.id = NEW.submission_id;
    IF TG_OP = 'UPDATE' THEN
      SELECT boulder.site_id INTO old_site_id
      FROM rockdev.photo_submissions AS submission
      JOIN rockdev.boulders AS boulder ON boulder.id = submission.boulder_id
      WHERE submission.id = OLD.submission_id;
    END IF;
  ELSIF TG_TABLE_NAME = 'drawing_documents' THEN
    SELECT boulder.site_id INTO new_site_id
    FROM rockdev.protected_photos AS photo
    JOIN rockdev.photo_submissions AS submission ON submission.id = photo.submission_id
    JOIN rockdev.boulders AS boulder ON boulder.id = submission.boulder_id
    WHERE photo.id = NEW.photo_id;
    IF TG_OP = 'UPDATE' THEN
      SELECT boulder.site_id INTO old_site_id
      FROM rockdev.protected_photos AS photo
      JOIN rockdev.photo_submissions AS submission ON submission.id = photo.submission_id
      JOIN rockdev.boulders AS boulder ON boulder.id = submission.boulder_id
      WHERE photo.id = OLD.photo_id;
    END IF;
  ELSIF TG_TABLE_NAME IN (
    'topo_lines', 'drawing_export_jobs', 'drawing_export_bundles',
    'drawing_controlled_resets'
  ) THEN
    SELECT boulder.site_id INTO new_site_id
    FROM rockdev.drawing_documents AS document
    JOIN rockdev.protected_photos AS photo ON photo.id = document.photo_id
    JOIN rockdev.photo_submissions AS submission ON submission.id = photo.submission_id
    JOIN rockdev.boulders AS boulder ON boulder.id = submission.boulder_id
    WHERE document.id = NEW.drawing_document_id;
    IF TG_OP = 'UPDATE' THEN
      SELECT boulder.site_id INTO old_site_id
      FROM rockdev.drawing_documents AS document
      JOIN rockdev.protected_photos AS photo ON photo.id = document.photo_id
      JOIN rockdev.photo_submissions AS submission ON submission.id = photo.submission_id
      JOIN rockdev.boulders AS boulder ON boulder.id = submission.boulder_id
      WHERE document.id = OLD.drawing_document_id;
    END IF;
  ELSIF TG_TABLE_NAME IN (
    'drawing_export_artifacts', 'drawing_export_line_mappings'
  ) THEN
    SELECT boulder.site_id INTO new_site_id
    FROM rockdev.drawing_export_bundles AS bundle
    JOIN rockdev.drawing_documents AS document ON document.id = bundle.drawing_document_id
    JOIN rockdev.protected_photos AS photo ON photo.id = document.photo_id
    JOIN rockdev.photo_submissions AS submission ON submission.id = photo.submission_id
    JOIN rockdev.boulders AS boulder ON boulder.id = submission.boulder_id
    WHERE bundle.id = NEW.bundle_id;
    IF TG_OP = 'UPDATE' THEN
      SELECT boulder.site_id INTO old_site_id
      FROM rockdev.drawing_export_bundles AS bundle
      JOIN rockdev.drawing_documents AS document ON document.id = bundle.drawing_document_id
      JOIN rockdev.protected_photos AS photo ON photo.id = document.photo_id
      JOIN rockdev.photo_submissions AS submission ON submission.id = photo.submission_id
      JOIN rockdev.boulders AS boulder ON boulder.id = submission.boulder_id
      WHERE bundle.id = OLD.bundle_id;
    END IF;
  ELSE
    RAISE EXCEPTION 'unsupported aggregate child table %', TG_TABLE_NAME;
  END IF;

  IF TG_OP = 'UPDATE' AND old_site_id IS DISTINCT FROM new_site_id
     AND old_site_id IS NOT NULL THEN
    PERFORM rockdev.bump_site_aggregate_revision(old_site_id);
  END IF;
  IF new_site_id IS NOT NULL THEN
    PERFORM rockdev.bump_site_aggregate_revision(new_site_id);
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION rockdev.bump_site_for_child_change()
  SECURITY DEFINER;
ALTER FUNCTION rockdev.bump_site_for_child_change()
  SET search_path = pg_catalog;
ALTER FUNCTION rockdev.bump_sites_for_area_change()
  SECURITY DEFINER;
ALTER FUNCTION rockdev.bump_sites_for_area_change()
  SET search_path = pg_catalog;

REVOKE ALL ON FUNCTION
  rockdev.bump_site_for_child_change(),
  rockdev.bump_sites_for_area_change()
FROM PUBLIC;

COMMENT ON FUNCTION rockdev.bump_site_for_child_change() IS
  'Owner-executed trigger maintenance for site aggregate revision after an authorized child mutation.';
COMMENT ON FUNCTION rockdev.bump_sites_for_area_change() IS
  'Owner-executed trigger maintenance for descendant site aggregate revisions after an authorized area mutation.';

-- Mergin reconciliation must hold the Rockdev application row stable while it
-- applies one upstream version.  PostgreSQL requires UPDATE privilege for a
-- caller-issued FOR SHARE lock, which would give the untrusted intake login an
-- IAM mutation capability.  Expose only this no-argument, read-only lock.
CREATE FUNCTION iam.rockdev_mergin_intake_is_enabled()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  application_enabled boolean;
BEGIN
  SELECT application.enabled
  INTO application_enabled
  FROM iam.applications AS application
  WHERE application.key = 'rockdev'
  FOR SHARE;

  RETURN coalesce(application_enabled, false);
END;
$$;

REVOKE ALL ON FUNCTION iam.rockdev_mergin_intake_is_enabled() FROM PUBLIC;

COMMENT ON FUNCTION iam.rockdev_mergin_intake_is_enabled() IS
  'Locks and returns only the canonical Rockdev application enabled flag for the dedicated Mergin intake worker.';

-- Rockdev and Catalog share one transaction when a sealed promotion snapshot is
-- submitted.  The runtime role is deliberately not allowed to write Catalog
-- tables directly; this function is the one narrow bridge across that boundary.
CREATE FUNCTION catalog.submit_sealed_rockdev_proposal(
  target_snapshot_id uuid,
  expected_payload_sha256 text
)
RETURNS TABLE (
  proposal_id uuid,
  proposal_state catalog.proposal_state,
  proposal_payload_sha256 text,
  created boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  snapshot_record record;
  envelope jsonb;
  envelope_sha256 text;
  inserted_record record;
  existing_record record;
BEGIN
  IF expected_payload_sha256 IS NULL
     OR expected_payload_sha256 !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'expected Catalog proposal digest is invalid'
      USING ERRCODE = '23514', CONSTRAINT = 'rockdev_catalog_proposal_digest_valid';
  END IF;

  SELECT
    snapshot.id,
    snapshot.site_id,
    snapshot.site_aggregate_revision,
    snapshot.canonical_payload,
    snapshot.payload_sha256,
    snapshot.created_by,
    snapshot.visibility,
    site.aggregate_revision AS current_site_aggregate_revision
  INTO snapshot_record
  FROM rockdev.promotion_snapshots AS snapshot
  JOIN rockdev.development_sites AS site ON site.id = snapshot.site_id
  WHERE snapshot.id = target_snapshot_id
  FOR UPDATE OF snapshot, site;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'sealed Rockdev promotion snapshot was not found'
      USING ERRCODE = '23503', CONSTRAINT = 'rockdev_catalog_proposal_snapshot_exists';
  END IF;

  -- pgcrypto is installed in public by the migration baseline.  Qualify the
  -- digest implementation explicitly so this SECURITY DEFINER function never
  -- broadens its trusted search path just to reach an extension function.
  IF snapshot_record.payload_sha256 IS DISTINCT FROM encode(
       public.digest(
         convert_to(catalog.canonical_json(snapshot_record.canonical_payload), 'UTF8'),
         'sha256'
       ),
       'hex'
     ) THEN
    RAISE EXCEPTION 'sealed Rockdev promotion snapshot digest is invalid'
      USING ERRCODE = '23514', CONSTRAINT = 'rockdev_catalog_proposal_snapshot_digest_exact';
  END IF;

  envelope := snapshot_record.canonical_payload -> 'envelope';
  IF jsonb_typeof(snapshot_record.canonical_payload) IS DISTINCT FROM 'object'
     OR snapshot_record.canonical_payload ->> 'schemaVersion' IS DISTINCT FROM '1'
     OR snapshot_record.canonical_payload ->> 'kind' IS DISTINCT FROM 'ROCKDEV_CATALOG_PROMOTION'
     OR snapshot_record.canonical_payload ->> 'snapshotId' IS DISTINCT FROM snapshot_record.id::text
     OR snapshot_record.canonical_payload ->> 'siteId' IS DISTINCT FROM snapshot_record.site_id::text
     OR snapshot_record.canonical_payload ->> 'aggregateRevision'
          IS DISTINCT FROM snapshot_record.site_aggregate_revision::text
     OR snapshot_record.canonical_payload ->> 'visibility'
          IS DISTINCT FROM snapshot_record.visibility::text
     OR snapshot_record.canonical_payload ->> 'reviewedByUserId'
          IS DISTINCT FROM snapshot_record.created_by::text
     OR jsonb_typeof(envelope) IS DISTINCT FROM 'object'
     OR envelope ->> 'schemaVersion' IS DISTINCT FROM '1'
     OR envelope ->> 'sourceSystem' IS DISTINCT FROM 'ROCKDEV'
     OR envelope ->> 'sourceRecordId' IS DISTINCT FROM 'site:' || snapshot_record.site_id::text
     OR envelope ->> 'sourceVersion' IS DISTINCT FROM
          'aggregate:' || snapshot_record.site_aggregate_revision::text
          || ':visibility:' || snapshot_record.visibility::text
     OR envelope ->> 'idempotencyKey' IS DISTINCT FROM
          'rockdev-promotion:' || snapshot_record.id::text
     OR envelope ->> 'submittedByUserId' IS DISTINCT FROM snapshot_record.created_by::text
     OR jsonb_typeof(envelope -> 'changes') IS DISTINCT FROM 'array'
     OR jsonb_array_length(envelope -> 'changes') < 1
     OR jsonb_array_length(envelope -> 'changes') > 1000
     OR jsonb_typeof(envelope -> 'provenance') IS DISTINCT FROM 'array'
     OR jsonb_array_length(envelope -> 'provenance') < 1
     OR jsonb_array_length(envelope -> 'provenance') > 1000 THEN
    RAISE EXCEPTION 'sealed Rockdev promotion snapshot identity is invalid'
      USING ERRCODE = '23514', CONSTRAINT = 'rockdev_catalog_proposal_snapshot_identity_exact';
  END IF;

  IF snapshot_record.current_site_aggregate_revision IS DISTINCT FROM
       snapshot_record.site_aggregate_revision THEN
    RAISE EXCEPTION 'sealed Rockdev promotion snapshot is stale'
      USING ERRCODE = '40001', CONSTRAINT = 'rockdev_catalog_proposal_snapshot_current';
  END IF;

  IF NOT iam.has_effective_global_permission(
    snapshot_record.created_by,
    'rockdev',
    'rockdev.curate'
  ) THEN
    RAISE EXCEPTION 'sealed Rockdev promotion snapshot curator is not authorized'
      USING ERRCODE = '42501', CONSTRAINT = 'rockdev_catalog_proposal_curator_authorized';
  END IF;

  IF (SELECT count(*)
      FROM rockdev.promotion_state_events AS event
      WHERE event.snapshot_id = snapshot_record.id
        AND event.from_state IS NULL
        AND event.to_state = 'READY_FOR_REVIEW') <> 1
     OR EXISTS (
       SELECT 1
       FROM rockdev.promotion_state_events AS event
       WHERE event.snapshot_id = snapshot_record.id
         AND NOT (event.from_state IS NULL AND event.to_state = 'READY_FOR_REVIEW')
     ) THEN
    RAISE EXCEPTION 'sealed Rockdev promotion snapshot is not ready for first submission'
      USING ERRCODE = '23514', CONSTRAINT = 'rockdev_catalog_proposal_snapshot_ready';
  END IF;

  envelope_sha256 := encode(
    public.digest(
      convert_to(catalog.canonical_json(envelope), 'UTF8'),
      'sha256'
    ),
    'hex'
  );
  IF envelope_sha256 IS DISTINCT FROM expected_payload_sha256 THEN
    RAISE EXCEPTION 'Catalog proposal digest does not match the sealed Rockdev snapshot'
      USING ERRCODE = '23514', CONSTRAINT = 'rockdev_catalog_proposal_payload_digest_exact';
  END IF;

  BEGIN
    INSERT INTO catalog.publication_proposals (
      source_system,
      source_record_id,
      source_version,
      idempotency_key,
      schema_version,
      submitted_by,
      payload,
      payload_sha256
    ) VALUES (
      'ROCKDEV',
      envelope ->> 'sourceRecordId',
      envelope ->> 'sourceVersion',
      envelope ->> 'idempotencyKey',
      1,
      snapshot_record.created_by,
      envelope,
      envelope_sha256
    )
    ON CONFLICT (source_system, idempotency_key) DO NOTHING
    RETURNING id, state, payload_sha256
    INTO inserted_record;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'Rockdev proposal identity conflicts with an existing Catalog proposal'
      USING ERRCODE = '23514', CONSTRAINT = 'rockdev_catalog_proposal_identity_exact';
  END;

  IF inserted_record.id IS NOT NULL THEN
    INSERT INTO audit.events (
      actor_user_id,
      action,
      target_type,
      target_id,
      detail
    ) VALUES (
      snapshot_record.created_by,
      'catalog.proposal.submitted',
      'catalog.proposal',
      inserted_record.id::text,
      jsonb_build_object('sourceSystem', 'ROCKDEV')
    );

    RETURN QUERY SELECT
      inserted_record.id::uuid,
      inserted_record.state::catalog.proposal_state,
      inserted_record.payload_sha256::text,
      true;
    RETURN;
  END IF;

  SELECT proposal.id, proposal.state, proposal.payload_sha256,
         proposal.source_record_id, proposal.source_version,
         proposal.submitted_by
  INTO existing_record
  FROM catalog.publication_proposals AS proposal
  WHERE proposal.source_system = 'ROCKDEV'
    AND proposal.idempotency_key = envelope ->> 'idempotencyKey'
  FOR UPDATE;

  IF NOT FOUND
     OR existing_record.payload_sha256 IS DISTINCT FROM envelope_sha256
     OR existing_record.source_record_id IS DISTINCT FROM envelope ->> 'sourceRecordId'
     OR existing_record.source_version IS DISTINCT FROM envelope ->> 'sourceVersion'
     OR existing_record.submitted_by IS DISTINCT FROM snapshot_record.created_by THEN
    RAISE EXCEPTION 'Rockdev proposal identity conflicts with an existing Catalog proposal'
      USING ERRCODE = '23514', CONSTRAINT = 'rockdev_catalog_proposal_identity_exact';
  END IF;

  RETURN QUERY SELECT
    existing_record.id::uuid,
    existing_record.state::catalog.proposal_state,
    existing_record.payload_sha256::text,
    false;
END;
$$;

REVOKE ALL ON FUNCTION catalog.submit_sealed_rockdev_proposal(uuid, text) FROM PUBLIC;

COMMENT ON FUNCTION catalog.submit_sealed_rockdev_proposal(uuid, text) IS
  'Atomic, fail-closed Rockdev-to-Catalog proposal boundary. It derives the proposal only from one immutable reviewed snapshot.';
