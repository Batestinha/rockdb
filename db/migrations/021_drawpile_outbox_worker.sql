CREATE TYPE rockdev.drawpile_command_event_kind AS ENUM (
  'CLAIMED',
  'SUCCEEDED',
  'FAILED',
  'ORPHANED'
);

CREATE TYPE rockdev.drawpile_command_failure_code AS ENUM (
  'agent_unavailable',
  'agent_contract_mismatch',
  'agent_rejected_background_unavailable',
  'agent_rejected_background_digest_mismatch',
  'agent_rejected_session_alias_conflict',
  'agent_rejected_session_contract_mismatch',
  'agent_rejected_layer_identity_conflict',
  'agent_rejected_document_unavailable',
  'media_gateway_unavailable',
  'command_contract_invalid',
  'command_identity_mismatch',
  'drawing_unavailable',
  'unexpected_failure'
);

CREATE TYPE rockdev.drawpile_command_completion_outcome AS ENUM (
  'APPLIED',
  'STALE',
  'ORPHANED'
);

-- Worker reconciliation runs with a pg_catalog-only SECURITY DEFINER path.
-- Its document/line updates cascade into the aggregate-revision trigger, so
-- make that invoker trigger independent of caller search_path too. PostGIS is
-- installed in public by migration 001; qualify its immutable equality
-- operator by schema instead of trusting public as a lookup path.
CREATE OR REPLACE FUNCTION rockdev.bump_site_for_site_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
BEGIN
  IF NEW.aggregate_revision <> OLD.aggregate_revision
     AND NEW.aggregate_revision <> OLD.aggregate_revision + 1 THEN
    RAISE EXCEPTION 'site aggregate revision can advance by exactly one';
  END IF;

  IF NEW.area_id IS DISTINCT FROM OLD.area_id
     OR NEW.name IS DISTINCT FROM OLD.name
     OR NOT (NEW.location OPERATOR(public.=) OLD.location)
     OR NEW.current_state IS DISTINCT FROM OLD.current_state
     OR NEW.current_state_version IS DISTINCT FROM OLD.current_state_version
     OR NEW.current_potential IS DISTINCT FROM OLD.current_potential
     OR NEW.source_kind IS DISTINCT FROM OLD.source_kind
     OR NEW.source_feature_id IS DISTINCT FROM OLD.source_feature_id
     OR NEW.source_project_id IS DISTINCT FROM OLD.source_project_id
     OR NEW.current_source_version IS DISTINCT FROM OLD.current_source_version
     OR NEW.archived_at IS DISTINCT FROM OLD.archived_at
     OR NEW.archived_by IS DISTINCT FROM OLD.archived_by
     OR NEW.archive_reason IS DISTINCT FROM OLD.archive_reason THEN
    NEW.aggregate_revision := OLD.aggregate_revision + 1;
  END IF;
  RETURN NEW;
END;
$function$;

CREATE FUNCTION rockdev.drawpile_route_layer_name(
  target_stable_code text,
  target_label text
)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
STRICT
SET search_path = pg_catalog
AS $function$
DECLARE
  source_character text;
  source_code_point integer;
  normalized_label text;
  normalized_units integer;
  normalized_result text := '';
  separator_pending boolean := false;
BEGIN
  IF target_stable_code !~ '^R[0-9]{3,}$'
     OR char_length(target_stable_code) > 24
     OR char_length(btrim(target_label)) NOT BETWEEN 1 AND 120 THEN
    RAISE EXCEPTION 'invalid Drawpile route-layer naming input';
  END IF;
  normalized_label := normalize(target_label, NFC);
  FOR source_character IN
    SELECT regexp_split_to_table(normalized_label, '')
  LOOP
    source_code_point := ascii(source_character);
    IF source_code_point BETWEEN 1 AND 31
       OR source_code_point BETWEEN 127 AND 159
       OR source_code_point IN (
         173, 1564, 1757, 1807, 6158, 65279, 65529, 65530, 65531,
         6964, 6965, 720896, 724125, 917505
       )
       OR source_code_point BETWEEN 1536 AND 1541
       OR source_code_point BETWEEN 2192 AND 2193
       OR source_code_point = 2274
       OR source_code_point BETWEEN 8203 AND 8207
       OR source_code_point BETWEEN 8234 AND 8238
       OR source_code_point BETWEEN 8288 AND 8292
       OR source_code_point BETWEEN 8294 AND 8303
       OR source_code_point BETWEEN 78896 AND 78911
       OR source_code_point BETWEEN 113824 AND 113827
       OR source_code_point BETWEEN 119155 AND 119162
       OR source_code_point BETWEEN 917536 AND 917631
       OR source_code_point IN (
         9, 10, 11, 12, 13, 32, 160, 5760, 8232, 8233, 8239, 8287, 12288
       )
       OR source_code_point BETWEEN 8192 AND 8202 THEN
      separator_pending := normalized_result <> '';
    ELSE
      IF separator_pending THEN
        normalized_result := normalized_result || ' ';
        separator_pending := false;
      END IF;
      normalized_result := normalized_result || source_character;
    END IF;
  END LOOP;

  IF normalized_result = '' THEN
    RETURN target_stable_code;
  END IF;
  normalized_result := target_stable_code || ' ' || normalized_result;
  normalized_units := 0;
  normalized_label := '';
  FOR source_character IN
    SELECT regexp_split_to_table(normalized_result, '')
  LOOP
    source_code_point := ascii(source_character);
    IF normalized_units
       + (CASE WHEN source_code_point > 65535 THEN 2 ELSE 1 END) > 160 THEN
      EXIT;
    END IF;
    normalized_units := normalized_units
      + (CASE WHEN source_code_point > 65535 THEN 2 ELSE 1 END);
    normalized_label := normalized_label || source_character;
  END LOOP;
  RETURN rtrim(normalized_label);
END;
$function$;

-- There was no deployable Drawpile command worker before this migration.
-- Refuse to invent retry leases or route names for partially processed legacy
-- commands; operators must resolve such pre-cutover data explicitly.
DO $preflight$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM rockdev.adapter_command_executions
    WHERE adapter_key = 'drawpile'
  ) THEN
    RAISE EXCEPTION
      'Drawpile worker migration requires no pre-existing Drawpile executions';
  END IF;

  IF EXISTS (
    SELECT 1 FROM rockdev.outbox
    WHERE topic IN ('drawpile.document.provision', 'drawpile.route_layer.create')
  ) THEN
    RAISE EXCEPTION
      'Drawpile worker migration requires no pre-existing Drawpile outbox commands';
  END IF;
END;
$preflight$;

ALTER TABLE rockdev.outbox
  ADD CONSTRAINT rockdev_drawpile_outbox_identity_shape CHECK (
    topic NOT IN ('drawpile.document.provision', 'drawpile.route_layer.create')
    OR (
      jsonb_typeof(payload) = 'object'
      AND payload ->> 'idempotencyKey' ~
        '^drawpile-(provision|layer):[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      AND payload ->> 'drawingDocumentId' = aggregate_id::text
      AND (
        (
          topic = 'drawpile.document.provision'
          AND payload ?& ARRAY[
            'drawingDocumentId', 'photoId', 'backgroundBlobId',
            'backgroundBlobSha256', 'backgroundPixelSha256',
            'idempotencyKey', 'bootstrapContract', 'bootstrapContractSha256'
          ]
          AND payload - ARRAY[
            'drawingDocumentId', 'photoId', 'backgroundBlobId',
            'backgroundBlobSha256', 'backgroundPixelSha256',
            'idempotencyKey', 'bootstrapContract', 'bootstrapContractSha256'
          ] = '{}'::jsonb
          AND payload ->> 'idempotencyKey' =
            'drawpile-provision:' || aggregate_id::text
        )
        OR (
          topic = 'drawpile.route_layer.create'
          AND payload ?& ARRAY[
            'drawingDocumentId', 'lineId', 'stableCode', 'semanticLayerId',
            'label', 'layerName', 'brushPolicy', 'idempotencyKey'
          ]
          AND payload - ARRAY[
            'drawingDocumentId', 'lineId', 'stableCode', 'semanticLayerId',
            'label', 'layerName', 'brushPolicy', 'idempotencyKey'
          ] = '{}'::jsonb
          AND payload ->> 'lineId' ~
            '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
          AND payload ->> 'idempotencyKey' =
            'drawpile-layer:' || (payload ->> 'lineId')
          AND jsonb_typeof(payload -> 'layerName') = 'string'
          AND char_length(payload ->> 'layerName') BETWEEN 1 AND 160
          AND payload ->> 'layerName' = rockdev.drawpile_route_layer_name(
            payload ->> 'stableCode', payload ->> 'label'
          )
        )
      )
    )
  );

