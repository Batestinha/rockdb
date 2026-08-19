-- Mergin account, project, and membership provisioning is an operator-only,
-- one-shot boundary. Existing rows from the provisional schema cannot be
-- assigned upstream identities and lifecycle audits without inventing
-- provenance, so refuse to guess.
--
-- The shared digest helper predates hardened pg_catalog-only callers. Qualify
-- pgcrypto explicitly and pin its own search path so PostgreSQL cannot inline
-- an unqualified extension lookup into those callers.
CREATE OR REPLACE FUNCTION catalog.canonical_json_sha256(value jsonb)
RETURNS text
LANGUAGE sql
IMMUTABLE
STRICT
SET search_path = pg_catalog
AS $$
  SELECT pg_catalog.encode(
    public.digest(
      pg_catalog.convert_to(catalog.canonical_json(value), 'UTF8'),
      'sha256'
    ),
    'hex'
  );
$$;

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

CREATE TABLE rockdev.mergin_provisioning_runs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  provider_namespace text NOT NULL CHECK (
    length(provider_namespace) BETWEEN 1 AND 255
    AND provider_namespace = btrim(provider_namespace)
  ),
  manifest_sha256 text NOT NULL CHECK (manifest_sha256 ~ '^[0-9a-f]{64}$'),
  manifest jsonb NOT NULL CHECK (
    jsonb_typeof(manifest) = 'object'
    AND pg_column_size(manifest) BETWEEN 2 AND 1048576
    AND manifest_sha256 = catalog.canonical_json_sha256(manifest)
  ),
  workspace_name text NOT NULL CHECK (
    length(workspace_name) BETWEEN 1 AND 50
    AND workspace_name = btrim(workspace_name)
  ),
  mergin_origin text NOT NULL CHECK (
    length(mergin_origin) BETWEEN 1 AND 2048
    AND mergin_origin = btrim(mergin_origin)
  ),
  operation_count integer NOT NULL CHECK (operation_count BETWEEN 0 AND 50000),
  retirement_only boolean NOT NULL,
  status text NOT NULL DEFAULT 'PLANNED'
    CHECK (status IN ('PLANNED', 'SEALED', 'CE_VERIFIED', 'DB_FINALIZED')),
  outcome text CHECK (outcome IN ('APPLIED', 'COMPENSATED')),
  planned_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  planned_by_user_id uuid NOT NULL REFERENCES iam.users(id) ON DELETE RESTRICT,
  planned_audit_event_id bigint NOT NULL UNIQUE
    REFERENCES audit.events(id) ON DELETE RESTRICT,
  sealed_at timestamptz,
  sealed_by_user_id uuid REFERENCES iam.users(id) ON DELETE RESTRICT,
  sealed_audit_event_id bigint UNIQUE REFERENCES audit.events(id) ON DELETE RESTRICT,
  ce_verified_at timestamptz,
  ce_verified_by_user_id uuid REFERENCES iam.users(id) ON DELETE RESTRICT,
  ce_verified_audit_event_id bigint UNIQUE REFERENCES audit.events(id) ON DELETE RESTRICT,
  db_finalized_at timestamptz,
  db_finalized_by_user_id uuid REFERENCES iam.users(id) ON DELETE RESTRICT,
  db_finalized_audit_event_id bigint UNIQUE REFERENCES audit.events(id) ON DELETE RESTRICT,
  CHECK (
    (status = 'PLANNED'
      AND outcome IS NULL
      AND sealed_at IS NULL
      AND sealed_by_user_id IS NULL
      AND sealed_audit_event_id IS NULL
      AND ce_verified_at IS NULL
      AND ce_verified_by_user_id IS NULL
      AND ce_verified_audit_event_id IS NULL
      AND db_finalized_at IS NULL
      AND db_finalized_by_user_id IS NULL
      AND db_finalized_audit_event_id IS NULL)
    OR
    (status = 'SEALED'
      AND outcome IS NULL
      AND sealed_at IS NOT NULL
      AND sealed_by_user_id IS NOT NULL
      AND sealed_audit_event_id IS NOT NULL
      AND ce_verified_at IS NULL
      AND ce_verified_by_user_id IS NULL
      AND ce_verified_audit_event_id IS NULL
      AND db_finalized_at IS NULL
      AND db_finalized_by_user_id IS NULL
      AND db_finalized_audit_event_id IS NULL)
    OR
    (status = 'CE_VERIFIED'
      AND outcome IS NULL
      AND sealed_at IS NOT NULL
      AND sealed_by_user_id IS NOT NULL
      AND sealed_audit_event_id IS NOT NULL
      AND ce_verified_at IS NOT NULL
      AND ce_verified_by_user_id IS NOT NULL
      AND ce_verified_audit_event_id IS NOT NULL
      AND db_finalized_at IS NULL
      AND db_finalized_by_user_id IS NULL
      AND db_finalized_audit_event_id IS NULL)
    OR
    (status = 'DB_FINALIZED'
      AND outcome IS NOT NULL
      AND sealed_at IS NOT NULL
      AND sealed_by_user_id IS NOT NULL
      AND sealed_audit_event_id IS NOT NULL
      AND ce_verified_at IS NOT NULL
      AND ce_verified_by_user_id IS NOT NULL
      AND ce_verified_audit_event_id IS NOT NULL
      AND db_finalized_at IS NOT NULL
      AND db_finalized_by_user_id IS NOT NULL
      AND db_finalized_audit_event_id IS NOT NULL)
  )
);

CREATE UNIQUE INDEX rockdev_mergin_one_active_provisioning_run_idx
  ON rockdev.mergin_provisioning_runs (provider_namespace)
  WHERE status <> 'DB_FINALIZED';

CREATE TABLE rockdev.mergin_provisioning_operations (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id bigint NOT NULL REFERENCES rockdev.mergin_provisioning_runs(id) ON DELETE RESTRICT,
  operation_key text NOT NULL CHECK (
    length(operation_key) BETWEEN 1 AND 500
    AND operation_key = btrim(operation_key)
  ),
  operation_type text NOT NULL CHECK (
    operation_type IN (
      'ACCOUNT_CREATE', 'ACCOUNT_DISABLE', 'PROJECT_CREATE',
      'MEMBERSHIP_GRANT', 'MEMBERSHIP_REVOKE'
    )
  ),
  target_user_id uuid REFERENCES iam.users(id) ON DELETE RESTRICT,
  target_project_id text CHECK (
    target_project_id IS NULL OR (
      length(target_project_id) BETWEEN 1 AND 255
      AND target_project_id = btrim(target_project_id)
    )
  ),
  intent_sha256 text NOT NULL CHECK (intent_sha256 ~ '^[0-9a-f]{64}$'),
  intent jsonb NOT NULL CHECK (
    jsonb_typeof(intent) = 'object'
    AND pg_column_size(intent) BETWEEN 2 AND 16384
    AND intent_sha256 = catalog.canonical_json_sha256(intent)
  ),
  status text NOT NULL DEFAULT 'PLANNED'
    CHECK (status IN ('PLANNED', 'CE_VERIFIED', 'DB_FINALIZED')),
  outcome text CHECK (outcome IN ('APPLIED', 'COMPENSATED')),
  ce_evidence jsonb CHECK (ce_evidence IS NULL OR jsonb_typeof(ce_evidence) = 'object'),
  planned_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  planned_by_user_id uuid NOT NULL REFERENCES iam.users(id) ON DELETE RESTRICT,
  planned_audit_event_id bigint NOT NULL UNIQUE
    REFERENCES audit.events(id) ON DELETE RESTRICT,
  ce_verified_at timestamptz,
  ce_verified_by_user_id uuid REFERENCES iam.users(id) ON DELETE RESTRICT,
  ce_verified_audit_event_id bigint UNIQUE REFERENCES audit.events(id) ON DELETE RESTRICT,
  compensated_ce_evidence jsonb CHECK (
    compensated_ce_evidence IS NULL OR (
      jsonb_typeof(compensated_ce_evidence) = 'object'
      AND pg_column_size(compensated_ce_evidence) BETWEEN 2 AND 16384
    )
  ),
  compensated_at timestamptz,
  compensated_by_user_id uuid REFERENCES iam.users(id) ON DELETE RESTRICT,
  compensated_audit_event_id bigint UNIQUE REFERENCES audit.events(id) ON DELETE RESTRICT,
  db_finalized_at timestamptz,
  db_finalized_by_user_id uuid REFERENCES iam.users(id) ON DELETE RESTRICT,
  db_finalized_audit_event_id bigint UNIQUE REFERENCES audit.events(id) ON DELETE RESTRICT,
  resource_audit_event_id bigint UNIQUE REFERENCES audit.events(id) ON DELETE RESTRICT,
  UNIQUE (run_id, operation_key),
  CHECK (
    (status = 'PLANNED'
      AND outcome IS NULL AND ce_evidence IS NULL
      AND ce_verified_at IS NULL AND ce_verified_by_user_id IS NULL
      AND ce_verified_audit_event_id IS NULL
      AND compensated_ce_evidence IS NULL
      AND compensated_at IS NULL
      AND compensated_by_user_id IS NULL
      AND compensated_audit_event_id IS NULL
      AND db_finalized_at IS NULL AND db_finalized_by_user_id IS NULL
      AND db_finalized_audit_event_id IS NULL AND resource_audit_event_id IS NULL)
    OR
    (status = 'CE_VERIFIED'
      AND outcome IS NOT NULL AND ce_evidence IS NOT NULL
      AND ce_verified_at IS NOT NULL AND ce_verified_by_user_id IS NOT NULL
      AND ce_verified_audit_event_id IS NOT NULL
      AND (
        (outcome = 'APPLIED'
          AND compensated_ce_evidence IS NULL
          AND compensated_at IS NULL
          AND compensated_by_user_id IS NULL
          AND compensated_audit_event_id IS NULL)
        OR
        (outcome = 'COMPENSATED'
          AND (
            (compensated_ce_evidence IS NULL
              AND compensated_at IS NULL
              AND compensated_by_user_id IS NULL
              AND compensated_audit_event_id IS NULL)
            OR
            (compensated_ce_evidence IS NOT NULL
              AND compensated_at IS NOT NULL
              AND compensated_by_user_id IS NOT NULL
              AND compensated_audit_event_id IS NOT NULL)
          ))
      )
      AND db_finalized_at IS NULL AND db_finalized_by_user_id IS NULL
      AND db_finalized_audit_event_id IS NULL AND resource_audit_event_id IS NULL)
    OR
    (status = 'DB_FINALIZED'
      AND outcome IS NOT NULL AND ce_evidence IS NOT NULL
      AND ce_verified_at IS NOT NULL AND ce_verified_by_user_id IS NOT NULL
      AND ce_verified_audit_event_id IS NOT NULL
      AND (
        (outcome = 'APPLIED'
          AND compensated_ce_evidence IS NULL
          AND compensated_at IS NULL
          AND compensated_by_user_id IS NULL
          AND compensated_audit_event_id IS NULL)
        OR
        (outcome = 'COMPENSATED'
          AND (
            (compensated_ce_evidence IS NULL
              AND compensated_at IS NULL
              AND compensated_by_user_id IS NULL
              AND compensated_audit_event_id IS NULL)
            OR
            (compensated_ce_evidence IS NOT NULL
              AND compensated_at IS NOT NULL
              AND compensated_by_user_id IS NOT NULL
              AND compensated_audit_event_id IS NOT NULL)
          ))
      )
      AND db_finalized_at IS NOT NULL AND db_finalized_by_user_id IS NOT NULL
      AND db_finalized_audit_event_id IS NOT NULL AND resource_audit_event_id IS NOT NULL)
  )
);

ALTER TABLE rockdev.mergin_account_projections
  ADD COLUMN provider_namespace text NOT NULL
    CHECK (length(provider_namespace) BETWEEN 1 AND 255),
  ADD COLUMN upstream_user_id bigint NOT NULL CHECK (upstream_user_id > 0),
  ADD COLUMN provisioned_by_user_id uuid NOT NULL
    REFERENCES iam.users(id) ON DELETE RESTRICT,
  ADD COLUMN provisioning_audit_event_id bigint NOT NULL UNIQUE
    REFERENCES audit.events(id) ON DELETE RESTRICT,
  ADD COLUMN provisioning_operation_id bigint UNIQUE
    REFERENCES rockdev.mergin_provisioning_operations(id) ON DELETE RESTRICT,
  ADD COLUMN revoked_by_user_id uuid REFERENCES iam.users(id) ON DELETE RESTRICT,
  ADD COLUMN revocation_reason text,
  ADD COLUMN revocation_audit_event_id bigint UNIQUE
    REFERENCES audit.events(id) ON DELETE RESTRICT,
  ADD COLUMN revocation_operation_id bigint UNIQUE
    REFERENCES rockdev.mergin_provisioning_operations(id) ON DELETE RESTRICT,
  ADD CONSTRAINT rockdev_mergin_account_upstream_identity_unique
    UNIQUE (provider_namespace, upstream_user_id),
  ADD CONSTRAINT rockdev_mergin_account_full_identity_unique
    UNIQUE (mergin_username, user_id, upstream_user_id),
  ADD CONSTRAINT rockdev_mergin_account_credential_locator_unique
    UNIQUE (credential_secret_ref),
  ADD CONSTRAINT rockdev_mergin_account_credential_locator_check CHECK (
    length(credential_secret_ref) BETWEEN 10 AND 1000
    AND credential_secret_ref ~
      '^secret://[A-Za-z0-9][A-Za-z0-9._-]{0,62}(/[A-Za-z0-9][A-Za-z0-9._-]{0,127})+$'
  ),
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
  ADD COLUMN grant_operation_id bigint UNIQUE
    REFERENCES rockdev.mergin_provisioning_operations(id) ON DELETE RESTRICT,
  ADD COLUMN revoked_by_user_id uuid REFERENCES iam.users(id) ON DELETE RESTRICT,
  ADD COLUMN revocation_reason text,
  ADD COLUMN revocation_audit_event_id bigint UNIQUE
    REFERENCES audit.events(id) ON DELETE RESTRICT,
  ADD COLUMN revocation_operation_id bigint UNIQUE
    REFERENCES rockdev.mergin_provisioning_operations(id) ON DELETE RESTRICT,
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
  ADD COLUMN registration_operation_id bigint UNIQUE
    REFERENCES rockdev.mergin_provisioning_operations(id) ON DELETE RESTRICT,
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

