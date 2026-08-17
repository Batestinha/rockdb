\set ON_ERROR_STOP on

BEGIN;

INSERT INTO iam.principals (id, kind)
VALUES ('18000000-0000-4000-8000-000000000001', 'USER');
INSERT INTO iam.users (id, status, display_name)
VALUES ('18000000-0000-4000-8000-000000000001', 'ACTIVE', 'Media lifecycle test user');

INSERT INTO rockdev.development_sites (
  id, name, location, current_state, current_state_version,
  current_potential, source_kind, created_by
) VALUES (
  '18000000-0000-4000-8000-000000000010',
  'Media lifecycle site',
  ST_SetSRID(ST_Point(-9.12, 38.71), 4326),
  'SCOUTED', 1, 3, 'DIRECT',
  '18000000-0000-4000-8000-000000000001'
);

INSERT INTO rockdev.boulders (
  id, site_id, name, source_kind, created_by
) VALUES (
  '18000000-0000-4000-8000-000000000020',
  '18000000-0000-4000-8000-000000000010',
  'Direct media boulder', 'DIRECT',
  '18000000-0000-4000-8000-000000000001'
);

DO $test$
BEGIN
  BEGIN
    INSERT INTO rockdev.boulders (
      id, site_id, name, source_kind, source_project_id,
      source_feature_id, current_source_version, created_by
    ) VALUES (
      '18000000-0000-4000-8000-000000000021',
      '18000000-0000-4000-8000-000000000010',
      'Invalid mixed provenance', 'DIRECT', 'forbidden-project',
      '18000000-0000-4000-8000-000000000022', 1,
      '18000000-0000-4000-8000-000000000001'
    );
    RAISE EXCEPTION 'expected mixed boulder provenance rejection';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;
END;
$test$;

INSERT INTO rockdev.boulder_actions (
  id, mutation_id, action_kind, target_boulder_id, target_site_id,
  actor_user_id, request_sha256, response_snapshot, occurred_at
) VALUES (
  '18000000-0000-4000-8000-000000000023',
  '18000000-0000-4000-8000-000000000024',
  'BOULDER_CREATED',
  '18000000-0000-4000-8000-000000000020',
  '18000000-0000-4000-8000-000000000010',
  '18000000-0000-4000-8000-000000000001',
  repeat('1', 64), '{}', clock_timestamp()
);

DO $test$
BEGIN
  BEGIN
    UPDATE rockdev.boulder_actions SET response_snapshot = '{"changed":true}'
    WHERE id = '18000000-0000-4000-8000-000000000023';
    RAISE EXCEPTION 'expected immutable direct boulder action rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'expected immutable direct boulder action rejection'
       OR position('rows are immutable' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
END;
$test$;

INSERT INTO rockdev.photo_upload_intents (
  id, boulder_id, uploader_user_id, mutation_id, request_sha256,
  original_file_name, staged_object_key, expected_sha256,
  expected_byte_size, expected_mime_type, expected_width,
  expected_height, captured_at, expires_at
) VALUES (
  '18000000-0000-4000-8000-000000000030',
  '18000000-0000-4000-8000-000000000020',
  '18000000-0000-4000-8000-000000000001',
  '18000000-0000-4000-8000-000000000031', repeat('2', 64),
  'boulder.jpg', 'staged/rockdev/18000000-0000-4000-8000-000000000030',
  repeat('3', 64), 100, 'image/jpeg', 10, 10,
  clock_timestamp(), clock_timestamp() + interval '15 minutes'
);

DO $test$
BEGIN
  BEGIN
    UPDATE rockdev.photo_upload_intents SET expected_sha256 = repeat('4', 64)
    WHERE id = '18000000-0000-4000-8000-000000000030';
    RAISE EXCEPTION 'expected immutable upload declaration rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'expected immutable upload declaration rejection'
       OR position('upload intent identity cannot be changed' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
END;
$test$;

INSERT INTO rockdev.photo_submissions (
  id, boulder_id, submitted_sha256, uploader_user_id,
  captured_at, source_kind, upload_intent_id
) VALUES (
  '18000000-0000-4000-8000-000000000040',
  '18000000-0000-4000-8000-000000000020', repeat('3', 64),
  '18000000-0000-4000-8000-000000000001', clock_timestamp(),
  'DIRECT', '18000000-0000-4000-8000-000000000030'
);
INSERT INTO rockdev.media_blobs (
  id, object_key, sha256, byte_size, mime_type, width, height, verified_at
) VALUES (
  '18000000-0000-4000-8000-000000000050',
  'sha256/33/3333333333333333333333333333333333333333333333333333333333333333',
  repeat('3', 64), 100, 'image/jpeg', 10, 10, clock_timestamp()
);
INSERT INTO rockdev.protected_photos (
  id, submission_id, blob_id, canonical_pixel_sha256,
  pixel_decoder_sha256, uploader_user_id
) VALUES (
  '18000000-0000-4000-8000-000000000060',
  '18000000-0000-4000-8000-000000000040',
  '18000000-0000-4000-8000-000000000050',
  repeat('5', 64), repeat('6', 64),
  '18000000-0000-4000-8000-000000000001'
);
UPDATE rockdev.photo_upload_intents
SET state = 'COMPLETED', completed_at = clock_timestamp()
WHERE id = '18000000-0000-4000-8000-000000000030';

DO $test$
DECLARE
  contract jsonb := '{
    "schemaVersion": 2,
    "photoLayer": {
      "role": "PHOTO",
      "position": "BOTTOM",
      "writePolicy": "OPERATOR_ONLY",
      "locked": true
    },
    "routeLayerPolicy": "AUTHENTICATED_ROUTE_BRUSH_ONLY",
    "annotationPolicy": "REJECT_AT_EXPORT",
    "putImagePolicy": "OPERATOR_ONLY"
  }'::jsonb;
BEGIN
  BEGIN
    INSERT INTO rockdev.drawing_documents (
      id, photo_id, session_alias, background_pixel_sha256,
      background_blob_id, provisioning_idempotency_key,
      bootstrap_contract, bootstrap_contract_sha256,
      expected_admin_description, expected_admin_description_sha256,
      started_by
    ) VALUES (
      '18000000-0000-4000-8000-000000000061',
      '18000000-0000-4000-8000-000000000060',
      'topo-0000000000000000061', repeat('5', 64),
      '18000000-0000-4000-8000-000000000050',
      'drawpile-provision:18000000-0000-4000-8000-000000000061',
      contract, repeat('7', 64), 'raw insert must fail', repeat('8', 64),
      '18000000-0000-4000-8000-000000000001'
    );
    RAISE EXCEPTION 'expected unfrozen drawing insert rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'expected unfrozen drawing insert rejection'
       OR position('unavailable photo cannot accept topo work' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
END;
$test$;

SELECT rockdev.start_topo(
  '18000000-0000-4000-8000-000000000060',
  '18000000-0000-4000-8000-000000000001',
  repeat('5', 64)
) AS drawing_document_id \gset

DO $test$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM rockdev.protected_photos
    WHERE id = '18000000-0000-4000-8000-000000000060'
      AND freeze_state = 'FROZEN'
      AND frozen_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Start topo did not transactionally freeze the protected photo';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM rockdev.drawing_documents
    WHERE photo_id = '18000000-0000-4000-8000-000000000060'
      AND bootstrap_contract @> '{
        "schemaVersion": 2,
        "photoLayer": {
          "role": "PHOTO",
          "position": "BOTTOM",
          "writePolicy": "OPERATOR_ONLY",
          "locked": true
        }
      }'::jsonb
  ) THEN
    RAISE EXCEPTION 'drawing document lacks its locked immutable PHOTO layer contract';
  END IF;
  IF rockdev.start_topo(
    '18000000-0000-4000-8000-000000000060',
    '18000000-0000-4000-8000-000000000001',
    repeat('5', 64)
  ) <> (
    SELECT id FROM rockdev.drawing_documents
    WHERE photo_id = '18000000-0000-4000-8000-000000000060'
  ) THEN
    RAISE EXCEPTION 'one protected photo created more than one persistent document';
  END IF;