CREATE UNIQUE INDEX rockdev_drawpile_outbox_idempotency_unique
ON rockdev.outbox ((payload ->> 'idempotencyKey'))
WHERE topic IN ('drawpile.document.provision', 'drawpile.route_layer.create');

CREATE TABLE rockdev.drawpile_command_controls (
  idempotency_key text PRIMARY KEY
    REFERENCES rockdev.adapter_command_executions(idempotency_key) ON DELETE RESTRICT,
  recovery_after_seconds integer NOT NULL
    CHECK (recovery_after_seconds BETWEEN 30 AND 86400),
  max_attempts integer NOT NULL CHECK (max_attempts BETWEEN 1 AND 20),
  retry_base_seconds integer NOT NULL
    CHECK (retry_base_seconds BETWEEN 1 AND 86400),
  retry_max_seconds integer NOT NULL
    CHECK (retry_max_seconds BETWEEN retry_base_seconds AND 604800),
  current_claim_token uuid NOT NULL UNIQUE,
  current_worker_instance_id text NOT NULL
    CHECK (current_worker_instance_id ~ '^[a-z0-9][a-z0-9._-]{0,127}$'),
  current_attempt integer NOT NULL CHECK (current_attempt BETWEEN 1 AND 20),
  stale_recovery_count integer NOT NULL DEFAULT 0
    CHECK (stale_recovery_count BETWEEN 0 AND 20),
  terminal boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  claimed_at timestamptz NOT NULL,
  terminal_at timestamptz,
  CHECK ((terminal_at IS NOT NULL) = terminal),
  CHECK (current_attempt <= max_attempts)
);

CREATE TABLE rockdev.drawpile_command_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idempotency_key text NOT NULL
    REFERENCES rockdev.adapter_command_executions(idempotency_key) ON DELETE RESTRICT,
  claim_token uuid NOT NULL,
  attempt integer NOT NULL CHECK (attempt BETWEEN 1 AND 20),
  worker_instance_id text NOT NULL
    CHECK (worker_instance_id ~ '^[a-z0-9][a-z0-9._-]{0,127}$'),
  kind rockdev.drawpile_command_event_kind NOT NULL,
  failure_code rockdev.drawpile_command_failure_code,
  terminal boolean NOT NULL,
  result_payload_sha256 text CHECK (result_payload_sha256 ~ '^[a-f0-9]{64}$'),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (claim_token, kind),
  CHECK (
    (kind = 'CLAIMED' AND NOT terminal
      AND failure_code IS NULL AND result_payload_sha256 IS NULL)
    OR (kind = 'SUCCEEDED' AND terminal
      AND failure_code IS NULL AND result_payload_sha256 IS NOT NULL)
    OR (kind = 'FAILED'
      AND failure_code IS NOT NULL AND result_payload_sha256 IS NULL)
    OR (kind = 'ORPHANED' AND terminal
      AND failure_code IS NOT NULL AND result_payload_sha256 IS NOT NULL)
  )
);

CREATE FUNCTION rockdev.prevent_drawpile_control_policy_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW.idempotency_key <> OLD.idempotency_key
     OR NEW.recovery_after_seconds <> OLD.recovery_after_seconds
     OR NEW.max_attempts <> OLD.max_attempts
     OR NEW.retry_base_seconds <> OLD.retry_base_seconds
     OR NEW.retry_max_seconds <> OLD.retry_max_seconds
     OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'Drawpile command retry policy is immutable';
  END IF;
  IF NEW.current_attempt < OLD.current_attempt THEN
    RAISE EXCEPTION 'Drawpile command attempt cannot decrease';
  END IF;
  IF NEW.current_attempt = OLD.current_attempt
     AND NEW.stale_recovery_count < OLD.stale_recovery_count THEN
    RAISE EXCEPTION 'Drawpile stale recovery count cannot decrease within an attempt';
  END IF;
  IF NEW.current_attempt > OLD.current_attempt AND NEW.stale_recovery_count <> 0 THEN
    RAISE EXCEPTION 'Drawpile stale recovery count must reset on a new attempt';
  END IF;
  IF OLD.terminal AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'terminal Drawpile command control is immutable';
  END IF;
  RETURN NEW;
END;
$function$;

CREATE TRIGGER rockdev_drawpile_command_controls_policy_immutable
BEFORE UPDATE ON rockdev.drawpile_command_controls
FOR EACH ROW EXECUTE FUNCTION rockdev.prevent_drawpile_control_policy_mutation();

CREATE TRIGGER rockdev_drawpile_command_controls_reject_delete
BEFORE DELETE ON rockdev.drawpile_command_controls
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();

CREATE TRIGGER rockdev_drawpile_command_controls_reject_truncate
BEFORE TRUNCATE ON rockdev.drawpile_command_controls
FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();

CREATE TRIGGER rockdev_drawpile_command_events_immutable
BEFORE UPDATE OR DELETE ON rockdev.drawpile_command_events
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();

CREATE TRIGGER rockdev_drawpile_command_events_reject_truncate
BEFORE TRUNCATE ON rockdev.drawpile_command_events
FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();

CREATE FUNCTION rockdev.prevent_drawpile_outbox_identity_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.topic LIKE 'drawpile.%' THEN
      RAISE EXCEPTION 'Drawpile outbox commands cannot be deleted';
    END IF;
    RETURN OLD;
  END IF;
  IF (OLD.topic LIKE 'drawpile.%') IS DISTINCT FROM (NEW.topic LIKE 'drawpile.%') THEN
    RAISE EXCEPTION 'Drawpile outbox namespace is immutable';
  END IF;
  IF OLD.topic LIKE 'drawpile.%' AND (
    NEW.id <> OLD.id
    OR NEW.topic <> OLD.topic
    OR NEW.aggregate_id <> OLD.aggregate_id
    OR NEW.payload <> OLD.payload
    OR NEW.created_at <> OLD.created_at
  ) THEN
    RAISE EXCEPTION 'Drawpile outbox command identity is immutable';
  END IF;
  IF OLD.topic LIKE 'drawpile.%'
     AND OLD.delivered_at IS NOT NULL
     AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'delivered Drawpile outbox commands are immutable';
  END IF;
  IF OLD.topic LIKE 'drawpile.%' AND NEW.attempts < OLD.attempts THEN
    RAISE EXCEPTION 'Drawpile outbox attempts cannot decrease';
  END IF;
  RETURN NEW;
END;
$function$;

CREATE TRIGGER rockdev_drawpile_outbox_identity_immutable
BEFORE UPDATE OR DELETE ON rockdev.outbox
FOR EACH ROW EXECUTE FUNCTION rockdev.prevent_drawpile_outbox_identity_mutation();

CREATE FUNCTION rockdev.guard_drawpile_domain_insert()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_TABLE_NAME = 'drawing_documents' THEN
    IF NEW.state <> 'PENDING_PROVISION'
       OR NEW.drawpile_session_ulid IS NOT NULL
       OR NEW.drawpile_photo_layer_id IS NOT NULL
       OR NEW.provisioned_at IS NOT NULL
       OR NEW.archived_at IS NOT NULL
       OR NEW.failure_detail IS NOT NULL THEN
      RAISE EXCEPTION 'drawing documents must enter through pending provisioning';
    END IF;
  ELSIF TG_TABLE_NAME = 'topo_lines' AND NEW.drawpile_layer_id IS NOT NULL THEN
    RAISE EXCEPTION 'Drawpile route layer IDs cannot be supplied on insert';
  END IF;
  RETURN NEW;
END;
$function$;

CREATE TRIGGER rockdev_00_drawing_insert_requires_pending_provision
BEFORE INSERT ON rockdev.drawing_documents
FOR EACH ROW EXECUTE FUNCTION rockdev.guard_drawpile_domain_insert();

CREATE TRIGGER rockdev_00_topo_line_insert_rejects_native_layer
BEFORE INSERT ON rockdev.topo_lines
FOR EACH ROW EXECUTE FUNCTION rockdev.guard_drawpile_domain_insert();

