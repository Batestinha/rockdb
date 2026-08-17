BEGIN;

-- A promotion snapshot is logically immutable only when its evidence links are
-- immutable as well. The initial READY_FOR_REVIEW event seals those links in
-- the same transaction that creates the snapshot.
CREATE OR REPLACE FUNCTION rockdev.validate_promotion_snapshot_blob_link()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM rockdev.promotion_state_events
    WHERE snapshot_id = NEW.snapshot_id
  ) THEN
    RAISE EXCEPTION 'promotion snapshot evidence is already sealed';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM rockdev.promotion_snapshots AS snapshot
    JOIN rockdev.protected_photos AS photo ON photo.blob_id = NEW.blob_id
    JOIN rockdev.photo_submissions AS submission ON submission.id = photo.submission_id
    JOIN rockdev.boulders AS boulder ON boulder.id = submission.boulder_id
    WHERE snapshot.id = NEW.snapshot_id
      AND boulder.site_id = snapshot.site_id
      AND submission.archived_at IS NULL
      AND photo.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'promotion snapshot blob does not belong to an accepted site photo';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION rockdev.validate_promotion_snapshot_export_link()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM rockdev.promotion_state_events
    WHERE snapshot_id = NEW.snapshot_id
  ) THEN
    RAISE EXCEPTION 'promotion snapshot evidence is already sealed';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM rockdev.promotion_snapshots AS snapshot
    JOIN rockdev.drawing_export_bundles AS bundle
      ON bundle.id = NEW.drawing_export_bundle_id
    JOIN rockdev.drawing_documents AS document
      ON document.id = bundle.drawing_document_id
    JOIN rockdev.protected_photos AS photo ON photo.id = document.photo_id
    JOIN rockdev.photo_submissions AS submission ON submission.id = photo.submission_id
    JOIN rockdev.boulders AS boulder ON boulder.id = submission.boulder_id
    WHERE snapshot.id = NEW.snapshot_id
      AND boulder.site_id = snapshot.site_id
      AND rockdev.export_bundle_is_promotion_usable(bundle.id)
  ) THEN
    RAISE EXCEPTION 'promotion snapshot export is not verified evidence for its site';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER rockdev_promotion_snapshot_blob_link_valid
BEFORE INSERT ON rockdev.promotion_snapshot_blobs
FOR EACH ROW EXECUTE FUNCTION rockdev.validate_promotion_snapshot_blob_link();

CREATE TRIGGER rockdev_promotion_snapshot_export_link_valid
BEFORE INSERT ON rockdev.promotion_snapshot_exports
FOR EACH ROW EXECUTE FUNCTION rockdev.validate_promotion_snapshot_export_link();

CREATE TRIGGER rockdev_promotion_snapshot_blob_link_immutable
BEFORE UPDATE OR DELETE ON rockdev.promotion_snapshot_blobs
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();

CREATE TRIGGER rockdev_promotion_snapshot_export_link_immutable
BEFORE UPDATE OR DELETE ON rockdev.promotion_snapshot_exports
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();

CREATE TRIGGER rockdev_catalog_submission_immutable
BEFORE UPDATE OR DELETE ON rockdev.catalog_submissions
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();

CREATE TRIGGER rockdev_promotion_state_event_immutable
BEFORE UPDATE OR DELETE ON rockdev.promotion_state_events
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();

CREATE UNIQUE INDEX rockdev_promotion_snapshot_ready_event_unique
ON rockdev.promotion_state_events (snapshot_id)
WHERE from_state IS NULL AND to_state = 'READY_FOR_REVIEW';

CREATE UNIQUE INDEX rockdev_promotion_snapshot_submitted_event_unique
ON rockdev.promotion_state_events (snapshot_id)
WHERE from_state = 'READY_FOR_REVIEW' AND to_state = 'SUBMITTED';

COMMENT ON TABLE rockdev.promotion_snapshots IS
  'Immutable curator-reviewed Rockdev aggregate snapshots. Catalog proposals are derived only from canonical_payload.';
COMMENT ON TABLE rockdev.catalog_submissions IS
  'Idempotent boundary receipt for submission through the Catalog proposal service; Rockdev never writes published Catalog entities.';

COMMIT;