CREATE FUNCTION rockdev.require_mergin_retirement_admin(target_actor_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  actor_active boolean;
  admin_allowed boolean;
  admin_denied boolean;
BEGIN
  WITH effective_principals AS (
    SELECT target_actor_user_id AS id
    UNION
    SELECT membership.group_id
    FROM iam.group_memberships AS membership
    WHERE membership.user_id = target_actor_user_id
  ), effects AS (
    SELECT grant_row.effect
    FROM iam.role_grants AS grant_row
    JOIN effective_principals AS principal ON principal.id = grant_row.principal_id
    JOIN iam.roles AS role_row ON role_row.id = grant_row.role_id
    JOIN iam.role_permissions AS permission_row
      ON permission_row.role_id = role_row.id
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
  SELECT user_row.status = 'ACTIVE',
         coalesce(bool_or(effects.effect = 'ALLOW'), false),
         coalesce(bool_or(effects.effect = 'DENY'), false)
  INTO actor_active, admin_allowed, admin_denied
  FROM iam.users AS user_row
  LEFT JOIN effects ON true
  WHERE user_row.id = target_actor_user_id
  GROUP BY user_row.status;

  IF actor_active IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Mergin retirement operator must be an active Topomare user';
  END IF;
  IF admin_denied OR NOT admin_allowed THEN
    RAISE EXCEPTION 'Mergin retirement operator lacks deny-wins rockdev.admin permission';
  END IF;
END;
$$;

CREATE FUNCTION rockdev.require_mergin_account_access(target_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NOT iam.has_effective_global_permission(
       target_user_id,
       'rockdev',
       'app.launch'
     )
     OR NOT iam.has_effective_global_permission(
       target_user_id,
       'rockdev',
       'rockdev.view'
     ) THEN
    RAISE EXCEPTION
      'Mergin account requires effective Rockdev launch and view permission';
  END IF;
END;
$$;

CREATE FUNCTION rockdev.require_mergin_current_admin(target_actor_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  rockdev_enabled boolean;
BEGIN
  SELECT enabled INTO rockdev_enabled
  FROM iam.applications
  WHERE key = 'rockdev';
  IF rockdev_enabled IS NULL THEN
    RAISE EXCEPTION 'Rockdev application authority is unavailable';
  END IF;
  IF rockdev_enabled THEN
    PERFORM rockdev.require_mergin_provisioning_admin(target_actor_user_id);
  ELSE
    PERFORM rockdev.require_mergin_retirement_admin(target_actor_user_id);
  END IF;
END;
$$;

CREATE FUNCTION rockdev.mergin_jsonb_has_exact_keys(
  target_value jsonb,
  target_keys text[]
)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $$
  SELECT jsonb_typeof(target_value) = 'object'
    AND coalesce(
      (SELECT array_agg(key ORDER BY key) FROM jsonb_object_keys(target_value) AS keys(key)),
      ARRAY[]::text[]
    ) = coalesce(
      (SELECT array_agg(key ORDER BY key) FROM unnest(target_keys) AS keys(key)),
      ARRAY[]::text[]
    )
$$;

CREATE FUNCTION rockdev.validate_mergin_origin(target_origin text)
RETURNS void
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog
AS $$
BEGIN
  IF target_origin IS NULL
     OR length(target_origin) NOT BETWEEN 1 AND 2048
     OR target_origin IS DISTINCT FROM btrim(target_origin)
     OR (
       target_origin !~ '^https://[A-Za-z0-9][A-Za-z0-9._-]*(?::[0-9]{1,5})?$'
       AND target_origin !~ '^http://(?:localhost|[A-Za-z0-9._-]+[.]localhost|127(?:[.][0-9]{1,3}){3}|\[::1\])(?::[0-9]{1,5})?$'
     ) THEN
    RAISE EXCEPTION
      'Mergin origin must be a credential-free HTTPS origin or explicit loopback HTTP origin';
  END IF;
END;
$$;

CREATE FUNCTION rockdev.validate_mergin_provisioning_manifest(
  target_manifest jsonb,
  target_provider_namespace text,
  target_workspace_name text,
  target_mergin_origin text
)
RETURNS void
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog
AS $$
DECLARE
  account_entry jsonb;
  project_entry jsonb;
  membership_entry jsonb;
BEGIN
  IF target_manifest IS NULL
     OR pg_column_size(target_manifest) NOT BETWEEN 2 AND 1048576
     OR NOT rockdev.mergin_jsonb_has_exact_keys(
       target_manifest,
       ARRAY[
         'accounts', 'merginOrigin', 'projects', 'providerNamespace',
         'schemaVersion', 'workspaceName'
       ]
     )
     OR jsonb_typeof(target_manifest -> 'schemaVersion') IS DISTINCT FROM 'number'
     OR jsonb_typeof(target_manifest -> 'providerNamespace') IS DISTINCT FROM 'string'
     OR jsonb_typeof(target_manifest -> 'workspaceName') IS DISTINCT FROM 'string'
     OR jsonb_typeof(target_manifest -> 'merginOrigin') IS DISTINCT FROM 'string'
     OR target_manifest ->> 'schemaVersion' IS DISTINCT FROM '1'
     OR target_manifest ->> 'providerNamespace' IS DISTINCT FROM target_provider_namespace
     OR target_manifest ->> 'workspaceName' IS DISTINCT FROM target_workspace_name
     OR target_manifest ->> 'merginOrigin' IS DISTINCT FROM target_mergin_origin
     OR target_provider_namespace !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$'
     OR target_workspace_name IN ('.', '..')
     OR position('/' IN target_workspace_name) > 0
     OR position(chr(92) IN target_workspace_name) > 0
     OR target_workspace_name ~ '[[:cntrl:]]'
     OR jsonb_typeof(target_manifest -> 'accounts') <> 'array'
     OR jsonb_typeof(target_manifest -> 'projects') <> 'array'
     OR target_manifest::text ~* '"(password|passphrase|secret|clientsecret|token|accesstoken|refreshtoken|authorization|cookie|set-cookie|credentialfile|databaseurl|operatorcredentialfile|connectionstring)"[[:space:]]*:' THEN
    RAISE EXCEPTION 'invalid or secret-bearing Mergin provisioning manifest';
  END IF;
  PERFORM rockdev.validate_mergin_origin(target_mergin_origin);
  IF jsonb_array_length(target_manifest -> 'accounts') > 10000
     OR jsonb_array_length(target_manifest -> 'projects') > 1000
     OR (
       SELECT count(*) <> count(DISTINCT account ->> 'topomareUserId')
         OR count(*) <> count(DISTINCT account ->> 'credentialSecretRef')
       FROM jsonb_array_elements(target_manifest -> 'accounts') AS accounts(account)
     )
     OR (
       SELECT count(*) <> count(DISTINCT project ->> 'localProjectId')
         OR count(*) <> count(DISTINCT project ->> 'projectName')
       FROM jsonb_array_elements(target_manifest -> 'projects') AS projects(project)
     ) THEN
    RAISE EXCEPTION 'Mergin provisioning manifest declaration set is not bounded and unique';
  END IF;
  FOR account_entry IN
    SELECT value FROM jsonb_array_elements(target_manifest -> 'accounts') AS entries(value)
  LOOP
    IF NOT rockdev.mergin_jsonb_has_exact_keys(
         account_entry,
         ARRAY['credentialSecretRef', 'disableReason', 'state', 'topomareUserId']
       )
       OR jsonb_typeof(account_entry -> 'topomareUserId') IS DISTINCT FROM 'string'
       OR jsonb_typeof(account_entry -> 'credentialSecretRef') IS DISTINCT FROM 'string'
       OR jsonb_typeof(account_entry -> 'state') IS DISTINCT FROM 'string'
       OR account_entry ->> 'topomareUserId' !~
         '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       OR account_entry ->> 'credentialSecretRef' !~
         '^secret://[A-Za-z0-9][A-Za-z0-9._-]{0,62}(/[A-Za-z0-9][A-Za-z0-9._-]{0,127})+$'
       OR account_entry ->> 'state' NOT IN ('active', 'disabled')
       OR (
         account_entry ->> 'state' = 'active'
         AND jsonb_typeof(account_entry -> 'disableReason') <> 'null'
       )
       OR (
         account_entry ->> 'state' = 'disabled'
         AND (
           jsonb_typeof(account_entry -> 'disableReason') <> 'string'
           OR length(account_entry ->> 'disableReason') NOT BETWEEN 1 AND 1000
           OR account_entry ->> 'disableReason' IS DISTINCT FROM
             btrim(account_entry ->> 'disableReason')
         )
       ) THEN
      RAISE EXCEPTION 'Mergin provisioning manifest account declaration is invalid';
    END IF;
  END LOOP;
  FOR project_entry IN
    SELECT value FROM jsonb_array_elements(target_manifest -> 'projects') AS entries(value)
  LOOP
    IF NOT rockdev.mergin_jsonb_has_exact_keys(
         project_entry,
         ARRAY[
           'disableReason', 'fieldSchemaVersion', 'localProjectId', 'memberships',
           'projectName', 'state'
         ]
       )
       OR jsonb_typeof(project_entry -> 'localProjectId') IS DISTINCT FROM 'string'
       OR jsonb_typeof(project_entry -> 'projectName') IS DISTINCT FROM 'string'
       OR jsonb_typeof(project_entry -> 'fieldSchemaVersion') IS DISTINCT FROM 'string'
       OR jsonb_typeof(project_entry -> 'state') IS DISTINCT FROM 'string'
       OR length(project_entry ->> 'localProjectId') NOT BETWEEN 1 AND 255
       OR project_entry ->> 'localProjectId' !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$'
       OR project_entry ->> 'localProjectId' IS DISTINCT FROM
         btrim(project_entry ->> 'localProjectId')
       OR length(project_entry ->> 'projectName') NOT BETWEEN 1 AND 50
       OR project_entry ->> 'projectName' IS DISTINCT FROM
         btrim(project_entry ->> 'projectName')
       OR project_entry ->> 'projectName' IN ('.', '..')
       OR position('/' IN project_entry ->> 'projectName') > 0
       OR position(chr(92) IN project_entry ->> 'projectName') > 0
       OR project_entry ->> 'projectName' ~ '[[:cntrl:]]'
       OR length(project_entry ->> 'fieldSchemaVersion') NOT BETWEEN 1 AND 255
       OR project_entry ->> 'fieldSchemaVersion' !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$'
       OR project_entry ->> 'state' NOT IN ('active', 'disabled')
       OR jsonb_typeof(project_entry -> 'memberships') <> 'array'
       OR jsonb_array_length(project_entry -> 'memberships') > 10000
       OR (
         project_entry ->> 'state' = 'active'
         AND jsonb_typeof(project_entry -> 'disableReason') <> 'null'
       )
       OR (
         project_entry ->> 'state' = 'disabled'
         AND (
           jsonb_typeof(project_entry -> 'disableReason') <> 'string'
           OR length(project_entry ->> 'disableReason') NOT BETWEEN 1 AND 1000
           OR project_entry ->> 'disableReason' IS DISTINCT FROM
             btrim(project_entry ->> 'disableReason')
         )
       )
       OR (
         SELECT count(*) <> count(DISTINCT membership ->> 'topomareUserId')
         FROM jsonb_array_elements(project_entry -> 'memberships')
           AS memberships(membership)
       ) THEN
      RAISE EXCEPTION 'Mergin provisioning manifest project declaration is invalid';
    END IF;
    FOR membership_entry IN
      SELECT value FROM jsonb_array_elements(project_entry -> 'memberships') AS entries(value)
    LOOP
      IF NOT rockdev.mergin_jsonb_has_exact_keys(
           membership_entry,
           ARRAY['revokeReason', 'role', 'state', 'topomareUserId']
         )
         OR jsonb_typeof(membership_entry -> 'topomareUserId') IS DISTINCT FROM 'string'
         OR jsonb_typeof(membership_entry -> 'role') IS DISTINCT FROM 'string'
         OR jsonb_typeof(membership_entry -> 'state') IS DISTINCT FROM 'string'
         OR membership_entry ->> 'topomareUserId' !~
           '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         OR membership_entry ->> 'role' NOT IN ('writer', 'editor', 'reader')
         OR membership_entry ->> 'state' NOT IN ('active', 'revoked')
         OR NOT EXISTS (
           SELECT 1 FROM jsonb_array_elements(target_manifest -> 'accounts') AS accounts(account)
           WHERE account ->> 'topomareUserId' = membership_entry ->> 'topomareUserId'
         )
         OR EXISTS (
           SELECT 1 FROM jsonb_array_elements(target_manifest -> 'accounts') AS accounts(account)
           WHERE account ->> 'topomareUserId' = membership_entry ->> 'topomareUserId'
             AND account ->> 'state' = 'disabled'
             AND membership_entry ->> 'state' = 'active'
         )
         OR (
           membership_entry ->> 'state' = 'active'
           AND jsonb_typeof(membership_entry -> 'revokeReason') <> 'null'
         )
         OR (
           membership_entry ->> 'state' = 'revoked'
           AND (
             jsonb_typeof(membership_entry -> 'revokeReason') <> 'string'
             OR length(membership_entry ->> 'revokeReason') NOT BETWEEN 1 AND 1000
             OR membership_entry ->> 'revokeReason' IS DISTINCT FROM
               btrim(membership_entry ->> 'revokeReason')
           )
         ) THEN
        RAISE EXCEPTION 'Mergin provisioning manifest membership declaration is invalid';
      END IF;
    END LOOP;
  END LOOP;
END;
$$;

CREATE FUNCTION rockdev.validate_mergin_provisioning_operation_intent(
  target_operation_type text,
  target_intent jsonb,
  target_provider_namespace text
)
RETURNS void
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog
AS $$
DECLARE
  expected_keys text[];
BEGIN
  expected_keys := CASE target_operation_type
    WHEN 'ACCOUNT_CREATE' THEN ARRAY[
      'compensationReason', 'credentialSecretRef', 'desiredState', 'email',
      'merginUsername', 'providerNamespace', 'schemaVersion', 'topomareUserId'
    ]
    WHEN 'ACCOUNT_DISABLE' THEN ARRAY[
      'merginUsername', 'providerNamespace', 'reason', 'schemaVersion',
      'topomareUserId'
    ]
    WHEN 'PROJECT_CREATE' THEN ARRAY[
      'compensationReason', 'creatorUpstreamUserId', 'desiredState',
      'fieldSchemaVersion', 'localProjectId', 'projectPath',
      'providerNamespace', 'schemaVersion'
    ]
    WHEN 'MEMBERSHIP_GRANT' THEN ARRAY[
      'compensationReason', 'localProjectId', 'merginUsername',
      'providerNamespace', 'retireAccountOnCompensation', 'role',
      'schemaVersion', 'topomareUserId'
    ]
    WHEN 'MEMBERSHIP_REVOKE' THEN ARRAY[
      'localProjectId', 'merginUsername', 'providerNamespace', 'reason',
      'role', 'schemaVersion', 'topomareUserId'
    ]
    ELSE NULL
  END;
  IF expected_keys IS NULL
     OR target_intent IS NULL
     OR pg_column_size(target_intent) NOT BETWEEN 2 AND 16384
     OR NOT rockdev.mergin_jsonb_has_exact_keys(target_intent, expected_keys)
     OR jsonb_typeof(target_intent -> 'schemaVersion') IS DISTINCT FROM 'number'
     OR jsonb_typeof(target_intent -> 'providerNamespace') IS DISTINCT FROM 'string'
     OR target_intent ->> 'schemaVersion' IS DISTINCT FROM '1'
     OR target_intent ->> 'providerNamespace' IS DISTINCT FROM target_provider_namespace
     OR target_intent::text ~* '"(password|passphrase|secret|clientsecret|token|accesstoken|refreshtoken|authorization|cookie|set-cookie|credentialfile|databaseurl|operatorcredentialfile|connectionstring)"[[:space:]]*:' THEN
    RAISE EXCEPTION 'invalid or secret-bearing Mergin provisioning operation intent';
  END IF;
  IF target_operation_type IN ('ACCOUNT_CREATE', 'ACCOUNT_DISABLE', 'MEMBERSHIP_GRANT', 'MEMBERSHIP_REVOKE')
     AND (
       jsonb_typeof(target_intent -> 'topomareUserId') IS DISTINCT FROM 'string'
       OR jsonb_typeof(target_intent -> 'merginUsername') IS DISTINCT FROM 'string'
       OR
       target_intent ->> 'topomareUserId' !~
         '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       OR target_intent ->> 'merginUsername' IS DISTINCT FROM
         rockdev.mergin_username_for_user((target_intent ->> 'topomareUserId')::uuid)
     ) THEN
    RAISE EXCEPTION 'Mergin provisioning operation has an invalid account identity';
  END IF;
  IF target_operation_type IN ('PROJECT_CREATE', 'MEMBERSHIP_GRANT', 'MEMBERSHIP_REVOKE')
     AND (
       jsonb_typeof(target_intent -> 'localProjectId') IS DISTINCT FROM 'string'
       OR
       length(target_intent ->> 'localProjectId') NOT BETWEEN 1 AND 255
       OR target_intent ->> 'localProjectId' !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$'
       OR target_intent ->> 'localProjectId' IS DISTINCT FROM
         btrim(target_intent ->> 'localProjectId')
     ) THEN
    RAISE EXCEPTION 'Mergin provisioning operation has an invalid project identity';
  END IF;
  IF target_operation_type IN ('MEMBERSHIP_GRANT', 'MEMBERSHIP_REVOKE')
     AND (
       jsonb_typeof(target_intent -> 'role') IS DISTINCT FROM 'string'
       OR target_intent ->> 'role' NOT IN ('writer', 'editor', 'reader')
     ) THEN
    RAISE EXCEPTION 'Mergin provisioning operation has an invalid membership role';
  END IF;
  IF target_operation_type = 'MEMBERSHIP_GRANT'
     AND (
       jsonb_typeof(target_intent -> 'compensationReason') IS DISTINCT FROM 'string'
       OR jsonb_typeof(target_intent -> 'retireAccountOnCompensation')
         IS DISTINCT FROM 'boolean'
       OR target_intent ->> 'retireAccountOnCompensation' IS DISTINCT FROM 'true'
       OR length(target_intent ->> 'compensationReason') NOT BETWEEN 1 AND 1000
       OR target_intent ->> 'compensationReason' IS DISTINCT FROM
         btrim(target_intent ->> 'compensationReason')
     ) THEN
    RAISE EXCEPTION 'Mergin membership-grant intent is invalid';
  END IF;
  IF target_operation_type = 'ACCOUNT_CREATE'
     AND (
       jsonb_typeof(target_intent -> 'desiredState') IS DISTINCT FROM 'string'
       OR jsonb_typeof(target_intent -> 'email') IS DISTINCT FROM 'string'
       OR jsonb_typeof(target_intent -> 'credentialSecretRef') IS DISTINCT FROM 'string'
       OR jsonb_typeof(target_intent -> 'compensationReason') IS DISTINCT FROM 'string'
       OR
       target_intent ->> 'desiredState' IS DISTINCT FROM 'active'
       OR target_intent ->> 'email' IS DISTINCT FROM
         (target_intent ->> 'merginUsername') || '@example.com'
       OR target_intent ->> 'credentialSecretRef' !~
         '^secret://[A-Za-z0-9][A-Za-z0-9._-]{0,62}(/[A-Za-z0-9][A-Za-z0-9._-]{0,127})+$'
       OR length(target_intent ->> 'compensationReason') NOT BETWEEN 1 AND 1000
       OR target_intent ->> 'compensationReason' IS DISTINCT FROM
         btrim(target_intent ->> 'compensationReason')
     ) THEN
    RAISE EXCEPTION 'Mergin account-create intent is invalid';
  END IF;
  IF target_operation_type = 'PROJECT_CREATE'
     AND (
       jsonb_typeof(target_intent -> 'desiredState') IS DISTINCT FROM 'string'
       OR jsonb_typeof(target_intent -> 'projectPath') IS DISTINCT FROM 'string'
       OR jsonb_typeof(target_intent -> 'fieldSchemaVersion') IS DISTINCT FROM 'string'
       OR jsonb_typeof(target_intent -> 'creatorUpstreamUserId') IS DISTINCT FROM 'number'
       OR jsonb_typeof(target_intent -> 'compensationReason') IS DISTINCT FROM 'string'
       OR
       target_intent ->> 'desiredState' IS DISTINCT FROM 'active'
       OR target_intent ->> 'creatorUpstreamUserId' !~ '^[1-9][0-9]*$'
       OR length(target_intent ->> 'projectPath') NOT BETWEEN 3 AND 500
       OR length(target_intent ->> 'fieldSchemaVersion') NOT BETWEEN 1 AND 255
       OR target_intent ->> 'fieldSchemaVersion' !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$'
       OR length(target_intent ->> 'compensationReason') NOT BETWEEN 1 AND 1000
       OR target_intent ->> 'compensationReason' IS DISTINCT FROM
         btrim(target_intent ->> 'compensationReason')
     ) THEN
    RAISE EXCEPTION 'Mergin project-create intent is invalid';
  END IF;
  IF target_operation_type IN ('ACCOUNT_DISABLE', 'MEMBERSHIP_REVOKE')
     AND (
       jsonb_typeof(target_intent -> 'reason') IS DISTINCT FROM 'string'
       OR
       length(target_intent ->> 'reason') NOT BETWEEN 1 AND 1000
       OR target_intent ->> 'reason' IS DISTINCT FROM btrim(target_intent ->> 'reason')
     ) THEN
    RAISE EXCEPTION 'Mergin retirement intent requires an exact reason';
  END IF;
END;
$$;

CREATE FUNCTION rockdev.mergin_manifest_is_retirement_only(target_manifest jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
STRICT
SET search_path = pg_catalog
AS $$
  SELECT NOT EXISTS (
      SELECT 1
      FROM jsonb_array_elements(target_manifest -> 'accounts') AS accounts(account)
      WHERE account ->> 'state' <> 'disabled'
    )
    AND NOT EXISTS (
      SELECT 1
      FROM jsonb_array_elements(target_manifest -> 'projects') AS projects(project)
      WHERE project ->> 'state' <> 'disabled'
    )
    AND NOT EXISTS (
      SELECT 1
      FROM jsonb_array_elements(target_manifest -> 'projects') AS projects(project)
      CROSS JOIN LATERAL jsonb_array_elements(project -> 'memberships')
        AS memberships(membership)
      WHERE membership ->> 'state' <> 'revoked'
    )
$$;

CREATE FUNCTION rockdev.validate_mergin_provisioning_operation_manifest(
  target_operation_type text,
  target_intent jsonb,
  target_manifest jsonb,
  target_workspace_name text,
  target_retirement_only boolean
)
RETURNS void
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog
AS $$
DECLARE
  account_entry jsonb;
  project_entry jsonb;
  membership_entry jsonb;
BEGIN
  IF target_retirement_only IS DISTINCT FROM
       rockdev.mergin_manifest_is_retirement_only(target_manifest) THEN
    RAISE EXCEPTION 'Mergin provisioning run authority mode conflicts with its manifest';
  END IF;
  IF target_retirement_only
     AND target_operation_type NOT IN ('ACCOUNT_DISABLE', 'MEMBERSHIP_REVOKE') THEN
    RAISE EXCEPTION 'retirement-only Mergin runs cannot create or grant upstream access';
  END IF;

  IF target_operation_type IN (
    'ACCOUNT_CREATE', 'ACCOUNT_DISABLE', 'MEMBERSHIP_GRANT', 'MEMBERSHIP_REVOKE'
  ) THEN
    SELECT account INTO account_entry
    FROM jsonb_array_elements(target_manifest -> 'accounts') AS accounts(account)
    WHERE account ->> 'topomareUserId' = target_intent ->> 'topomareUserId';
    IF account_entry IS NULL THEN
      RAISE EXCEPTION 'Mergin operation account is absent from the complete manifest';
    END IF;
  END IF;

  IF target_operation_type IN ('PROJECT_CREATE', 'MEMBERSHIP_GRANT', 'MEMBERSHIP_REVOKE') THEN
    SELECT project INTO project_entry
    FROM jsonb_array_elements(target_manifest -> 'projects') AS projects(project)
    WHERE project ->> 'localProjectId' = target_intent ->> 'localProjectId';
    IF project_entry IS NULL THEN
      RAISE EXCEPTION 'Mergin operation project is absent from the complete manifest';
    END IF;
  END IF;

  IF target_operation_type IN ('MEMBERSHIP_GRANT', 'MEMBERSHIP_REVOKE') THEN
    SELECT membership INTO membership_entry
    FROM jsonb_array_elements(project_entry -> 'memberships') AS memberships(membership)
    WHERE membership ->> 'topomareUserId' = target_intent ->> 'topomareUserId';
    IF membership_entry IS NULL THEN
      RAISE EXCEPTION 'Mergin operation membership is absent from the complete manifest';
    END IF;
  END IF;

  IF (
    target_operation_type = 'ACCOUNT_CREATE'
    AND (
      account_entry ->> 'state' <> 'active'
      OR target_intent ->> 'credentialSecretRef' IS DISTINCT FROM
        account_entry ->> 'credentialSecretRef'
    )
  ) OR (
    target_operation_type = 'ACCOUNT_DISABLE'
    AND (
      account_entry ->> 'state' <> 'disabled'
      OR target_intent ->> 'reason' IS DISTINCT FROM account_entry ->> 'disableReason'
    )
  ) OR (
    target_operation_type = 'PROJECT_CREATE'
    AND (
      project_entry ->> 'state' <> 'active'
      OR target_intent ->> 'projectPath' IS DISTINCT FROM
        target_workspace_name || '/' || (project_entry ->> 'projectName')
      OR target_intent ->> 'fieldSchemaVersion' IS DISTINCT FROM
        project_entry ->> 'fieldSchemaVersion'
    )
  ) OR (
    target_operation_type = 'MEMBERSHIP_GRANT'
    AND (
      account_entry ->> 'state' <> 'active'
      OR project_entry ->> 'state' <> 'active'
      OR membership_entry ->> 'state' <> 'active'
      OR target_intent ->> 'role' IS DISTINCT FROM membership_entry ->> 'role'
    )
  ) OR (
    target_operation_type = 'MEMBERSHIP_REVOKE'
    AND (
      membership_entry ->> 'state' <> 'revoked'
      OR target_intent ->> 'role' IS DISTINCT FROM membership_entry ->> 'role'
      OR target_intent ->> 'reason' IS DISTINCT FROM membership_entry ->> 'revokeReason'
    )
  ) THEN
    RAISE EXCEPTION 'Mergin operation intent conflicts with the complete manifest';
  END IF;
END;
$$;

CREATE FUNCTION rockdev.validate_mergin_provisioning_operation_evidence(
  target_operation_type text,
  target_outcome text,
  target_evidence jsonb
)
RETURNS void
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog
AS $$
DECLARE
  expected_keys text[];
  absent_evidence boolean := target_evidence = '{"present": false}'::jsonb;
BEGIN
  IF target_outcome NOT IN ('APPLIED', 'COMPENSATED')
     OR target_evidence IS NULL
     OR pg_column_size(target_evidence) NOT BETWEEN 2 AND 16384
     OR target_evidence::text ~* '"(password|token|secret|authorization|cookie|credentialfile|databaseurl|operatorcredentialfile|accesstoken)"[[:space:]]*:' THEN
    RAISE EXCEPTION 'invalid or secret-bearing Mergin CE verification evidence';
  END IF;
  IF target_outcome = 'COMPENSATED'
     AND target_operation_type NOT IN (
       'ACCOUNT_CREATE', 'PROJECT_CREATE', 'MEMBERSHIP_GRANT'
     ) THEN
    RAISE EXCEPTION 'Mergin retirement operations cannot use compensation outcomes';
  END IF;
  IF absent_evidence THEN
    IF target_outcome <> 'COMPENSATED'
       OR target_operation_type NOT IN ('ACCOUNT_CREATE', 'PROJECT_CREATE', 'MEMBERSHIP_GRANT') THEN
      RAISE EXCEPTION 'absent Mergin CE evidence is not valid for this operation';
    END IF;
    RETURN;
  END IF;
  expected_keys := CASE target_operation_type
    WHEN 'ACCOUNT_CREATE' THEN ARRAY[
      'active', 'email', 'isAdmin', 'merginUsername', 'upstreamUserId'
    ]
    WHEN 'ACCOUNT_DISABLE' THEN ARRAY[
      'active', 'email', 'isAdmin', 'merginUsername', 'upstreamUserId'
    ]
    WHEN 'PROJECT_CREATE' THEN CASE WHEN target_outcome = 'COMPENSATED' THEN ARRAY[
      'creatorUpstreamUserId', 'fileCount', 'filesSha256', 'ownerOnly',
      'projectPath', 'public', 'upstreamProjectId', 'version'
    ] ELSE ARRAY[
      'creatorUpstreamUserId', 'fileCount', 'filesSha256', 'projectPath',
      'public', 'upstreamProjectId', 'version'
    ] END
    WHEN 'MEMBERSHIP_GRANT' THEN CASE WHEN target_outcome = 'COMPENSATED' THEN ARRAY[
      'accountActive', 'allWorkspaceProjectAccessAbsent', 'merginUsername',
      'present', 'role', 'upstreamProjectId', 'upstreamUserId'
    ] ELSE ARRAY[
      'merginUsername', 'present', 'role', 'upstreamProjectId', 'upstreamUserId'
    ] END
    WHEN 'MEMBERSHIP_REVOKE' THEN ARRAY[
      'merginUsername', 'present', 'role', 'upstreamProjectId', 'upstreamUserId'
    ]
    ELSE NULL
  END;
  IF expected_keys IS NULL
     OR NOT rockdev.mergin_jsonb_has_exact_keys(target_evidence, expected_keys) THEN
    RAISE EXCEPTION 'Mergin CE verification evidence has an invalid shape';
  END IF;
  IF target_operation_type IN ('ACCOUNT_CREATE', 'ACCOUNT_DISABLE')
     AND (
       jsonb_typeof(target_evidence -> 'upstreamUserId') IS DISTINCT FROM 'number'
       OR jsonb_typeof(target_evidence -> 'merginUsername') IS DISTINCT FROM 'string'
       OR jsonb_typeof(target_evidence -> 'email') IS DISTINCT FROM 'string'
       OR jsonb_typeof(target_evidence -> 'active') IS DISTINCT FROM 'boolean'
       OR jsonb_typeof(target_evidence -> 'isAdmin') IS DISTINCT FROM 'boolean'
       OR target_evidence ->> 'upstreamUserId' !~ '^[1-9][0-9]*$'
       OR target_evidence ->> 'isAdmin' IS DISTINCT FROM 'false'
       OR (target_operation_type = 'ACCOUNT_CREATE' AND target_outcome = 'APPLIED'
         AND target_evidence ->> 'active' IS DISTINCT FROM 'true')
       OR ((target_operation_type = 'ACCOUNT_DISABLE' OR target_outcome = 'COMPENSATED')
         AND target_evidence ->> 'active' IS DISTINCT FROM 'false')
     ) THEN
    RAISE EXCEPTION 'Mergin CE account verification evidence is invalid';
  END IF;
  IF target_operation_type = 'PROJECT_CREATE'
     AND (
       jsonb_typeof(target_evidence -> 'upstreamProjectId') IS DISTINCT FROM 'string'
       OR jsonb_typeof(target_evidence -> 'projectPath') IS DISTINCT FROM 'string'
       OR jsonb_typeof(target_evidence -> 'creatorUpstreamUserId') IS DISTINCT FROM 'number'
       OR jsonb_typeof(target_evidence -> 'public') IS DISTINCT FROM 'boolean'
       OR jsonb_typeof(target_evidence -> 'version') IS DISTINCT FROM 'string'
       OR jsonb_typeof(target_evidence -> 'fileCount') IS DISTINCT FROM 'number'
       OR jsonb_typeof(target_evidence -> 'filesSha256') IS DISTINCT FROM 'string'
       OR (target_outcome = 'COMPENSATED'
         AND jsonb_typeof(target_evidence -> 'ownerOnly') IS DISTINCT FROM 'boolean')
       OR target_evidence ->> 'upstreamProjectId' !~
         '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       OR target_evidence ->> 'creatorUpstreamUserId' !~ '^[1-9][0-9]*$'
       OR target_evidence ->> 'public' IS DISTINCT FROM 'false'
       OR target_evidence ->> 'version' !~ '^v(0|[1-9][0-9]*)$'
       OR target_evidence ->> 'fileCount' !~ '^(0|[1-9][0-9]*)$'
       OR target_evidence ->> 'filesSha256' !~ '^[0-9a-f]{64}$'
       OR (target_outcome = 'COMPENSATED'
         AND target_evidence ->> 'ownerOnly' IS DISTINCT FROM 'true')
     ) THEN
    RAISE EXCEPTION 'Mergin CE project verification evidence is invalid';
  END IF;
  IF target_operation_type IN ('MEMBERSHIP_GRANT', 'MEMBERSHIP_REVOKE')
     AND (
       jsonb_typeof(target_evidence -> 'upstreamProjectId') IS DISTINCT FROM 'string'
       OR jsonb_typeof(target_evidence -> 'upstreamUserId') IS DISTINCT FROM 'number'
       OR jsonb_typeof(target_evidence -> 'merginUsername') IS DISTINCT FROM 'string'
       OR jsonb_typeof(target_evidence -> 'role') IS DISTINCT FROM 'string'
       OR jsonb_typeof(target_evidence -> 'present') IS DISTINCT FROM 'boolean'
       OR (target_operation_type = 'MEMBERSHIP_GRANT'
         AND target_outcome = 'COMPENSATED'
         AND (
           jsonb_typeof(target_evidence -> 'accountActive') IS DISTINCT FROM 'boolean'
           OR jsonb_typeof(target_evidence -> 'allWorkspaceProjectAccessAbsent')
             IS DISTINCT FROM 'boolean'
           OR target_evidence ->> 'accountActive' IS DISTINCT FROM 'false'
           OR target_evidence ->> 'allWorkspaceProjectAccessAbsent' IS DISTINCT FROM 'true'
         ))
       OR target_evidence ->> 'upstreamProjectId' !~
         '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       OR target_evidence ->> 'upstreamUserId' !~ '^[1-9][0-9]*$'
       OR target_evidence ->> 'role' NOT IN ('writer', 'editor', 'reader')
       OR target_evidence ->> 'present' IS DISTINCT FROM (CASE
         WHEN target_operation_type = 'MEMBERSHIP_GRANT' AND target_outcome = 'APPLIED'
           THEN 'true'
         ELSE 'false'
       END)
     ) THEN
    RAISE EXCEPTION 'Mergin CE membership verification evidence is invalid';
  END IF;
END;
$$;

CREATE FUNCTION rockdev.validate_mergin_provisioning_evidence_binding(
  target_operation_type text,
  target_intent jsonb,
  target_evidence jsonb
)
RETURNS void
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog
AS $$
BEGIN
  IF (
    target_operation_type IN ('ACCOUNT_CREATE', 'ACCOUNT_DISABLE')
    AND target_evidence <> '{"present": false}'::jsonb
    AND (
      target_evidence ->> 'merginUsername' IS DISTINCT FROM
        target_intent ->> 'merginUsername'
      OR (
        target_operation_type = 'ACCOUNT_CREATE'
        AND target_evidence ->> 'email' IS DISTINCT FROM target_intent ->> 'email'
      )
    )
  ) OR (
    target_operation_type = 'PROJECT_CREATE'
    AND target_evidence <> '{"present": false}'::jsonb
    AND (
      target_evidence ->> 'projectPath' IS DISTINCT FROM target_intent ->> 'projectPath'
      OR target_evidence ->> 'creatorUpstreamUserId' IS DISTINCT FROM
        target_intent ->> 'creatorUpstreamUserId'
    )
  ) OR (
    target_operation_type IN ('MEMBERSHIP_GRANT', 'MEMBERSHIP_REVOKE')
    AND target_evidence <> '{"present": false}'::jsonb
    AND (
      target_evidence ->> 'merginUsername' IS DISTINCT FROM
        target_intent ->> 'merginUsername'
      OR target_evidence ->> 'role' IS DISTINCT FROM target_intent ->> 'role'
    )
  ) THEN
    RAISE EXCEPTION 'Mergin CE evidence conflicts with immutable operation intent';
  END IF;
END;
$$;

CREATE FUNCTION rockdev.require_mergin_provisioning_run_operation_count(
  target_run_id bigint,
  target_operation_count integer
)
RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF (
       SELECT count(*) FROM rockdev.mergin_provisioning_operations
       WHERE run_id = target_run_id
     ) IS DISTINCT FROM target_operation_count::bigint
  THEN
    RAISE EXCEPTION 'Mergin provisioning run lacks its complete operation count';
  END IF;
END;
$$;

CREATE FUNCTION rockdev.require_mergin_provisioning_run_operation_set(
  target_run_id bigint,
  target_operation_count integer,
  target_operation_status text
)
RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF target_operation_status NOT IN ('PLANNED', 'CE_VERIFIED', 'DB_FINALIZED') THEN
    RAISE EXCEPTION 'invalid Mergin provisioning operation-set status';
  END IF;
  PERFORM rockdev.require_mergin_provisioning_run_operation_count(
    target_run_id, target_operation_count
  );
  IF EXISTS (
       SELECT 1 FROM rockdev.mergin_provisioning_operations
       WHERE run_id = target_run_id AND status <> target_operation_status
     ) THEN
    RAISE EXCEPTION
      'Mergin provisioning run lacks its complete % operation set',
      target_operation_status;
  END IF;
END;
$$;

CREATE FUNCTION rockdev.require_mergin_operation_transition_authority(
  target_operation_type text,
  target_outcome text,
  target_actor_user_id uuid
)
RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF target_outcome = 'APPLIED'
     AND target_operation_type IN (
       'ACCOUNT_CREATE', 'PROJECT_CREATE', 'MEMBERSHIP_GRANT'
     ) THEN
    PERFORM rockdev.require_mergin_provisioning_admin(target_actor_user_id);
  ELSE
    PERFORM rockdev.require_mergin_retirement_admin(target_actor_user_id);
  END IF;
END;
$$;

CREATE FUNCTION rockdev.begin_mergin_provisioning_run(
  target_provider_namespace text,
  target_manifest jsonb,
  target_workspace_name text,
  target_mergin_origin text,
  target_operation_count integer,
  target_retirement_only boolean,
  target_actor_user_id uuid
)
RETURNS bigint
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  target_manifest_sha256 text := catalog.canonical_json_sha256(target_manifest);
  active_run rockdev.mergin_provisioning_runs%ROWTYPE;
  planned_event_id bigint;
  created_run_id bigint;
BEGIN
  IF target_provider_namespace IS NULL
     OR length(target_provider_namespace) NOT BETWEEN 1 AND 255
     OR target_provider_namespace IS DISTINCT FROM btrim(target_provider_namespace)
     OR target_workspace_name IS NULL
     OR length(target_workspace_name) NOT BETWEEN 1 AND 50
     OR target_workspace_name IS DISTINCT FROM btrim(target_workspace_name)
     OR target_mergin_origin IS NULL
     OR length(target_mergin_origin) NOT BETWEEN 1 AND 2048
     OR target_mergin_origin IS DISTINCT FROM btrim(target_mergin_origin)
     OR target_operation_count IS NULL OR target_operation_count NOT BETWEEN 0 AND 50000
     OR target_retirement_only IS NULL THEN
    RAISE EXCEPTION 'invalid Mergin provisioning run identity';
  END IF;
  PERFORM rockdev.validate_mergin_provisioning_manifest(
    target_manifest,
    target_provider_namespace,
    target_workspace_name,
    target_mergin_origin
  );
  IF target_retirement_only IS DISTINCT FROM
       rockdev.mergin_manifest_is_retirement_only(target_manifest) THEN
    RAISE EXCEPTION 'Mergin provisioning run authority mode conflicts with its manifest';
  END IF;
  IF target_retirement_only THEN
    PERFORM rockdev.require_mergin_retirement_admin(target_actor_user_id);
  ELSE
    PERFORM rockdev.require_mergin_provisioning_admin(target_actor_user_id);
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'rockdev.mergin-provisioning-run:' || target_provider_namespace,
      0
    )
  );

  SELECT * INTO active_run
  FROM rockdev.mergin_provisioning_runs AS run
  WHERE run.provider_namespace = target_provider_namespace
    AND run.status <> 'DB_FINALIZED'
  FOR UPDATE;
  IF FOUND THEN
    IF active_run.manifest_sha256 = target_manifest_sha256
       AND active_run.manifest = target_manifest
       AND active_run.workspace_name = target_workspace_name
       AND active_run.mergin_origin = target_mergin_origin
       AND active_run.operation_count = target_operation_count
       AND active_run.retirement_only = target_retirement_only THEN
      RETURN active_run.id;
    END IF;
    RAISE EXCEPTION
      'a different Mergin provisioning manifest is unresolved for this provider namespace';
  END IF;

  INSERT INTO audit.events (
    actor_user_id, action, target_type, target_id, detail
  ) VALUES (
    target_actor_user_id,
    'rockdev.mergin.provisioning_run.planned',
    'rockdev.mergin_provisioning_run',
    target_provider_namespace || ':' || target_manifest_sha256,
    jsonb_build_object(
      'providerNamespace', target_provider_namespace,
      'manifestSha256', target_manifest_sha256,
      'manifest', target_manifest,
      'workspaceName', target_workspace_name,
      'merginOrigin', target_mergin_origin,
      'operationCount', target_operation_count,
      'retirementOnly', target_retirement_only
    )
  ) RETURNING id INTO planned_event_id;

  INSERT INTO rockdev.mergin_provisioning_runs (
    provider_namespace, manifest_sha256, manifest, workspace_name, mergin_origin,
    operation_count, retirement_only, planned_by_user_id,
    planned_audit_event_id
  ) VALUES (
    target_provider_namespace, target_manifest_sha256, target_manifest, target_workspace_name,
    target_mergin_origin, target_operation_count, target_retirement_only,
    target_actor_user_id, planned_event_id
  ) RETURNING id INTO created_run_id;
  RETURN created_run_id;
END;
$$;

CREATE FUNCTION rockdev.plan_mergin_provisioning_operation(
  target_run_id bigint,
  target_operation_key text,
  target_operation_type text,
  target_intent jsonb,
  target_actor_user_id uuid
)
RETURNS bigint
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  target_run rockdev.mergin_provisioning_runs%ROWTYPE;
  existing_operation rockdev.mergin_provisioning_operations%ROWTYPE;
  planned_event_id bigint;
  created_operation_id bigint;
  target_intent_sha256 text := catalog.canonical_json_sha256(target_intent);
  target_user_id uuid;
  target_project_id text;
  operation_target_id text;
BEGIN
  IF target_operation_key IS NULL
     OR length(target_operation_key) NOT BETWEEN 1 AND 500
     OR target_operation_key IS DISTINCT FROM btrim(target_operation_key)
     OR target_operation_type IS NULL
     OR target_operation_type NOT IN (
       'ACCOUNT_CREATE', 'ACCOUNT_DISABLE', 'PROJECT_CREATE',
       'MEMBERSHIP_GRANT', 'MEMBERSHIP_REVOKE'
     )
     OR target_intent IS NULL OR jsonb_typeof(target_intent) <> 'object' THEN
    RAISE EXCEPTION 'invalid Mergin provisioning operation identity';
  END IF;
  SELECT * INTO target_run
  FROM rockdev.mergin_provisioning_runs AS run
  WHERE run.id = target_run_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Mergin provisioning run was not found';
  END IF;
  PERFORM rockdev.require_mergin_current_admin(target_actor_user_id);
  PERFORM rockdev.validate_mergin_provisioning_operation_intent(
    target_operation_type,
    target_intent,
    target_run.provider_namespace
  );
  PERFORM rockdev.validate_mergin_provisioning_operation_manifest(
    target_operation_type,
    target_intent,
    target_run.manifest,
    target_run.workspace_name,
    target_run.retirement_only
  );
  IF target_operation_type = 'PROJECT_CREATE'
     AND split_part(target_intent ->> 'projectPath', '/', 1) IS DISTINCT FROM
       target_run.workspace_name THEN
    RAISE EXCEPTION 'Mergin project intent is outside its immutable workspace';
  END IF;
  IF target_operation_type IN (
    'ACCOUNT_CREATE', 'ACCOUNT_DISABLE', 'MEMBERSHIP_GRANT', 'MEMBERSHIP_REVOKE'
  ) THEN
    target_user_id := (target_intent ->> 'topomareUserId')::uuid;
  END IF;
  IF target_operation_type IN (
    'PROJECT_CREATE', 'MEMBERSHIP_GRANT', 'MEMBERSHIP_REVOKE'
  ) THEN
    target_project_id := target_intent ->> 'localProjectId';
  END IF;
  IF target_operation_key IS DISTINCT FROM (CASE target_operation_type
    WHEN 'ACCOUNT_CREATE' THEN 'account:create:' || target_user_id::text
    WHEN 'ACCOUNT_DISABLE' THEN 'account:disable:' || target_user_id::text
    WHEN 'PROJECT_CREATE' THEN 'project:create:' || target_project_id
    WHEN 'MEMBERSHIP_GRANT' THEN
      'membership:grant:' || target_project_id || ':' || target_user_id::text
    WHEN 'MEMBERSHIP_REVOKE' THEN
      'membership:revoke:' || target_project_id || ':' || target_user_id::text
  END) THEN
    RAISE EXCEPTION 'Mergin provisioning operation key conflicts with exact intent identity';
  END IF;
  operation_target_id := target_run.id::text || ':' || encode(
    public.digest(convert_to(target_operation_key, 'UTF8'), 'sha256'),
    'hex'
  );

  SELECT * INTO existing_operation
  FROM rockdev.mergin_provisioning_operations AS operation
  WHERE operation.run_id = target_run_id
    AND operation.operation_key = target_operation_key
  FOR UPDATE;
  IF FOUND THEN
    IF existing_operation.operation_type = target_operation_type
       AND existing_operation.intent_sha256 = target_intent_sha256
       AND existing_operation.intent = target_intent THEN
      RETURN existing_operation.id;
    END IF;
    RAISE EXCEPTION 'Mergin provisioning operation conflicts with immutable intent';
  END IF;
  IF target_run.status <> 'PLANNED' THEN
    RAISE EXCEPTION 'sealed Mergin provisioning runs cannot add operations';
  END IF;
  IF target_run.retirement_only THEN
    PERFORM rockdev.require_mergin_retirement_admin(target_actor_user_id);
  ELSE
    PERFORM rockdev.require_mergin_provisioning_admin(target_actor_user_id);
  END IF;
  IF (
    SELECT count(*) FROM rockdev.mergin_provisioning_operations
    WHERE run_id = target_run_id
  ) >= target_run.operation_count THEN
    RAISE EXCEPTION 'Mergin provisioning run operation set is already complete';
  END IF;

  INSERT INTO audit.events (
    actor_user_id, action, target_type, target_id, detail
  ) VALUES (
    target_actor_user_id,
    'rockdev.mergin.provisioning_operation.planned',
    'rockdev.mergin_provisioning_operation',
    operation_target_id,
    jsonb_build_object(
      'runId', target_run_id,
      'operationKey', target_operation_key,
      'operationType', target_operation_type,
      'intentSha256', target_intent_sha256,
      'intent', target_intent
    )
  ) RETURNING id INTO planned_event_id;
  INSERT INTO rockdev.mergin_provisioning_operations (
    run_id, operation_key, operation_type, target_user_id, target_project_id,
    intent_sha256, intent,
    planned_by_user_id, planned_audit_event_id
  ) VALUES (
    target_run_id, target_operation_key, target_operation_type,
    target_user_id, target_project_id,
    target_intent_sha256, target_intent, target_actor_user_id,
    planned_event_id
  ) RETURNING id INTO created_operation_id;
  RETURN created_operation_id;
END;
$$;

CREATE FUNCTION rockdev.seal_mergin_provisioning_run(
  target_run_id bigint,
  target_actor_user_id uuid
)
RETURNS bigint
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  target_run rockdev.mergin_provisioning_runs%ROWTYPE;
  sealed_event_id bigint;
BEGIN
  SELECT * INTO target_run
  FROM rockdev.mergin_provisioning_runs AS run
  WHERE run.id = target_run_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Mergin provisioning run was not found';
  END IF;
  PERFORM rockdev.require_mergin_current_admin(target_actor_user_id);
  IF target_run.status IN ('SEALED', 'CE_VERIFIED', 'DB_FINALIZED') THEN
    RETURN target_run.id;
  END IF;
  IF target_run.retirement_only THEN
    PERFORM rockdev.require_mergin_retirement_admin(target_actor_user_id);
  ELSE
    PERFORM rockdev.require_mergin_provisioning_admin(target_actor_user_id);
  END IF;
  PERFORM rockdev.require_mergin_provisioning_run_operation_set(
    target_run.id, target_run.operation_count, 'PLANNED'
  );
  INSERT INTO audit.events (
    actor_user_id, action, target_type, target_id, detail
  ) VALUES (
    target_actor_user_id,
    'rockdev.mergin.provisioning_run.sealed',
    'rockdev.mergin_provisioning_run',
    target_run.id::text,
    jsonb_build_object(
      'providerNamespace', target_run.provider_namespace,
      'manifestSha256', target_run.manifest_sha256,
      'operationCount', target_run.operation_count
    )
  ) RETURNING id INTO sealed_event_id;
  UPDATE rockdev.mergin_provisioning_runs
  SET status = 'SEALED',
      sealed_at = clock_timestamp(),
      sealed_by_user_id = target_actor_user_id,
      sealed_audit_event_id = sealed_event_id
  WHERE id = target_run.id;
  RETURN target_run.id;
END;
$$;

CREATE FUNCTION rockdev.verify_mergin_provisioning_run(
  target_run_id bigint,
  target_actor_user_id uuid
)
RETURNS bigint
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  target_run rockdev.mergin_provisioning_runs%ROWTYPE;
  verified_event_id bigint;
BEGIN
  SELECT * INTO target_run
  FROM rockdev.mergin_provisioning_runs AS run
  WHERE run.id = target_run_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Mergin provisioning run was not found';
  END IF;
  PERFORM rockdev.require_mergin_current_admin(target_actor_user_id);
  IF target_run.status IN ('CE_VERIFIED', 'DB_FINALIZED') THEN
    RETURN target_run.id;
  END IF;
  IF target_run.status <> 'SEALED' THEN
    RAISE EXCEPTION 'Mergin provisioning run does not have a complete CE-verified operation set';
  END IF;
  PERFORM rockdev.require_mergin_provisioning_run_operation_set(
    target_run.id, target_run.operation_count, 'CE_VERIFIED'
  );
  INSERT INTO audit.events (
    actor_user_id, action, target_type, target_id, detail
  ) VALUES (
    target_actor_user_id,
    'rockdev.mergin.provisioning_run.ce_verified',
    'rockdev.mergin_provisioning_run',
    target_run.id::text,
    jsonb_build_object(
      'providerNamespace', target_run.provider_namespace,
      'manifestSha256', target_run.manifest_sha256,
      'operationCount', target_run.operation_count
    )
  ) RETURNING id INTO verified_event_id;
  UPDATE rockdev.mergin_provisioning_runs
  SET status = 'CE_VERIFIED',
      ce_verified_at = clock_timestamp(),
      ce_verified_by_user_id = target_actor_user_id,
      ce_verified_audit_event_id = verified_event_id
  WHERE id = target_run.id;
  RETURN target_run.id;
END;
$$;

CREATE FUNCTION rockdev.verify_mergin_provisioning_operation(
  target_operation_id bigint,
  target_outcome text,
  target_ce_evidence jsonb,
  target_actor_user_id uuid
)
RETURNS bigint
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  target_operation rockdev.mergin_provisioning_operations%ROWTYPE;
  target_run rockdev.mergin_provisioning_runs%ROWTYPE;
  verified_event_id bigint;
  compensated_event_id bigint;
BEGIN
  SELECT * INTO target_operation
  FROM rockdev.mergin_provisioning_operations AS operation
  WHERE operation.id = target_operation_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Mergin provisioning operation was not found';
  END IF;
  SELECT * INTO target_run
  FROM rockdev.mergin_provisioning_runs AS run
  WHERE run.id = target_operation.run_id
  FOR UPDATE;
  IF NOT FOUND
     OR target_run.status NOT IN ('SEALED', 'CE_VERIFIED') THEN
    RAISE EXCEPTION 'Mergin provisioning operation requires a complete sealed run';
  END IF;
  PERFORM rockdev.require_mergin_provisioning_run_operation_count(
    target_run.id, target_run.operation_count
  );
  PERFORM rockdev.require_mergin_operation_transition_authority(
    target_operation.operation_type,
    target_outcome,
    target_actor_user_id
  );
  PERFORM rockdev.validate_mergin_provisioning_operation_evidence(
    target_operation.operation_type,
    target_outcome,
    target_ce_evidence
  );
  PERFORM rockdev.validate_mergin_provisioning_evidence_binding(
    target_operation.operation_type,
    target_operation.intent,
    target_ce_evidence
  );
  IF (
    target_operation.operation_type IN ('ACCOUNT_CREATE', 'ACCOUNT_DISABLE')
    AND target_ce_evidence <> '{"present": false}'::jsonb
    AND (
      target_ce_evidence ->> 'merginUsername' IS DISTINCT FROM
        target_operation.intent ->> 'merginUsername'
      OR (
        target_operation.operation_type = 'ACCOUNT_CREATE'
        AND target_ce_evidence ->> 'email' IS DISTINCT FROM target_operation.intent ->> 'email'
      )
    )
  ) OR (
    target_operation.operation_type = 'PROJECT_CREATE'
    AND target_ce_evidence <> '{"present": false}'::jsonb
    AND (
      target_ce_evidence ->> 'projectPath' IS DISTINCT FROM
        target_operation.intent ->> 'projectPath'
      OR target_ce_evidence ->> 'creatorUpstreamUserId' IS DISTINCT FROM
        target_operation.intent ->> 'creatorUpstreamUserId'
    )
  ) OR (
    target_operation.operation_type IN ('MEMBERSHIP_GRANT', 'MEMBERSHIP_REVOKE')
    AND target_ce_evidence <> '{"present": false}'::jsonb
    AND (
      target_ce_evidence ->> 'merginUsername' IS DISTINCT FROM
        target_operation.intent ->> 'merginUsername'
      OR target_ce_evidence ->> 'role' IS DISTINCT FROM target_operation.intent ->> 'role'
    )
  ) THEN
    RAISE EXCEPTION 'Mergin CE evidence conflicts with immutable operation intent';
  END IF;
  IF target_operation.status IN ('CE_VERIFIED', 'DB_FINALIZED') THEN
    IF target_operation.outcome = target_outcome
       AND (
         (target_operation.compensated_ce_evidence IS NULL
           AND target_operation.ce_evidence = target_ce_evidence)
         OR target_operation.compensated_ce_evidence = target_ce_evidence
       ) THEN
      RETURN target_operation.id;
    END IF;
    IF target_operation.status = 'CE_VERIFIED'
       AND target_operation.outcome = 'APPLIED'
       AND target_outcome = 'COMPENSATED' THEN
      INSERT INTO audit.events (
        actor_user_id, action, target_type, target_id, detail
      ) VALUES (
        target_actor_user_id,
        'rockdev.mergin.provisioning_operation.compensated_ce_verified',
        'rockdev.mergin_provisioning_operation',
        target_operation.id::text,
        jsonb_build_object(
          'runId', target_operation.run_id,
          'operationKey', target_operation.operation_key,
          'operationType', target_operation.operation_type,
          'priorOutcome', 'APPLIED',
          'priorCeEvidence', target_operation.ce_evidence,
          'outcome', target_outcome,
          'ceEvidence', target_ce_evidence
        )
      ) RETURNING id INTO compensated_event_id;
      UPDATE rockdev.mergin_provisioning_operations
      SET outcome = 'COMPENSATED',
          compensated_ce_evidence = target_ce_evidence,
          compensated_at = clock_timestamp(),
          compensated_by_user_id = target_actor_user_id,
          compensated_audit_event_id = compensated_event_id
      WHERE id = target_operation.id;
      RETURN target_operation.id;
    END IF;
    RAISE EXCEPTION 'Mergin CE evidence conflicts with immutable verification';
  END IF;
  INSERT INTO audit.events (
    actor_user_id, action, target_type, target_id, detail
  ) VALUES (
    target_actor_user_id,
    'rockdev.mergin.provisioning_operation.ce_verified',
    'rockdev.mergin_provisioning_operation',
    target_operation.id::text,
    jsonb_build_object(
      'runId', target_operation.run_id,
      'operationKey', target_operation.operation_key,
      'operationType', target_operation.operation_type,
      'outcome', target_outcome,
      'ceEvidence', target_ce_evidence
    )
  ) RETURNING id INTO verified_event_id;
  UPDATE rockdev.mergin_provisioning_operations
  SET status = 'CE_VERIFIED',
      outcome = target_outcome,
      ce_evidence = target_ce_evidence,
      ce_verified_at = clock_timestamp(),
      ce_verified_by_user_id = target_actor_user_id,
      ce_verified_audit_event_id = verified_event_id
  WHERE id = target_operation.id;
  RETURN target_operation.id;
END;
$$;

CREATE FUNCTION rockdev.require_mergin_operation_resource_finalization(
  target_operation_id bigint,
  target_resource_audit_event_id bigint,
  target_actor_user_id uuid
)
RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  target_operation rockdev.mergin_provisioning_operations%ROWTYPE;
  selected_operation record;
  target_provider_namespace text;
  target_resource_action text;
  target_resource_event audit.events%ROWTYPE;
BEGIN
  SELECT
    operation AS operation_row,
    run.provider_namespace AS provider_namespace
  INTO selected_operation
  FROM rockdev.mergin_provisioning_operations AS operation
  JOIN rockdev.mergin_provisioning_runs AS run ON run.id = operation.run_id
  WHERE operation.id = target_operation_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Mergin provisioning operation was not found';
  END IF;
  target_operation := selected_operation.operation_row;
  target_provider_namespace := selected_operation.provider_namespace;
  SELECT * INTO target_resource_event
  FROM audit.events
  WHERE id = target_resource_audit_event_id
    AND actor_user_id = target_actor_user_id
    AND detail ->> 'provisioningOperationId' = target_operation_id::text
    AND detail ->> 'providerNamespace' = target_provider_namespace;
  target_resource_action := target_resource_event.action;
  IF NOT FOUND
     OR NOT (
       (
         target_operation.outcome = 'APPLIED'
         AND target_resource_action = (CASE target_operation.operation_type
           WHEN 'ACCOUNT_CREATE' THEN 'rockdev.mergin.account.provisioned'
           WHEN 'ACCOUNT_DISABLE' THEN 'rockdev.mergin.account.disabled'
           WHEN 'PROJECT_CREATE' THEN 'rockdev.mergin.project.registered'
           WHEN 'MEMBERSHIP_GRANT' THEN 'rockdev.mergin.membership.granted'
           WHEN 'MEMBERSHIP_REVOKE' THEN 'rockdev.mergin.membership.revoked'
         END)
       )
       OR
       (
         target_operation.outcome = 'COMPENSATED'
         AND target_operation.operation_type IN (
           'ACCOUNT_CREATE', 'PROJECT_CREATE', 'MEMBERSHIP_GRANT'
         )
         AND target_resource_action = (CASE target_operation.operation_type
           WHEN 'ACCOUNT_CREATE' THEN CASE
             WHEN coalesce(
               target_operation.compensated_ce_evidence,
               target_operation.ce_evidence
             ) = '{"present": false}'::jsonb
               THEN 'rockdev.mergin.provisioning_operation.compensated'
             ELSE 'rockdev.mergin.account.disabled'
           END
           WHEN 'PROJECT_CREATE' THEN CASE
             WHEN coalesce(
               target_operation.compensated_ce_evidence,
               target_operation.ce_evidence
             ) = '{"present": false}'::jsonb
               THEN 'rockdev.mergin.provisioning_operation.compensated'
             ELSE 'rockdev.mergin.project.disabled'
           END
           WHEN 'MEMBERSHIP_GRANT' THEN
             'rockdev.mergin.provisioning_operation.compensated'
         END)
       )
     ) THEN
    RAISE EXCEPTION 'resource audit does not reference its Mergin provisioning intent';
  END IF;

  IF target_resource_action = 'rockdev.mergin.provisioning_operation.compensated'
     AND (
       target_resource_event.target_type IS DISTINCT FROM
         'rockdev.mergin_provisioning_operation'
       OR target_resource_event.target_id IS DISTINCT FROM target_operation.id::text
       OR NOT rockdev.mergin_jsonb_has_exact_keys(
         target_resource_event.detail,
         ARRAY[
           'ceEvidence', 'ceEvidenceSha256', 'operationKey', 'operationType',
           'providerNamespace', 'provisioningOperationId', 'runId'
         ]
       )
       OR target_resource_event.detail ->> 'runId' IS DISTINCT FROM
         target_operation.run_id::text
       OR target_resource_event.detail ->> 'operationKey' IS DISTINCT FROM
         target_operation.operation_key
       OR target_resource_event.detail ->> 'operationType' IS DISTINCT FROM
         target_operation.operation_type
       OR target_resource_event.detail -> 'ceEvidence' IS DISTINCT FROM coalesce(
         target_operation.compensated_ce_evidence,
         target_operation.ce_evidence
       )
       OR target_resource_event.detail ->> 'ceEvidenceSha256' IS DISTINCT FROM
         catalog.canonical_json_sha256(coalesce(
           target_operation.compensated_ce_evidence,
           target_operation.ce_evidence
         ))
     ) THEN
    RAISE EXCEPTION 'generic Mergin compensation audit is not exactly bound';
  END IF;

  IF target_operation.outcome = 'APPLIED' AND target_operation.operation_type = 'ACCOUNT_CREATE' THEN
    IF NOT EXISTS (
      SELECT 1 FROM rockdev.mergin_account_projections
      WHERE provisioning_operation_id = target_operation_id
        AND provisioning_audit_event_id = target_resource_audit_event_id
    ) THEN
      RAISE EXCEPTION 'Mergin account projection does not retain its operation evidence';
    END IF;
  ELSIF target_operation.outcome = 'APPLIED'
        AND target_operation.operation_type = 'ACCOUNT_DISABLE' THEN
    IF NOT EXISTS (
      SELECT 1 FROM rockdev.mergin_account_projections
      WHERE revocation_operation_id = target_operation_id
        AND revocation_audit_event_id = target_resource_audit_event_id
        AND NOT active
    ) THEN
      RAISE EXCEPTION 'Mergin account disablement does not retain its operation evidence';
    END IF;
  ELSIF target_operation.outcome = 'APPLIED'
        AND target_operation.operation_type = 'PROJECT_CREATE' THEN
    IF NOT EXISTS (
      SELECT 1 FROM rockdev.mergin_projects
      WHERE registration_operation_id = target_operation_id
        AND registration_audit_event_id = target_resource_audit_event_id
    ) THEN
      RAISE EXCEPTION 'Mergin project registration does not retain its operation evidence';
    END IF;
  ELSIF target_operation.outcome = 'APPLIED'
        AND target_operation.operation_type = 'MEMBERSHIP_GRANT' THEN
    IF NOT EXISTS (
      SELECT 1 FROM rockdev.mergin_project_memberships
      WHERE grant_operation_id = target_operation_id
        AND grant_audit_event_id = target_resource_audit_event_id
    ) THEN
      RAISE EXCEPTION 'Mergin membership grant does not retain its operation evidence';
    END IF;
  ELSIF target_operation.outcome = 'APPLIED'
        AND target_operation.operation_type = 'MEMBERSHIP_REVOKE' THEN
    IF NOT EXISTS (
      SELECT 1 FROM rockdev.mergin_project_memberships
      WHERE revocation_operation_id = target_operation_id
        AND revocation_audit_event_id = target_resource_audit_event_id
        AND NOT active
    ) THEN
      RAISE EXCEPTION 'Mergin membership revocation does not retain its operation evidence';
    END IF;
  ELSIF target_operation.outcome = 'COMPENSATED'
        AND target_operation.operation_type = 'ACCOUNT_CREATE'
        AND target_resource_action <> 'rockdev.mergin.provisioning_operation.compensated' THEN
    IF NOT EXISTS (
      SELECT 1 FROM rockdev.mergin_account_projections
      WHERE provisioning_operation_id = target_operation_id
        AND revocation_audit_event_id = target_resource_audit_event_id
        AND NOT active
    ) THEN
      RAISE EXCEPTION 'compensated Mergin account does not retain its operation evidence';
    END IF;
  ELSIF target_operation.outcome = 'COMPENSATED'
        AND target_operation.operation_type = 'PROJECT_CREATE'
        AND target_resource_action <> 'rockdev.mergin.provisioning_operation.compensated' THEN
    IF NOT EXISTS (
      SELECT 1 FROM rockdev.mergin_projects
      WHERE registration_operation_id = target_operation_id
        AND disable_audit_event_id = target_resource_audit_event_id
        AND NOT enabled
    ) THEN
      RAISE EXCEPTION 'compensated Mergin project does not retain its operation evidence';
    END IF;
  ELSIF target_resource_action <> 'rockdev.mergin.provisioning_operation.compensated' THEN
    RAISE EXCEPTION 'generic Mergin compensation requires its exact terminal audit';
  END IF;
END;
$$;

CREATE FUNCTION rockdev.finalize_mergin_provisioning_operation(
  target_operation_id bigint,
  target_resource_audit_event_id bigint,
  target_actor_user_id uuid
)
RETURNS bigint
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  target_operation rockdev.mergin_provisioning_operations%ROWTYPE;
  target_run_status text;
  finalized_event_id bigint;
BEGIN
  SELECT * INTO target_operation
  FROM rockdev.mergin_provisioning_operations AS operation
  WHERE operation.id = target_operation_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Mergin provisioning operation was not found';
  END IF;
  SELECT status INTO target_run_status
  FROM rockdev.mergin_provisioning_runs
  WHERE id = target_operation.run_id
  FOR SHARE;
  PERFORM rockdev.require_mergin_current_admin(target_actor_user_id);
  IF target_operation.status = 'DB_FINALIZED' THEN
    IF target_operation.resource_audit_event_id = target_resource_audit_event_id THEN
      RETURN target_operation.id;
    END IF;
    RAISE EXCEPTION 'Mergin provisioning operation finalization conflicts';
  END IF;
  IF target_operation.status <> 'CE_VERIFIED'
     OR target_run_status IS DISTINCT FROM 'CE_VERIFIED' THEN
    RAISE EXCEPTION 'Mergin provisioning operation requires exact CE verification';
  END IF;
  PERFORM rockdev.require_mergin_operation_resource_finalization(
    target_operation.id,
    target_resource_audit_event_id,
    target_actor_user_id
  );
  INSERT INTO audit.events (
    actor_user_id, action, target_type, target_id, detail
  ) VALUES (
    target_actor_user_id,
    'rockdev.mergin.provisioning_operation.db_finalized',
    'rockdev.mergin_provisioning_operation',
    target_operation.id::text,
    jsonb_build_object(
      'runId', target_operation.run_id,
      'operationKey', target_operation.operation_key,
      'operationType', target_operation.operation_type,
      'outcome', target_operation.outcome,
      'resourceAuditEventId', target_resource_audit_event_id
    )
  ) RETURNING id INTO finalized_event_id;
  UPDATE rockdev.mergin_provisioning_operations
  SET status = 'DB_FINALIZED',
      db_finalized_at = clock_timestamp(),
      db_finalized_by_user_id = target_actor_user_id,
      db_finalized_audit_event_id = finalized_event_id,
      resource_audit_event_id = target_resource_audit_event_id
  WHERE id = target_operation.id;
  RETURN target_operation.id;
END;
$$;

CREATE FUNCTION rockdev.finalize_compensated_mergin_provisioning_operation(
  target_operation_id bigint,
  target_actor_user_id uuid
)
RETURNS bigint
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  target_operation rockdev.mergin_provisioning_operations%ROWTYPE;
  target_run rockdev.mergin_provisioning_runs%ROWTYPE;
  resource_event_id bigint;
BEGIN
  SELECT * INTO target_operation
  FROM rockdev.mergin_provisioning_operations AS operation
  WHERE operation.id = target_operation_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Mergin provisioning operation was not found';
  END IF;
  SELECT * INTO target_run
  FROM rockdev.mergin_provisioning_runs AS run
  WHERE run.id = target_operation.run_id
  FOR SHARE;
  IF target_operation.status = 'DB_FINALIZED' THEN
    RETURN target_operation.id;
  END IF;
  IF target_operation.status <> 'CE_VERIFIED'
     OR target_operation.outcome <> 'COMPENSATED'
     OR target_operation.operation_type NOT IN (
       'ACCOUNT_CREATE', 'PROJECT_CREATE', 'MEMBERSHIP_GRANT'
     )
     OR (
       target_operation.operation_type IN ('ACCOUNT_CREATE', 'PROJECT_CREATE')
       AND coalesce(
         target_operation.compensated_ce_evidence,
         target_operation.ce_evidence
       ) <> '{"present": false}'::jsonb
     ) THEN
    RAISE EXCEPTION 'operation is not eligible for generic compensation finalization';
  END IF;
  PERFORM rockdev.require_mergin_current_admin(target_actor_user_id);
  INSERT INTO audit.events (
    actor_user_id, action, target_type, target_id, detail
  ) VALUES (
    target_actor_user_id,
    'rockdev.mergin.provisioning_operation.compensated',
    'rockdev.mergin_provisioning_operation',
    target_operation.id::text,
    jsonb_build_object(
      'providerNamespace', target_run.provider_namespace,
      'runId', target_run.id,
      'operationKey', target_operation.operation_key,
      'operationType', target_operation.operation_type,
      'provisioningOperationId', target_operation.id,
      'ceEvidence', coalesce(
        target_operation.compensated_ce_evidence,
        target_operation.ce_evidence
      ),
      'ceEvidenceSha256', catalog.canonical_json_sha256(coalesce(
        target_operation.compensated_ce_evidence,
        target_operation.ce_evidence
      ))
    )
  ) RETURNING id INTO resource_event_id;
  PERFORM rockdev.finalize_mergin_provisioning_operation(
    target_operation.id,
    resource_event_id,
    target_actor_user_id
  );
  RETURN target_operation.id;
END;
$$;

CREATE FUNCTION rockdev.finalize_mergin_provisioning_run(
  target_run_id bigint,
  target_actor_user_id uuid
)
RETURNS bigint
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  target_run rockdev.mergin_provisioning_runs%ROWTYPE;
  run_outcome text;
  finalized_event_id bigint;
BEGIN
  SELECT * INTO target_run
  FROM rockdev.mergin_provisioning_runs AS run
  WHERE run.id = target_run_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Mergin provisioning run was not found';
  END IF;
  PERFORM rockdev.require_mergin_current_admin(target_actor_user_id);
  IF target_run.status = 'DB_FINALIZED' THEN
    RETURN target_run.id;
  END IF;
  IF target_run.status <> 'CE_VERIFIED' THEN
    RAISE EXCEPTION 'Mergin provisioning run has unresolved operations';
  END IF;
  PERFORM rockdev.require_mergin_provisioning_run_operation_set(
    target_run.id, target_run.operation_count, 'DB_FINALIZED'
  );
  SELECT CASE WHEN bool_or(outcome = 'COMPENSATED') THEN 'COMPENSATED' ELSE 'APPLIED' END
  INTO run_outcome
  FROM rockdev.mergin_provisioning_operations
  WHERE run_id = target_run.id;
  run_outcome := coalesce(run_outcome, 'APPLIED');

  INSERT INTO audit.events (
    actor_user_id, action, target_type, target_id, detail
  ) VALUES (
    target_actor_user_id,
    'rockdev.mergin.provisioning_run.db_finalized',
    'rockdev.mergin_provisioning_run',
    target_run.id::text,
    jsonb_build_object(
      'providerNamespace', target_run.provider_namespace,
      'manifestSha256', target_run.manifest_sha256,
      'operationCount', target_run.operation_count,
      'outcome', run_outcome
    )
  ) RETURNING id INTO finalized_event_id;
  UPDATE rockdev.mergin_provisioning_runs
  SET status = 'DB_FINALIZED',
      outcome = run_outcome,
      db_finalized_at = clock_timestamp(),
      db_finalized_by_user_id = target_actor_user_id,
      db_finalized_audit_event_id = finalized_event_id
  WHERE id = target_run.id;
  RETURN target_run.id;
END;
$$;

CREATE FUNCTION rockdev.protect_mergin_provisioning_run()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Mergin provisioning run evidence is append-only';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'PLANNED'
       OR NEW.manifest_sha256 IS DISTINCT FROM
         catalog.canonical_json_sha256(NEW.manifest)
       OR NOT EXISTS (
         SELECT 1 FROM audit.events AS event
         WHERE event.id = NEW.planned_audit_event_id
           AND event.actor_user_id = NEW.planned_by_user_id
           AND event.action = 'rockdev.mergin.provisioning_run.planned'
           AND event.target_type = 'rockdev.mergin_provisioning_run'
           AND event.target_id = NEW.provider_namespace || ':' || NEW.manifest_sha256
           AND event.detail ->> 'providerNamespace' = NEW.provider_namespace
           AND event.detail ->> 'manifestSha256' = NEW.manifest_sha256
           AND event.detail -> 'manifest' = NEW.manifest
           AND event.detail ->> 'workspaceName' = NEW.workspace_name
           AND event.detail ->> 'merginOrigin' = NEW.mergin_origin
           AND event.detail ->> 'operationCount' = NEW.operation_count::text
           AND event.detail ->> 'retirementOnly' = lower(NEW.retirement_only::text)
       ) THEN
      RAISE EXCEPTION 'Mergin provisioning run lacks its exact planning audit';
    END IF;
    IF NEW.retirement_only THEN
      PERFORM rockdev.require_mergin_retirement_admin(NEW.planned_by_user_id);
    ELSE
      PERFORM rockdev.require_mergin_provisioning_admin(NEW.planned_by_user_id);
    END IF;
    PERFORM rockdev.validate_mergin_provisioning_manifest(
      NEW.manifest,
      NEW.provider_namespace,
      NEW.workspace_name,
      NEW.mergin_origin
    );
    IF NEW.retirement_only IS DISTINCT FROM
         rockdev.mergin_manifest_is_retirement_only(NEW.manifest) THEN
      RAISE EXCEPTION 'Mergin provisioning run authority mode conflicts with its manifest';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.provider_namespace IS DISTINCT FROM OLD.provider_namespace
     OR NEW.manifest_sha256 IS DISTINCT FROM OLD.manifest_sha256
     OR NEW.manifest IS DISTINCT FROM OLD.manifest
     OR NEW.workspace_name IS DISTINCT FROM OLD.workspace_name
     OR NEW.mergin_origin IS DISTINCT FROM OLD.mergin_origin
     OR NEW.operation_count IS DISTINCT FROM OLD.operation_count
     OR NEW.retirement_only IS DISTINCT FROM OLD.retirement_only
     OR NEW.planned_at IS DISTINCT FROM OLD.planned_at
     OR NEW.planned_by_user_id IS DISTINCT FROM OLD.planned_by_user_id
     OR NEW.planned_audit_event_id IS DISTINCT FROM OLD.planned_audit_event_id THEN
    RAISE EXCEPTION 'Mergin provisioning run identity is immutable';
  END IF;
  IF OLD.status = 'PLANNED' AND NEW.status = 'SEALED' THEN
    IF NEW.sealed_at IS NULL
       OR NEW.sealed_by_user_id IS NULL
       OR NEW.sealed_audit_event_id IS NULL
       OR NOT EXISTS (
         SELECT 1 FROM audit.events AS event
         WHERE event.id = NEW.sealed_audit_event_id
           AND event.actor_user_id = NEW.sealed_by_user_id
           AND event.action = 'rockdev.mergin.provisioning_run.sealed'
           AND event.target_type = 'rockdev.mergin_provisioning_run'
           AND event.target_id = NEW.id::text
           AND event.detail ->> 'providerNamespace' = NEW.provider_namespace
           AND event.detail ->> 'manifestSha256' = NEW.manifest_sha256
           AND event.detail ->> 'operationCount' = NEW.operation_count::text
       ) THEN
      RAISE EXCEPTION 'Mergin provisioning run lacks an exact sealed operation set';
    END IF;
    PERFORM rockdev.require_mergin_provisioning_run_operation_set(
      NEW.id, NEW.operation_count, 'PLANNED'
    );
    IF NEW.retirement_only THEN
      PERFORM rockdev.require_mergin_retirement_admin(NEW.sealed_by_user_id);
    ELSE
      PERFORM rockdev.require_mergin_provisioning_admin(NEW.sealed_by_user_id);
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'SEALED' AND NEW.status = 'CE_VERIFIED' THEN
    IF NEW.sealed_at IS DISTINCT FROM OLD.sealed_at
       OR NEW.sealed_by_user_id IS DISTINCT FROM OLD.sealed_by_user_id
       OR NEW.sealed_audit_event_id IS DISTINCT FROM OLD.sealed_audit_event_id THEN
      RAISE EXCEPTION 'Mergin provisioning run seal evidence is immutable';
    END IF;
    IF NEW.ce_verified_at IS NULL
       OR NEW.ce_verified_by_user_id IS NULL
       OR NEW.ce_verified_audit_event_id IS NULL
       OR NOT EXISTS (
         SELECT 1 FROM audit.events AS event
         WHERE event.id = NEW.ce_verified_audit_event_id
           AND event.actor_user_id = NEW.ce_verified_by_user_id
           AND event.action = 'rockdev.mergin.provisioning_run.ce_verified'
           AND event.target_type = 'rockdev.mergin_provisioning_run'
           AND event.target_id = NEW.id::text
           AND event.detail ->> 'providerNamespace' = NEW.provider_namespace
           AND event.detail ->> 'manifestSha256' = NEW.manifest_sha256
           AND event.detail ->> 'operationCount' = NEW.operation_count::text
       ) THEN
      RAISE EXCEPTION 'Mergin provisioning run lacks exact CE verification audit';
    END IF;
    PERFORM rockdev.require_mergin_provisioning_run_operation_set(
      NEW.id, NEW.operation_count, 'CE_VERIFIED'
    );
    PERFORM rockdev.require_mergin_current_admin(NEW.ce_verified_by_user_id);
    RETURN NEW;
  END IF;
  IF OLD.status = 'CE_VERIFIED' AND NEW.status = 'DB_FINALIZED' THEN
    IF NEW.sealed_at IS DISTINCT FROM OLD.sealed_at
       OR NEW.sealed_by_user_id IS DISTINCT FROM OLD.sealed_by_user_id
       OR NEW.sealed_audit_event_id IS DISTINCT FROM OLD.sealed_audit_event_id
       OR NEW.ce_verified_at IS DISTINCT FROM OLD.ce_verified_at
       OR NEW.ce_verified_by_user_id IS DISTINCT FROM OLD.ce_verified_by_user_id
       OR NEW.ce_verified_audit_event_id IS DISTINCT FROM OLD.ce_verified_audit_event_id
       OR NEW.outcome IS NULL
       OR NEW.outcome IS DISTINCT FROM coalesce(
         (
           SELECT CASE WHEN bool_or(outcome = 'COMPENSATED')
             THEN 'COMPENSATED' ELSE 'APPLIED' END
           FROM rockdev.mergin_provisioning_operations
           WHERE run_id = NEW.id
         ),
         'APPLIED'
       )
       OR NEW.db_finalized_at IS NULL
       OR NEW.db_finalized_by_user_id IS NULL
       OR NEW.db_finalized_audit_event_id IS NULL
       OR NOT EXISTS (
         SELECT 1 FROM audit.events AS event
         WHERE event.id = NEW.db_finalized_audit_event_id
           AND event.actor_user_id = NEW.db_finalized_by_user_id
           AND event.action = 'rockdev.mergin.provisioning_run.db_finalized'
           AND event.target_type = 'rockdev.mergin_provisioning_run'
           AND event.target_id = NEW.id::text
           AND event.detail ->> 'providerNamespace' = NEW.provider_namespace
           AND event.detail ->> 'manifestSha256' = NEW.manifest_sha256
           AND event.detail ->> 'operationCount' = NEW.operation_count::text
           AND event.detail ->> 'outcome' = NEW.outcome
       ) THEN
      RAISE EXCEPTION 'Mergin provisioning run lacks exact DB finalization audit';
    END IF;
    PERFORM rockdev.require_mergin_provisioning_run_operation_set(
      NEW.id, NEW.operation_count, 'DB_FINALIZED'
    );
    PERFORM rockdev.require_mergin_current_admin(NEW.db_finalized_by_user_id);
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Mergin provisioning run lifecycle is immutable and monotonic';
END;
$$;

CREATE TRIGGER rockdev_mergin_provisioning_run_guard
BEFORE INSERT OR UPDATE OR DELETE ON rockdev.mergin_provisioning_runs
FOR EACH ROW EXECUTE FUNCTION rockdev.protect_mergin_provisioning_run();

CREATE FUNCTION rockdev.protect_mergin_provisioning_operation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  parent_run rockdev.mergin_provisioning_runs%ROWTYPE;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Mergin provisioning operation evidence is append-only';
  END IF;
  SELECT * INTO parent_run
  FROM rockdev.mergin_provisioning_runs AS run
  WHERE run.id = NEW.run_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Mergin provisioning operation lacks its run';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF parent_run.status <> 'PLANNED'
       OR NEW.status <> 'PLANNED'
       OR NEW.intent_sha256 IS DISTINCT FROM catalog.canonical_json_sha256(NEW.intent)
       OR (
         SELECT count(*) FROM rockdev.mergin_provisioning_operations
         WHERE run_id = NEW.run_id
       ) >= parent_run.operation_count
       OR NOT EXISTS (
         SELECT 1 FROM audit.events AS event
         WHERE event.id = NEW.planned_audit_event_id
           AND event.actor_user_id = NEW.planned_by_user_id
           AND event.action = 'rockdev.mergin.provisioning_operation.planned'
           AND event.target_type = 'rockdev.mergin_provisioning_operation'
           AND event.target_id = NEW.run_id::text || ':' || encode(
             public.digest(convert_to(NEW.operation_key, 'UTF8'), 'sha256'),
             'hex'
           )
           AND event.detail ->> 'runId' = NEW.run_id::text
           AND event.detail ->> 'operationKey' = NEW.operation_key
           AND event.detail ->> 'operationType' = NEW.operation_type
           AND event.detail ->> 'intentSha256' = NEW.intent_sha256
           AND event.detail -> 'intent' = NEW.intent
       ) THEN
      RAISE EXCEPTION 'Mergin provisioning operation lacks its exact planning audit';
    END IF;
    PERFORM rockdev.validate_mergin_provisioning_operation_intent(
      NEW.operation_type,
      NEW.intent,
      parent_run.provider_namespace
    );
    PERFORM rockdev.validate_mergin_provisioning_operation_manifest(
      NEW.operation_type,
      NEW.intent,
      parent_run.manifest,
      parent_run.workspace_name,
      parent_run.retirement_only
    );
    IF NEW.target_user_id IS DISTINCT FROM (CASE
         WHEN NEW.operation_type IN (
           'ACCOUNT_CREATE', 'ACCOUNT_DISABLE', 'MEMBERSHIP_GRANT', 'MEMBERSHIP_REVOKE'
         ) THEN (NEW.intent ->> 'topomareUserId')::uuid
         ELSE NULL
       END)
       OR NEW.target_project_id IS DISTINCT FROM (CASE
         WHEN NEW.operation_type IN (
           'PROJECT_CREATE', 'MEMBERSHIP_GRANT', 'MEMBERSHIP_REVOKE'
         ) THEN NEW.intent ->> 'localProjectId'
         ELSE NULL
       END) THEN
      RAISE EXCEPTION 'Mergin provisioning operation normalized identity conflicts';
    END IF;
    IF NEW.operation_key IS DISTINCT FROM (CASE NEW.operation_type
      WHEN 'ACCOUNT_CREATE' THEN 'account:create:' || NEW.target_user_id::text
      WHEN 'ACCOUNT_DISABLE' THEN 'account:disable:' || NEW.target_user_id::text
      WHEN 'PROJECT_CREATE' THEN 'project:create:' || NEW.target_project_id
      WHEN 'MEMBERSHIP_GRANT' THEN
        'membership:grant:' || NEW.target_project_id || ':' || NEW.target_user_id::text
      WHEN 'MEMBERSHIP_REVOKE' THEN
        'membership:revoke:' || NEW.target_project_id || ':' || NEW.target_user_id::text
    END) THEN
      RAISE EXCEPTION 'Mergin provisioning operation key conflicts with exact intent identity';
    END IF;
    IF parent_run.retirement_only THEN
      PERFORM rockdev.require_mergin_retirement_admin(NEW.planned_by_user_id);
    ELSE
      PERFORM rockdev.require_mergin_provisioning_admin(NEW.planned_by_user_id);
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.run_id IS DISTINCT FROM OLD.run_id
     OR NEW.operation_key IS DISTINCT FROM OLD.operation_key
     OR NEW.operation_type IS DISTINCT FROM OLD.operation_type
     OR NEW.target_user_id IS DISTINCT FROM OLD.target_user_id
     OR NEW.target_project_id IS DISTINCT FROM OLD.target_project_id
     OR NEW.intent_sha256 IS DISTINCT FROM OLD.intent_sha256
     OR NEW.intent IS DISTINCT FROM OLD.intent
     OR NEW.planned_at IS DISTINCT FROM OLD.planned_at
     OR NEW.planned_by_user_id IS DISTINCT FROM OLD.planned_by_user_id
     OR NEW.planned_audit_event_id IS DISTINCT FROM OLD.planned_audit_event_id THEN
    RAISE EXCEPTION 'Mergin provisioning operation intent is immutable';
  END IF;
  IF OLD.status = 'PLANNED' AND NEW.status = 'CE_VERIFIED' THEN
    IF parent_run.status <> 'SEALED'
       OR NEW.outcome IS NULL
       OR NEW.ce_evidence IS NULL
       OR NEW.ce_verified_at IS NULL
       OR NEW.ce_verified_by_user_id IS NULL
       OR NEW.ce_verified_audit_event_id IS NULL
       OR NOT EXISTS (
         SELECT 1 FROM audit.events AS event
         WHERE event.id = NEW.ce_verified_audit_event_id
           AND event.actor_user_id = NEW.ce_verified_by_user_id
           AND event.action = 'rockdev.mergin.provisioning_operation.ce_verified'
           AND event.target_type = 'rockdev.mergin_provisioning_operation'
           AND event.target_id = NEW.id::text
           AND event.detail ->> 'runId' = NEW.run_id::text
           AND event.detail ->> 'operationKey' = NEW.operation_key
           AND event.detail ->> 'operationType' = NEW.operation_type
           AND event.detail ->> 'outcome' = NEW.outcome
           AND event.detail -> 'ceEvidence' = NEW.ce_evidence
       ) THEN
      RAISE EXCEPTION 'Mergin provisioning operation lacks exact CE evidence';
    END IF;
    PERFORM rockdev.require_mergin_provisioning_run_operation_count(
      NEW.run_id, parent_run.operation_count
    );
    PERFORM rockdev.validate_mergin_provisioning_operation_evidence(
      NEW.operation_type,
      NEW.outcome,
      NEW.ce_evidence
    );
    PERFORM rockdev.validate_mergin_provisioning_evidence_binding(
      NEW.operation_type,
      NEW.intent,
      NEW.ce_evidence
    );
    PERFORM rockdev.require_mergin_operation_transition_authority(
      NEW.operation_type,
      NEW.outcome,
      NEW.ce_verified_by_user_id
    );
    RETURN NEW;
  END IF;
  IF OLD.status = 'CE_VERIFIED'
     AND OLD.outcome = 'APPLIED'
     AND NEW.status = 'CE_VERIFIED'
     AND NEW.outcome = 'COMPENSATED' THEN
    IF NEW.ce_evidence IS DISTINCT FROM OLD.ce_evidence
       OR NEW.ce_verified_at IS DISTINCT FROM OLD.ce_verified_at
       OR NEW.ce_verified_by_user_id IS DISTINCT FROM OLD.ce_verified_by_user_id
       OR NEW.ce_verified_audit_event_id IS DISTINCT FROM OLD.ce_verified_audit_event_id
       OR NEW.compensated_ce_evidence IS NULL
       OR NEW.compensated_at IS NULL
       OR NEW.compensated_by_user_id IS NULL
       OR NEW.compensated_audit_event_id IS NULL
       OR NOT EXISTS (
         SELECT 1 FROM audit.events AS event
         WHERE event.id = NEW.compensated_audit_event_id
           AND event.actor_user_id = NEW.compensated_by_user_id
           AND event.action =
             'rockdev.mergin.provisioning_operation.compensated_ce_verified'
           AND event.target_type = 'rockdev.mergin_provisioning_operation'
           AND event.target_id = NEW.id::text
           AND event.detail ->> 'runId' = NEW.run_id::text
           AND event.detail ->> 'operationKey' = NEW.operation_key
           AND event.detail ->> 'operationType' = NEW.operation_type
           AND event.detail ->> 'priorOutcome' = 'APPLIED'
           AND event.detail -> 'priorCeEvidence' = OLD.ce_evidence
           AND event.detail ->> 'outcome' = 'COMPENSATED'
           AND event.detail -> 'ceEvidence' = NEW.compensated_ce_evidence
       ) THEN
      RAISE EXCEPTION 'Mergin provisioning operation lacks exact compensation evidence';
    END IF;
    PERFORM rockdev.validate_mergin_provisioning_operation_evidence(
      NEW.operation_type,
      'COMPENSATED',
      NEW.compensated_ce_evidence
    );
    PERFORM rockdev.validate_mergin_provisioning_evidence_binding(
      NEW.operation_type,
      NEW.intent,
      NEW.compensated_ce_evidence
    );
    PERFORM rockdev.require_mergin_operation_transition_authority(
      NEW.operation_type,
      'COMPENSATED',
      NEW.compensated_by_user_id
    );
    RETURN NEW;
  END IF;
  IF OLD.status = 'CE_VERIFIED' AND NEW.status = 'DB_FINALIZED' THEN
    IF parent_run.status <> 'CE_VERIFIED'
       OR NEW.outcome IS DISTINCT FROM OLD.outcome
       OR NEW.ce_evidence IS DISTINCT FROM OLD.ce_evidence
       OR NEW.ce_verified_at IS DISTINCT FROM OLD.ce_verified_at
       OR NEW.ce_verified_by_user_id IS DISTINCT FROM OLD.ce_verified_by_user_id
       OR NEW.ce_verified_audit_event_id IS DISTINCT FROM OLD.ce_verified_audit_event_id
       OR NEW.compensated_ce_evidence IS DISTINCT FROM OLD.compensated_ce_evidence
       OR NEW.compensated_at IS DISTINCT FROM OLD.compensated_at
       OR NEW.compensated_by_user_id IS DISTINCT FROM OLD.compensated_by_user_id
       OR NEW.compensated_audit_event_id IS DISTINCT FROM OLD.compensated_audit_event_id
       OR NEW.resource_audit_event_id IS NULL
       OR NEW.db_finalized_at IS NULL
       OR NEW.db_finalized_by_user_id IS NULL
       OR NEW.db_finalized_audit_event_id IS NULL
       OR NOT EXISTS (
         SELECT 1 FROM audit.events AS event
         WHERE event.id = NEW.db_finalized_audit_event_id
           AND event.actor_user_id = NEW.db_finalized_by_user_id
           AND event.action = 'rockdev.mergin.provisioning_operation.db_finalized'
           AND event.target_type = 'rockdev.mergin_provisioning_operation'
           AND event.target_id = NEW.id::text
           AND event.detail ->> 'runId' = NEW.run_id::text
           AND event.detail ->> 'operationKey' = NEW.operation_key
           AND event.detail ->> 'operationType' = NEW.operation_type
           AND event.detail ->> 'outcome' = NEW.outcome
           AND event.detail ->> 'resourceAuditEventId' = NEW.resource_audit_event_id::text
       ) THEN
      RAISE EXCEPTION 'Mergin provisioning operation lacks exact DB finalization evidence';
    END IF;
    PERFORM rockdev.require_mergin_operation_resource_finalization(
      NEW.id,
      NEW.resource_audit_event_id,
      NEW.db_finalized_by_user_id
    );
    PERFORM rockdev.require_mergin_current_admin(NEW.db_finalized_by_user_id);
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Mergin provisioning operation lifecycle is immutable and monotonic';
END;
$$;

CREATE TRIGGER rockdev_mergin_provisioning_operation_guard
BEFORE INSERT OR UPDATE OR DELETE ON rockdev.mergin_provisioning_operations
FOR EACH ROW EXECUTE FUNCTION rockdev.protect_mergin_provisioning_operation();

CREATE FUNCTION rockdev.reject_mergin_provisioning_ledger_truncate()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Mergin provisioning intent evidence is append-only';
END;
$$;

CREATE TRIGGER rockdev_mergin_provisioning_runs_reject_truncate
BEFORE TRUNCATE ON rockdev.mergin_provisioning_runs
FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_mergin_provisioning_ledger_truncate();
CREATE TRIGGER rockdev_mergin_provisioning_operations_reject_truncate
BEFORE TRUNCATE ON rockdev.mergin_provisioning_operations
FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_mergin_provisioning_ledger_truncate();

CREATE FUNCTION rockdev.require_mergin_verified_operation(
  target_operation_id bigint,
  target_operation_type text,
  target_provider_namespace text,
  target_actor_user_id uuid
)
RETURNS rockdev.mergin_provisioning_operations
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  target_operation rockdev.mergin_provisioning_operations%ROWTYPE;
  selected_operation record;
  operation_provider_namespace text;
  operation_run_status text;
BEGIN
  SELECT
    operation AS operation_row,
    run.provider_namespace AS provider_namespace,
    run.status AS run_status
  INTO selected_operation
  FROM rockdev.mergin_provisioning_operations AS operation
  JOIN rockdev.mergin_provisioning_runs AS run ON run.id = operation.run_id
  WHERE operation.id = target_operation_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'exact CE-verified Mergin provisioning operation is required';
  END IF;
  target_operation := selected_operation.operation_row;
  operation_provider_namespace := selected_operation.provider_namespace;
  operation_run_status := selected_operation.run_status;
  IF target_operation.operation_type IS DISTINCT FROM target_operation_type
     OR operation_provider_namespace IS DISTINCT FROM target_provider_namespace
     OR operation_run_status NOT IN ('CE_VERIFIED', 'DB_FINALIZED')
     OR target_operation.status NOT IN ('CE_VERIFIED', 'DB_FINALIZED') THEN
    RAISE EXCEPTION 'exact CE-verified Mergin provisioning operation is required';
  END IF;
  PERFORM rockdev.require_mergin_current_admin(target_actor_user_id);
  RETURN target_operation;
END;
$$;

CREATE FUNCTION rockdev.require_mergin_resource_operation(
  target_operation_id bigint,
  target_operation_type text,
  target_provider_namespace text,
  target_outcome text,
  target_user_id uuid,
  target_project_id text,
  target_upstream_user_id bigint,
  target_upstream_project_id uuid,
  target_resource_audit_event_id bigint,
  target_actor_user_id uuid
)
RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  target_operation rockdev.mergin_provisioning_operations%ROWTYPE;
  selected_operation record;
  operation_provider_namespace text;
  operation_run_status text;
BEGIN
  SELECT
    operation AS operation_row,
    run.provider_namespace AS provider_namespace,
    run.status AS run_status
  INTO selected_operation
  FROM rockdev.mergin_provisioning_operations AS operation
  JOIN rockdev.mergin_provisioning_runs AS run ON run.id = operation.run_id
  WHERE operation.id = target_operation_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Mergin resource lacks its exact provisioning operation';
  END IF;
  target_operation := selected_operation.operation_row;
  operation_provider_namespace := selected_operation.provider_namespace;
  operation_run_status := selected_operation.run_status;
  IF operation_provider_namespace IS DISTINCT FROM target_provider_namespace
     OR operation_run_status NOT IN ('CE_VERIFIED', 'DB_FINALIZED')
     OR target_operation.operation_type IS DISTINCT FROM target_operation_type
     OR target_operation.outcome IS DISTINCT FROM target_outcome
     OR target_operation.status NOT IN ('CE_VERIFIED', 'DB_FINALIZED')
     OR target_operation.target_user_id IS DISTINCT FROM target_user_id
     OR target_operation.target_project_id IS DISTINCT FROM target_project_id
     OR (
       target_upstream_user_id IS NOT NULL
       AND coalesce(
         target_operation.compensated_ce_evidence,
         target_operation.ce_evidence
       ) ->> 'upstreamUserId' IS DISTINCT FROM target_upstream_user_id::text
     )
     OR (
       target_upstream_project_id IS NOT NULL
       AND coalesce(
         target_operation.compensated_ce_evidence,
         target_operation.ce_evidence
       ) ->> 'upstreamProjectId' IS DISTINCT FROM target_upstream_project_id::text
     )
     OR NOT EXISTS (
       SELECT 1 FROM audit.events AS event
       WHERE event.id = target_resource_audit_event_id
         AND event.actor_user_id = target_actor_user_id
         AND event.detail ->> 'providerNamespace' = target_provider_namespace
         AND event.detail ->> 'provisioningOperationId' = target_operation_id::text
     )
     OR (
       target_operation.status = 'DB_FINALIZED'
       AND target_operation.resource_audit_event_id IS DISTINCT FROM
         target_resource_audit_event_id
     ) THEN
    RAISE EXCEPTION 'resource row lacks its exact CE-verified provisioning operation';
  END IF;
END;
$$;

CREATE FUNCTION rockdev.validate_mergin_deferred_resource_operation_closure()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  target_operation_id bigint;
  expected_resource_audit_event_id bigint;
  target_operation rockdev.mergin_provisioning_operations%ROWTYPE;
  closure_column text;
  closure_changed boolean := false;
BEGIN
  -- This constraint trigger also fires for ordinary resource updates such as
  -- the intake worker advancing mergin_projects' reconciliation cursor.  The
  -- operation/audit closure was already proved when the resource row was
  -- inserted or when one of those linkage columns last changed.  Avoid both a
  -- redundant ledger read and an accidental requirement that resource writers
  -- receive SELECT on the operator-only provisioning ledger.
  IF TG_OP = 'UPDATE' THEN
    FOREACH closure_column IN ARRAY TG_ARGV LOOP
      IF (to_jsonb(NEW) -> closure_column) IS DISTINCT FROM
         (to_jsonb(OLD) -> closure_column) THEN
        closure_changed := true;
        EXIT;
      END IF;
    END LOOP;
    IF NOT closure_changed THEN
      RETURN NULL;
    END IF;
  END IF;

  target_operation_id := nullif(to_jsonb(NEW) ->> TG_ARGV[0], '')::bigint;
  IF target_operation_id IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT * INTO target_operation
  FROM rockdev.mergin_provisioning_operations AS operation
  WHERE operation.id = target_operation_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Mergin resource operation closure is missing';
  END IF;
  expected_resource_audit_event_id := nullif(
    to_jsonb(NEW) ->> CASE
      WHEN target_operation.outcome = 'COMPENSATED' AND TG_NARGS = 3 THEN TG_ARGV[2]
      ELSE TG_ARGV[1]
    END,
    ''
  )::bigint;
  IF expected_resource_audit_event_id IS NULL
     OR target_operation.status <> 'DB_FINALIZED'
     OR target_operation.resource_audit_event_id IS DISTINCT FROM
       expected_resource_audit_event_id THEN
    RAISE EXCEPTION
      'Mergin resource cannot commit before its exact operation is DB-finalized';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER rockdev_mergin_account_provisioning_operation_closure
AFTER INSERT OR UPDATE ON rockdev.mergin_account_projections
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION rockdev.validate_mergin_deferred_resource_operation_closure(
  'provisioning_operation_id',
  'provisioning_audit_event_id',
  'revocation_audit_event_id'
);
CREATE CONSTRAINT TRIGGER rockdev_mergin_account_revocation_operation_closure
AFTER INSERT OR UPDATE ON rockdev.mergin_account_projections
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION rockdev.validate_mergin_deferred_resource_operation_closure(
  'revocation_operation_id',
  'revocation_audit_event_id'
);
CREATE CONSTRAINT TRIGGER rockdev_mergin_project_registration_operation_closure
AFTER INSERT OR UPDATE ON rockdev.mergin_projects
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION rockdev.validate_mergin_deferred_resource_operation_closure(
  'registration_operation_id',
  'registration_audit_event_id',
  'disable_audit_event_id'
);
CREATE CONSTRAINT TRIGGER rockdev_mergin_membership_grant_operation_closure
AFTER INSERT OR UPDATE ON rockdev.mergin_project_memberships
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION rockdev.validate_mergin_deferred_resource_operation_closure(
  'grant_operation_id',
  'grant_audit_event_id'
);
CREATE CONSTRAINT TRIGGER rockdev_mergin_membership_revocation_operation_closure
AFTER INSERT OR UPDATE ON rockdev.mergin_project_memberships
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION rockdev.validate_mergin_deferred_resource_operation_closure(
  'revocation_operation_id',
  'revocation_audit_event_id'
);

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
     OR NEW.registration_operation_id IS NULL THEN
    RAISE EXCEPTION
      'Mergin projects require a sealed registration operation and no activation evidence';
  END IF;
  IF NEW.disabled_at IS NULL THEN
    IF NEW.disabled_by_user_id IS NOT NULL
       OR NEW.disable_reason IS NOT NULL
       OR NEW.disable_audit_event_id IS NOT NULL THEN
      RAISE EXCEPTION 'new Mergin project registration has partial disablement evidence';
    END IF;
    PERFORM rockdev.require_mergin_provisioning_admin(NEW.registrar_user_id);
  ELSE
    IF NEW.disabled_by_user_id IS DISTINCT FROM NEW.registrar_user_id
       OR NEW.disable_reason IS NULL
       OR NEW.disable_audit_event_id IS NULL THEN
      RAISE EXCEPTION
        'initially disabled Mergin project registration has incomplete recovery evidence';
    END IF;
    PERFORM rockdev.require_mergin_retirement_admin(NEW.registrar_user_id);
  END IF;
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
      AND (
        NEW.disabled_at IS NULL
        OR (
          event.detail ->> 'recoveryMode' = 'LEDGER_COMPENSATION_V1'
          AND event.detail ->> 'provisioningOperationId' =
            NEW.registration_operation_id::text
          AND event.detail ->> 'observedVersion' ~ '^v(0|[1-9][0-9]*)$'
          AND event.detail ->> 'observedFileCount' ~ '^(0|[1-9][0-9]*)$'
          AND event.detail ->> 'observedFilesSha256' ~ '^[0-9a-f]{64}$'
        )
      )
  ) THEN
    RAISE EXCEPTION 'Mergin project registration lacks its exact authorization audit';
  END IF;
  IF NEW.disabled_at IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM audit.events AS disabled_event
    JOIN audit.events AS registered_event
      ON registered_event.id = NEW.registration_audit_event_id
    WHERE disabled_event.id = NEW.disable_audit_event_id
      AND disabled_event.actor_user_id = NEW.disabled_by_user_id
      AND disabled_event.action = 'rockdev.mergin.project.disabled'
      AND disabled_event.target_type = 'rockdev.mergin_project'
      AND disabled_event.target_id = NEW.id
      AND disabled_event.detail ->> 'providerNamespace' = NEW.provider_namespace
      AND disabled_event.detail ->> 'upstreamProjectId' = NEW.upstream_project_id::text
      AND disabled_event.detail ->> 'projectPath' = NEW.project_path
      AND disabled_event.detail ->> 'reason' = NEW.disable_reason
      AND disabled_event.detail ->> 'recoveryMode' = 'LEDGER_COMPENSATION_V1'
      AND disabled_event.detail ->> 'provisioningOperationId' =
        NEW.registration_operation_id::text
      AND disabled_event.detail ->> 'observedVersion' =
          registered_event.detail ->> 'observedVersion'
      AND disabled_event.detail ->> 'observedFileCount' =
          registered_event.detail ->> 'observedFileCount'
      AND disabled_event.detail ->> 'observedFilesSha256' =
          registered_event.detail ->> 'observedFilesSha256'
  ) THEN
    RAISE EXCEPTION
      'initially disabled Mergin project registration lacks its exact disablement audit';
  END IF;
  PERFORM rockdev.require_mergin_resource_operation(
    NEW.registration_operation_id,
    'PROJECT_CREATE',
    NEW.provider_namespace,
    CASE WHEN NEW.disabled_at IS NULL THEN 'APPLIED' ELSE 'COMPENSATED' END,
    NULL,
    NEW.id,
    NULL,
    NEW.upstream_project_id,
    CASE
      WHEN NEW.disabled_at IS NULL THEN NEW.registration_audit_event_id
      ELSE NEW.disable_audit_event_id
    END,
    CASE
      WHEN NEW.disabled_at IS NULL THEN NEW.registrar_user_id
      ELSE NEW.disabled_by_user_id
    END
  );
  RETURN NEW;
END;
$$;

DROP FUNCTION rockdev.register_mergin_project(text, text, uuid, text, text, uuid, boolean);

CREATE FUNCTION rockdev.register_mergin_project(
  target_project_id text,
  target_provider_namespace text,
  target_upstream_project_id uuid,
  target_project_path text,
  target_field_schema_version text,
  target_registrar_user_id uuid,
  target_operation_id bigint,
  target_enabled boolean DEFAULT false
)
RETURNS text
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  existing_project rockdev.mergin_projects%ROWTYPE;
  target_operation rockdev.mergin_provisioning_operations%ROWTYPE;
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
  target_operation := rockdev.require_mergin_verified_operation(
    target_operation_id, 'PROJECT_CREATE', target_provider_namespace,
    target_registrar_user_id
  );
  IF target_operation.outcome IS DISTINCT FROM 'APPLIED'
     OR target_operation.intent ->> 'localProjectId' IS DISTINCT FROM target_project_id
     OR target_operation.intent ->> 'providerNamespace' IS DISTINCT FROM target_provider_namespace
     OR target_operation.intent ->> 'projectPath' IS DISTINCT FROM target_project_path
     OR target_operation.intent ->> 'fieldSchemaVersion' IS DISTINCT FROM target_field_schema_version
     OR target_operation.ce_evidence ->> 'upstreamProjectId' IS DISTINCT FROM
        target_upstream_project_id::text
     OR target_operation.ce_evidence ->> 'projectPath' IS DISTINCT FROM target_project_path
     OR target_operation.ce_evidence ->> 'public' IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'Mergin project registration conflicts with verified operation intent';
  END IF;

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
       AND target_operation.status = 'DB_FINALIZED'
       AND target_operation.resource_audit_event_id =
           existing_project.registration_audit_event_id THEN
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
      'enabled', false,
      'provisioningOperationId', target_operation.id
    )
  ) RETURNING id INTO registration_event_id;

  INSERT INTO rockdev.mergin_projects (
    id, provider_namespace, upstream_project_id, registrar_user_id,
    registration_audit_event_id, registration_operation_id,
    project_path, field_schema_version, enabled
  ) VALUES (
    target_project_id, target_provider_namespace, target_upstream_project_id,
    target_registrar_user_id, registration_event_id, target_operation.id,
    target_project_path,
    target_field_schema_version, false
  );
  PERFORM rockdev.finalize_mergin_provisioning_operation(
    target_operation.id, registration_event_id, target_registrar_user_id
  );
  RETURN target_project_id;