CREATE FUNCTION rockdev.guard_drawpile_outbox_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
BEGIN
  IF NEW.topic LIKE 'drawpile.%'
     AND NEW.topic NOT IN (
       'drawpile.document.provision',
       'drawpile.route_layer.create',
       'drawpile.export.freeze',
       'drawpile.session.reset'
     ) THEN
    RAISE EXCEPTION 'unsupported Drawpile outbox topic';
  ELSIF NEW.topic = 'drawpile.document.provision' THEN
    IF jsonb_typeof(NEW.payload) IS DISTINCT FROM 'object'
       OR NOT (NEW.payload ?& ARRAY[
         'drawingDocumentId', 'photoId', 'backgroundBlobId',
         'backgroundBlobSha256', 'backgroundPixelSha256',
         'idempotencyKey', 'bootstrapContract', 'bootstrapContractSha256'
       ])
       OR NEW.payload - ARRAY[
         'drawingDocumentId', 'photoId', 'backgroundBlobId',
         'backgroundBlobSha256', 'backgroundPixelSha256',
         'idempotencyKey', 'bootstrapContract', 'bootstrapContractSha256'
       ] IS DISTINCT FROM '{}'::jsonb
       OR NOT EXISTS (
      SELECT 1
      FROM rockdev.drawing_documents AS document
      JOIN rockdev.media_blobs AS blob
        ON blob.id = document.background_blob_id
      WHERE document.id = NEW.aggregate_id
        AND NEW.payload ->> 'drawingDocumentId' = document.id::text
        AND NEW.payload ->> 'photoId' = document.photo_id::text
        AND NEW.payload ->> 'backgroundBlobId' = document.background_blob_id::text
        AND NEW.payload ->> 'backgroundBlobSha256' = blob.sha256
        AND NEW.payload ->> 'backgroundPixelSha256' = document.background_pixel_sha256
        AND NEW.payload ->> 'idempotencyKey' = document.provisioning_idempotency_key
        AND NEW.payload -> 'bootstrapContract' = document.bootstrap_contract
        AND NEW.payload ->> 'bootstrapContractSha256' = document.bootstrap_contract_sha256
    ) THEN
      RAISE EXCEPTION 'Drawpile provision outbox payload does not match its document';
    END IF;
  ELSIF NEW.topic = 'drawpile.route_layer.create' THEN
    IF jsonb_typeof(NEW.payload) IS DISTINCT FROM 'object'
       OR NOT (NEW.payload ?& ARRAY[
         'drawingDocumentId', 'lineId', 'stableCode', 'semanticLayerId',
         'label', 'layerName', 'brushPolicy', 'idempotencyKey'
       ])
       OR NEW.payload - ARRAY[
         'drawingDocumentId', 'lineId', 'stableCode', 'semanticLayerId',
         'label', 'layerName', 'brushPolicy', 'idempotencyKey'
       ] IS DISTINCT FROM '{}'::jsonb
       OR NOT EXISTS (
      SELECT 1
      FROM rockdev.topo_lines AS line
      JOIN rockdev.drawing_documents AS document
        ON document.id = line.drawing_document_id
      WHERE document.id = NEW.aggregate_id
        AND NEW.payload ->> 'drawingDocumentId' = document.id::text
        AND NEW.payload ->> 'lineId' = line.id::text
        AND NEW.payload ->> 'semanticLayerId' = line.semantic_layer_id::text
        AND NEW.payload ->> 'stableCode' = line.stable_code
        AND NEW.payload ->> 'label' = line.label
        AND NEW.payload ->> 'brushPolicy' = line.brush_policy
        AND NEW.payload ->> 'idempotencyKey' = 'drawpile-layer:' || line.id::text
        AND jsonb_typeof(NEW.payload -> 'layerName') = 'string'
        AND char_length(NEW.payload ->> 'layerName') BETWEEN 1 AND 160
        AND NEW.payload ->> 'layerName' = rockdev.drawpile_route_layer_name(
          line.stable_code, line.label
        )
    ) THEN
      RAISE EXCEPTION 'Drawpile route-layer outbox payload does not match its line';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

CREATE TRIGGER rockdev_drawpile_outbox_insert_guard
BEFORE INSERT ON rockdev.outbox
FOR EACH ROW EXECUTE FUNCTION rockdev.guard_drawpile_outbox_insert();

ALTER TABLE rockdev.drawing_documents
  ADD CONSTRAINT rockdev_drawing_provisioning_shape CHECK (
    (
      state = 'PENDING_PROVISION'
      AND drawpile_session_ulid IS NULL
      AND drawpile_photo_layer_id IS NULL
      AND provisioned_at IS NULL
      AND archived_at IS NULL
      AND failure_detail IS NULL
    )
    OR (
      state = 'ACTIVE'
      AND drawpile_session_ulid IS NOT NULL
      AND drawpile_photo_layer_id IS NOT NULL
      AND provisioned_at IS NOT NULL
      AND archived_at IS NULL
      AND failure_detail IS NULL
    )
    OR (
      state = 'ARCHIVED'
      AND drawpile_session_ulid IS NOT NULL
      AND drawpile_photo_layer_id IS NOT NULL
      AND provisioned_at IS NOT NULL
      AND archived_at IS NOT NULL
      AND failure_detail IS NULL
    )
    OR (
      state = 'FAILED'
      AND drawpile_session_ulid IS NULL
      AND drawpile_photo_layer_id IS NULL
      AND provisioned_at IS NULL
      AND archived_at IS NULL
      AND failure_detail IS NOT NULL
      AND failure_detail = btrim(failure_detail)
      AND length(failure_detail) BETWEEN 1 AND 255
    )
  );

CREATE FUNCTION rockdev.prevent_drawing_provisioning_regression()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  IF OLD.state = 'PENDING_PROVISION'
     AND NEW.state NOT IN ('PENDING_PROVISION', 'ACTIVE', 'FAILED') THEN
    RAISE EXCEPTION 'invalid pending Drawpile provisioning transition';
  END IF;
  IF OLD.state = 'ACTIVE' AND NEW.state NOT IN ('ACTIVE', 'ARCHIVED') THEN
    RAISE EXCEPTION 'active Drawpile documents cannot regress';
  END IF;
  IF OLD.state IN ('ARCHIVED', 'FAILED') AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'terminal Drawpile document state is immutable';
  END IF;
  RETURN NEW;
END;
$function$;

CREATE TRIGGER rockdev_drawing_provisioning_no_regression
BEFORE UPDATE ON rockdev.drawing_documents
FOR EACH ROW EXECUTE FUNCTION rockdev.prevent_drawing_provisioning_regression();

