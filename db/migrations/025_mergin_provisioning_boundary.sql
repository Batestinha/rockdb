-- Mergin account, project, and membership provisioning is an operator-only,
-- one-shot boundary. Existing rows from the provisional schema cannot be
-- assigned upstream identities and lifecycle audits without inventing
-- provenance, so refuse to guess.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM rockdev.mergin_account_projections)
     OR EXISTS (SELECT 1 FROM rockdev.mergin_project_memberships)
     OR EXISTS (SELECT 1 FROM rockdev.mergin_projects) THEN
    RAISE EXCEPTION
      '025_mergin_provisioning_boundary requires empty provisional Mergin account, membership, and project tables; export and explicitly map existing state before retrying';
  END IF;
END;
$$;

ALTER TABLE rockdev.mergin_account_projections
  ADD COLUMN provider_namespace text NOT NULL
    CHECK (length(provider_namespace) BETWEEN 1 AND 255),
  ADD COLUMN upstream_user_id bigint NOT NULL CHECK (upstream_user_id > 0),
  ADD COLUMN provisioned_by_user_id uuid NOT NULL
    REFERENCES iam.users(id) ON DELETE RESTRICT,
  ADD COLUMN provisioning_audit_event_id bigint NOT NULL UNIQUE
    REFERENCES audit.events(id) ON DELETE RESTRICT,
  ADD COLUMN revoked_by_user_id uuid REFERENCES iam.users(id) ON DELETE RESTRICT,
  ADD COLUMN revocation_reason text,
  ADD COLUMN revocation_audit_event_id bigint UNIQUE
    REFERENCES audit.events(id) ON DELETE RESTRICT,
  ADD CONSTRAINT rockdev_mergin_account_upstream_identity_unique
    UNIQUE (provider_namespace, upstream_user_id),
  ADD CONSTRAINT rockdev_mergin_account_full_identity_unique
    UNIQUE (mergin_username, user_id, upstream_user_id),
  ADD CONSTRAINT rockdev_mergin_account_username_derivation_check CHECK (
    mergin_username = 'tm-' || replace(lower(user_id::text), '-', '')
  ),
  ADD CONSTRAINT rockdev_mergin_account_revocation_complete_check CHECK (
    (
      active
      AND revoked_at IS NULL
      AND revoked_by_user_id IS NULL
      AND revocation_reason IS NULL
      AND revocation_audit_event_id IS NULL
    ) OR (
      NOT active
      AND revoked_at IS NOT NULL
      AND revoked_by_user_id IS NOT NULL
      AND revocation_reason IS NOT NULL
      AND length(btrim(revocation_reason)) BETWEEN 1 AND 1000
      AND revocation_reason = btrim(revocation_reason)
      AND revocation_audit_event_id IS NOT NULL
    )
  );

ALTER TABLE rockdev.mergin_project_memberships
  ADD COLUMN upstream_user_id bigint NOT NULL CHECK (upstream_user_id > 0),
  ADD COLUMN role text NOT NULL CHECK (role IN ('writer', 'editor', 'reader')),
  ADD COLUMN granted_by_user_id uuid NOT NULL
    REFERENCES iam.users(id) ON DELETE RESTRICT,
  ADD COLUMN grant_audit_event_id bigint NOT NULL UNIQUE
    REFERENCES audit.events(id) ON DELETE RESTRICT,
  ADD COLUMN revoked_by_user_id uuid REFERENCES iam.users(id) ON DELETE RESTRICT,
  ADD COLUMN revocation_reason text,
  ADD COLUMN revocation_audit_event_id bigint UNIQUE
    REFERENCES audit.events(id) ON DELETE RESTRICT,
  ADD CONSTRAINT rockdev_mergin_membership_account_identity_fk
    FOREIGN KEY (mergin_username, user_id, upstream_user_id)
    REFERENCES rockdev.mergin_account_projections (
      mergin_username, user_id, upstream_user_id
    ) ON DELETE RESTRICT,
  ADD CONSTRAINT rockdev_mergin_membership_revocation_complete_check CHECK (
    (
      active
      AND revoked_at IS NULL
      AND revoked_by_user_id IS NULL
      AND revocation_reason IS NULL
      AND revocation_audit_event_id IS NULL
    ) OR (
      NOT active
      AND revoked_at IS NOT NULL
      AND revoked_by_user_id IS NOT NULL
      AND revocation_reason IS NOT NULL
      AND length(btrim(revocation_reason)) BETWEEN 1 AND 1000
      AND revocation_reason = btrim(revocation_reason)
      AND revocation_audit_event_id IS NOT NULL
    )
  );

ALTER TABLE rockdev.mergin_projects
  ADD COLUMN activated_at timestamptz,
  ADD COLUMN activated_by_user_id uuid REFERENCES iam.users(id) ON DELETE RESTRICT,
  ADD COLUMN activation_audit_event_id bigint UNIQUE
    REFERENCES audit.events(id) ON DELETE RESTRICT,
  ADD COLUMN disabled_at timestamptz,
  ADD COLUMN disabled_by_user_id uuid REFERENCES iam.users(id) ON DELETE RESTRICT,
  ADD COLUMN disable_reason text,
  ADD COLUMN disable_audit_event_id bigint UNIQUE
    REFERENCES audit.events(id) ON DELETE RESTRICT,
  ADD CONSTRAINT rockdev_mergin_project_activation_complete_check CHECK (
    (NOT enabled AND activated_at IS NULL AND activated_by_user_id IS NULL
      AND activation_audit_event_id IS NULL)
    OR
    (activated_at IS NOT NULL AND activated_by_user_id IS NOT NULL
      AND activation_audit_event_id IS NOT NULL)
  ),
  ADD CONSTRAINT rockdev_mergin_project_disable_complete_check CHECK (
    (disabled_at IS NULL AND disabled_by_user_id IS NULL
      AND disable_reason IS NULL AND disable_audit_event_id IS NULL)
    OR
    (NOT enabled AND disabled_at IS NOT NULL AND disabled_by_user_id IS NOT NULL
      AND disable_reason IS NOT NULL
      AND length(btrim(disable_reason)) BETWEEN 1 AND 1000
      AND disable_reason = btrim(disable_reason)
      AND disable_audit_event_id IS NOT NULL)
  );