END;
$$;

CREATE FUNCTION rockdev.register_disabled_mergin_project(
  target_project_id text,
  target_provider_namespace text,
  target_upstream_project_id uuid,
  target_project_path text,
  target_field_schema_version text,
  target_registrar_user_id uuid,
  target_reason text,
  target_observed_version text,
  target_observed_file_count integer,
  target_observed_files_sha256 text,
  target_operation_id bigint
)
RETURNS text
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  existing_project rockdev.mergin_projects%ROWTYPE;
  registration_event_id bigint;
  disable_event_id bigint;
  registration_lock_key text;
  target_operation rockdev.mergin_provisioning_operations%ROWTYPE;
BEGIN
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
     OR target_field_schema_version IS DISTINCT FROM btrim(target_field_schema_version)
     OR target_reason IS NULL
     OR length(target_reason) NOT BETWEEN 1 AND 1000
     OR target_reason IS DISTINCT FROM btrim(target_reason)
     OR target_observed_version IS NULL
     OR target_observed_version !~ '^v(0|[1-9][0-9]*)$'
     OR target_observed_file_count IS NULL OR target_observed_file_count < 0
     OR target_observed_files_sha256 IS NULL
     OR target_observed_files_sha256 !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'invalid initially disabled Mergin project registration';
  END IF;
  PERFORM rockdev.require_mergin_retirement_admin(target_registrar_user_id);
  target_operation := rockdev.require_mergin_verified_operation(
    target_operation_id,
    'PROJECT_CREATE',
    target_provider_namespace,
    target_registrar_user_id
  );
  IF target_operation.outcome IS DISTINCT FROM 'COMPENSATED'
     OR target_operation.target_project_id IS DISTINCT FROM target_project_id
     OR target_operation.intent ->> 'projectPath' IS DISTINCT FROM target_project_path
     OR target_operation.intent ->> 'fieldSchemaVersion' IS DISTINCT FROM
       target_field_schema_version
     OR target_operation.intent ->> 'compensationReason' IS DISTINCT FROM target_reason
     OR coalesce(
       target_operation.compensated_ce_evidence,
       target_operation.ce_evidence
     ) ->> 'upstreamProjectId' IS DISTINCT FROM target_upstream_project_id::text
     OR coalesce(
       target_operation.compensated_ce_evidence,
       target_operation.ce_evidence
     ) ->> 'version' IS DISTINCT FROM target_observed_version
     OR coalesce(
       target_operation.compensated_ce_evidence,
       target_operation.ce_evidence
     ) ->> 'fileCount' IS DISTINCT FROM target_observed_file_count::text
     OR coalesce(
       target_operation.compensated_ce_evidence,
       target_operation.ce_evidence
     ) ->> 'filesSha256' IS DISTINCT FROM target_observed_files_sha256
     OR coalesce(
       target_operation.compensated_ce_evidence,
       target_operation.ce_evidence
     ) ->> 'ownerOnly' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'initially disabled project conflicts with compensated operation';
  END IF;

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
       AND NOT existing_project.enabled
       AND existing_project.disable_reason = target_reason
       AND existing_project.registration_operation_id IS NOT DISTINCT FROM target_operation_id
       AND EXISTS (
         SELECT 1 FROM audit.events AS event
         WHERE event.id = existing_project.registration_audit_event_id
           AND event.detail ->> 'recoveryMode' = 'LEDGER_COMPENSATION_V1'
           AND event.detail ->> 'observedVersion' = target_observed_version
           AND event.detail ->> 'observedFileCount' = target_observed_file_count::text
           AND event.detail ->> 'observedFilesSha256' = target_observed_files_sha256
       ) THEN
      RETURN existing_project.id;
    END IF;
    RAISE EXCEPTION
      'initially disabled Mergin project conflicts with immutable recovery evidence';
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
      'enabled', false,
      'recoveryMode', 'LEDGER_COMPENSATION_V1',
      'provisioningOperationId', target_operation_id,
      'observedVersion', target_observed_version,
      'observedFileCount', target_observed_file_count,
      'observedFilesSha256', target_observed_files_sha256
    )
  ) RETURNING id INTO registration_event_id;

  INSERT INTO audit.events (
    actor_user_id, action, target_type, target_id, detail
  ) VALUES (
    target_registrar_user_id,
    'rockdev.mergin.project.disabled',
    'rockdev.mergin_project',
    target_project_id,
    jsonb_build_object(
      'providerNamespace', target_provider_namespace,
      'upstreamProjectId', target_upstream_project_id,
      'projectPath', target_project_path,
      'reason', target_reason,
      'recoveryMode', 'LEDGER_COMPENSATION_V1',
      'provisioningOperationId', target_operation_id,
      'observedVersion', target_observed_version,
      'observedFileCount', target_observed_file_count,
      'observedFilesSha256', target_observed_files_sha256
    )
  ) RETURNING id INTO disable_event_id;

  INSERT INTO rockdev.mergin_projects (
    id, provider_namespace, upstream_project_id, registrar_user_id,
    registration_audit_event_id, registration_operation_id,
    project_path, field_schema_version, enabled,
    disabled_at, disabled_by_user_id, disable_reason, disable_audit_event_id
  ) VALUES (
    target_project_id, target_provider_namespace, target_upstream_project_id,
    target_registrar_user_id, registration_event_id, target_operation_id,
    target_project_path,
    target_field_schema_version, false, clock_timestamp(),
    target_registrar_user_id, target_reason, disable_event_id
  );
  PERFORM rockdev.finalize_mergin_provisioning_operation(
    target_operation_id,
    disable_event_id,
    target_registrar_user_id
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
  IF NEW.mergin_username IS DISTINCT FROM
       rockdev.mergin_username_for_user(NEW.user_id)
     OR NOT EXISTS (
       SELECT 1
       FROM iam.users AS target_user
       WHERE target_user.id = NEW.user_id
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
  IF NEW.active THEN
    PERFORM rockdev.require_mergin_provisioning_admin(NEW.provisioned_by_user_id);
    PERFORM rockdev.require_mergin_account_access(NEW.user_id);
    IF NEW.revoked_at IS NOT NULL
       OR NEW.revoked_by_user_id IS NOT NULL
       OR NEW.revocation_reason IS NOT NULL
       OR NEW.revocation_audit_event_id IS NOT NULL
       OR NEW.revocation_operation_id IS NOT NULL
       OR NEW.provisioning_operation_id IS NULL THEN
      RAISE EXCEPTION 'active Mergin account projection has disablement evidence';
    END IF;
    PERFORM rockdev.require_mergin_resource_operation(
      NEW.provisioning_operation_id,
      'ACCOUNT_CREATE',
      NEW.provider_namespace,
      'APPLIED',
      NEW.user_id,
      NULL,
      NEW.upstream_user_id,
      NULL,
      NEW.provisioning_audit_event_id,
      NEW.provisioned_by_user_id
    );
  ELSE
    PERFORM rockdev.require_mergin_retirement_admin(NEW.provisioned_by_user_id);
    IF NEW.revoked_at IS NULL
       OR NEW.revoked_by_user_id IS DISTINCT FROM NEW.provisioned_by_user_id
       OR NEW.revocation_reason IS NULL
       OR NEW.revocation_audit_event_id IS NULL
       OR NEW.provisioning_operation_id IS NULL
       OR NEW.revocation_operation_id IS DISTINCT FROM NEW.provisioning_operation_id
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
           AND event.detail ->> 'recoveryMode' = 'LEDGER_COMPENSATION_V1'
           AND event.detail ->> 'provisioningOperationId' =
             NEW.provisioning_operation_id::text
       ) THEN
      RAISE EXCEPTION
        'initially disabled Mergin account projection lacks its exact recovery audit';
    END IF;
    PERFORM rockdev.require_mergin_resource_operation(
      NEW.provisioning_operation_id,
      'ACCOUNT_CREATE',
      NEW.provider_namespace,
      'COMPENSATED',
      NEW.user_id,
      NULL,
      NEW.upstream_user_id,
      NULL,
      NEW.revocation_audit_event_id,
      NEW.revoked_by_user_id
    );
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
     OR NEW.provisioning_operation_id IS DISTINCT FROM OLD.provisioning_operation_id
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
     OR NEW.revocation_operation_id IS NULL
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
  PERFORM rockdev.require_mergin_retirement_admin(NEW.revoked_by_user_id);
  PERFORM rockdev.require_mergin_resource_operation(
    NEW.revocation_operation_id,
    'ACCOUNT_DISABLE',
    NEW.provider_namespace,
    'APPLIED',
    NEW.user_id,
    NULL,
    NEW.upstream_user_id,
    NULL,
    NEW.revocation_audit_event_id,
    NEW.revoked_by_user_id
  );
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
  target_actor_user_id uuid,
  target_operation_id bigint
)
RETURNS text
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  target_username text := rockdev.mergin_username_for_user(target_user_id);
  existing_account rockdev.mergin_account_projections%ROWTYPE;
  target_operation rockdev.mergin_provisioning_operations%ROWTYPE;
  provisioning_event_id bigint;
