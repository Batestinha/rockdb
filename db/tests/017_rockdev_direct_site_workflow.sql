\set ON_ERROR_STOP on

INSERT INTO iam.principals (id, kind)
VALUES ('17000000-0000-4000-8000-000000000001', 'USER')
ON CONFLICT DO NOTHING;
INSERT INTO iam.users (id, status, display_name)
VALUES ('17000000-0000-4000-8000-000000000001', 'ACTIVE', 'Direct workflow test')
ON CONFLICT DO NOTHING;
UPDATE iam.applications SET enabled = true WHERE key = 'rockdev';
INSERT INTO iam.permission_overrides (
  principal_id, application_key, permission_key, effect, source, created_by
) VALUES (
  '17000000-0000-4000-8000-000000000001',
  'rockdev', 'rockdev.admin', 'ALLOW',
  'rockdev-direct-workflow-database-test',
  '17000000-0000-4000-8000-000000000001'
)
ON CONFLICT DO NOTHING;
SELECT rockdev.register_mergin_project(
  'direct-workflow-busted-policy',
  'database-test-provider',
  '17000000-0000-4000-8000-000000000002',
  'database-test/direct-workflow-busted-policy',
  'rockdev-qgis-v1',
  '17000000-0000-4000-8000-000000000001',
  false
);
SELECT rockdev.activate_mergin_project(
  'direct-workflow-busted-policy',
  '17000000-0000-4000-8000-000000000001'
);

INSERT INTO rockdev.development_sites (
  id, name, location, current_state, current_state_version,
  current_potential, source_kind, created_by
) VALUES (
  '17000000-0000-4000-8000-000000000010',
  'Direct test prospect',
  ST_SetSRID(ST_Point(-9.14, 38.72), 4326),
  'POTENTIAL_UNVISITED', 1, NULL, 'DIRECT',
  '17000000-0000-4000-8000-000000000001'
);

INSERT INTO rockdev.site_actions (
  id, mutation_id, action_kind, target_site_id, actor_user_id,
  request_sha256, response_snapshot, from_state, to_state,
  potential, transition_reason, occurred_at
) VALUES (
  '17000000-0000-4000-8000-000000000020',
  '17000000-0000-4000-8000-000000000021',
  'SITE_CREATED',
  '17000000-0000-4000-8000-000000000010',
  '17000000-0000-4000-8000-000000000001',
  repeat('1', 64),
  '{"site":{"id":"17000000-0000-4000-8000-000000000010"},"replayed":false}',
  NULL, 'POTENTIAL_UNVISITED', NULL, NULL, clock_timestamp()
);
INSERT INTO rockdev.site_state_events (
  site_id, event_version, from_state, to_state, potential,
  transition_reason, actor_user_id, direct_action_id, occurred_at
) VALUES (
  '17000000-0000-4000-8000-000000000010', 1,
  NULL, 'POTENTIAL_UNVISITED', NULL, NULL,
  '17000000-0000-4000-8000-000000000001',
  '17000000-0000-4000-8000-000000000020', clock_timestamp()
);