CREATE INDEX rockdev_mergin_active_membership_user_idx
  ON rockdev.mergin_project_memberships (user_id)
  WHERE active;

CREATE FUNCTION rockdev.mergin_username_for_user(target_user_id uuid)
RETURNS text
LANGUAGE sql
IMMUTABLE
STRICT
SET search_path = pg_catalog
AS $$
  SELECT 'tm-' || replace(lower(target_user_id::text), '-', '')
$$;

CREATE FUNCTION rockdev.require_mergin_provisioning_admin(target_actor_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  actor_active boolean;
  rockdev_enabled boolean;
BEGIN
  SELECT user_row.status = 'ACTIVE', application.enabled
  INTO actor_active, rockdev_enabled
  FROM iam.users AS user_row
  CROSS JOIN iam.applications AS application
  WHERE user_row.id = target_actor_user_id
    AND application.key = 'rockdev';

  IF actor_active IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Mergin provisioner must be an active Topomare user';
  END IF;
  IF rockdev_enabled IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Rockdev must be enabled before Mergin provisioning';
  END IF;
  IF NOT iam.has_effective_global_permission(
    target_actor_user_id,
    'rockdev',
    'rockdev.admin'
  ) THEN
    RAISE EXCEPTION 'Mergin provisioner lacks effective rockdev.admin permission';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION rockdev.validate_mergin_project_registration_audit()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.enabled IS DISTINCT FROM false
     OR NEW.activated_at IS NOT NULL
     OR NEW.activated_by_user_id IS NOT NULL
     OR NEW.activation_audit_event_id IS NOT NULL
     OR NEW.disabled_at IS NOT NULL
     OR NEW.disabled_by_user_id IS NOT NULL
     OR NEW.disable_reason IS NOT NULL
     OR NEW.disable_audit_event_id IS NOT NULL THEN
    RAISE EXCEPTION
      'Mergin projects must be registered disabled without activation or disablement evidence';
  END IF;
  PERFORM rockdev.require_mergin_provisioning_admin(NEW.registrar_user_id);
  IF NOT EXISTS (
    SELECT 1
    FROM audit.events AS event
    WHERE event.id = NEW.registration_audit_event_id
      AND event.actor_user_id = NEW.registrar_user_id
      AND event.action = 'rockdev.mergin.project.registered'
      AND event.target_type = 'rockdev.mergin_project'
      AND event.target_id = NEW.id
      AND event.detail ->> 'providerNamespace' = NEW.provider_namespace
      AND event.detail ->> 'upstreamProjectId' = NEW.upstream_project_id::text
      AND event.detail ->> 'projectPath' = NEW.project_path
      AND event.detail ->> 'fieldSchemaVersion' = NEW.field_schema_version
      AND event.detail -> 'enabled' = 'false'::jsonb
  ) THEN
    RAISE EXCEPTION 'Mergin project registration lacks its exact authorization audit';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION rockdev.register_mergin_project(
  target_project_id text,
  target_provider_namespace text,
  target_upstream_project_id uuid,
  target_project_path text,
  target_field_schema_version text,
  target_registrar_user_id uuid,
  target_enabled boolean DEFAULT false
)
RETURNS text
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  existing_project rockdev.mergin_projects%ROWTYPE;
  registration_event_id bigint;
  registration_lock_key text;
BEGIN
  IF target_enabled IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'Mergin projects must be registered disabled before audited activation';
  END IF;
  IF target_project_id IS NULL
     OR length(target_project_id) NOT BETWEEN 1 AND 255
     OR target_project_id IS DISTINCT FROM btrim(target_project_id)
     OR target_provider_namespace IS NULL
     OR length(target_provider_namespace) NOT BETWEEN 1 AND 255
     OR target_provider_namespace IS DISTINCT FROM btrim(target_provider_namespace)
     OR target_upstream_project_id IS NULL
     OR target_project_path IS NULL
     OR length(target_project_path) NOT BETWEEN 1 AND 500
     OR target_project_path IS DISTINCT FROM btrim(target_project_path)
     OR target_field_schema_version IS NULL
     OR length(target_field_schema_version) NOT BETWEEN 1 AND 255
     OR target_field_schema_version IS DISTINCT FROM btrim(target_field_schema_version) THEN
    RAISE EXCEPTION 'invalid Mergin project registration identity';
  END IF;
  PERFORM rockdev.require_mergin_provisioning_admin(target_registrar_user_id);

  FOR registration_lock_key IN
    SELECT lock_key
    FROM unnest(ARRAY[
      'local:' || target_project_id,
      'path:' || target_provider_namespace || ':' || target_project_path,
      'upstream:' || target_provider_namespace || ':' || target_upstream_project_id::text
    ]) AS registration_locks(lock_key)
    ORDER BY lock_key
  LOOP
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(registration_lock_key, 0)
    );
  END LOOP;

  SELECT * INTO existing_project
  FROM rockdev.mergin_projects AS project
  WHERE project.id = target_project_id
     OR (
       project.provider_namespace = target_provider_namespace
       AND project.upstream_project_id = target_upstream_project_id
     )
     OR (
       project.provider_namespace = target_provider_namespace
       AND project.project_path = target_project_path
     )
  ORDER BY CASE WHEN project.id = target_project_id THEN 0 ELSE 1 END
  LIMIT 1
  FOR SHARE;

  IF FOUND THEN
    IF existing_project.id = target_project_id
       AND existing_project.provider_namespace = target_provider_namespace
       AND existing_project.upstream_project_id = target_upstream_project_id
       AND existing_project.project_path = target_project_path
       AND existing_project.field_schema_version = target_field_schema_version
       AND existing_project.registrar_user_id = target_registrar_user_id THEN
      RETURN existing_project.id;
    END IF;
    RAISE EXCEPTION 'Mergin project registration conflicts with immutable project identity';
  END IF;

  INSERT INTO audit.events (
    actor_user_id, action, target_type, target_id, detail
  ) VALUES (
    target_registrar_user_id,
    'rockdev.mergin.project.registered',
    'rockdev.mergin_project',
    target_project_id,
    jsonb_build_object(
      'providerNamespace', target_provider_namespace,
      'upstreamProjectId', target_upstream_project_id,
      'projectPath', target_project_path,
      'fieldSchemaVersion', target_field_schema_version,
      'enabled', false
    )
  ) RETURNING id INTO registration_event_id;

  INSERT INTO rockdev.mergin_projects (
    id, provider_namespace, upstream_project_id, registrar_user_id,
    registration_audit_event_id, project_path, field_schema_version, enabled
  ) VALUES (
    target_project_id, target_provider_namespace, target_upstream_project_id,
    target_registrar_user_id, registration_event_id, target_project_path,
    target_field_schema_version, false
  );
  RETURN target_project_id;