BEGIN
  IF target_provider_namespace IS NULL
     OR length(target_provider_namespace) NOT BETWEEN 1 AND 255
     OR target_provider_namespace IS DISTINCT FROM btrim(target_provider_namespace)
     OR target_upstream_user_id IS NULL OR target_upstream_user_id <= 0
     OR target_credential_secret_ref IS NULL
     OR length(target_credential_secret_ref) NOT BETWEEN 10 AND 1000
     OR target_credential_secret_ref !~
        '^secret://[A-Za-z0-9][A-Za-z0-9._-]{0,62}(/[A-Za-z0-9][A-Za-z0-9._-]{0,127})+$' THEN
    RAISE EXCEPTION 'invalid Mergin account projection identity';
  END IF;
  PERFORM rockdev.require_mergin_provisioning_admin(target_actor_user_id);
  PERFORM rockdev.require_mergin_account_access(target_user_id);
  target_operation := rockdev.require_mergin_verified_operation(
    target_operation_id, 'ACCOUNT_CREATE', target_provider_namespace,
    target_actor_user_id
  );
  IF target_operation.outcome IS DISTINCT FROM 'APPLIED'
     OR target_operation.intent ->> 'topomareUserId' IS DISTINCT FROM target_user_id::text
     OR target_operation.intent ->> 'providerNamespace' IS DISTINCT FROM target_provider_namespace
     OR target_operation.intent ->> 'merginUsername' IS DISTINCT FROM target_username
     OR target_operation.intent ->> 'credentialSecretRef' IS DISTINCT FROM target_credential_secret_ref
     OR target_operation.ce_evidence ->> 'upstreamUserId' IS DISTINCT FROM target_upstream_user_id::text
     OR target_operation.ce_evidence ->> 'merginUsername' IS DISTINCT FROM target_username
     OR target_operation.ce_evidence ->> 'active' IS DISTINCT FROM 'true'
     OR target_operation.ce_evidence ->> 'isAdmin' IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'Mergin account projection conflicts with verified operation intent';
  END IF;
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
       AND existing_account.active
       AND target_operation.status = 'DB_FINALIZED'
       AND target_operation.resource_audit_event_id =
           existing_account.provisioning_audit_event_id THEN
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
      'usernameMethod', 'TOPOMARE_UUID_V1',
      'provisioningOperationId', target_operation.id
    )
  ) RETURNING id INTO provisioning_event_id;

  INSERT INTO rockdev.mergin_account_projections (
    user_id, provider_namespace, upstream_user_id, mergin_username,
    credential_secret_ref, provisioned_by_user_id,
    provisioning_audit_event_id, provisioning_operation_id
  ) VALUES (
    target_user_id, target_provider_namespace, target_upstream_user_id,
    target_username, target_credential_secret_ref, target_actor_user_id,
    provisioning_event_id, target_operation.id
  );
  PERFORM rockdev.finalize_mergin_provisioning_operation(
    target_operation.id, provisioning_event_id, target_actor_user_id
  );
  RETURN target_username;
