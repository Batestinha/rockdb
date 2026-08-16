-- Migration 010 is reserved for the independent Drawpile identity-alias fix.
-- Rockdev has not been deployed. Existing project registrations cannot be
-- assigned an upstream UUID or Topomare registrar without inventing
-- provenance, so refuse to guess before making both values mandatory.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM rockdev.mergin_projects) THEN
    RAISE EXCEPTION
      '011_mergin_project_identity_baseline requires an empty pre-release Mergin project registry; explicitly re-register projects with upstream UUID and Topomare registrar provenance';
  END IF;
END;
$$;

ALTER TABLE rockdev.mergin_projects
  ADD COLUMN upstream_project_id uuid NOT NULL,
  ADD COLUMN registrar_user_id uuid NOT NULL REFERENCES iam.users(id) ON DELETE RESTRICT,
  ADD COLUMN registration_audit_event_id bigint NOT NULL UNIQUE
    REFERENCES audit.events(id) ON DELETE RESTRICT,
  ADD CONSTRAINT rockdev_mergin_project_upstream_identity_unique
    UNIQUE (provider_namespace, upstream_project_id);

CREATE OR REPLACE FUNCTION rockdev.protect_mergin_project_registration_identity()
RETURNS trigger
LANGUAGE plpgsql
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
  RETURN NEW;
END;
$$;

CREATE TRIGGER rockdev_mergin_project_registration_identity_immutable
BEFORE UPDATE OR DELETE ON rockdev.mergin_projects
FOR EACH ROW EXECUTE FUNCTION rockdev.protect_mergin_project_registration_identity();

CREATE FUNCTION rockdev.reject_mergin_project_registration_truncate()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION
    'registered Mergin projects are immutable; disable registrations instead of truncating them';
END;
$$;

CREATE TRIGGER rockdev_mergin_project_registration_reject_truncate
BEFORE TRUNCATE ON rockdev.mergin_projects
FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_mergin_project_registration_truncate();

CREATE FUNCTION rockdev.validate_mergin_project_registration_audit()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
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
      AND event.detail -> 'enabled' = to_jsonb(NEW.enabled)
      AND iam.has_effective_global_permission(
        NEW.registrar_user_id,
        'rockdev',
        'rockdev.admin'
      )
  ) THEN
    RAISE EXCEPTION 'Mergin project registration lacks its exact authorization audit';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER rockdev_mergin_project_registration_requires_audit
BEFORE INSERT ON rockdev.mergin_projects
FOR EACH ROW EXECUTE FUNCTION rockdev.validate_mergin_project_registration_audit();

