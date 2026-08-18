\set ON_ERROR_STOP on

BEGIN;

INSERT INTO iam.principals (id, kind)
VALUES ('24000000-0000-4000-8000-000000000001', 'USER');
INSERT INTO iam.users (id, status, display_name)
VALUES ('24000000-0000-4000-8000-000000000001', 'ACTIVE', 'Catalog boundary curator');
UPDATE iam.applications SET enabled = true WHERE key = 'rockdev';
INSERT INTO iam.role_grants (principal_id, role_id, source, created_by)
SELECT
  '24000000-0000-4000-8000-000000000001',
  role.id,
  'catalog-authority-boundary-test',
  '24000000-0000-4000-8000-000000000001'
FROM iam.roles AS role
WHERE role.application_key = 'rockdev' AND role.key = 'curator';

INSERT INTO rockdev.development_sites (
  id, name, location, current_state, current_state_version,
  current_potential, source_kind, created_by
) VALUES
  (
    '24000000-0000-4000-8000-000000000010',
    'Catalog authority boundary site A',
    ST_SetSRID(ST_Point(-9.12, 38.71), 4326),
    'DEVELOPMENT_STARTED', 1, NULL, 'DIRECT',
    '24000000-0000-4000-8000-000000000001'
  ),
  (
    '24000000-0000-4000-8000-000000000011',
    'Catalog authority boundary site B',
    ST_SetSRID(ST_Point(-9.13, 38.72), 4326),
    'DEVELOPMENT_STARTED', 1, NULL, 'DIRECT',
    '24000000-0000-4000-8000-000000000001'
  );

INSERT INTO rockdev.boulders (
  id, site_id, name, source_kind, created_by
) VALUES (
  '24000000-0000-4000-8000-000000000012',
  '24000000-0000-4000-8000-000000000010',
  'Catalog authority boundary moving boulder',
  'DIRECT',
  '24000000-0000-4000-8000-000000000001'
);

WITH site AS (
  SELECT id, aggregate_revision
  FROM rockdev.development_sites
  WHERE id = '24000000-0000-4000-8000-000000000010'
), payload AS (
  SELECT jsonb_build_object(
    'schemaVersion', 1,
    'kind', 'ROCKDEV_CATALOG_PROMOTION',
    'snapshotId', '24000000-0000-4000-8000-000000000020',
    'siteId', site.id,
    'aggregateRevision', site.aggregate_revision,
    'visibility', 'MEMBERS',
    'reviewedByUserId', '24000000-0000-4000-8000-000000000001',
    'evidence', jsonb_build_object(
      'areaIds', jsonb_build_array(),
      'boulders', jsonb_build_array(),
      'photos', jsonb_build_array(),
      'exports', jsonb_build_array()
    ),
    'envelope', jsonb_build_object(
      'schemaVersion', 1,
      'sourceSystem', 'ROCKDEV',
      'sourceRecordId', 'site:' || site.id::text,
      'sourceVersion', 'aggregate:' || site.aggregate_revision::text || ':visibility:MEMBERS',
      'idempotencyKey', 'rockdev-promotion:24000000-0000-4000-8000-000000000020',
      'submittedByUserId', '24000000-0000-4000-8000-000000000001',
      'changes', jsonb_build_array(jsonb_build_object(
        'entityKind', 'PLACE',
        'localRef', 'site:' || site.id::text,
        'placeKind', 'CRAG',
        'name', 'Catalog authority boundary site',
        'aliases', jsonb_build_array(),
        'visibility', 'MEMBERS'
      )),
      'provenance', jsonb_build_array(jsonb_build_object(
        'kind', 'FIELD_OBSERVATION',
        'reference', 'rockdev:site:' || site.id::text
      ))
    )
  ) AS value
  FROM site
)
INSERT INTO rockdev.promotion_snapshots (
  id, site_id, site_aggregate_revision, canonical_payload,
  payload_sha256, created_by, visibility
)
SELECT
  '24000000-0000-4000-8000-000000000020',
  '24000000-0000-4000-8000-000000000010',
  (value ->> 'aggregateRevision')::bigint,
  value,
  catalog.canonical_json_sha256(value),
  '24000000-0000-4000-8000-000000000001',
  'MEMBERS'
FROM payload;

INSERT INTO rockdev.promotion_state_events (
  snapshot_id, from_state, to_state, actor_user_id
) VALUES (
  '24000000-0000-4000-8000-000000000020',
  NULL,
  'READY_FOR_REVIEW',
  '24000000-0000-4000-8000-000000000001'
);

DO $test$
DECLARE
  envelope_sha256 text;
  first_result record;
  replay_result record;
  site_a_revision_before bigint;
  site_b_revision_before bigint;
  site_a_revision_after bigint;
  site_b_revision_after bigint;