END;
$$;

CREATE FUNCTION rockdev.apply_disabled_mergin_account_projection(
  target_user_id uuid,
  target_provider_namespace text,
  target_upstream_user_id bigint,
  target_credential_secret_ref text,
  target_actor_user_id uuid,
  target_reason text,
  target_operation_id bigint
)
RETURNS text
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  target_username text := rockdev.mergin_username_for_user(target_user_id);
  existing_account rockdev.mergin_account_projections%ROWTYPE;
  provisioning_event_id bigint;
  revocation_event_id bigint;
  target_operation rockdev.mergin_provisioning_operations%ROWTYPE;
BEGIN
  IF target_provider_namespace IS NULL
     OR length(target_provider_namespace) NOT BETWEEN 1 AND 255
     OR target_provider_namespace IS DISTINCT FROM btrim(target_provider_namespace)
     OR target_upstream_user_id IS NULL OR target_upstream_user_id <= 0
     OR target_credential_secret_ref IS NULL
     OR length(target_credential_secret_ref) NOT BETWEEN 10 AND 1000
     OR target_credential_secret_ref !~
        '^secret://[A-Za-z0-9][A-Za-z0-9._-]{0,62}(/[A-Za-z0-9][A-Za-z0-9._-]{0,127})+$'
     OR target_reason IS NULL
     OR length(btrim(target_reason)) NOT BETWEEN 1 AND 1000
     OR target_reason IS DISTINCT FROM btrim(target_reason) THEN
    RAISE EXCEPTION 'invalid initially disabled Mergin account projection';
  END IF;
  PERFORM rockdev.require_mergin_retirement_admin(target_actor_user_id);
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('rockdev.mergin-account:' || target_user_id::text, 0)
  );

  target_operation := rockdev.require_mergin_verified_operation(
    target_operation_id,
    'ACCOUNT_CREATE',
    target_provider_namespace,
    target_actor_user_id
  );
  IF target_operation.outcome IS DISTINCT FROM 'COMPENSATED'
     OR target_operation.target_user_id IS DISTINCT FROM target_user_id
     OR target_operation.intent ->> 'credentialSecretRef' IS DISTINCT FROM
       target_credential_secret_ref
     OR target_operation.intent ->> 'compensationReason' IS DISTINCT FROM target_reason
     OR coalesce(
       target_operation.compensated_ce_evidence,
       target_operation.ce_evidence
     ) ->> 'upstreamUserId' IS DISTINCT FROM target_upstream_user_id::text
     OR coalesce(
       target_operation.compensated_ce_evidence,
       target_operation.ce_evidence
     ) ->> 'active' IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'initially disabled account conflicts with compensated operation';
  END IF;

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
       AND NOT existing_account.active
       AND existing_account.revocation_reason = target_reason
       AND existing_account.provisioning_operation_id IS NOT DISTINCT FROM target_operation_id
       AND existing_account.revocation_operation_id IS NOT DISTINCT FROM target_operation_id THEN
      RETURN target_username;
    END IF;
    RAISE EXCEPTION
      'initially disabled Mergin account projection conflicts with immutable evidence';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM iam.users WHERE id = target_user_id) THEN
    RAISE EXCEPTION 'initially disabled Mergin account target must be a Topomare user';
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
      'usernameMethod', 'TOPOMARE_UUID_V1',
      'recoveryMode', 'LEDGER_COMPENSATION_V1',
      'provisioningOperationId', target_operation_id
    )
  ) RETURNING id INTO provisioning_event_id;

  INSERT INTO audit.events (
    actor_user_id, action, target_type, target_id, detail
  ) VALUES (
    target_actor_user_id,
    'rockdev.mergin.account.disabled',
    'rockdev.mergin_account',
    target_user_id::text,
    jsonb_build_object(
      'providerNamespace', target_provider_namespace,
      'upstreamUserId', target_upstream_user_id,
      'merginUsername', target_username,
      'reason', target_reason,
      'recoveryMode', 'LEDGER_COMPENSATION_V1',
      'provisioningOperationId', target_operation_id
    )
  ) RETURNING id INTO revocation_event_id;

  INSERT INTO rockdev.mergin_account_projections (
    user_id, provider_namespace, upstream_user_id, mergin_username,
    credential_secret_ref, provisioned_by_user_id,
    provisioning_audit_event_id, provisioning_operation_id,
    active, revoked_at, revoked_by_user_id, revocation_reason,
    revocation_audit_event_id, revocation_operation_id
  ) VALUES (
    target_user_id, target_provider_namespace, target_upstream_user_id,
    target_username, target_credential_secret_ref, target_actor_user_id,
    provisioning_event_id, target_operation_id, false, clock_timestamp(),
    target_actor_user_id, target_reason, revocation_event_id, target_operation_id
  );
  PERFORM rockdev.finalize_mergin_provisioning_operation(
    target_operation_id,
    revocation_event_id,
    target_actor_user_id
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
  PERFORM rockdev.require_mergin_account_access(NEW.user_id);
  IF NEW.active IS DISTINCT FROM true
     OR NEW.revoked_at IS NOT NULL
     OR NEW.grant_operation_id IS NULL
     OR NEW.revocation_operation_id IS NOT NULL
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
         AND event.detail ->> 'providerNamespace' = project_provider_namespace
     ) THEN
    RAISE EXCEPTION 'Mergin project membership lacks its exact authorization audit';
  END IF;
  PERFORM rockdev.require_mergin_resource_operation(
    NEW.grant_operation_id,
    'MEMBERSHIP_GRANT',
    project_provider_namespace,
    'APPLIED',
    NEW.user_id,
    NEW.project_id,
    NEW.upstream_user_id,
    (SELECT upstream_project_id FROM rockdev.mergin_projects WHERE id = NEW.project_id),
    NEW.grant_audit_event_id,
    NEW.granted_by_user_id
  );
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
     OR NEW.grant_operation_id IS DISTINCT FROM OLD.grant_operation_id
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
     OR NEW.revocation_operation_id IS NULL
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
         AND event.detail ->> 'providerNamespace' = (
           SELECT provider_namespace FROM rockdev.mergin_projects
           WHERE id = NEW.project_id
         )
     ) THEN
    RAISE EXCEPTION 'Mergin project membership revocation lacks its exact authorization audit';
  END IF;
  PERFORM rockdev.require_mergin_retirement_admin(NEW.revoked_by_user_id);
  PERFORM rockdev.require_mergin_resource_operation(
    NEW.revocation_operation_id,
    'MEMBERSHIP_REVOKE',
    (SELECT provider_namespace FROM rockdev.mergin_projects WHERE id = NEW.project_id),
    'APPLIED',
    NEW.user_id,
    NEW.project_id,
    NEW.upstream_user_id,
    (SELECT upstream_project_id FROM rockdev.mergin_projects WHERE id = NEW.project_id),
    NEW.revocation_audit_event_id,
    NEW.revoked_by_user_id
  );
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
  target_actor_user_id uuid,
  target_operation_id bigint
)
RETURNS text
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  target_account rockdev.mergin_account_projections%ROWTYPE;
  target_project rockdev.mergin_projects%ROWTYPE;
  existing_membership rockdev.mergin_project_memberships%ROWTYPE;
  target_operation rockdev.mergin_provisioning_operations%ROWTYPE;
  grant_event_id bigint;