CREATE FUNCTION rockdev.register_mergin_project(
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
AS $$
DECLARE
  existing_project rockdev.mergin_projects%ROWTYPE;
  registrar_active boolean;
  rockdev_enabled boolean;
  admin_allowed boolean;
  admin_denied boolean;
  registration_event_id bigint;
  registration_lock_key text;
BEGIN
  FOR registration_lock_key IN
    SELECT lock_key
    FROM unnest(ARRAY[
      'local:' || target_project_id,
      'path:' || target_provider_namespace || ':' || target_project_path,
      'upstream:' || target_provider_namespace || ':' || target_upstream_project_id::text
    ]) AS registration_locks(lock_key)
    ORDER BY lock_key
  LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended(registration_lock_key, 0));
  END LOOP;

  SELECT * INTO existing_project
  FROM rockdev.mergin_projects
  WHERE id = target_project_id
     OR (
       provider_namespace = target_provider_namespace
       AND upstream_project_id = target_upstream_project_id
     )
     OR (
       provider_namespace = target_provider_namespace
       AND project_path = target_project_path
     )
  ORDER BY CASE WHEN id = target_project_id THEN 0 ELSE 1 END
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

  WITH effective_principals AS (
    SELECT target_registrar_user_id AS id
    UNION
    SELECT membership.group_id
    FROM iam.group_memberships AS membership
    WHERE membership.user_id = target_registrar_user_id
  ), effects AS (
    SELECT grant_row.effect
    FROM iam.role_grants AS grant_row
    JOIN effective_principals AS principal ON principal.id = grant_row.principal_id
    JOIN iam.roles AS role_row ON role_row.id = grant_row.role_id
    JOIN iam.role_permissions AS permission_row ON permission_row.role_id = role_row.id
    WHERE role_row.application_key = 'rockdev'
      AND permission_row.permission_key = 'rockdev.admin'
      AND grant_row.resource_type IS NULL
      AND (grant_row.expires_at IS NULL OR grant_row.expires_at > clock_timestamp())
    UNION ALL
    SELECT override_row.effect
    FROM iam.permission_overrides AS override_row
    JOIN effective_principals AS principal ON principal.id = override_row.principal_id
    WHERE override_row.application_key = 'rockdev'
      AND override_row.permission_key = 'rockdev.admin'
      AND override_row.resource_type IS NULL
      AND (override_row.expires_at IS NULL OR override_row.expires_at > clock_timestamp())
  )
  SELECT user_row.status = 'ACTIVE', application.enabled,
         coalesce(bool_or(effects.effect = 'ALLOW'), false),
         coalesce(bool_or(effects.effect = 'DENY'), false)
  INTO registrar_active, rockdev_enabled, admin_allowed, admin_denied
  FROM iam.users AS user_row
  CROSS JOIN iam.applications AS application
  LEFT JOIN effects ON true
  WHERE user_row.id = target_registrar_user_id
    AND application.key = 'rockdev'
  GROUP BY user_row.status, application.enabled;

  IF registrar_active IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Mergin project registrar must be an active Topomare user';
  END IF;
  IF rockdev_enabled IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Rockdev must be enabled before registering a Mergin project';
  END IF;
  IF admin_denied OR NOT admin_allowed THEN
    RAISE EXCEPTION 'Mergin project registrar lacks effective rockdev.admin permission';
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
      'enabled', target_enabled
    )
  )
  RETURNING id INTO registration_event_id;

  INSERT INTO rockdev.mergin_projects (
    id, provider_namespace, upstream_project_id, registrar_user_id,
    registration_audit_event_id, project_path, field_schema_version, enabled
  ) VALUES (
    target_project_id, target_provider_namespace, target_upstream_project_id,
    target_registrar_user_id, registration_event_id, target_project_path,
    target_field_schema_version, target_enabled
  );

  RETURN target_project_id;
END;
$$;

ALTER TABLE rockdev.intake_batches
  ADD COLUMN provenance_kind text NOT NULL,
  ADD COLUMN finalized_at timestamptz,
  ADD CONSTRAINT rockdev_intake_batch_provenance_kind_check CHECK (
    coalesce((
      provenance_kind = 'MERGIN_NATIVE_EMPTY_V0'
      AND project_version = 0
      AND outcome = 'APPLIED'
      AND change_count = 0
      AND applied_count = 0
      AND quarantined_count = 0
      AND payload ->> 'provenanceKind' = provenance_kind
      AND jsonb_typeof(payload -> 'changes') = 'array'
      AND jsonb_array_length(payload -> 'changes') = 0
    ), false)
    OR
    coalesce((
      provenance_kind = 'ROCKDEV_VERSION_COMPANION_V1'
      AND project_version > 0
      AND payload ->> 'provenanceKind' = provenance_kind
      AND jsonb_typeof(payload -> 'changes') = 'array'
    ), false)
  );

CREATE FUNCTION rockdev.protect_mergin_intake_batch()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'reconciled Mergin intake batches cannot be deleted';
  END IF;
  IF OLD.finalized_at IS NOT NULL THEN
    RAISE EXCEPTION 'finalized Mergin intake batches are immutable';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.project_id IS DISTINCT FROM OLD.project_id
     OR NEW.project_version IS DISTINCT FROM OLD.project_version
     OR NEW.field_schema_version IS DISTINCT FROM OLD.field_schema_version
     OR NEW.changeset_sha256 IS DISTINCT FROM OLD.changeset_sha256
     OR NEW.mergin_author IS DISTINCT FROM OLD.mergin_author
     OR NEW.actor_user_id IS DISTINCT FROM OLD.actor_user_id
     OR NEW.payload IS DISTINCT FROM OLD.payload
     OR NEW.provenance_kind IS DISTINCT FROM OLD.provenance_kind
     OR NEW.change_count IS DISTINCT FROM OLD.change_count
     OR NEW.reconciled_at IS DISTINCT FROM OLD.reconciled_at THEN
    RAISE EXCEPTION 'Mergin intake provenance cannot be changed during finalization';
  END IF;
  IF NEW.finalized_at IS NULL THEN
    RAISE EXCEPTION 'Mergin intake finalization must set finalized_at';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER rockdev_mergin_intake_batch_immutable
