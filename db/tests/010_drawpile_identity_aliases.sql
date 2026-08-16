\set ON_ERROR_STOP on

BEGIN;

DO $$
DECLARE
  first_user uuid := gen_random_uuid();
  second_user uuid := gen_random_uuid();
  third_user uuid := gen_random_uuid();
  fourth_user uuid := gen_random_uuid();
  unknown_target uuid := gen_random_uuid();
  provisioned_alias text;
  uppercase_audit_id bigint;
  duplicate_audit_id bigint;
  deny_override_id uuid;
BEGIN
  INSERT INTO iam.principals (id, kind) VALUES
    (first_user, 'USER'),
    (second_user, 'USER'),
    (third_user, 'USER'),
    (fourth_user, 'USER');
  INSERT INTO iam.users (id, status, display_name) VALUES
    (first_user, 'ACTIVE', 'Alias test administrator'),
    (second_user, 'ACTIVE', 'Alias test non-administrator'),
    (third_user, 'ACTIVE', 'Alias test three'),
    (fourth_user, 'ACTIVE', 'Alias test four');

  UPDATE iam.applications SET enabled = true WHERE key = 'rockdev';
  INSERT INTO iam.role_grants (principal_id, role_id, source, created_by)
  SELECT first_user, role_row.id, 'drawpile-alias-policy-test', first_user
  FROM iam.roles AS role_row
  WHERE role_row.application_key = 'rockdev' AND role_row.key = 'admin';

  UPDATE iam.applications SET enabled = false WHERE key = 'rockdev';
  BEGIN
    PERFORM rockdev.provision_drawpile_identity_alias(first_user, first_user);
    RAISE EXCEPTION 'disabled Rockdev unexpectedly permitted Drawpile provisioning';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'disabled Rockdev unexpectedly permitted Drawpile provisioning'
       OR position('Rockdev must be enabled' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
  UPDATE iam.applications SET enabled = true WHERE key = 'rockdev';

  provisioned_alias := rockdev.provision_drawpile_identity_alias(first_user, first_user);
  IF provisioned_alias !~ '^tm_[0-9a-f]{19}$' OR length(provisioned_alias) <> 22 THEN
    RAISE EXCEPTION 'generated Drawpile alias did not match the final provider contract';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM rockdev.drawpile_identity_aliases AS identity_alias
    JOIN audit.events AS event
      ON event.id = identity_alias.provisioning_audit_event_id
    WHERE identity_alias.user_id = first_user
      AND identity_alias.alias_casefolded = provisioned_alias
      AND identity_alias.alias_casefolded = lower(identity_alias.alias)
      AND event.actor_user_id = first_user
      AND event.action = 'drawpile.identity.provisioned'
      AND event.target_id = first_user::text
      AND event.detail ->> 'alias' = provisioned_alias
  ) THEN
    RAISE EXCEPTION 'generated Drawpile alias was not bound to its exact audit';
  END IF;

  INSERT INTO audit.events (
    actor_user_id, action, target_type, target_id, detail
  ) VALUES (
    first_user, 'drawpile.identity.provisioned', 'drawpile.identity',
    second_user::text,
    jsonb_build_object('alias', upper(provisioned_alias), 'method', 'SEQUENCE_V1')
  ) RETURNING id INTO uppercase_audit_id;
  BEGIN
    INSERT INTO rockdev.drawpile_identity_aliases (
      user_id, alias, provisioned_by_user_id, provisioning_audit_event_id
    ) VALUES (
      second_user, upper(provisioned_alias), first_user, uppercase_audit_id
    );
    RAISE EXCEPTION 'uppercase Drawpile alias was accepted';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  INSERT INTO audit.events (
    actor_user_id, action, target_type, target_id, detail
  ) VALUES (
    first_user, 'drawpile.identity.provisioned', 'drawpile.identity',
    second_user::text,
    jsonb_build_object('alias', provisioned_alias, 'method', 'SEQUENCE_V1')
  ) RETURNING id INTO duplicate_audit_id;
  BEGIN
    INSERT INTO rockdev.drawpile_identity_aliases (
      user_id, alias, provisioned_by_user_id, provisioning_audit_event_id
    ) VALUES (
      second_user, provisioned_alias, first_user, duplicate_audit_id
    );
    RAISE EXCEPTION 'case-folded duplicate Drawpile alias was accepted';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;

  BEGIN
    UPDATE rockdev.drawpile_identity_aliases
    SET alias = 'tm_0000000000000000002'
    WHERE user_id = first_user;
    RAISE EXCEPTION 'immutable Drawpile alias was updated';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'Drawpile identity aliases are immutable%' THEN
      RAISE;
    END IF;
  END;

  BEGIN
    DELETE FROM rockdev.drawpile_identity_aliases WHERE user_id = first_user;
    RAISE EXCEPTION 'immutable Drawpile alias was deleted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'Drawpile identity aliases are immutable%' THEN
      RAISE;
    END IF;
  END;

  BEGIN
    TRUNCATE rockdev.drawpile_identity_aliases;
    RAISE EXCEPTION 'immutable Drawpile aliases were truncated';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'Drawpile identity aliases are immutable%' THEN
      RAISE;
    END IF;
  END;

  BEGIN
    PERFORM rockdev.provision_drawpile_identity_alias(fourth_user, second_user);
    RAISE EXCEPTION 'non-admin provisioner unexpectedly created a Drawpile identity';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'non-admin provisioner unexpectedly created a Drawpile identity'
       OR position('lacks effective rockdev.admin permission' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  INSERT INTO iam.permission_overrides (
    principal_id, application_key, permission_key, effect, source, created_by
  ) VALUES (
    first_user, 'rockdev', 'rockdev.admin', 'DENY',
    'drawpile-alias-policy-test', first_user
  ) RETURNING id INTO deny_override_id;
  BEGIN
    PERFORM rockdev.provision_drawpile_identity_alias(fourth_user, first_user);
    RAISE EXCEPTION 'explicitly denied provisioner unexpectedly created a Drawpile identity';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'explicitly denied provisioner unexpectedly created a Drawpile identity'
       OR position('lacks effective rockdev.admin permission' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
  DELETE FROM iam.permission_overrides WHERE id = deny_override_id;

  provisioned_alias := rockdev.provision_drawpile_identity_alias(third_user, first_user);
  IF rockdev.provision_drawpile_identity_alias(third_user, first_user) <> provisioned_alias THEN
    RAISE EXCEPTION 'Drawpile identity provisioning was not idempotent';
  END IF;
  IF (
    SELECT count(*)
    FROM audit.events
    WHERE action = 'drawpile.identity.provisioned'
      AND target_id = third_user::text
  ) <> 1 THEN
    RAISE EXCEPTION 'Drawpile identity provisioning audit was missing or duplicated';
  END IF;

  BEGIN
    PERFORM rockdev.provision_drawpile_identity_alias(unknown_target, first_user);
    RAISE EXCEPTION 'unknown target unexpectedly received a Drawpile identity';
  EXCEPTION WHEN foreign_key_violation THEN
    NULL;
  END;
  IF EXISTS (
    SELECT 1 FROM audit.events
    WHERE action = 'drawpile.identity.provisioned'
      AND target_id = unknown_target::text
  ) THEN
    RAISE EXCEPTION 'failed Drawpile provisioning left an unaudited event behind';
  END IF;
  IF EXISTS (
    SELECT 1 FROM rockdev.drawpile_identity_aliases WHERE user_id = fourth_user
  ) THEN
    RAISE EXCEPTION 'rejected Drawpile provisioning left an alias behind';
  END IF;
END;
$$;

ROLLBACK;