BEGIN
  IF target_role IS NULL
     OR target_role NOT IN ('writer', 'editor', 'reader') THEN
    RAISE EXCEPTION 'unsupported Mergin project membership role';
  END IF;
  PERFORM rockdev.require_mergin_provisioning_admin(target_actor_user_id);
  PERFORM rockdev.require_mergin_account_access(target_user_id);
  target_operation := rockdev.require_mergin_verified_operation(
    target_operation_id, 'MEMBERSHIP_GRANT',
    (SELECT provider_namespace FROM rockdev.mergin_projects WHERE id = target_project_id),
    target_actor_user_id
  );
  IF target_operation.outcome IS DISTINCT FROM 'APPLIED'
     OR target_operation.intent ->> 'localProjectId' IS DISTINCT FROM target_project_id
     OR target_operation.intent ->> 'topomareUserId' IS DISTINCT FROM target_user_id::text
     OR target_operation.intent ->> 'role' IS DISTINCT FROM target_role
     OR target_operation.ce_evidence ->> 'upstreamUserId' IS DISTINCT FROM
        target_upstream_user_id::text
     OR target_operation.ce_evidence ->> 'role' IS DISTINCT FROM target_role
     OR target_operation.ce_evidence ->> 'present' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'Mergin membership grant conflicts with verified operation intent';
  END IF;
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
       AND existing_membership.active
       AND target_operation.status = 'DB_FINALIZED'
       AND target_operation.resource_audit_event_id =
           existing_membership.grant_audit_event_id THEN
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
      'role', target_role,
      'providerNamespace', target_project.provider_namespace,
      'provisioningOperationId', target_operation.id
    )
  ) RETURNING id INTO grant_event_id;

  INSERT INTO rockdev.mergin_project_memberships (
    project_id, mergin_username, user_id, upstream_user_id, role,
    granted_by_user_id, grant_audit_event_id, grant_operation_id
  ) VALUES (
    target_project_id, target_account.mergin_username, target_user_id,
    target_upstream_user_id, target_role, target_actor_user_id, grant_event_id,
    target_operation.id
  );
  PERFORM rockdev.finalize_mergin_provisioning_operation(
    target_operation.id, grant_event_id, target_actor_user_id
  );
  RETURN target_account.mergin_username;