BEFORE UPDATE OR DELETE ON rockdev.intake_batches
FOR EACH ROW EXECUTE FUNCTION rockdev.protect_mergin_intake_batch();

CREATE FUNCTION rockdev.reject_mergin_intake_batch_truncate()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'reconciled Mergin intake batches cannot be truncated';
END;
$$;

CREATE TRIGGER rockdev_mergin_intake_batch_reject_truncate
BEFORE TRUNCATE ON rockdev.intake_batches
FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_mergin_intake_batch_truncate();

CREATE FUNCTION rockdev.require_finalized_mergin_intake_batch()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM rockdev.intake_batches AS batch
    WHERE batch.id = NEW.id AND batch.finalized_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Mergin intake batch must be finalized before transaction commit';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER rockdev_mergin_intake_batch_requires_finalization
AFTER INSERT OR UPDATE ON rockdev.intake_batches
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION rockdev.require_finalized_mergin_intake_batch();

CREATE OR REPLACE FUNCTION rockdev.advance_mergin_project_cursor()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  registered_project rockdev.mergin_projects%ROWTYPE;
BEGIN
  SELECT * INTO registered_project
  FROM rockdev.mergin_projects
  WHERE id = NEW.project_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'unknown Mergin project %', NEW.project_id;
  END IF;
  IF NOT registered_project.enabled THEN
    RAISE EXCEPTION 'Mergin project % is disabled', NEW.project_id;
  END IF;
  IF NEW.field_schema_version <> registered_project.field_schema_version THEN
    RAISE EXCEPTION 'field schema version does not match registered project';
  END IF;
  IF NEW.payload ->> 'providerNamespace' IS DISTINCT FROM registered_project.provider_namespace
     OR NEW.payload ->> 'upstreamProjectId' IS DISTINCT FROM registered_project.upstream_project_id::text
     OR NEW.payload ->> 'projectPath' IS DISTINCT FROM registered_project.project_path
     OR NEW.payload ->> 'projectVersion' IS DISTINCT FROM NEW.project_version::text THEN
    RAISE EXCEPTION 'Mergin intake payload does not match registered project provenance';
  END IF;
  IF NEW.provenance_kind = 'ROCKDEV_VERSION_COMPANION_V1'
     AND NEW.payload ->> 'fieldSchemaVersion' IS DISTINCT FROM registered_project.field_schema_version THEN
    RAISE EXCEPTION 'Mergin companion payload field schema does not match registration';
  END IF;
  IF NEW.project_version <> registered_project.last_reconciled_version + 1 THEN
    RAISE EXCEPTION 'Mergin project version gap: expected %, received %',
      registered_project.last_reconciled_version + 1, NEW.project_version;
  END IF;

  IF NEW.provenance_kind = 'MERGIN_NATIVE_EMPTY_V0' THEN
    IF NEW.actor_user_id <> registered_project.registrar_user_id THEN
      RAISE EXCEPTION 'native Mergin v0 baseline actor must be the Topomare project registrar';
    END IF;
  ELSIF NEW.provenance_kind = 'ROCKDEV_VERSION_COMPANION_V1' THEN
    IF NOT EXISTS (
      SELECT 1
      FROM rockdev.mergin_project_memberships AS membership
      JOIN rockdev.mergin_account_projections AS account
        ON account.mergin_username = membership.mergin_username
       AND account.user_id = membership.user_id
      WHERE membership.project_id = NEW.project_id
        AND membership.mergin_username = NEW.mergin_author
        AND membership.user_id = NEW.actor_user_id
        AND membership.active
        AND account.active
    ) THEN
      RAISE EXCEPTION 'Mergin author has no active project account projection';
    END IF;
  ELSE
    RAISE EXCEPTION 'unsupported Mergin intake provenance kind %', NEW.provenance_kind;
  END IF;

  UPDATE rockdev.mergin_projects
  SET last_reconciled_version = NEW.project_version,
      last_changeset_sha256 = NEW.changeset_sha256,
      last_reconciled_at = NEW.reconciled_at,
      last_reconciled_batch_id = NEW.id
  WHERE id = NEW.project_id;

  RETURN NEW;
END;
$$;