END;
$$;

CREATE FUNCTION rockdev.validate_mergin_account_projection_insert()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM rockdev.require_mergin_provisioning_admin(NEW.provisioned_by_user_id);
  IF NEW.mergin_username IS DISTINCT FROM
       rockdev.mergin_username_for_user(NEW.user_id)
     OR NEW.active IS DISTINCT FROM true
     OR NEW.revoked_at IS NOT NULL
     OR NOT EXISTS (
       SELECT 1
       FROM iam.users AS target_user
       WHERE target_user.id = NEW.user_id
         AND target_user.status = 'ACTIVE'
     )
     OR NOT EXISTS (
       SELECT 1
       FROM audit.events AS event
       WHERE event.id = NEW.provisioning_audit_event_id
         AND event.actor_user_id = NEW.provisioned_by_user_id
         AND event.action = 'rockdev.mergin.account.provisioned'
         AND event.target_type = 'rockdev.mergin_account'
         AND event.target_id = NEW.user_id::text
         AND event.detail ->> 'providerNamespace' = NEW.provider_namespace
         AND event.detail ->> 'upstreamUserId' = NEW.upstream_user_id::text
         AND event.detail ->> 'merginUsername' = NEW.mergin_username
         AND event.detail ->> 'credentialSecretRef' = NEW.credential_secret_ref
     ) THEN
    RAISE EXCEPTION 'Mergin account projection lacks its exact authorization audit';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER rockdev_mergin_account_projection_requires_audit
BEFORE INSERT ON rockdev.mergin_account_projections
FOR EACH ROW EXECUTE FUNCTION rockdev.validate_mergin_account_projection_insert();

CREATE FUNCTION rockdev.protect_mergin_account_projection()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Mergin account projections are immutable; disable the account projection instead';
  END IF;
  IF NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.provider_namespace IS DISTINCT FROM OLD.provider_namespace
     OR NEW.upstream_user_id IS DISTINCT FROM OLD.upstream_user_id
     OR NEW.mergin_username IS DISTINCT FROM OLD.mergin_username
     OR NEW.credential_secret_ref IS DISTINCT FROM OLD.credential_secret_ref
     OR NEW.provisioned_by_user_id IS DISTINCT FROM OLD.provisioned_by_user_id
     OR NEW.provisioning_audit_event_id IS DISTINCT FROM OLD.provisioning_audit_event_id
     OR NEW.provisioned_at IS DISTINCT FROM OLD.provisioned_at THEN
    RAISE EXCEPTION 'Mergin account projection identity is immutable';
  END IF;
  IF NOT OLD.active THEN
    RAISE EXCEPTION 'disabled Mergin account projections are immutable';
  END IF;
  IF NEW.active IS FALSE AND EXISTS (
    SELECT 1
    FROM rockdev.mergin_project_memberships AS membership
    WHERE membership.user_id = OLD.user_id
      AND membership.active
  ) THEN
    RAISE EXCEPTION 'active Mergin project memberships must be revoked before account disablement';
  END IF;
  IF NEW.active
     OR NEW.revoked_at IS NULL
     OR NEW.revoked_by_user_id IS NULL
     OR NEW.revocation_reason IS NULL
     OR NEW.revocation_audit_event_id IS NULL
     OR NOT EXISTS (
       SELECT 1
       FROM audit.events AS event
       WHERE event.id = NEW.revocation_audit_event_id
         AND event.actor_user_id = NEW.revoked_by_user_id
         AND event.action = 'rockdev.mergin.account.disabled'
         AND event.target_type = 'rockdev.mergin_account'
         AND event.target_id = NEW.user_id::text
         AND event.detail ->> 'providerNamespace' = NEW.provider_namespace
         AND event.detail ->> 'upstreamUserId' = NEW.upstream_user_id::text
         AND event.detail ->> 'merginUsername' = NEW.mergin_username
         AND event.detail ->> 'reason' = NEW.revocation_reason
     ) THEN
    RAISE EXCEPTION 'Mergin account disablement lacks its exact authorization audit';
  END IF;
  PERFORM rockdev.require_mergin_provisioning_admin(NEW.revoked_by_user_id);
  RETURN NEW;