END;
$$;

CREATE FUNCTION rockdev.revoke_mergin_project_membership(
  target_project_id text,
  target_user_id uuid,
  target_actor_user_id uuid,
  target_reason text,
  target_operation_id bigint
)
RETURNS text
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  target_membership rockdev.mergin_project_memberships%ROWTYPE;
  target_operation rockdev.mergin_provisioning_operations%ROWTYPE;
  revocation_event_id bigint;
BEGIN
  IF target_reason IS NULL
     OR length(btrim(target_reason)) NOT BETWEEN 1 AND 1000
     OR target_reason IS DISTINCT FROM btrim(target_reason) THEN
    RAISE EXCEPTION 'Mergin membership revocation requires an exact non-empty reason';
  END IF;
  PERFORM rockdev.require_mergin_retirement_admin(target_actor_user_id);
  target_operation := rockdev.require_mergin_verified_operation(
    target_operation_id, 'MEMBERSHIP_REVOKE',
    (SELECT provider_namespace FROM rockdev.mergin_projects WHERE id = target_project_id),
    target_actor_user_id
  );
  IF target_operation.outcome IS DISTINCT FROM 'APPLIED'
     OR target_operation.intent ->> 'localProjectId' IS DISTINCT FROM target_project_id
     OR target_operation.intent ->> 'topomareUserId' IS DISTINCT FROM target_user_id::text
     OR target_operation.intent ->> 'reason' IS DISTINCT FROM target_reason
     OR target_operation.ce_evidence ->> 'present' IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'Mergin membership revocation conflicts with verified operation intent';
  END IF;
  SELECT * INTO target_membership
  FROM rockdev.mergin_project_memberships AS membership
  WHERE membership.project_id = target_project_id
    AND membership.user_id = target_user_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Mergin project membership was not found';
  END IF;
  IF NOT target_membership.active THEN
    IF target_membership.revocation_reason = target_reason
       AND target_operation.status = 'DB_FINALIZED'
       AND target_operation.resource_audit_event_id =
           target_membership.revocation_audit_event_id THEN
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
      'reason', target_reason,
      'providerNamespace', (
        SELECT provider_namespace
        FROM rockdev.mergin_projects
        WHERE id = target_project_id
      ),
      'provisioningOperationId', target_operation.id
    )
  ) RETURNING id INTO revocation_event_id;

  UPDATE rockdev.mergin_project_memberships
  SET active = false,
      revoked_at = clock_timestamp(),
      revoked_by_user_id = target_actor_user_id,
      revocation_reason = target_reason,
      revocation_audit_event_id = revocation_event_id,
      revocation_operation_id = target_operation.id
  WHERE project_id = target_project_id AND user_id = target_user_id;
  PERFORM rockdev.finalize_mergin_provisioning_operation(
    target_operation.id, revocation_event_id, target_actor_user_id
  );
  RETURN target_membership.mergin_username;