BEGIN
  IF EXISTS (
    SELECT 1
    FROM unnest(ARRAY[
      'rockdev.bump_site_for_child_change()'::regprocedure,
      'rockdev.bump_sites_for_area_change()'::regprocedure
    ]) AS target(oid)
    LEFT JOIN pg_catalog.pg_proc AS procedure ON procedure.oid = target.oid
    WHERE procedure.prosecdef IS DISTINCT FROM true
       OR ('search_path=pg_catalog' = ANY (procedure.proconfig)) IS DISTINCT FROM true
       OR has_function_privilege('public', target.oid, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'site aggregate revision trigger boundary is unsafe';
  END IF;

  IF NOT iam.rockdev_mergin_intake_is_enabled() THEN
    RAISE EXCEPTION 'Mergin intake application lock did not return the enabled state';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc AS procedure
    WHERE procedure.oid = 'iam.rockdev_mergin_intake_is_enabled()'::regprocedure
      AND procedure.prosecdef
      AND 'search_path=pg_catalog' = ANY (procedure.proconfig)
  ) OR has_function_privilege(
    'public',
    'iam.rockdev_mergin_intake_is_enabled()',
    'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'Mergin intake application lock boundary is unsafe';
  END IF;

  SELECT catalog.canonical_json_sha256(canonical_payload -> 'envelope')
  INTO envelope_sha256
  FROM rockdev.promotion_snapshots
  WHERE id = '24000000-0000-4000-8000-000000000020';

  SELECT * INTO first_result
  FROM catalog.submit_sealed_rockdev_proposal(
    '24000000-0000-4000-8000-000000000020',
    envelope_sha256
  );
  IF first_result.proposal_id IS NULL
     OR first_result.proposal_state <> 'SUBMITTED'
     OR first_result.proposal_payload_sha256 <> envelope_sha256
     OR NOT first_result.created THEN
    RAISE EXCEPTION 'sealed proposal submission result is invalid';
  END IF;

  SELECT * INTO replay_result
  FROM catalog.submit_sealed_rockdev_proposal(
    '24000000-0000-4000-8000-000000000020',
    envelope_sha256
  );
  IF replay_result.proposal_id <> first_result.proposal_id
     OR replay_result.proposal_payload_sha256 <> envelope_sha256
     OR replay_result.created THEN
    RAISE EXCEPTION 'sealed proposal replay is not exact';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM catalog.publication_proposals AS proposal
    WHERE proposal.id = first_result.proposal_id
      AND proposal.source_system = 'ROCKDEV'
      AND proposal.source_record_id = 'site:24000000-0000-4000-8000-000000000010'
      AND proposal.idempotency_key =
        'rockdev-promotion:24000000-0000-4000-8000-000000000020'
      AND proposal.payload_sha256 = envelope_sha256
  ) OR (
    SELECT count(*)
    FROM audit.events AS event
    WHERE event.action = 'catalog.proposal.submitted'
      AND event.target_id = first_result.proposal_id::text
  ) <> 1 THEN
    RAISE EXCEPTION 'Catalog proposal or one-shot audit evidence is missing';
  END IF;

  BEGIN
    PERFORM * FROM catalog.submit_sealed_rockdev_proposal(
      '24000000-0000-4000-8000-000000000020',
      repeat('0', 64)
    );
    RAISE EXCEPTION 'expected proposal digest mismatch rejection';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM = 'expected proposal digest mismatch rejection' THEN
      RAISE;
    END IF;
  END;

  IF has_function_privilege(
    'public',
    'catalog.submit_sealed_rockdev_proposal(uuid,text)',
    'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'sealed Catalog proposal bridge is executable by PUBLIC';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc AS procedure
    WHERE procedure.oid =
      'rockdev.reject_locked_or_purged_media_reference()'::regprocedure
      AND procedure.prosecdef
      AND 'search_path=pg_catalog' = ANY (procedure.proconfig)
  ) OR has_function_privilege(
    'public',
    'rockdev.reject_locked_or_purged_media_reference()',
    'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'protected-media reference trigger boundary is unsafe';
  END IF;

  SELECT aggregate_revision INTO site_a_revision_before
  FROM rockdev.development_sites
  WHERE id = '24000000-0000-4000-8000-000000000010';
  SELECT aggregate_revision INTO site_b_revision_before
  FROM rockdev.development_sites
  WHERE id = '24000000-0000-4000-8000-000000000011';

  UPDATE rockdev.boulders
  SET site_id = '24000000-0000-4000-8000-000000000011'
  WHERE id = '24000000-0000-4000-8000-000000000012';

  SELECT aggregate_revision INTO site_a_revision_after
  FROM rockdev.development_sites
  WHERE id = '24000000-0000-4000-8000-000000000010';
  SELECT aggregate_revision INTO site_b_revision_after
  FROM rockdev.development_sites
  WHERE id = '24000000-0000-4000-8000-000000000011';
  IF site_a_revision_after <> site_a_revision_before + 1
     OR site_b_revision_after <> site_b_revision_before + 1 THEN
    RAISE EXCEPTION 'child ownership move did not bump both site revisions';
  END IF;

  BEGIN
    PERFORM * FROM catalog.submit_sealed_rockdev_proposal(
      '24000000-0000-4000-8000-000000000020',
      envelope_sha256
    );
    RAISE EXCEPTION 'expected moved-child stale snapshot rejection';
  EXCEPTION WHEN serialization_failure THEN
    NULL;
  END;
END;
$test$;

ROLLBACK;