END;
$$;

CREATE TRIGGER rockdev_mergin_account_projection_immutable
BEFORE UPDATE OR DELETE ON rockdev.mergin_account_projections
FOR EACH ROW EXECUTE FUNCTION rockdev.protect_mergin_account_projection();

CREATE FUNCTION rockdev.reject_mergin_account_projection_truncate()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Mergin account projections are immutable and cannot be truncated';
END;
$$;

CREATE TRIGGER rockdev_mergin_account_projection_reject_truncate
BEFORE TRUNCATE ON rockdev.mergin_account_projections
FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_mergin_account_projection_truncate();

CREATE FUNCTION rockdev.apply_mergin_account_projection(
  target_user_id uuid,
  target_provider_namespace text,
  target_upstream_user_id bigint,
  target_credential_secret_ref text,
  target_actor_user_id uuid
)
RETURNS text
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  target_username text := rockdev.mergin_username_for_user(target_user_id);
  existing_account rockdev.mergin_account_projections%ROWTYPE;
  provisioning_event_id bigint;
BEGIN
  IF target_provider_namespace IS NULL
     OR length(target_provider_namespace) NOT BETWEEN 1 AND 255
     OR target_provider_namespace IS DISTINCT FROM btrim(target_provider_namespace)
     OR target_upstream_user_id IS NULL OR target_upstream_user_id <= 0
     OR target_credential_secret_ref IS NULL
     OR length(target_credential_secret_ref) NOT BETWEEN 1 AND 1000
     OR target_credential_secret_ref IS DISTINCT FROM btrim(target_credential_secret_ref) THEN
    RAISE EXCEPTION 'invalid Mergin account projection identity';
  END IF;
  PERFORM rockdev.require_mergin_provisioning_admin(target_actor_user_id);
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('rockdev.mergin-account:' || target_user_id::text, 0)
  );

  SELECT * INTO existing_account
  FROM rockdev.mergin_account_projections AS account
  WHERE account.user_id = target_user_id
     OR account.mergin_username = target_username
     OR (
       account.provider_namespace = target_provider_namespace
       AND account.upstream_user_id = target_upstream_user_id
     )
  ORDER BY CASE WHEN account.user_id = target_user_id THEN 0 ELSE 1 END
  LIMIT 1
  FOR UPDATE;

  IF FOUND THEN
    IF existing_account.user_id = target_user_id
       AND existing_account.provider_namespace = target_provider_namespace
       AND existing_account.upstream_user_id = target_upstream_user_id
       AND existing_account.mergin_username = target_username
       AND existing_account.credential_secret_ref = target_credential_secret_ref
       AND existing_account.provisioned_by_user_id = target_actor_user_id
       AND existing_account.active THEN
      RETURN target_username;
    END IF;
    RAISE EXCEPTION 'Mergin account projection conflicts with immutable identity or was disabled';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM iam.users AS target_user
    WHERE target_user.id = target_user_id AND target_user.status = 'ACTIVE'
  ) THEN
    RAISE EXCEPTION 'Mergin account target must be an active Topomare user';
  END IF;

  INSERT INTO audit.events (
    actor_user_id, action, target_type, target_id, detail
  ) VALUES (
    target_actor_user_id,
    'rockdev.mergin.account.provisioned',
    'rockdev.mergin_account',
    target_user_id::text,
    jsonb_build_object(
      'providerNamespace', target_provider_namespace,
      'upstreamUserId', target_upstream_user_id,
      'merginUsername', target_username,
      'credentialSecretRef', target_credential_secret_ref,
      'usernameMethod', 'TOPOMARE_UUID_V1'
    )
  ) RETURNING id INTO provisioning_event_id;

  INSERT INTO rockdev.mergin_account_projections (
    user_id, provider_namespace, upstream_user_id, mergin_username,
    credential_secret_ref, provisioned_by_user_id,
    provisioning_audit_event_id
  ) VALUES (
    target_user_id, target_provider_namespace, target_upstream_user_id,
    target_username, target_credential_secret_ref, target_actor_user_id,
    provisioning_event_id
  );
  RETURN target_username;
END;
$$;

CREATE FUNCTION rockdev.validate_mergin_membership_insert()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  project_provider_namespace text;
BEGIN
  SELECT project.provider_namespace INTO project_provider_namespace
  FROM rockdev.mergin_projects AS project
  WHERE project.id = NEW.project_id;
  PERFORM rockdev.require_mergin_provisioning_admin(NEW.granted_by_user_id);
  IF NEW.active IS DISTINCT FROM true
     OR NEW.revoked_at IS NOT NULL
     OR NOT EXISTS (
       SELECT 1
       FROM rockdev.mergin_account_projections AS account
       WHERE account.user_id = NEW.user_id
         AND account.mergin_username = NEW.mergin_username
         AND account.upstream_user_id = NEW.upstream_user_id
         AND account.provider_namespace = project_provider_namespace
         AND account.active
     )
     OR NOT EXISTS (
       SELECT 1
       FROM audit.events AS event
       WHERE event.id = NEW.grant_audit_event_id
         AND event.actor_user_id = NEW.granted_by_user_id
         AND event.action = 'rockdev.mergin.membership.granted'
         AND event.target_type = 'rockdev.mergin_project_membership'
         AND event.target_id = NEW.project_id || ':' || NEW.user_id::text
         AND event.detail ->> 'merginUsername' = NEW.mergin_username
         AND event.detail ->> 'upstreamUserId' = NEW.upstream_user_id::text
         AND event.detail ->> 'role' = NEW.role
     ) THEN
    RAISE EXCEPTION 'Mergin project membership lacks its exact authorization audit';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER rockdev_mergin_membership_requires_audit