END;
$$;

CREATE FUNCTION rockdev.disable_mergin_account_projection(
  target_user_id uuid,
  target_actor_user_id uuid,
  target_reason text,
  target_operation_id bigint
)
RETURNS text
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  target_account rockdev.mergin_account_projections%ROWTYPE;
  target_operation rockdev.mergin_provisioning_operations%ROWTYPE;
  revocation_event_id bigint;
BEGIN
  IF target_reason IS NULL
     OR length(btrim(target_reason)) NOT BETWEEN 1 AND 1000
     OR target_reason IS DISTINCT FROM btrim(target_reason) THEN
    RAISE EXCEPTION 'Mergin account disablement requires an exact non-empty reason';
  END IF;
  PERFORM rockdev.require_mergin_retirement_admin(target_actor_user_id);
  target_operation := rockdev.require_mergin_verified_operation(
    target_operation_id, 'ACCOUNT_DISABLE',
    (SELECT provider_namespace FROM rockdev.mergin_account_projections
     WHERE user_id = target_user_id),
    target_actor_user_id
  );
  IF target_operation.outcome IS DISTINCT FROM 'APPLIED'
     OR target_operation.intent ->> 'topomareUserId' IS DISTINCT FROM target_user_id::text
     OR target_operation.intent ->> 'reason' IS DISTINCT FROM target_reason
     OR target_operation.ce_evidence ->> 'active' IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'Mergin account disablement conflicts with verified operation intent';
  END IF;
  SELECT * INTO target_account
  FROM rockdev.mergin_account_projections AS account
  WHERE account.user_id = target_user_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Mergin account projection was not found';
  END IF;
  IF NOT target_account.active THEN
    IF target_account.revocation_reason = target_reason
       AND target_operation.status = 'DB_FINALIZED'
       AND target_operation.resource_audit_event_id =
           target_account.revocation_audit_event_id THEN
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
      'reason', target_reason,
      'provisioningOperationId', target_operation.id
    )
  ) RETURNING id INTO revocation_event_id;

  UPDATE rockdev.mergin_account_projections
  SET active = false,
      revoked_at = clock_timestamp(),
      revoked_by_user_id = target_actor_user_id,
      revocation_reason = target_reason,
      revocation_audit_event_id = revocation_event_id,
      revocation_operation_id = target_operation.id
  WHERE user_id = target_user_id;
  PERFORM rockdev.finalize_mergin_provisioning_operation(
    target_operation.id, revocation_event_id, target_actor_user_id
  );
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
     OR NEW.registration_operation_id IS DISTINCT FROM OLD.registration_operation_id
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
    PERFORM rockdev.require_mergin_retirement_admin(NEW.disabled_by_user_id);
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
  PERFORM rockdev.require_mergin_retirement_admin(target_actor_user_id);
  SELECT * INTO target_project
  FROM rockdev.mergin_projects AS project
  WHERE project.id = target_project_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Mergin project registration was not found';
  END IF;
  IF target_project.disabled_at IS NOT NULL THEN
    IF target_project.disable_reason = target_reason THEN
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
  rockdev.require_mergin_retirement_admin(uuid),
  rockdev.require_mergin_account_access(uuid),
  rockdev.require_mergin_current_admin(uuid),
  rockdev.mergin_jsonb_has_exact_keys(jsonb, text[]),
  rockdev.validate_mergin_origin(text),
  rockdev.validate_mergin_provisioning_manifest(jsonb, text, text, text),
  rockdev.validate_mergin_provisioning_operation_intent(text, jsonb, text),
  rockdev.mergin_manifest_is_retirement_only(jsonb),
  rockdev.validate_mergin_provisioning_operation_manifest(text, jsonb, jsonb, text, boolean),
  rockdev.validate_mergin_provisioning_operation_evidence(text, text, jsonb),
  rockdev.validate_mergin_provisioning_evidence_binding(text, jsonb, jsonb),
  rockdev.require_mergin_provisioning_run_operation_count(bigint, integer),
  rockdev.require_mergin_provisioning_run_operation_set(bigint, integer, text),
  rockdev.require_mergin_operation_transition_authority(text, text, uuid),
  rockdev.begin_mergin_provisioning_run(text, jsonb, text, text, integer, boolean, uuid),
  rockdev.plan_mergin_provisioning_operation(bigint, text, text, jsonb, uuid),
  rockdev.seal_mergin_provisioning_run(bigint, uuid),
  rockdev.verify_mergin_provisioning_run(bigint, uuid),
  rockdev.verify_mergin_provisioning_operation(bigint, text, jsonb, uuid),
  rockdev.require_mergin_operation_resource_finalization(bigint, bigint, uuid),
  rockdev.finalize_mergin_provisioning_operation(bigint, bigint, uuid),
  rockdev.finalize_compensated_mergin_provisioning_operation(bigint, uuid),
  rockdev.finalize_mergin_provisioning_run(bigint, uuid),
  rockdev.protect_mergin_provisioning_run(),
  rockdev.protect_mergin_provisioning_operation(),
  rockdev.reject_mergin_provisioning_ledger_truncate(),
  rockdev.require_mergin_verified_operation(bigint, text, text, uuid),
  rockdev.require_mergin_resource_operation(
    bigint, text, text, text, uuid, text, bigint, uuid, bigint, uuid
  ),
  rockdev.validate_mergin_deferred_resource_operation_closure(),
  rockdev.validate_mergin_project_registration_audit(),
  rockdev.protect_mergin_project_registration_identity(),
  rockdev.reject_mergin_project_registration_truncate(),
  rockdev.register_mergin_project(text, text, uuid, text, text, uuid, bigint, boolean),
  rockdev.register_disabled_mergin_project(
    text, text, uuid, text, text, uuid, text, text, integer, text, bigint
  ),
  rockdev.validate_mergin_account_projection_insert(),
  rockdev.protect_mergin_account_projection(),
  rockdev.reject_mergin_account_projection_truncate(),
  rockdev.apply_mergin_account_projection(uuid, text, bigint, text, uuid, bigint),
  rockdev.apply_disabled_mergin_account_projection(
    uuid, text, bigint, text, uuid, text, bigint
  ),
  rockdev.validate_mergin_membership_insert(),
  rockdev.protect_mergin_membership(),
  rockdev.reject_mergin_membership_truncate(),
  rockdev.apply_mergin_project_membership(text, uuid, bigint, text, uuid, bigint),
  rockdev.revoke_mergin_project_membership(text, uuid, uuid, text, bigint),
  rockdev.disable_mergin_account_projection(uuid, uuid, text, bigint),
  rockdev.activate_mergin_project(text, uuid),
  rockdev.disable_mergin_project(text, uuid, text)
FROM PUBLIC;

REVOKE ALL ON TABLE
  rockdev.mergin_provisioning_runs,
  rockdev.mergin_provisioning_operations
FROM PUBLIC;
REVOKE ALL ON SEQUENCE
  rockdev.mergin_provisioning_runs_id_seq,
  rockdev.mergin_provisioning_operations_id_seq
FROM PUBLIC;

COMMENT ON FUNCTION rockdev.mergin_username_for_user(uuid) IS
  'Derives the one immutable, opaque Mergin username keyed only to a Topomare UUID.';
COMMENT ON FUNCTION rockdev.apply_mergin_account_projection(uuid, text, bigint, text, uuid, bigint) IS
  'Operator-only audited binding of a verified CE account to one Topomare user.';
COMMENT ON FUNCTION rockdev.apply_disabled_mergin_account_projection(uuid, text, bigint, text, uuid, text, bigint) IS
  'Audited ledger compensation that persists an exact disabled CE account projection.';
COMMENT ON FUNCTION rockdev.apply_mergin_project_membership(text, uuid, bigint, text, uuid, bigint) IS
  'Operator-only audited binding of a verified CE project collaborator.';
COMMENT ON FUNCTION rockdev.revoke_mergin_project_membership(text, uuid, uuid, text, bigint) IS
  'One-way, reason-bearing revocation of a Mergin project membership projection.';
COMMENT ON FUNCTION rockdev.disable_mergin_account_projection(uuid, uuid, text, bigint) IS
  'One-way, reason-bearing disablement after every projected membership is revoked.';
COMMENT ON FUNCTION rockdev.activate_mergin_project(text, uuid) IS
  'Activates a fully provisioned Mergin project registration with an immutable audit.';
COMMENT ON FUNCTION rockdev.disable_mergin_project(text, uuid, text) IS
  'One-way, reason-bearing disablement of a Mergin project registration.';