DO $test$
BEGIN
  BEGIN
    INSERT INTO rockdev.development_sites (
      id, name, location, current_state, current_state_version,
      source_kind, source_project_id, source_feature_id,
      current_source_version, created_by
    ) VALUES (
      '17000000-0000-4000-8000-000000000011', 'Mixed provenance',
      ST_SetSRID(ST_Point(-9.15, 38.73), 4326),
      'POTENTIAL_UNVISITED', 1, 'DIRECT', 'direct-workflow-busted-policy',
      '17000000-0000-4000-8000-000000000012', 0,
      '17000000-0000-4000-8000-000000000001'
    );
    RAISE EXCEPTION 'expected mixed direct/Mergin provenance rejection';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  BEGIN
    UPDATE rockdev.site_actions
    SET response_snapshot = '{"changed":true}'
    WHERE id = '17000000-0000-4000-8000-000000000020';
    RAISE EXCEPTION 'expected immutable direct site action rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'expected immutable direct site action rejection'
       OR position('immutable' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  BEGIN
    INSERT INTO rockdev.site_state_events (
      site_id, event_version, from_state, to_state, potential,
      transition_reason, actor_user_id, occurred_at
    ) VALUES (
      '17000000-0000-4000-8000-000000000010', 2,
      'POTENTIAL_UNVISITED', 'BUSTED', NULL, 'No legal access',
      '17000000-0000-4000-8000-000000000001', clock_timestamp()
    );
    RAISE EXCEPTION 'expected unattributed state event rejection';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;
END;
$test$;

INSERT INTO rockdev.development_sites (
  id, name, location, current_state, current_state_version,
  current_potential, source_kind, source_project_id, source_feature_id,
  current_source_version, created_by
) VALUES (
  '17000000-0000-4000-8000-000000000030', 'Busted test site',
  ST_SetSRID(ST_Point(-9.16, 38.74), 4326),
  'BUSTED', 1, NULL, 'MERGIN', 'direct-workflow-busted-policy',
  '17000000-0000-4000-8000-000000000031', 1,
  '17000000-0000-4000-8000-000000000001'
);

DO $test$
BEGIN
  BEGIN
    INSERT INTO rockdev.boulders (
      id, site_id, name, source_kind, source_project_id, source_feature_id,
      current_source_version, created_by
    ) VALUES (
      '17000000-0000-4000-8000-000000000040',
      '17000000-0000-4000-8000-000000000030',
      'Rejected boulder', 'MERGIN', 'direct-workflow-busted-policy',
      '17000000-0000-4000-8000-000000000041', 1,
      '17000000-0000-4000-8000-000000000001'
    );
    RAISE EXCEPTION 'expected boulder rejection on busted site';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'expected boulder rejection on busted site'
       OR position('unavailable site cannot accept new boulders' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
END;
$test$;

INSERT INTO rockdev.development_sites (
  id, name, location, current_state, current_state_version,
  current_potential, source_kind, source_project_id, source_feature_id,
  current_source_version, created_by
) VALUES (
  '17000000-0000-4000-8000-000000000050', 'Later busted test site',
  ST_SetSRID(ST_Point(-9.17, 38.75), 4326),
  'SCOUTED', 1, 2, 'MERGIN', 'direct-workflow-busted-policy',
  '17000000-0000-4000-8000-000000000051', 1,
  '17000000-0000-4000-8000-000000000001'
);
INSERT INTO rockdev.boulders (
  id, site_id, name, source_kind, source_project_id, source_feature_id,
  current_source_version, created_by
) VALUES (
  '17000000-0000-4000-8000-000000000052',
  '17000000-0000-4000-8000-000000000050',
  'Existing boulder', 'MERGIN', 'direct-workflow-busted-policy',
  '17000000-0000-4000-8000-000000000053', 1,
  '17000000-0000-4000-8000-000000000001'
);
UPDATE rockdev.development_sites
SET current_state = 'BUSTED', current_state_version = 2, current_potential = NULL
WHERE id = '17000000-0000-4000-8000-000000000050';

DO $test$
BEGIN
  BEGIN
    INSERT INTO rockdev.photo_upload_intents (
      id, boulder_id, uploader_user_id, mutation_id, request_sha256,
      original_file_name, staged_object_key,
      expected_sha256, expected_byte_size, expected_mime_type,
      expected_width, expected_height, captured_at, expires_at
    ) VALUES (
      '17000000-0000-4000-8000-000000000060',
      '17000000-0000-4000-8000-000000000052',
      '17000000-0000-4000-8000-000000000001',
      '17000000-0000-4000-8000-000000000061', repeat('5', 64),
      'boulder.jpg', 'staged/direct-workflow-test.jpg', repeat('6', 64),
      100, 'image/jpeg', 10, 10, clock_timestamp(), clock_timestamp() + interval '1 hour'
    );
    RAISE EXCEPTION 'expected photo rejection on busted site';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'expected photo rejection on busted site'
       OR position('unavailable site or boulder cannot accept new photos' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
END;
$test$;