BEFORE INSERT ON rockdev.mergin_project_memberships
FOR EACH ROW EXECUTE FUNCTION rockdev.validate_mergin_membership_insert();

CREATE FUNCTION rockdev.protect_mergin_membership()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Mergin project memberships are immutable; revoke the membership instead';
  END IF;
  IF NEW.project_id IS DISTINCT FROM OLD.project_id
     OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.mergin_username IS DISTINCT FROM OLD.mergin_username
     OR NEW.upstream_user_id IS DISTINCT FROM OLD.upstream_user_id
     OR NEW.role IS DISTINCT FROM OLD.role
     OR NEW.granted_by_user_id IS DISTINCT FROM OLD.granted_by_user_id
     OR NEW.grant_audit_event_id IS DISTINCT FROM OLD.grant_audit_event_id
     OR NEW.granted_at IS DISTINCT FROM OLD.granted_at THEN
    RAISE EXCEPTION 'Mergin project membership identity and role are immutable';
  END IF;
  IF NOT OLD.active THEN
    RAISE EXCEPTION 'revoked Mergin project memberships are immutable';
  END IF;
  IF NEW.active
     OR NEW.revoked_at IS NULL
     OR NEW.revoked_by_user_id IS NULL
     OR NEW.revocation_reason IS NULL
     OR NEW.revocation_audit_event_id IS NULL
     OR NOT EXISTS (
       SELECT 1
       FROM audit.events AS event
       WHERE event.id = NEW.revocation_audit_event_id
         AND event.actor_user_id = NEW.revoked_by_user_id
         AND event.action = 'rockdev.mergin.membership.revoked'
         AND event.target_type = 'rockdev.mergin_project_membership'
         AND event.target_id = NEW.project_id || ':' || NEW.user_id::text
         AND event.detail ->> 'merginUsername' = NEW.mergin_username
         AND event.detail ->> 'upstreamUserId' = NEW.upstream_user_id::text
         AND event.detail ->> 'role' = NEW.role
         AND event.detail ->> 'reason' = NEW.revocation_reason
     ) THEN
    RAISE EXCEPTION 'Mergin project membership revocation lacks its exact authorization audit';
  END IF;
  PERFORM rockdev.require_mergin_provisioning_admin(NEW.revoked_by_user_id);
  RETURN NEW;
END;
$$;

CREATE TRIGGER rockdev_mergin_membership_immutable
BEFORE UPDATE OR DELETE ON rockdev.mergin_project_memberships
FOR EACH ROW EXECUTE FUNCTION rockdev.protect_mergin_membership();

CREATE FUNCTION rockdev.reject_mergin_membership_truncate()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Mergin project memberships are immutable and cannot be truncated';
END;
$$;

CREATE TRIGGER rockdev_mergin_membership_reject_truncate
BEFORE TRUNCATE ON rockdev.mergin_project_memberships
FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_mergin_membership_truncate();

CREATE FUNCTION rockdev.apply_mergin_project_membership(
  target_project_id text,
  target_user_id uuid,
  target_upstream_user_id bigint,
  target_role text,
  target_actor_user_id uuid
)
RETURNS text
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  target_account rockdev.mergin_account_projections%ROWTYPE;
  target_project rockdev.mergin_projects%ROWTYPE;
  existing_membership rockdev.mergin_project_memberships%ROWTYPE;
  grant_event_id bigint;
BEGIN
  IF target_role IS NULL
     OR target_role NOT IN ('writer', 'editor', 'reader') THEN
    RAISE EXCEPTION 'unsupported Mergin project membership role';
  END IF;
  PERFORM rockdev.require_mergin_provisioning_admin(target_actor_user_id);
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'rockdev.mergin-membership:' || target_project_id || ':' || target_user_id::text,
      0
    )
  );

  SELECT * INTO target_project
  FROM rockdev.mergin_projects AS project
  WHERE project.id = target_project_id
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'unknown Mergin project %', target_project_id;
  END IF;

  SELECT * INTO target_account
  FROM rockdev.mergin_account_projections AS account
  WHERE account.user_id = target_user_id
  FOR SHARE;
  IF NOT FOUND OR NOT target_account.active
     OR target_account.upstream_user_id IS DISTINCT FROM target_upstream_user_id
     OR target_account.provider_namespace IS DISTINCT FROM target_project.provider_namespace THEN
    RAISE EXCEPTION 'active Mergin account projection does not match project provider identity';
  END IF;

  SELECT * INTO existing_membership
  FROM rockdev.mergin_project_memberships AS membership
  WHERE membership.project_id = target_project_id
    AND (
      membership.user_id = target_user_id
      OR membership.mergin_username = target_account.mergin_username
    )
  LIMIT 1
  FOR UPDATE;
  IF FOUND THEN
    IF existing_membership.user_id = target_user_id
       AND existing_membership.mergin_username = target_account.mergin_username
       AND existing_membership.upstream_user_id = target_upstream_user_id
       AND existing_membership.role = target_role
       AND existing_membership.granted_by_user_id = target_actor_user_id
       AND existing_membership.active THEN
      RETURN target_account.mergin_username;
    END IF;
    RAISE EXCEPTION 'Mergin project membership conflicts with immutable identity or was revoked';
  END IF;

  INSERT INTO audit.events (
    actor_user_id, action, target_type, target_id, detail
  ) VALUES (
    target_actor_user_id,
    'rockdev.mergin.membership.granted',
    'rockdev.mergin_project_membership',
    target_project_id || ':' || target_user_id::text,
    jsonb_build_object(
      'merginUsername', target_account.mergin_username,
      'upstreamUserId', target_upstream_user_id,
      'role', target_role
    )
  ) RETURNING id INTO grant_event_id;

  INSERT INTO rockdev.mergin_project_memberships (
    project_id, mergin_username, user_id, upstream_user_id, role,
    granted_by_user_id, grant_audit_event_id
  ) VALUES (
    target_project_id, target_account.mergin_username, target_user_id,
    target_upstream_user_id, target_role, target_actor_user_id, grant_event_id
  );
  RETURN target_account.mergin_username;