END;
$test$;

DO $test$
BEGIN
  BEGIN
    UPDATE rockdev.drawing_documents
    SET background_pixel_sha256 = repeat('7', 64)
    WHERE photo_id = '18000000-0000-4000-8000-000000000060';
    RAISE EXCEPTION 'expected immutable drawing background rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'expected immutable drawing background rejection'
       OR position('background identity cannot be changed' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
END;
$test$;

INSERT INTO rockdev.topo_lines (
  id, drawing_document_id, mutation_id, request_sha256,
  label, problem_name, created_by
) VALUES (
  '18000000-0000-4000-8000-000000000070', :'drawing_document_id',
  '18000000-0000-4000-8000-000000000071', repeat('8', 64),
  'Orange line', 'First problem',
  '18000000-0000-4000-8000-000000000001'
);
INSERT INTO rockdev.topo_lines (
  id, drawing_document_id, mutation_id, request_sha256,
  label, problem_name, created_by
) VALUES (
  '18000000-0000-4000-8000-000000000072', :'drawing_document_id',
  '18000000-0000-4000-8000-000000000073', repeat('9', 64),
  'Blue line', 'Second problem',
  '18000000-0000-4000-8000-000000000001'
);

DO $test$
BEGIN
  IF (
    SELECT count(DISTINCT semantic_layer_id)
    FROM rockdev.topo_lines
    WHERE drawing_document_id = (
      SELECT id FROM rockdev.drawing_documents
      WHERE photo_id = '18000000-0000-4000-8000-000000000060'
    )
  ) <> 2 THEN
    RAISE EXCEPTION 'each topo line did not receive its own semantic layer';
  END IF;
  UPDATE rockdev.topo_lines SET drawpile_layer_id = 2
  WHERE id = '18000000-0000-4000-8000-000000000070';
  BEGIN
    UPDATE rockdev.topo_lines SET drawpile_layer_id = 2
    WHERE id = '18000000-0000-4000-8000-000000000072';
    RAISE EXCEPTION 'expected duplicate Drawpile layer mapping rejection';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;
END;
$test$;

UPDATE rockdev.development_sites
SET current_state = 'BUSTED', current_state_version = 2, current_potential = NULL
WHERE id = '18000000-0000-4000-8000-000000000010';

DO $test$
BEGIN
  BEGIN
    INSERT INTO rockdev.topo_lines (
      drawing_document_id, mutation_id, request_sha256,
      label, problem_name, created_by
    ) VALUES (
      (SELECT id FROM rockdev.drawing_documents
       WHERE photo_id = '18000000-0000-4000-8000-000000000060'),
      '18000000-0000-4000-8000-000000000074', repeat('a', 64),
      'Rejected line', 'Busted-site problem',
      '18000000-0000-4000-8000-000000000001'
    );
    RAISE EXCEPTION 'expected topo line rejection on busted site';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'expected topo line rejection on busted site'
       OR position('unavailable photo cannot accept topo work' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
END;
$test$;

ROLLBACK;
