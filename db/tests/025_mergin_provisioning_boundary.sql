\set ON_ERROR_STOP on

BEGIN;

UPDATE iam.applications SET enabled = true WHERE key = 'rockdev';

INSERT INTO iam.principals (id, kind) VALUES
  ('95000000-0000-4000-8000-000000000001', 'USER'),
  ('95000000-0000-4000-8000-000000000002', 'USER'),
  ('95000000-0000-4000-8000-000000000003', 'USER');
INSERT INTO iam.users (id, status, display_name) VALUES
  ('95000000-0000-4000-8000-000000000001', 'ACTIVE', 'Mergin provisioning administrator'),
  ('95000000-0000-4000-8000-000000000002', 'ACTIVE', 'Mergin field account'),
  ('95000000-0000-4000-8000-000000000003', 'ACTIVE', 'Mergin non-administrator');

INSERT INTO iam.role_grants (principal_id, role_id, source, created_by)
SELECT
  '95000000-0000-4000-8000-000000000001', role_row.id,
  'mergin-provisioning-boundary-test',
  '95000000-0000-4000-8000-000000000001'
FROM iam.roles AS role_row
WHERE role_row.application_key = 'rockdev' AND role_row.key = 'admin';

DO $test$
BEGIN
  BEGIN
    PERFORM rockdev.register_mergin_project(
      'mergin-unsafe-enabled-test',
      'mergin-provisioning-test-provider',
      '96000000-0000-4000-8000-000000000099',
      'field/unsafe-enabled-test',
      'rockdev-field-v1',
      '95000000-0000-4000-8000-000000000001',
      true
    );
    RAISE EXCEPTION 'Mergin project registration bypassed audited activation';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'Mergin project registration bypassed audited activation'
       OR position('must be registered disabled' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
  IF EXISTS (
    SELECT 1 FROM rockdev.mergin_projects
    WHERE id = 'mergin-unsafe-enabled-test'
  ) OR EXISTS (
    SELECT 1 FROM audit.events
    WHERE action = 'rockdev.mergin.project.registered'
      AND target_id = 'mergin-unsafe-enabled-test'
  ) THEN
    RAISE EXCEPTION 'rejected immediate enablement retained project or audit state';
  END IF;
END;
$test$;

DO $test$
DECLARE
  forged_event_id bigint;
BEGIN
  BEGIN
    INSERT INTO audit.events (
      actor_user_id, action, target_type, target_id, detail
    ) VALUES (
      '95000000-0000-4000-8000-000000000001',
      'rockdev.mergin.project.registered',
      'rockdev.mergin_project',
      'mergin-forged-active-test',
      jsonb_build_object(
        'providerNamespace', 'mergin-provisioning-test-provider',
        'upstreamProjectId', '96000000-0000-4000-8000-000000000097'::uuid,
        'projectPath', 'field/forged-active-test',
        'fieldSchemaVersion', 'rockdev-field-v1',
        'enabled', true
      )
    ) RETURNING id INTO forged_event_id;
    INSERT INTO rockdev.mergin_projects (
      id, provider_namespace, upstream_project_id, registrar_user_id,
      registration_audit_event_id, project_path, field_schema_version,
      enabled, activated_at, activated_by_user_id, activation_audit_event_id
    ) VALUES (
      'mergin-forged-active-test', 'mergin-provisioning-test-provider',
      '96000000-0000-4000-8000-000000000097',
      '95000000-0000-4000-8000-000000000001', forged_event_id,
      'field/forged-active-test', 'rockdev-field-v1', true,
      clock_timestamp(), '95000000-0000-4000-8000-000000000001', forged_event_id
    );
    RAISE EXCEPTION 'direct insert forged Mergin project activation evidence';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'direct insert forged Mergin project activation evidence'
       OR position('must be registered disabled without activation' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  BEGIN
    INSERT INTO audit.events (
      actor_user_id, action, target_type, target_id, detail
    ) VALUES (
      '95000000-0000-4000-8000-000000000001',
      'rockdev.mergin.project.registered',
      'rockdev.mergin_project',
      'mergin-forged-disabled-test',
      jsonb_build_object(
        'providerNamespace', 'mergin-provisioning-test-provider',
        'upstreamProjectId', '96000000-0000-4000-8000-000000000098'::uuid,
        'projectPath', 'field/forged-disabled-test',
        'fieldSchemaVersion', 'rockdev-field-v1',
        'enabled', false
      )
    ) RETURNING id INTO forged_event_id;
    INSERT INTO rockdev.mergin_projects (
      id, provider_namespace, upstream_project_id, registrar_user_id,
      registration_audit_event_id, project_path, field_schema_version,
      enabled, disabled_at, disabled_by_user_id, disable_reason,
      disable_audit_event_id
    ) VALUES (
      'mergin-forged-disabled-test', 'mergin-provisioning-test-provider',
      '96000000-0000-4000-8000-000000000098',
      '95000000-0000-4000-8000-000000000001', forged_event_id,
      'field/forged-disabled-test', 'rockdev-field-v1', false,
      clock_timestamp(), '95000000-0000-4000-8000-000000000001',
      'forged initial disablement', forged_event_id
    );
    RAISE EXCEPTION 'direct insert forged Mergin project disablement evidence';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'direct insert forged Mergin project disablement evidence'
       OR position('must be registered disabled without activation' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  IF EXISTS (
    SELECT 1 FROM rockdev.mergin_projects
    WHERE id IN ('mergin-forged-active-test', 'mergin-forged-disabled-test')
  ) OR EXISTS (
    SELECT 1 FROM audit.events
    WHERE target_id IN ('mergin-forged-active-test', 'mergin-forged-disabled-test')
  ) THEN
    RAISE EXCEPTION 'rejected forged Mergin lifecycle retained database evidence';
  END IF;
END;
$test$;

SELECT rockdev.register_mergin_project(
  'mergin-provisioning-test',
  'mergin-provisioning-test-provider',
  '96000000-0000-4000-8000-000000000001',
  'field/provisioning-test',
  'rockdev-field-v1',
  '95000000-0000-4000-8000-000000000001',
  false
);

DO $test$
BEGIN
  BEGIN
    PERFORM rockdev.register_mergin_project(
      'mergin-provisioning-test',
      'mergin-provisioning-test-provider',
      '96000000-0000-4000-8000-000000000001',
      'field/provisioning-test',
      'rockdev-field-v1',
      '95000000-0000-4000-8000-000000000001',
      true
    );
    RAISE EXCEPTION 'existing project accepted immediate enablement';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'existing project accepted immediate enablement'
       OR position('must be registered disabled' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
END;
$test$;

DO $test$
DECLARE
  forged_disable_event_id bigint;
BEGIN
  BEGIN
    INSERT INTO audit.events (
      actor_user_id, action, target_type, target_id, detail
    ) VALUES (
      '95000000-0000-4000-8000-000000000001',
      'rockdev.mergin.project.disabled',
      'rockdev.mergin_project',
      'mergin-provisioning-test',
      jsonb_build_object(
        'providerNamespace', 'mergin-provisioning-test-provider',
        'upstreamProjectId', '96000000-0000-4000-8000-000000000001'::uuid,
        'projectPath', 'field/provisioning-test',
        'reason', 'forged disablement'
      )
    ) RETURNING id INTO forged_disable_event_id;
    UPDATE rockdev.mergin_projects
    SET activated_at = clock_timestamp(),
        activated_by_user_id = '95000000-0000-4000-8000-000000000001',
        activation_audit_event_id = registration_audit_event_id,
        disabled_at = clock_timestamp(),
        disabled_by_user_id = '95000000-0000-4000-8000-000000000001',
        disable_reason = 'forged disablement',
        disable_audit_event_id = forged_disable_event_id
    WHERE id = 'mergin-provisioning-test';
    RAISE EXCEPTION 'project disablement injected forged activation evidence';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'project disablement injected forged activation evidence'
       OR position('activation evidence is immutable' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  IF EXISTS (
    SELECT 1 FROM rockdev.mergin_projects
    WHERE id = 'mergin-provisioning-test'
      AND (activated_at IS NOT NULL OR disabled_at IS NOT NULL)
  ) OR EXISTS (
    SELECT 1 FROM audit.events
    WHERE action = 'rockdev.mergin.project.disabled'
      AND target_id = 'mergin-provisioning-test'
  ) THEN
    RAISE EXCEPTION 'rejected forged project transition retained evidence';
  END IF;
END;
$test$;

DO $test$
BEGIN
  IF rockdev.mergin_username_for_user(
       '95000000-0000-4000-8000-000000000002'
     ) <> 'tm-95000000000040008000000000000002' THEN
    RAISE EXCEPTION 'Mergin username derivation is not the exact UUID-only contract';
  END IF;

  BEGIN
    PERFORM rockdev.apply_mergin_account_projection(
      '95000000-0000-4000-8000-000000000002',
      'mergin-provisioning-test-provider',
      52,
      'secret://test-only/mergin/provisioning-account',
      '95000000-0000-4000-8000-000000000003'
    );
    RAISE EXCEPTION 'non-administrator provisioned a Mergin account';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'non-administrator provisioned a Mergin account'
       OR position('lacks effective rockdev.admin' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
END;
$test$;

SELECT rockdev.apply_mergin_account_projection(
  '95000000-0000-4000-8000-000000000002',
  'mergin-provisioning-test-provider',
  52,
  'secret://test-only/mergin/provisioning-account',
  '95000000-0000-4000-8000-000000000001'
);
SELECT rockdev.apply_mergin_account_projection(
  '95000000-0000-4000-8000-000000000002',
  'mergin-provisioning-test-provider',
  52,
  'secret://test-only/mergin/provisioning-account',
  '95000000-0000-4000-8000-000000000001'
);

DO $test$
BEGIN
  IF (
    SELECT count(*) FROM audit.events
    WHERE action = 'rockdev.mergin.account.provisioned'
      AND target_id = '95000000-0000-4000-8000-000000000002'
  ) <> 1 THEN
    RAISE EXCEPTION 'idempotent Mergin account provisioning duplicated its audit';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM rockdev.mergin_account_projections AS account
    JOIN audit.events AS event ON event.id = account.provisioning_audit_event_id
    WHERE account.user_id = '95000000-0000-4000-8000-000000000002'
      AND account.provider_namespace = 'mergin-provisioning-test-provider'
      AND account.upstream_user_id = 52
      AND account.mergin_username = 'tm-95000000000040008000000000000002'
      AND account.provisioned_by_user_id = '95000000-0000-4000-8000-000000000001'
      AND account.active
      AND event.detail ->> 'usernameMethod' = 'TOPOMARE_UUID_V1'
  ) THEN
    RAISE EXCEPTION 'Mergin account projection is not bound to exact immutable evidence';
  END IF;

  BEGIN
    PERFORM rockdev.apply_mergin_account_projection(
      '95000000-0000-4000-8000-000000000002',
      'mergin-provisioning-test-provider',
      53,
      'secret://test-only/mergin/provisioning-account',
      '95000000-0000-4000-8000-000000000001'
    );
    RAISE EXCEPTION 'changed upstream account identity was accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'changed upstream account identity was accepted'
       OR position('conflicts with immutable identity' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  BEGIN
    UPDATE rockdev.mergin_account_projections
    SET mergin_username = 'tm-00000000000040008000000000000000'
    WHERE user_id = '95000000-0000-4000-8000-000000000002';
    RAISE EXCEPTION 'direct Mergin username rewrite was accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'direct Mergin username rewrite was accepted'
       OR position('identity is immutable' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
END;
$test$;

SELECT rockdev.apply_mergin_project_membership(
  'mergin-provisioning-test',
  '95000000-0000-4000-8000-000000000002',
  52,
  'writer',
  '95000000-0000-4000-8000-000000000001'
);
SELECT rockdev.apply_mergin_project_membership(
  'mergin-provisioning-test',
  '95000000-0000-4000-8000-000000000002',
  52,
  'writer',
  '95000000-0000-4000-8000-000000000001'
);
SELECT rockdev.activate_mergin_project(
  'mergin-provisioning-test',
  '95000000-0000-4000-8000-000000000001'
);
SELECT rockdev.activate_mergin_project(
  'mergin-provisioning-test',
  '95000000-0000-4000-8000-000000000001'
);

DO $test$
DECLARE
  forged_account_disable_event_id bigint;
BEGIN
  IF (
    SELECT count(*) FROM audit.events
    WHERE action = 'rockdev.mergin.membership.granted'
      AND target_id = 'mergin-provisioning-test:95000000-0000-4000-8000-000000000002'
  ) <> 1 OR (
    SELECT count(*) FROM audit.events
    WHERE action = 'rockdev.mergin.project.activated'
      AND target_id = 'mergin-provisioning-test'
  ) <> 1 THEN
    RAISE EXCEPTION 'idempotent Mergin membership or activation duplicated an audit';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM rockdev.mergin_project_memberships AS membership
    JOIN audit.events AS event ON event.id = membership.grant_audit_event_id
    WHERE membership.project_id = 'mergin-provisioning-test'
      AND membership.user_id = '95000000-0000-4000-8000-000000000002'
      AND membership.upstream_user_id = 52
      AND membership.mergin_username = 'tm-95000000000040008000000000000002'
      AND membership.role = 'writer'
      AND membership.active
      AND event.detail ->> 'role' = 'writer'
  ) OR NOT EXISTS (
    SELECT 1 FROM rockdev.mergin_projects
    WHERE id = 'mergin-provisioning-test' AND enabled
      AND activation_audit_event_id IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Mergin membership or activation evidence is incomplete';
  END IF;

  BEGIN
    INSERT INTO audit.events (
      actor_user_id, action, target_type, target_id, detail
    ) VALUES (
      '95000000-0000-4000-8000-000000000001',
      'rockdev.mergin.account.disabled',
      'rockdev.mergin_account',
      '95000000-0000-4000-8000-000000000002',
      jsonb_build_object(
        'providerNamespace', 'mergin-provisioning-test-provider',
        'upstreamUserId', 52,
        'merginUsername', 'tm-95000000000040008000000000000002',
        'reason', 'forged account disablement'
      )
    ) RETURNING id INTO forged_account_disable_event_id;
    UPDATE rockdev.mergin_account_projections
    SET active = false,
        revoked_at = clock_timestamp(),
        revoked_by_user_id = '95000000-0000-4000-8000-000000000001',
        revocation_reason = 'forged account disablement',
        revocation_audit_event_id = forged_account_disable_event_id
    WHERE user_id = '95000000-0000-4000-8000-000000000002';
    RAISE EXCEPTION 'direct update disabled an account with an active membership';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'direct update disabled an account with an active membership'
       OR position('memberships must be revoked' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  BEGIN
    PERFORM rockdev.disable_mergin_account_projection(
      '95000000-0000-4000-8000-000000000002',
      '95000000-0000-4000-8000-000000000001',
      'field access retired'
    );
    RAISE EXCEPTION 'Mergin account was disabled with an active membership';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'Mergin account was disabled with an active membership'
       OR position('memberships must be revoked' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
END;
$test$;

SELECT rockdev.revoke_mergin_project_membership(
  'mergin-provisioning-test',
  '95000000-0000-4000-8000-000000000002',
  '95000000-0000-4000-8000-000000000001',
  'field assignment ended'
);
SELECT rockdev.revoke_mergin_project_membership(
  'mergin-provisioning-test',
  '95000000-0000-4000-8000-000000000002',
  '95000000-0000-4000-8000-000000000001',
  'field assignment ended'
);
SELECT rockdev.disable_mergin_account_projection(
  '95000000-0000-4000-8000-000000000002',
  '95000000-0000-4000-8000-000000000001',
  'field access retired'
);
SELECT rockdev.disable_mergin_account_projection(
  '95000000-0000-4000-8000-000000000002',
  '95000000-0000-4000-8000-000000000001',
  'field access retired'
);
SELECT rockdev.disable_mergin_project(
  'mergin-provisioning-test',
  '95000000-0000-4000-8000-000000000001',
  'field project retired'
);
SELECT rockdev.disable_mergin_project(
  'mergin-provisioning-test',
  '95000000-0000-4000-8000-000000000001',
  'field project retired'
);

DO $test$
BEGIN
  IF (
    SELECT count(*) FROM audit.events
    WHERE action = 'rockdev.mergin.membership.revoked'
      AND target_id = 'mergin-provisioning-test:95000000-0000-4000-8000-000000000002'
  ) <> 1 OR (
    SELECT count(*) FROM audit.events
    WHERE action = 'rockdev.mergin.account.disabled'
      AND target_id = '95000000-0000-4000-8000-000000000002'
  ) <> 1 OR (
    SELECT count(*) FROM audit.events
    WHERE action = 'rockdev.mergin.project.disabled'
      AND target_id = 'mergin-provisioning-test'
  ) <> 1 THEN
    RAISE EXCEPTION 'idempotent Mergin revocation or disablement duplicated an audit';
  END IF;
  IF EXISTS (
    SELECT 1 FROM rockdev.mergin_account_projections
    WHERE user_id = '95000000-0000-4000-8000-000000000002'
      AND (active OR revocation_reason <> 'field access retired')
  ) OR EXISTS (
    SELECT 1 FROM rockdev.mergin_project_memberships
    WHERE project_id = 'mergin-provisioning-test'
      AND user_id = '95000000-0000-4000-8000-000000000002'
      AND (active OR revocation_reason <> 'field assignment ended')
  ) OR EXISTS (
    SELECT 1 FROM rockdev.mergin_projects
    WHERE id = 'mergin-provisioning-test'
      AND (enabled OR disable_reason <> 'field project retired')
  ) THEN
    RAISE EXCEPTION 'Mergin one-way lifecycle final state is not exact';
  END IF;

  BEGIN
    PERFORM rockdev.activate_mergin_project(
      'mergin-provisioning-test',
      '95000000-0000-4000-8000-000000000001'
    );
    RAISE EXCEPTION 'disabled Mergin project was reactivated';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'disabled Mergin project was reactivated'
       OR position('cannot be reactivated' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  BEGIN
    UPDATE rockdev.mergin_project_memberships
    SET role = 'reader'
    WHERE project_id = 'mergin-provisioning-test'
      AND user_id = '95000000-0000-4000-8000-000000000002';
    RAISE EXCEPTION 'revoked Mergin membership role was rewritten';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'revoked Mergin membership role was rewritten'
       OR position('identity and role are immutable' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  BEGIN
    UPDATE rockdev.mergin_projects
    SET id = id
    WHERE id = 'mergin-provisioning-test';
    RAISE EXCEPTION 'disabled Mergin project accepted a no-op update';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'disabled Mergin project accepted a no-op update'
       OR position('disabled Mergin project registrations are immutable' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  BEGIN
    DELETE FROM rockdev.mergin_account_projections
    WHERE user_id = '95000000-0000-4000-8000-000000000002';
    RAISE EXCEPTION 'Mergin account projection was deleted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'Mergin account projection was deleted'
       OR position('disable the account projection instead' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  BEGIN
    TRUNCATE rockdev.mergin_project_memberships;
    RAISE EXCEPTION 'Mergin memberships were truncated';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'Mergin memberships were truncated'
       OR position('cannot be truncated' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
END;
$test$;

ROLLBACK;