END;
$$;

CREATE FUNCTION rockdev.revoke_mergin_project_membership(
  target_project_id text,
  target_user_id uuid,
  target_actor_user_id uuid,
  target_reason text
)
RETURNS text
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  target_membership rockdev.mergin_project_memberships%ROWTYPE;
  revocation_event_id bigint;
BEGIN
  IF target_reason IS NULL
     OR length(btrim(target_reason)) NOT BETWEEN 1 AND 1000
     OR target_reason IS DISTINCT FROM btrim(target_reason) THEN
    RAISE EXCEPTION 'Mergin membership revocation requires an exact non-empty reason';
  END IF;
  PERFORM rockdev.require_mergin_provisioning_admin(target_actor_user_id);
  SELECT * INTO target_membership
  FROM rockdev.mergin_project_memberships AS membership
  WHERE membership.project_id = target_project_id
    AND membership.user_id = target_user_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Mergin project membership was not found';
  END IF;
  IF NOT target_membership.active THEN
    IF target_membership.revoked_by_user_id = target_actor_user_id
       AND target_membership.revocation_reason = target_reason THEN
      RETURN target_membership.mergin_username;
    END IF;
    RAISE EXCEPTION 'Mergin project membership was revoked with different immutable evidence';
  END IF;

  INSERT INTO audit.events (
    actor_user_id, action, target_type, target_id, detail
  ) VALUES (
    target_actor_user_id,
    'rockdev.mergin.membership.revoked',
    'rockdev.mergin_project_membership',
    target_project_id || ':' || target_user_id::text,
    jsonb_build_object(
      'merginUsername', target_membership.mergin_username,
      'upstreamUserId', target_membership.upstream_user_id,
      'role', target_membership.role,
      'reason', target_reason
    )
  ) RETURNING id INTO revocation_event_id;

  UPDATE rockdev.mergin_project_memberships
  SET active = false,
      revoked_at = clock_timestamp(),
      revoked_by_user_id = target_actor_user_id,
      revocation_reason = target_reason,
      revocation_audit_event_id = revocation_event_id
  WHERE project_id = target_project_id AND user_id = target_user_id;
  RETURN target_membership.mergin_username;
END;
$$;

CREATE FUNCTION rockdev.disable_mergin_account_projection(
  target_user_id uuid,
  target_actor_user_id uuid,
  target_reason text
)
RETURNS text
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  target_account rockdev.mergin_account_projections%ROWTYPE;
  revocation_event_id bigint;
BEGIN
  IF target_reason IS NULL
     OR length(btrim(target_reason)) NOT BETWEEN 1 AND 1000
     OR target_reason IS DISTINCT FROM btrim(target_reason) THEN
    RAISE EXCEPTION 'Mergin account disablement requires an exact non-empty reason';
  END IF;
  PERFORM rockdev.require_mergin_provisioning_admin(target_actor_user_id);
  SELECT * INTO target_account
  FROM rockdev.mergin_account_projections AS account
  WHERE account.user_id = target_user_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Mergin account projection was not found';
  END IF;
  IF NOT target_account.active THEN
    IF target_account.revoked_by_user_id = target_actor_user_id
       AND target_account.revocation_reason = target_reason THEN
      RETURN target_account.mergin_username;
    END IF;
    RAISE EXCEPTION 'Mergin account projection was disabled with different immutable evidence';
  END IF;
  IF EXISTS (
    SELECT 1 FROM rockdev.mergin_project_memberships AS membership
    WHERE membership.user_id = target_user_id AND membership.active
  ) THEN
    RAISE EXCEPTION 'active Mergin project memberships must be revoked before account disablement';
  END IF;

  INSERT INTO audit.events (
    actor_user_id, action, target_type, target_id, detail
  ) VALUES (
    target_actor_user_id,
    'rockdev.mergin.account.disabled',
    'rockdev.mergin_account',
    target_user_id::text,
    jsonb_build_object(
      'providerNamespace', target_account.provider_namespace,
      'upstreamUserId', target_account.upstream_user_id,
      'merginUsername', target_account.mergin_username,
      'reason', target_reason
    )
  ) RETURNING id INTO revocation_event_id;

  UPDATE rockdev.mergin_account_projections
  SET active = false,
      revoked_at = clock_timestamp(),
      revoked_by_user_id = target_actor_user_id,
      revocation_reason = target_reason,
      revocation_audit_event_id = revocation_event_id
  WHERE user_id = target_user_id;
  RETURN target_account.mergin_username;
END;
$$;