CREATE FUNCTION rockdev.claim_next_drawpile_command(
  target_worker_instance_id text,
  target_recovery_after_seconds integer,
  target_max_attempts integer,
  target_retry_base_seconds integer,
  target_retry_max_seconds integer
)
RETURNS TABLE (
  outbox_id bigint,
  command_topic text,
  aggregate_id uuid,
  idempotency_key text,
  payload jsonb,
  payload_sha256 text,
  attempt integer,
  claim_token uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
DECLARE
  candidate rockdev.outbox%ROWTYPE;
  existing rockdev.adapter_command_executions%ROWTYPE;
  control rockdev.drawpile_command_controls%ROWTYPE;
  expected_key text;
  expected_sha256 text;
  now_at timestamptz := clock_timestamp();
  exhausted_target_type text;
  exhausted_target_id text;
BEGIN
  IF target_worker_instance_id !~ '^[a-z0-9][a-z0-9._-]{0,127}$' THEN
    RAISE EXCEPTION 'invalid Drawpile worker instance identifier';
  END IF;
  IF target_recovery_after_seconds NOT BETWEEN 30 AND 86400
     OR target_max_attempts NOT BETWEEN 1 AND 20
     OR target_retry_base_seconds NOT BETWEEN 1 AND 86400
     OR target_retry_max_seconds NOT BETWEEN target_retry_base_seconds AND 604800 THEN
    RAISE EXCEPTION 'invalid Drawpile worker retry contract';
  END IF;

  SELECT outbox_row.* INTO candidate
  FROM rockdev.outbox AS outbox_row
  LEFT JOIN rockdev.adapter_command_executions AS execution
    ON execution.outbox_id = outbox_row.id
  LEFT JOIN rockdev.drawpile_command_controls AS command_control
    ON command_control.idempotency_key = execution.idempotency_key
  WHERE outbox_row.delivered_at IS NULL
    AND outbox_row.topic IN (
      'drawpile.document.provision',
      'drawpile.route_layer.create'
    )
    AND (
      outbox_row.topic = 'drawpile.document.provision'
      OR NOT EXISTS (
        SELECT 1
        FROM rockdev.drawing_documents AS document
        WHERE document.id = outbox_row.aggregate_id
          AND document.state = 'PENDING_PROVISION'
      )
    )
    AND (
      execution.idempotency_key IS NULL
      OR (
        execution.state = 'RUNNING'
        AND NOT command_control.terminal
        AND execution.last_attempted_at <=
          now_at - make_interval(secs => command_control.recovery_after_seconds)
      )
      OR (
        execution.state = 'FAILED'
        AND NOT command_control.terminal
        AND execution.attempts < command_control.max_attempts
        AND execution.last_error IN (
          'agent_unavailable',
          'media_gateway_unavailable',
          'unexpected_failure'
        )
        AND execution.last_attempted_at <= now_at - make_interval(
          secs => least(
            command_control.retry_max_seconds::numeric,
            command_control.retry_base_seconds::numeric
              * power(2::numeric, least(execution.attempts - 1, 20))
          )::integer
        )
      )
    )
  ORDER BY outbox_row.id
  FOR UPDATE OF outbox_row SKIP LOCKED
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  expected_key := candidate.payload ->> 'idempotencyKey';
  expected_sha256 := encode(
    public.digest(convert_to(candidate.payload::text, 'UTF8'), 'sha256'),
    'hex'
  );

  SELECT * INTO existing
  FROM rockdev.adapter_command_executions AS execution
  WHERE execution.outbox_id = candidate.id
  FOR UPDATE;

  claim_token := gen_random_uuid();
  IF FOUND THEN
    SELECT * INTO STRICT control
    FROM rockdev.drawpile_command_controls AS command_control
    WHERE command_control.idempotency_key = existing.idempotency_key
    FOR UPDATE;
    IF existing.idempotency_key IS DISTINCT FROM expected_key
       OR existing.adapter_key IS DISTINCT FROM 'drawpile'
       OR existing.command_topic IS DISTINCT FROM candidate.topic
       OR existing.aggregate_id IS DISTINCT FROM candidate.aggregate_id
       OR existing.payload_sha256 IS DISTINCT FROM expected_sha256
       OR control.terminal THEN
      RAISE EXCEPTION 'Drawpile command execution identity mismatch';
    END IF;

    IF existing.state = 'RUNNING'
       AND existing.attempts >= control.max_attempts
       AND control.stale_recovery_count >= 20 THEN
      UPDATE rockdev.adapter_command_executions AS execution
      SET state = 'FAILED',
          last_attempted_at = now_at,
          last_error = 'unexpected_failure',
          result_payload = NULL,
          completed_at = NULL
      WHERE execution.idempotency_key = expected_key;
      UPDATE rockdev.drawpile_command_controls AS command_control
      SET terminal = true,
          terminal_at = now_at
      WHERE command_control.idempotency_key = expected_key;
      UPDATE rockdev.outbox
      SET attempts = existing.attempts,
          last_error = 'unexpected_failure'
      WHERE id = candidate.id;
      INSERT INTO rockdev.drawpile_command_events (
        idempotency_key, claim_token, attempt, worker_instance_id,
        kind, failure_code, terminal
      ) VALUES (
        expected_key, control.current_claim_token, existing.attempts,
        control.current_worker_instance_id, 'FAILED', 'unexpected_failure', true
      );
      IF candidate.topic = 'drawpile.document.provision' THEN
        UPDATE rockdev.drawing_documents
        SET state = 'FAILED',
            failure_detail = 'unexpected_failure'
        WHERE id = candidate.aggregate_id
          AND state = 'PENDING_PROVISION';
      END IF;
      exhausted_target_type := 'rockdev.drawing_document';
      exhausted_target_id := candidate.aggregate_id::text;
      IF candidate.topic = 'drawpile.route_layer.create' THEN
        SELECT line.id::text INTO exhausted_target_id
        FROM rockdev.topo_lines AS line
        WHERE line.drawing_document_id = candidate.aggregate_id
          AND line.id::text = candidate.payload ->> 'lineId';
        IF FOUND THEN
          exhausted_target_type := 'rockdev.topo_line';
        ELSE
          exhausted_target_id := candidate.aggregate_id::text;
        END IF;
      END IF;
      INSERT INTO audit.events (
        actor_service, action, target_type, target_id, detail
      ) VALUES (
        'topomare-drawpile-worker',
        'rockdev.drawpile.command.recovery_exhausted',
        exhausted_target_type,
        exhausted_target_id,
        jsonb_build_object(
          'schemaVersion', 1,
          'commandTopic', candidate.topic,
          'idempotencyKey', expected_key,
          'attempt', existing.attempts,
          'failureCode', 'unexpected_failure',
          'payloadSha256', expected_sha256,
          'companionLookupRequired', true
        )
      );
      RETURN;
    END IF;

    IF existing.state = 'RUNNING' AND existing.attempts >= control.max_attempts THEN
      attempt := existing.attempts;
    ELSE
      attempt := existing.attempts + 1;
    END IF;
    IF attempt > control.max_attempts THEN
      RAISE EXCEPTION 'Drawpile command attempt exceeded frozen retry policy';
    END IF;
    UPDATE rockdev.adapter_command_executions AS execution
    SET state = 'RUNNING',
        attempts = attempt,
        last_attempted_at = now_at,
        completed_at = NULL,
        last_error = NULL,
        result_payload = NULL
    WHERE execution.idempotency_key = expected_key;
    UPDATE rockdev.drawpile_command_controls AS command_control
    SET current_claim_token = claim_token,
        current_worker_instance_id = target_worker_instance_id,
        current_attempt = attempt,
        stale_recovery_count = CASE
          WHEN attempt = control.current_attempt
            THEN control.stale_recovery_count + 1
          ELSE 0
        END,
        claimed_at = now_at
    WHERE command_control.idempotency_key = expected_key;
  ELSE
    attempt := 1;
    INSERT INTO rockdev.adapter_command_executions (
      idempotency_key, outbox_id, adapter_key, command_topic,
      aggregate_id, payload_sha256, state, attempts,
      first_attempted_at, last_attempted_at
    ) VALUES (
      expected_key, candidate.id, 'drawpile', candidate.topic,
      candidate.aggregate_id, expected_sha256, 'RUNNING', attempt,
      now_at, now_at
    );
    INSERT INTO rockdev.drawpile_command_controls (
      idempotency_key, recovery_after_seconds, max_attempts,
      retry_base_seconds, retry_max_seconds, current_claim_token,
      current_worker_instance_id, current_attempt, claimed_at
    ) VALUES (
      expected_key, target_recovery_after_seconds, target_max_attempts,
      target_retry_base_seconds, target_retry_max_seconds, claim_token,
      target_worker_instance_id, attempt, now_at
    );
  END IF;

  INSERT INTO rockdev.drawpile_command_events (
    idempotency_key, claim_token, attempt, worker_instance_id, kind, terminal
  ) VALUES (
    expected_key, claim_token, attempt, target_worker_instance_id, 'CLAIMED', false
  );

  UPDATE rockdev.outbox
  SET attempts = attempt,
      last_error = NULL
  WHERE id = candidate.id;

  outbox_id := candidate.id;
  command_topic := candidate.topic;
  aggregate_id := candidate.aggregate_id;
  idempotency_key := expected_key;
  payload := candidate.payload;
  payload_sha256 := expected_sha256;
  RETURN NEXT;
END;
$function$;

CREATE FUNCTION rockdev.fail_drawpile_command(
  target_outbox_id bigint,
  target_idempotency_key text,
  target_payload_sha256 text,
  target_attempt integer,
  target_worker_instance_id text,
  target_claim_token uuid,
  target_failure_code rockdev.drawpile_command_failure_code,
  target_retryable boolean
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
DECLARE
  execution rockdev.adapter_command_executions%ROWTYPE;
  outbox_row rockdev.outbox%ROWTYPE;
  control rockdev.drawpile_command_controls%ROWTYPE;
  is_terminal boolean;
  target_type text;
  safe_target_id text;
BEGIN
  IF target_worker_instance_id !~ '^[a-z0-9][a-z0-9._-]{0,127}$'
     OR target_payload_sha256 !~ '^[a-f0-9]{64}$'
     OR target_attempt NOT BETWEEN 1 AND 20
     OR target_retryable IS DISTINCT FROM (
       target_failure_code IN (
         'agent_unavailable',
         'media_gateway_unavailable',
         'unexpected_failure'
       )
     ) THEN
    RAISE EXCEPTION 'invalid Drawpile failure reconciliation input';
  END IF;

  SELECT * INTO STRICT outbox_row
  FROM rockdev.outbox
  WHERE id = target_outbox_id
  FOR UPDATE;
  SELECT * INTO STRICT execution
  FROM rockdev.adapter_command_executions
  WHERE idempotency_key = target_idempotency_key
  FOR UPDATE;
  SELECT * INTO STRICT control
  FROM rockdev.drawpile_command_controls
  WHERE idempotency_key = target_idempotency_key
  FOR UPDATE;

  IF execution.outbox_id IS DISTINCT FROM outbox_row.id
     OR execution.adapter_key IS DISTINCT FROM 'drawpile'
     OR execution.command_topic IS DISTINCT FROM outbox_row.topic
     OR outbox_row.topic NOT IN (
       'drawpile.document.provision', 'drawpile.route_layer.create'
     )
     OR execution.aggregate_id IS DISTINCT FROM outbox_row.aggregate_id
     OR execution.payload_sha256 IS DISTINCT FROM target_payload_sha256
     OR outbox_row.payload ->> 'idempotencyKey' IS DISTINCT FROM target_idempotency_key
     OR encode(public.digest(convert_to(outbox_row.payload::text, 'UTF8'), 'sha256'), 'hex')
        IS DISTINCT FROM target_payload_sha256 THEN
    RAISE EXCEPTION 'Drawpile failure reconciliation identity mismatch';
  END IF;
  IF execution.state = 'SUCCEEDED' OR control.terminal THEN
    RETURN false;
  END IF;
  IF execution.state IS DISTINCT FROM 'RUNNING'
     OR execution.attempts IS DISTINCT FROM target_attempt
     OR control.current_attempt IS DISTINCT FROM target_attempt
     OR control.current_worker_instance_id IS DISTINCT FROM target_worker_instance_id
     OR control.current_claim_token IS DISTINCT FROM target_claim_token
     OR NOT EXISTS (
       SELECT 1
       FROM rockdev.drawpile_command_events AS event
       WHERE event.idempotency_key = target_idempotency_key
         AND event.claim_token = target_claim_token
         AND event.attempt = target_attempt
         AND event.worker_instance_id = target_worker_instance_id
         AND event.kind = 'CLAIMED'
     ) THEN
    RETURN false;
  END IF;

  is_terminal := NOT target_retryable OR target_attempt >= control.max_attempts;
  UPDATE rockdev.adapter_command_executions
  SET state = 'FAILED',
      last_attempted_at = clock_timestamp(),
      last_error = target_failure_code::text,
      result_payload = NULL,
      completed_at = NULL
  WHERE idempotency_key = target_idempotency_key;
  UPDATE rockdev.drawpile_command_controls
  SET terminal = is_terminal,
      terminal_at = CASE WHEN is_terminal THEN clock_timestamp() ELSE NULL END
  WHERE idempotency_key = target_idempotency_key;
  UPDATE rockdev.outbox
  SET attempts = target_attempt,
      last_error = target_failure_code::text
  WHERE id = target_outbox_id;
  INSERT INTO rockdev.drawpile_command_events (
    idempotency_key, claim_token, attempt, worker_instance_id,
    kind, failure_code, terminal
  ) VALUES (
    target_idempotency_key, target_claim_token, target_attempt,
    target_worker_instance_id, 'FAILED', target_failure_code, is_terminal
  );

  IF is_terminal AND outbox_row.topic = 'drawpile.document.provision' THEN
    UPDATE rockdev.drawing_documents
    SET state = 'FAILED',
        failure_detail = target_failure_code::text
    WHERE id = outbox_row.aggregate_id
      AND state = 'PENDING_PROVISION';
  END IF;

  IF is_terminal THEN
    target_type := 'rockdev.drawing_document';
    safe_target_id := outbox_row.aggregate_id::text;
    IF outbox_row.topic = 'drawpile.route_layer.create' THEN
      SELECT line.id::text INTO safe_target_id
      FROM rockdev.topo_lines AS line
      WHERE line.drawing_document_id = outbox_row.aggregate_id
        AND line.id::text = outbox_row.payload ->> 'lineId';
      IF FOUND THEN
        target_type := 'rockdev.topo_line';
      ELSE
        safe_target_id := outbox_row.aggregate_id::text;
      END IF;
    END IF;
    INSERT INTO audit.events (
      actor_service, action, target_type, target_id, detail
    ) VALUES (
      'topomare-drawpile-worker',
      'rockdev.drawpile.command.failed',
      target_type,
      safe_target_id,
      jsonb_build_object(
        'schemaVersion', 1,
        'commandTopic', outbox_row.topic,
        'idempotencyKey', target_idempotency_key,
        'attempt', target_attempt,
        'failureCode', target_failure_code::text,
        'terminal', true
      )
    );
  END IF;
  RETURN true;
END;
$function$;

CREATE FUNCTION rockdev.complete_drawpile_document_provision(
  target_outbox_id bigint,
  target_idempotency_key text,
  target_payload_sha256 text,
  target_attempt integer,
  target_worker_instance_id text,
  target_claim_token uuid,
  target_session_ulid text,
  target_photo_layer_id bigint,
  target_result_payload jsonb
)
RETURNS TABLE (
  completion_outcome rockdev.drawpile_command_completion_outcome,
  failure_code rockdev.drawpile_command_failure_code
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
DECLARE
  execution rockdev.adapter_command_executions%ROWTYPE;
  outbox_row rockdev.outbox%ROWTYPE;
  control rockdev.drawpile_command_controls%ROWTYPE;
  document rockdev.drawing_documents%ROWTYPE;
  expected_result_payload jsonb;
  result_sha256 text;
  domain_available boolean;
  orphan_code rockdev.drawpile_command_failure_code;
BEGIN
  IF target_worker_instance_id !~ '^[a-z0-9][a-z0-9._-]{0,127}$'
     OR target_payload_sha256 !~ '^[a-f0-9]{64}$'
     OR target_attempt NOT BETWEEN 1 AND 20
     OR target_session_ulid !~ '^[0-7][0-9a-hjkmnp-tv-z]{25}$'
     OR target_photo_layer_id NOT BETWEEN 1 AND 8388607
     OR jsonb_typeof(target_result_payload) IS DISTINCT FROM 'object'
     OR octet_length(convert_to(target_result_payload::text, 'UTF8')) > 65536 THEN
    RAISE EXCEPTION 'invalid Drawpile document completion input';
  END IF;

  SELECT * INTO STRICT outbox_row
  FROM rockdev.outbox
  WHERE id = target_outbox_id
  FOR UPDATE;
  SELECT * INTO STRICT execution
  FROM rockdev.adapter_command_executions
  WHERE idempotency_key = target_idempotency_key
  FOR UPDATE;
  SELECT * INTO STRICT control
  FROM rockdev.drawpile_command_controls
  WHERE idempotency_key = target_idempotency_key
  FOR UPDATE;
  SELECT * INTO STRICT document
  FROM rockdev.drawing_documents
  WHERE id = outbox_row.aggregate_id
  FOR UPDATE;

  IF outbox_row.topic IS DISTINCT FROM 'drawpile.document.provision'
     OR execution.outbox_id IS DISTINCT FROM outbox_row.id
     OR execution.adapter_key IS DISTINCT FROM 'drawpile'
     OR execution.command_topic IS DISTINCT FROM outbox_row.topic
     OR execution.aggregate_id IS DISTINCT FROM document.id
     OR execution.payload_sha256 IS DISTINCT FROM target_payload_sha256
     OR encode(public.digest(convert_to(outbox_row.payload::text, 'UTF8'), 'sha256'), 'hex')
        IS DISTINCT FROM target_payload_sha256
     OR outbox_row.payload ->> 'drawingDocumentId' IS DISTINCT FROM document.id::text
     OR outbox_row.payload ->> 'idempotencyKey' IS DISTINCT FROM
        document.provisioning_idempotency_key
     OR outbox_row.payload ->> 'bootstrapContractSha256' IS DISTINCT FROM
        document.bootstrap_contract_sha256
     OR outbox_row.payload -> 'bootstrapContract' IS DISTINCT FROM
        document.bootstrap_contract THEN
    RAISE EXCEPTION 'Drawpile document completion identity mismatch';
  END IF;

  expected_result_payload := jsonb_build_object(
    'schemaVersion', 1,
    'status', 'succeeded',
    'commandTopic', 'drawpile.document.provision',
    'idempotencyKey', target_idempotency_key,
    'payloadSha256', target_payload_sha256,
    'drawingDocumentId', document.id,
    'sessionAlias', document.session_alias,
    'drawpileSessionUlid', target_session_ulid,
    'photoLayerId', target_photo_layer_id,
    'bootstrapContractSha256', document.bootstrap_contract_sha256,
    'backgroundBlobSha256', document.bootstrap_contract ->> 'backgroundBlobSha256',
    'backgroundPixelSha256', document.background_pixel_sha256,
    'adminDescriptionSha256', document.expected_admin_description_sha256,
    'resetThreshold', 0,
    'verification', jsonb_build_object(
      'serverRelease', '2.3.0',
      'protocolVersion', '25.1',
      'sessionHosted', true,
      'photoLayerName', 'PHOTO',
      'photoLayerBottom', true,
      'photoLayerLocked', true,
      'photoLayerWritePolicy', 'OPERATOR_ONLY',
      'routeLayerPolicy', 'AUTHENTICATED_ROUTE_BRUSH_ONLY',
      'automaticHistoryReset', false
    )
  );
  IF target_result_payload IS DISTINCT FROM expected_result_payload THEN
    RAISE EXCEPTION 'Drawpile document completion result contract mismatch';
  END IF;
  result_sha256 := encode(
    public.digest(convert_to(target_result_payload::text, 'UTF8'), 'sha256'),
    'hex'
  );

  IF NOT EXISTS (
    SELECT 1
    FROM rockdev.drawpile_command_events AS event
    WHERE event.idempotency_key = target_idempotency_key
      AND event.claim_token = target_claim_token
      AND event.attempt = target_attempt
      AND event.worker_instance_id = target_worker_instance_id
      AND event.kind = 'CLAIMED'
  ) THEN
    RAISE EXCEPTION 'Drawpile document completion claim identity mismatch';
  END IF;

  IF execution.state = 'SUCCEEDED' THEN
    IF execution.result_payload IS DISTINCT FROM target_result_payload
       OR document.state IS DISTINCT FROM 'ACTIVE'
       OR document.drawpile_session_ulid IS DISTINCT FROM target_session_ulid
       OR document.drawpile_photo_layer_id IS DISTINCT FROM target_photo_layer_id THEN
      RAISE EXCEPTION 'Drawpile document completion result conflict';
    END IF;
    completion_outcome := 'STALE';
    failure_code := NULL;
    RETURN NEXT;
    RETURN;
  END IF;
  IF execution.result_payload IS NOT NULL THEN
    IF execution.result_payload IS DISTINCT FROM target_result_payload THEN
      RAISE EXCEPTION 'Drawpile document terminal result conflict';
    END IF;
    SELECT event.failure_code INTO STRICT orphan_code
    FROM rockdev.drawpile_command_events AS event
    WHERE event.idempotency_key = target_idempotency_key
      AND event.kind = 'ORPHANED'
      AND event.result_payload_sha256 = result_sha256;
    completion_outcome := 'ORPHANED';
    failure_code := orphan_code;
    RETURN NEXT;
    RETURN;
  END IF;
  IF execution.state = 'FAILED' AND control.terminal THEN
    orphan_code := execution.last_error::rockdev.drawpile_command_failure_code;
    UPDATE rockdev.adapter_command_executions
    SET last_attempted_at = clock_timestamp(),
        result_payload = target_result_payload
    WHERE idempotency_key = target_idempotency_key;
    INSERT INTO rockdev.drawpile_command_events (
      idempotency_key, claim_token, attempt, worker_instance_id, kind,
      failure_code, terminal, result_payload_sha256
    ) VALUES (
      target_idempotency_key, target_claim_token, target_attempt,
      target_worker_instance_id, 'ORPHANED', orphan_code, true, result_sha256
    );
    INSERT INTO audit.events (
      actor_service, action, target_type, target_id, detail
    ) VALUES (
      'topomare-drawpile-worker',
      'rockdev.drawpile.command.orphaned_result',
      'rockdev.drawing_document',
      document.id::text,
      jsonb_build_object(
        'schemaVersion', 1,
        'commandTopic', outbox_row.topic,
        'idempotencyKey', target_idempotency_key,
        'attempt', target_attempt,
        'failureCode', orphan_code::text,
        'drawpileSessionUlid', target_session_ulid,
        'drawpilePhotoLayerId', target_photo_layer_id,
        'payloadSha256', target_payload_sha256,
        'resultPayloadSha256', result_sha256,
        'lateAfterTerminal', true,
        'cleanupRequired', true
      )
    );
    completion_outcome := 'ORPHANED';
    failure_code := orphan_code;
    RETURN NEXT;
    RETURN;
  END IF;
  IF execution.state NOT IN ('RUNNING', 'FAILED') OR control.terminal THEN
    completion_outcome := 'STALE';
    failure_code := NULL;
    RETURN NEXT;
    RETURN;
  END IF;

  PERFORM 1
  FROM rockdev.protected_photos AS photo
  JOIN rockdev.media_blobs AS blob ON blob.id = photo.blob_id
  JOIN rockdev.photo_submissions AS submission ON submission.id = photo.submission_id
  JOIN rockdev.boulders AS boulder ON boulder.id = submission.boulder_id
  JOIN rockdev.development_sites AS site ON site.id = boulder.site_id
  WHERE photo.id = document.photo_id
    AND photo.freeze_state = 'FROZEN'
    AND photo.deleted_at IS NULL
    AND blob.id = document.background_blob_id
    AND blob.purged_at IS NULL
    AND submission.archived_at IS NULL
    AND boulder.archived_at IS NULL
    AND site.archived_at IS NULL
    AND site.current_state <> 'BUSTED'
  FOR UPDATE OF photo, blob, submission, boulder, site;
  domain_available := FOUND;

  IF NOT domain_available THEN
    orphan_code := 'drawing_unavailable';
  ELSIF document.state IS DISTINCT FROM 'PENDING_PROVISION'
     OR document.export_freeze_state IS DISTINCT FROM 'EDITABLE'
     OR document.drawpile_session_ulid IS NOT NULL
     OR document.drawpile_photo_layer_id IS NOT NULL
     OR EXISTS (
       SELECT 1
       FROM rockdev.drawing_documents AS other_document
       WHERE other_document.drawpile_session_ulid = target_session_ulid
         AND other_document.id <> document.id
     )
     OR EXISTS (
       SELECT 1
       FROM rockdev.topo_lines AS line
       WHERE line.drawing_document_id = document.id
         AND line.drawpile_layer_id = target_photo_layer_id
     ) THEN
    orphan_code := 'command_identity_mismatch';
  ELSE
    orphan_code := NULL;
  END IF;

  IF orphan_code IS NOT NULL THEN
    UPDATE rockdev.adapter_command_executions
    SET state = 'FAILED',
        last_attempted_at = clock_timestamp(),
        last_error = orphan_code::text,
        result_payload = target_result_payload,
        completed_at = NULL
    WHERE idempotency_key = target_idempotency_key;
    UPDATE rockdev.drawpile_command_controls
    SET terminal = true,
        terminal_at = clock_timestamp()
    WHERE idempotency_key = target_idempotency_key;
    UPDATE rockdev.outbox
    SET attempts = greatest(attempts, target_attempt),
        last_error = orphan_code::text
    WHERE id = target_outbox_id;
    UPDATE rockdev.drawing_documents
    SET state = 'FAILED',
        failure_detail = orphan_code::text
    WHERE id = document.id
      AND state = 'PENDING_PROVISION';
    INSERT INTO rockdev.drawpile_command_events (
      idempotency_key, claim_token, attempt, worker_instance_id, kind,
      failure_code, terminal, result_payload_sha256
    ) VALUES (
      target_idempotency_key, target_claim_token, target_attempt,
      target_worker_instance_id, 'ORPHANED', orphan_code, true, result_sha256
    );
    INSERT INTO audit.events (
      actor_service, action, target_type, target_id, detail
    ) VALUES (
      'topomare-drawpile-worker',
      'rockdev.drawpile.command.orphaned_result',
      'rockdev.drawing_document',
      document.id::text,
      jsonb_build_object(
        'schemaVersion', 1,
        'commandTopic', outbox_row.topic,
        'idempotencyKey', target_idempotency_key,
        'attempt', target_attempt,
        'failureCode', orphan_code::text,
        'drawpileSessionUlid', target_session_ulid,
        'drawpilePhotoLayerId', target_photo_layer_id,
        'payloadSha256', target_payload_sha256,
        'resultPayloadSha256', result_sha256,
        'cleanupRequired', true
      )
    );
    completion_outcome := 'ORPHANED';
    failure_code := orphan_code;
    RETURN NEXT;
    RETURN;
  END IF;

  UPDATE rockdev.drawing_documents
  SET state = 'ACTIVE',
      drawpile_session_ulid = target_session_ulid,
      drawpile_photo_layer_id = target_photo_layer_id,
      provisioned_at = clock_timestamp(),
      failure_detail = NULL
  WHERE id = document.id;
  UPDATE rockdev.adapter_command_executions
  SET state = 'SUCCEEDED',
      completed_at = clock_timestamp(),
      last_error = NULL,
      result_payload = target_result_payload
  WHERE idempotency_key = target_idempotency_key;
  UPDATE rockdev.drawpile_command_controls
  SET terminal = true,
      terminal_at = clock_timestamp()
  WHERE idempotency_key = target_idempotency_key;
  UPDATE rockdev.outbox
  SET delivered_at = clock_timestamp(),
      attempts = greatest(attempts, target_attempt),
      last_error = NULL
  WHERE id = target_outbox_id;
  INSERT INTO rockdev.drawpile_command_events (
    idempotency_key, claim_token, attempt, worker_instance_id,
    kind, terminal, result_payload_sha256
  ) VALUES (
    target_idempotency_key, target_claim_token, target_attempt,
    target_worker_instance_id, 'SUCCEEDED', true, result_sha256
  );
  INSERT INTO audit.events (
    actor_service, action, target_type, target_id, detail
  ) VALUES (
    'topomare-drawpile-worker',
    'rockdev.drawpile.document.provisioned',
    'rockdev.drawing_document',
    document.id::text,
    jsonb_build_object(
      'schemaVersion', 1,
      'idempotencyKey', target_idempotency_key,
      'attempt', target_attempt,
      'drawpileSessionUlid', target_session_ulid,
      'drawpilePhotoLayerId', target_photo_layer_id,
      'payloadSha256', target_payload_sha256,
      'resultPayloadSha256', result_sha256
    )
  );
  completion_outcome := 'APPLIED';
  failure_code := NULL;
  RETURN NEXT;
END;
$function$;

CREATE FUNCTION rockdev.complete_drawpile_route_layer(
  target_outbox_id bigint,
  target_idempotency_key text,
  target_payload_sha256 text,
  target_attempt integer,
  target_worker_instance_id text,
  target_claim_token uuid,
  target_line_id uuid,
  target_session_ulid text,
  target_drawpile_layer_id bigint,
  target_result_payload jsonb
)
RETURNS TABLE (
  completion_outcome rockdev.drawpile_command_completion_outcome,
  failure_code rockdev.drawpile_command_failure_code
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
DECLARE
  execution rockdev.adapter_command_executions%ROWTYPE;
  outbox_row rockdev.outbox%ROWTYPE;
  control rockdev.drawpile_command_controls%ROWTYPE;
  document rockdev.drawing_documents%ROWTYPE;
  line rockdev.topo_lines%ROWTYPE;
  expected_result_payload jsonb;
  result_sha256 text;
  domain_available boolean;
  orphan_code rockdev.drawpile_command_failure_code;
BEGIN
  IF target_worker_instance_id !~ '^[a-z0-9][a-z0-9._-]{0,127}$'
     OR target_payload_sha256 !~ '^[a-f0-9]{64}$'
     OR target_attempt NOT BETWEEN 1 AND 20
     OR target_session_ulid !~ '^[0-7][0-9a-hjkmnp-tv-z]{25}$'
     OR target_drawpile_layer_id NOT BETWEEN 1 AND 8388607
     OR jsonb_typeof(target_result_payload) IS DISTINCT FROM 'object'
     OR octet_length(convert_to(target_result_payload::text, 'UTF8')) > 65536 THEN
    RAISE EXCEPTION 'invalid Drawpile route-layer completion input';
  END IF;

  SELECT * INTO STRICT outbox_row
  FROM rockdev.outbox
  WHERE id = target_outbox_id
  FOR UPDATE;
  SELECT * INTO STRICT execution
  FROM rockdev.adapter_command_executions
  WHERE idempotency_key = target_idempotency_key
  FOR UPDATE;
  SELECT * INTO STRICT control
  FROM rockdev.drawpile_command_controls
  WHERE idempotency_key = target_idempotency_key
  FOR UPDATE;
  SELECT * INTO STRICT document
  FROM rockdev.drawing_documents
  WHERE id = outbox_row.aggregate_id
  FOR UPDATE;
  SELECT * INTO STRICT line
  FROM rockdev.topo_lines
  WHERE id = target_line_id
  FOR UPDATE;

  IF outbox_row.topic IS DISTINCT FROM 'drawpile.route_layer.create'
     OR execution.outbox_id IS DISTINCT FROM outbox_row.id
     OR execution.adapter_key IS DISTINCT FROM 'drawpile'
     OR execution.command_topic IS DISTINCT FROM outbox_row.topic
     OR execution.aggregate_id IS DISTINCT FROM document.id
     OR execution.payload_sha256 IS DISTINCT FROM target_payload_sha256
     OR encode(public.digest(convert_to(outbox_row.payload::text, 'UTF8'), 'sha256'), 'hex')
        IS DISTINCT FROM target_payload_sha256
     OR outbox_row.payload ->> 'drawingDocumentId' IS DISTINCT FROM document.id::text
     OR outbox_row.payload ->> 'lineId' IS DISTINCT FROM line.id::text
     OR outbox_row.payload ->> 'semanticLayerId' IS DISTINCT FROM line.semantic_layer_id::text
     OR outbox_row.payload ->> 'stableCode' IS DISTINCT FROM line.stable_code
     OR outbox_row.payload ->> 'label' IS DISTINCT FROM line.label
     OR outbox_row.payload ->> 'brushPolicy' IS DISTINCT FROM line.brush_policy
     OR outbox_row.payload ->> 'layerName' IS DISTINCT FROM
        rockdev.drawpile_route_layer_name(line.stable_code, line.label)
     OR outbox_row.payload ->> 'idempotencyKey' IS DISTINCT FROM target_idempotency_key
     OR target_idempotency_key IS DISTINCT FROM 'drawpile-layer:' || line.id::text
     OR line.drawing_document_id IS DISTINCT FROM document.id THEN
    RAISE EXCEPTION 'Drawpile route-layer completion identity mismatch';
  END IF;

  expected_result_payload := jsonb_build_object(
    'schemaVersion', 1,
    'status', 'succeeded',
    'commandTopic', 'drawpile.route_layer.create',
    'idempotencyKey', target_idempotency_key,
    'payloadSha256', target_payload_sha256,
    'drawingDocumentId', document.id,
    'drawpileSessionUlid', target_session_ulid,
    'lineId', line.id,
    'semanticLayerId', line.semantic_layer_id,
    'stableCode', line.stable_code,
    'layerName', outbox_row.payload ->> 'layerName',
    'drawpileLayerId', target_drawpile_layer_id,
    'verification', jsonb_build_object(
      'serverRelease', '2.3.0',
      'protocolVersion', '25.1',
      'layerIdUnique', true,
      'photoLayerUnchanged', true,
      'brushPolicy', 'AUTHENTICATED_ROUTE_BRUSH_ONLY',
      'structuralWritesOperatorOnly', true,
      'automaticHistoryReset', false
    )
  );
  IF target_result_payload IS DISTINCT FROM expected_result_payload THEN
    RAISE EXCEPTION 'Drawpile route-layer completion result contract mismatch';
  END IF;
  result_sha256 := encode(
    public.digest(convert_to(target_result_payload::text, 'UTF8'), 'sha256'),
    'hex'
  );

  IF NOT EXISTS (
    SELECT 1
    FROM rockdev.drawpile_command_events AS event
    WHERE event.idempotency_key = target_idempotency_key
      AND event.claim_token = target_claim_token
      AND event.attempt = target_attempt
      AND event.worker_instance_id = target_worker_instance_id
      AND event.kind = 'CLAIMED'
  ) THEN
    RAISE EXCEPTION 'Drawpile route-layer completion claim identity mismatch';
  END IF;

  IF execution.state = 'SUCCEEDED' THEN
    IF execution.result_payload IS DISTINCT FROM target_result_payload
       OR line.drawpile_layer_id IS DISTINCT FROM target_drawpile_layer_id
       OR document.drawpile_session_ulid IS DISTINCT FROM target_session_ulid THEN
      RAISE EXCEPTION 'Drawpile route-layer completion result conflict';
    END IF;
    completion_outcome := 'STALE';
    failure_code := NULL;
    RETURN NEXT;
    RETURN;
  END IF;
  IF execution.result_payload IS NOT NULL THEN
    IF execution.result_payload IS DISTINCT FROM target_result_payload THEN
      RAISE EXCEPTION 'Drawpile route-layer terminal result conflict';
    END IF;
    SELECT event.failure_code INTO STRICT orphan_code
    FROM rockdev.drawpile_command_events AS event
    WHERE event.idempotency_key = target_idempotency_key
      AND event.kind = 'ORPHANED'
      AND event.result_payload_sha256 = result_sha256;
    completion_outcome := 'ORPHANED';
    failure_code := orphan_code;
    RETURN NEXT;
    RETURN;
  END IF;
  IF execution.state = 'FAILED' AND control.terminal THEN
    orphan_code := execution.last_error::rockdev.drawpile_command_failure_code;
    UPDATE rockdev.adapter_command_executions
    SET last_attempted_at = clock_timestamp(),
        result_payload = target_result_payload
    WHERE idempotency_key = target_idempotency_key;
    INSERT INTO rockdev.drawpile_command_events (
      idempotency_key, claim_token, attempt, worker_instance_id, kind,
      failure_code, terminal, result_payload_sha256
    ) VALUES (
      target_idempotency_key, target_claim_token, target_attempt,
      target_worker_instance_id, 'ORPHANED', orphan_code, true, result_sha256
    );
    INSERT INTO audit.events (
      actor_service, action, target_type, target_id, detail
    ) VALUES (
      'topomare-drawpile-worker',
      'rockdev.drawpile.command.orphaned_result',
      'rockdev.topo_line',
      line.id::text,
      jsonb_build_object(
        'schemaVersion', 1,
        'commandTopic', outbox_row.topic,
        'drawingDocumentId', document.id,
        'semanticLayerId', line.semantic_layer_id,
        'idempotencyKey', target_idempotency_key,
        'attempt', target_attempt,
        'failureCode', orphan_code::text,
        'drawpileSessionUlid', target_session_ulid,
        'drawpileLayerId', target_drawpile_layer_id,
        'payloadSha256', target_payload_sha256,
        'resultPayloadSha256', result_sha256,
        'lateAfterTerminal', true,
        'cleanupRequired', true
      )
    );
    completion_outcome := 'ORPHANED';
    failure_code := orphan_code;
    RETURN NEXT;
    RETURN;
  END IF;
  IF execution.state NOT IN ('RUNNING', 'FAILED') OR control.terminal THEN
    completion_outcome := 'STALE';
    failure_code := NULL;
    RETURN NEXT;
    RETURN;
  END IF;

  PERFORM 1
  FROM rockdev.protected_photos AS photo
  JOIN rockdev.media_blobs AS blob ON blob.id = photo.blob_id
  JOIN rockdev.photo_submissions AS submission ON submission.id = photo.submission_id
  JOIN rockdev.boulders AS boulder ON boulder.id = submission.boulder_id
  JOIN rockdev.development_sites AS site ON site.id = boulder.site_id
  WHERE photo.id = document.photo_id
    AND photo.freeze_state = 'FROZEN'
    AND photo.deleted_at IS NULL
    AND blob.id = document.background_blob_id
    AND blob.purged_at IS NULL
    AND submission.archived_at IS NULL
    AND boulder.archived_at IS NULL
    AND site.archived_at IS NULL
    AND site.current_state <> 'BUSTED'
  FOR UPDATE OF photo, blob, submission, boulder, site;
  domain_available := FOUND;

  IF NOT domain_available THEN
    orphan_code := 'drawing_unavailable';
  ELSIF document.state IS DISTINCT FROM 'ACTIVE'
     OR document.export_freeze_state IS DISTINCT FROM 'EDITABLE'
     OR document.drawpile_session_ulid IS DISTINCT FROM target_session_ulid
     OR document.drawpile_photo_layer_id IS NULL
     OR document.drawpile_photo_layer_id = target_drawpile_layer_id
     OR line.state IS DISTINCT FROM 'ACTIVE'
     OR line.brush_policy IS DISTINCT FROM 'AUTHENTICATED_ROUTE_BRUSH_ONLY'
     OR line.drawpile_layer_id IS NOT NULL
     OR EXISTS (
       SELECT 1
       FROM rockdev.topo_lines AS other_line
       WHERE other_line.drawing_document_id = document.id
         AND other_line.drawpile_layer_id = target_drawpile_layer_id
         AND other_line.id <> line.id
     ) THEN
    orphan_code := 'command_identity_mismatch';
  ELSE
    orphan_code := NULL;
  END IF;

  IF orphan_code IS NOT NULL THEN
    UPDATE rockdev.adapter_command_executions
    SET state = 'FAILED',
        last_attempted_at = clock_timestamp(),
        last_error = orphan_code::text,
        result_payload = target_result_payload,
        completed_at = NULL
    WHERE idempotency_key = target_idempotency_key;
    UPDATE rockdev.drawpile_command_controls
    SET terminal = true,
        terminal_at = clock_timestamp()
    WHERE idempotency_key = target_idempotency_key;
    UPDATE rockdev.outbox
    SET attempts = greatest(attempts, target_attempt),
        last_error = orphan_code::text
    WHERE id = target_outbox_id;
    INSERT INTO rockdev.drawpile_command_events (
      idempotency_key, claim_token, attempt, worker_instance_id, kind,
      failure_code, terminal, result_payload_sha256
    ) VALUES (
      target_idempotency_key, target_claim_token, target_attempt,
      target_worker_instance_id, 'ORPHANED', orphan_code, true, result_sha256
    );
    INSERT INTO audit.events (
      actor_service, action, target_type, target_id, detail
    ) VALUES (
      'topomare-drawpile-worker',
      'rockdev.drawpile.command.orphaned_result',
      'rockdev.topo_line',
      line.id::text,
      jsonb_build_object(
        'schemaVersion', 1,
        'commandTopic', outbox_row.topic,
        'drawingDocumentId', document.id,
        'semanticLayerId', line.semantic_layer_id,
        'idempotencyKey', target_idempotency_key,
        'attempt', target_attempt,
        'failureCode', orphan_code::text,
        'drawpileSessionUlid', target_session_ulid,
        'drawpileLayerId', target_drawpile_layer_id,
        'payloadSha256', target_payload_sha256,
        'resultPayloadSha256', result_sha256,
        'cleanupRequired', true
      )
    );
    completion_outcome := 'ORPHANED';
    failure_code := orphan_code;
    RETURN NEXT;
    RETURN;
  END IF;

  UPDATE rockdev.topo_lines
  SET drawpile_layer_id = target_drawpile_layer_id
  WHERE id = line.id;
  UPDATE rockdev.adapter_command_executions
  SET state = 'SUCCEEDED',
      completed_at = clock_timestamp(),
      last_error = NULL,
      result_payload = target_result_payload
  WHERE idempotency_key = target_idempotency_key;
  UPDATE rockdev.drawpile_command_controls
  SET terminal = true,
      terminal_at = clock_timestamp()
  WHERE idempotency_key = target_idempotency_key;
  UPDATE rockdev.outbox
  SET delivered_at = clock_timestamp(),
      attempts = greatest(attempts, target_attempt),
      last_error = NULL
  WHERE id = target_outbox_id;
  INSERT INTO rockdev.drawpile_command_events (
    idempotency_key, claim_token, attempt, worker_instance_id,
    kind, terminal, result_payload_sha256
  ) VALUES (
    target_idempotency_key, target_claim_token, target_attempt,
    target_worker_instance_id, 'SUCCEEDED', true, result_sha256
  );
  INSERT INTO audit.events (
    actor_service, action, target_type, target_id, detail
  ) VALUES (
    'topomare-drawpile-worker',
    'rockdev.drawpile.route_layer.provisioned',
    'rockdev.topo_line',
    line.id::text,
    jsonb_build_object(
      'schemaVersion', 1,
      'drawingDocumentId', document.id,
      'semanticLayerId', line.semantic_layer_id,
      'idempotencyKey', target_idempotency_key,
      'attempt', target_attempt,
      'drawpileSessionUlid', target_session_ulid,
      'drawpileLayerId', target_drawpile_layer_id,
      'payloadSha256', target_payload_sha256,
      'resultPayloadSha256', result_sha256
    )
  );
  completion_outcome := 'APPLIED';
  failure_code := NULL;
  RETURN NEXT;
END;
$function$;

REVOKE ALL ON FUNCTION
  rockdev.drawpile_route_layer_name(text, text),
  rockdev.prevent_drawpile_control_policy_mutation(),
  rockdev.prevent_drawpile_outbox_identity_mutation(),
  rockdev.guard_drawpile_domain_insert(),
  rockdev.guard_drawpile_outbox_insert(),
  rockdev.prevent_drawing_provisioning_regression(),
  rockdev.claim_next_drawpile_command(text, integer, integer, integer, integer),
  rockdev.fail_drawpile_command(bigint, text, text, integer, text, uuid, rockdev.drawpile_command_failure_code, boolean),
  rockdev.complete_drawpile_document_provision(bigint, text, text, integer, text, uuid, text, bigint, jsonb),
  rockdev.complete_drawpile_route_layer(bigint, text, text, integer, text, uuid, uuid, text, bigint, jsonb)
FROM PUBLIC;
