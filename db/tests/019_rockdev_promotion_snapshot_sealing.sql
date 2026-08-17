\set ON_ERROR_STOP on

BEGIN;

INSERT INTO iam.principals (id, kind)
VALUES ('19000000-0000-4000-8000-000000000001', 'USER');
INSERT INTO iam.users (id, status, display_name)
VALUES ('19000000-0000-4000-8000-000000000001', 'ACTIVE', 'Promotion sealing test');

INSERT INTO rockdev.development_sites (
  id, name, location, current_state, current_state_version,
  current_potential, source_kind, created_by
) VALUES (
  '19000000-0000-4000-8000-000000000010', 'Promotion sealing site',
  ST_SetSRID(ST_Point(-9.12, 38.71), 4326),
  'DEVELOPMENT_STARTED', 1, NULL, 'DIRECT',
  '19000000-0000-4000-8000-000000000001'
);

INSERT INTO rockdev.promotion_snapshots (
  id, site_id, site_aggregate_revision, canonical_payload,
  payload_sha256, created_by, visibility
) SELECT
  '19000000-0000-4000-8000-000000000020', id, aggregate_revision,
  '{"schemaVersion":1,"test":"sealing"}', repeat('1', 64),
  '19000000-0000-4000-8000-000000000001', 'MEMBERS'
FROM rockdev.development_sites
WHERE id = '19000000-0000-4000-8000-000000000010';

INSERT INTO rockdev.promotion_state_events (
  snapshot_id, from_state, to_state, actor_user_id
) VALUES (
  '19000000-0000-4000-8000-000000000020', NULL, 'READY_FOR_REVIEW',
  '19000000-0000-4000-8000-000000000001'
);

INSERT INTO rockdev.catalog_submissions (snapshot_id, proposal_id, submitted_by)
VALUES (
  '19000000-0000-4000-8000-000000000020',
  '19000000-0000-4000-8000-000000000030',
  '19000000-0000-4000-8000-000000000001'
);

DO $test$
BEGIN
  BEGIN
    INSERT INTO rockdev.promotion_snapshot_blobs (snapshot_id, blob_id)
    VALUES (
      '19000000-0000-4000-8000-000000000020',
      '19000000-0000-4000-8000-000000000040'
    );
    RAISE EXCEPTION 'expected sealed snapshot evidence rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'expected sealed snapshot evidence rejection'
       OR position('already sealed' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  BEGIN
    UPDATE rockdev.catalog_submissions
    SET submitted_at = submitted_at + interval '1 second'
    WHERE snapshot_id = '19000000-0000-4000-8000-000000000020';
    RAISE EXCEPTION 'expected immutable catalog submission rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'expected immutable catalog submission rejection'
       OR position('rows are immutable' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  BEGIN
    DELETE FROM rockdev.promotion_state_events
    WHERE snapshot_id = '19000000-0000-4000-8000-000000000020';
    RAISE EXCEPTION 'expected immutable promotion event rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'expected immutable promotion event rejection'
       OR position('rows are immutable' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_trigger
    WHERE tgrelid = 'rockdev.promotion_snapshot_exports'::regclass
      AND tgname = 'rockdev_promotion_snapshot_export_link_immutable'
      AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'promotion snapshot export immutability trigger is missing';
  END IF;
END;
$test$;

ROLLBACK;