CREATE OR REPLACE FUNCTION rockdev.protect_mergin_project_registration_identity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION
      'registered Mergin projects are immutable; disable the registration instead of deleting it';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.provider_namespace IS DISTINCT FROM OLD.provider_namespace
     OR NEW.upstream_project_id IS DISTINCT FROM OLD.upstream_project_id
     OR NEW.registrar_user_id IS DISTINCT FROM OLD.registrar_user_id
     OR NEW.registration_audit_event_id IS DISTINCT FROM OLD.registration_audit_event_id
     OR NEW.project_path IS DISTINCT FROM OLD.project_path
     OR NEW.field_schema_version IS DISTINCT FROM OLD.field_schema_version THEN
    RAISE EXCEPTION
      'registered Mergin provider, upstream project UUID, registrar, path, and field schema are immutable';
  END IF;
  IF NOT (NOT OLD.enabled AND NEW.enabled) AND (
    NEW.activated_at IS DISTINCT FROM OLD.activated_at
    OR NEW.activated_by_user_id IS DISTINCT FROM OLD.activated_by_user_id
    OR NEW.activation_audit_event_id IS DISTINCT FROM OLD.activation_audit_event_id
  ) THEN
    RAISE EXCEPTION 'Mergin project activation evidence is immutable';
  END IF;
  IF OLD.disabled_at IS NOT NULL THEN
    IF NEW IS DISTINCT FROM OLD THEN
      RAISE EXCEPTION 'disabled Mergin project registrations are immutable';
    END IF;
    RETURN NEW;
  END IF;

  IF NOT OLD.enabled AND NEW.enabled THEN
    IF NEW.activated_at IS NULL
       OR NEW.activated_by_user_id IS NULL
       OR NEW.activation_audit_event_id IS NULL
       OR NEW.disabled_at IS NOT NULL
       OR NEW.disabled_by_user_id IS NOT NULL
       OR NEW.disable_reason IS NOT NULL
       OR NEW.disable_audit_event_id IS NOT NULL
       OR NOT EXISTS (
         SELECT 1 FROM audit.events AS event
         WHERE event.id = NEW.activation_audit_event_id
           AND event.actor_user_id = NEW.activated_by_user_id
           AND event.action = 'rockdev.mergin.project.activated'
           AND event.target_type = 'rockdev.mergin_project'
           AND event.target_id = NEW.id
           AND event.detail ->> 'providerNamespace' = NEW.provider_namespace
           AND event.detail ->> 'upstreamProjectId' = NEW.upstream_project_id::text
           AND event.detail ->> 'projectPath' = NEW.project_path
       ) THEN
      RAISE EXCEPTION 'Mergin project activation lacks its exact authorization audit';
    END IF;
    PERFORM rockdev.require_mergin_provisioning_admin(NEW.activated_by_user_id);
  ELSIF (OLD.enabled AND NOT NEW.enabled)
        OR (NOT OLD.enabled AND NOT NEW.enabled
            AND OLD.disabled_at IS NULL AND NEW.disabled_at IS NOT NULL) THEN
    IF NEW.disabled_at IS NULL
       OR NEW.disabled_by_user_id IS NULL
       OR NEW.disable_reason IS NULL
       OR NEW.disable_audit_event_id IS NULL
       OR NOT EXISTS (
         SELECT 1 FROM audit.events AS event
         WHERE event.id = NEW.disable_audit_event_id
           AND event.actor_user_id = NEW.disabled_by_user_id
           AND event.action = 'rockdev.mergin.project.disabled'
           AND event.target_type = 'rockdev.mergin_project'
           AND event.target_id = NEW.id
           AND event.detail ->> 'providerNamespace' = NEW.provider_namespace
           AND event.detail ->> 'upstreamProjectId' = NEW.upstream_project_id::text
           AND event.detail ->> 'projectPath' = NEW.project_path
           AND event.detail ->> 'reason' = NEW.disable_reason
       ) THEN
      RAISE EXCEPTION 'Mergin project disablement lacks its exact authorization audit';
    END IF;
    PERFORM rockdev.require_mergin_provisioning_admin(NEW.disabled_by_user_id);
  ELSIF NEW.enabled IS DISTINCT FROM OLD.enabled
        OR NEW.activated_at IS DISTINCT FROM OLD.activated_at
        OR NEW.activated_by_user_id IS DISTINCT FROM OLD.activated_by_user_id
        OR NEW.activation_audit_event_id IS DISTINCT FROM OLD.activation_audit_event_id
        OR NEW.disabled_at IS DISTINCT FROM OLD.disabled_at
        OR NEW.disabled_by_user_id IS DISTINCT FROM OLD.disabled_by_user_id
        OR NEW.disable_reason IS DISTINCT FROM OLD.disable_reason
        OR NEW.disable_audit_event_id IS DISTINCT FROM OLD.disable_audit_event_id THEN
    RAISE EXCEPTION 'Mergin project lifecycle changes require the audited operator functions';
  END IF;
  RETURN NEW;
END;
$$;

-- Run the identity guard after platform.touch_updated_at for UPDATEs so even
-- a no-op UPDATE of a disabled registration is rejected as a mutation.
DROP TRIGGER rockdev_mergin_project_registration_identity_immutable
  ON rockdev.mergin_projects;
CREATE TRIGGER rockdev_mergin_projects_zz_registration_identity_immutable
BEFORE UPDATE OR DELETE ON rockdev.mergin_projects
FOR EACH ROW EXECUTE FUNCTION rockdev.protect_mergin_project_registration_identity();

CREATE FUNCTION rockdev.activate_mergin_project(
  target_project_id text,
  target_actor_user_id uuid
)
RETURNS text
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  target_project rockdev.mergin_projects%ROWTYPE;
  activation_event_id bigint;
