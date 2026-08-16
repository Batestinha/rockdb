\set ON_ERROR_STOP on

BEGIN;

DO $test$
DECLARE
  actor_id uuid := gen_random_uuid();
  event_id bigint;
BEGIN
  INSERT INTO iam.principals (id, kind) VALUES (actor_id, 'USER');
  INSERT INTO iam.users (id, status, display_name)
  VALUES (actor_id, 'ACTIVE', 'Audit immutability test actor');
  INSERT INTO audit.events (
    actor_user_id, action, target_type, target_id, detail
  ) VALUES (
    actor_id, 'audit.immutability.tested', 'audit.test', actor_id::text,
    '{"original":true}'::jsonb
  ) RETURNING id INTO event_id;

  BEGIN
    UPDATE audit.events SET detail = '{"rewritten":true}'::jsonb WHERE id = event_id;
    RAISE EXCEPTION 'immutable audit event was updated';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'audit events are append-only and immutable' THEN
      RAISE;
    END IF;
  END;

  BEGIN
    DELETE FROM audit.events WHERE id = event_id;
    RAISE EXCEPTION 'immutable audit event was deleted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'audit events are append-only and immutable' THEN
      RAISE;
    END IF;
  END;

  BEGIN
    TRUNCATE audit.events CASCADE;
    RAISE EXCEPTION 'immutable audit events were truncated';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'audit events are append-only and immutable' THEN
      RAISE;
    END IF;
  END;
END;
$test$;

ROLLBACK;