BEGIN
  PERFORM rockdev.require_mergin_provisioning_admin(target_actor_user_id);
  SELECT * INTO target_project
  FROM rockdev.mergin_projects AS project
  WHERE project.id = target_project_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Mergin project registration was not found';
  END IF;
  IF target_project.disabled_at IS NOT NULL THEN
    RAISE EXCEPTION 'disabled Mergin project registrations cannot be reactivated';
  END IF;
  IF target_project.enabled THEN
    RETURN target_project.id;
  END IF;

  INSERT INTO audit.events (
    actor_user_id, action, target_type, target_id, detail
  ) VALUES (
    target_actor_user_id,
    'rockdev.mergin.project.activated',
    'rockdev.mergin_project',
    target_project.id,
    jsonb_build_object(
      'providerNamespace', target_project.provider_namespace,
      'upstreamProjectId', target_project.upstream_project_id,
      'projectPath', target_project.project_path
    )
  ) RETURNING id INTO activation_event_id;

  UPDATE rockdev.mergin_projects
  SET enabled = true,
      activated_at = clock_timestamp(),
      activated_by_user_id = target_actor_user_id,
      activation_audit_event_id = activation_event_id
  WHERE id = target_project_id;
  RETURN target_project_id;
END;
$$;

CREATE FUNCTION rockdev.disable_mergin_project(
  target_project_id text,
  target_actor_user_id uuid,
  target_reason text
)
RETURNS text
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  target_project rockdev.mergin_projects%ROWTYPE;
  disable_event_id bigint;
BEGIN
  IF target_reason IS NULL
     OR length(btrim(target_reason)) NOT BETWEEN 1 AND 1000
     OR target_reason IS DISTINCT FROM btrim(target_reason) THEN
    RAISE EXCEPTION 'Mergin project disablement requires an exact non-empty reason';
  END IF;
  PERFORM rockdev.require_mergin_provisioning_admin(target_actor_user_id);
  SELECT * INTO target_project
  FROM rockdev.mergin_projects AS project
  WHERE project.id = target_project_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Mergin project registration was not found';
  END IF;
  IF target_project.disabled_at IS NOT NULL THEN
    IF target_project.disabled_by_user_id = target_actor_user_id
       AND target_project.disable_reason = target_reason THEN
      RETURN target_project.id;
    END IF;
    RAISE EXCEPTION 'Mergin project was disabled with different immutable evidence';
  END IF;

  INSERT INTO audit.events (
    actor_user_id, action, target_type, target_id, detail
  ) VALUES (
    target_actor_user_id,
    'rockdev.mergin.project.disabled',
    'rockdev.mergin_project',
    target_project.id,
    jsonb_build_object(
      'providerNamespace', target_project.provider_namespace,
      'upstreamProjectId', target_project.upstream_project_id,
      'projectPath', target_project.project_path,
      'reason', target_reason
    )
  ) RETURNING id INTO disable_event_id;

  UPDATE rockdev.mergin_projects
  SET enabled = false,
      disabled_at = clock_timestamp(),
      disabled_by_user_id = target_actor_user_id,
      disable_reason = target_reason,
      disable_audit_event_id = disable_event_id
  WHERE id = target_project_id;
  RETURN target_project_id;
END;
$$;

REVOKE ALL ON FUNCTION
  rockdev.mergin_username_for_user(uuid),
  rockdev.require_mergin_provisioning_admin(uuid),
  rockdev.validate_mergin_project_registration_audit(),
  rockdev.protect_mergin_project_registration_identity(),
  rockdev.reject_mergin_project_registration_truncate(),
  rockdev.register_mergin_project(text, text, uuid, text, text, uuid, boolean),
  rockdev.validate_mergin_account_projection_insert(),
  rockdev.protect_mergin_account_projection(),
  rockdev.reject_mergin_account_projection_truncate(),
  rockdev.apply_mergin_account_projection(uuid, text, bigint, text, uuid),
  rockdev.validate_mergin_membership_insert(),
  rockdev.protect_mergin_membership(),
  rockdev.reject_mergin_membership_truncate(),
  rockdev.apply_mergin_project_membership(text, uuid, bigint, text, uuid),
  rockdev.revoke_mergin_project_membership(text, uuid, uuid, text),
  rockdev.disable_mergin_account_projection(uuid, uuid, text),
  rockdev.activate_mergin_project(text, uuid),
  rockdev.disable_mergin_project(text, uuid, text)
FROM PUBLIC;

COMMENT ON FUNCTION rockdev.mergin_username_for_user(uuid) IS
  'Derives the one immutable, opaque Mergin username keyed only to a Topomare UUID.';
COMMENT ON FUNCTION rockdev.apply_mergin_account_projection(uuid, text, bigint, text, uuid) IS
  'Operator-only audited binding of a verified CE account to one Topomare user.';
COMMENT ON FUNCTION rockdev.apply_mergin_project_membership(text, uuid, bigint, text, uuid) IS
  'Operator-only audited binding of a verified CE project collaborator.';
COMMENT ON FUNCTION rockdev.revoke_mergin_project_membership(text, uuid, uuid, text) IS
  'One-way, reason-bearing revocation of a Mergin project membership projection.';
COMMENT ON FUNCTION rockdev.disable_mergin_account_projection(uuid, uuid, text) IS
  'One-way, reason-bearing disablement after every projected membership is revoked.';
COMMENT ON FUNCTION rockdev.activate_mergin_project(text, uuid) IS
  'Activates a fully provisioned Mergin project registration with an immutable audit.';
COMMENT ON FUNCTION rockdev.disable_mergin_project(text, uuid, text) IS
  'One-way, reason-bearing disablement of a Mergin project registration.';
