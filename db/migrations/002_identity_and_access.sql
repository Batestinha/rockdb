CREATE TYPE iam.principal_kind AS ENUM ('USER', 'GROUP', 'SERVICE');
CREATE TYPE iam.account_status AS ENUM ('UNCLAIMED', 'PENDING', 'ACTIVE', 'SUSPENDED');
CREATE TYPE iam.grant_effect AS ENUM ('ALLOW', 'DENY');

CREATE TABLE iam.principals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind iam.principal_kind NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE iam.users (
  id uuid PRIMARY KEY REFERENCES iam.principals(id) ON DELETE RESTRICT,
  status iam.account_status NOT NULL DEFAULT 'UNCLAIMED',
  display_name text NOT NULL CHECK (length(btrim(display_name)) BETWEEN 1 AND 240),
  locale text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TRIGGER iam_users_touch_updated_at
BEFORE UPDATE ON iam.users
FOR EACH ROW EXECUTE FUNCTION platform.touch_updated_at();

CREATE TABLE iam.groups (
  id uuid PRIMARY KEY REFERENCES iam.principals(id) ON DELETE RESTRICT,
  key text NOT NULL UNIQUE CHECK (key ~ '^[a-z0-9][a-z0-9._-]*$'),
  label text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 240),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE iam.group_memberships (
  group_id uuid NOT NULL REFERENCES iam.groups(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES iam.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (group_id, user_id)
);

CREATE TABLE iam.external_identities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES iam.users(id) ON DELETE RESTRICT,
  provider text NOT NULL CHECK (provider ~ '^[a-z0-9][a-z0-9._-]*$'),
  provider_namespace text NOT NULL CHECK (length(provider_namespace) BETWEEN 1 AND 1_000),
  provider_subject text NOT NULL CHECK (length(provider_subject) BETWEEN 1 AND 512),
  verified_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (provider, provider_namespace, provider_subject),
  UNIQUE (user_id, provider, provider_namespace)
);

CREATE TABLE iam.applications (
  key text PRIMARY KEY CHECK (key ~ '^[a-z0-9][a-z0-9._-]*$'),
  label text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 120),
  launch_url text,
  enabled boolean NOT NULL DEFAULT false,
  auto_redirect_eligible boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (launch_url IS NULL OR launch_url ~ '^https?://')
);

CREATE TRIGGER iam_applications_touch_updated_at
BEFORE UPDATE ON iam.applications
FOR EACH ROW EXECUTE FUNCTION platform.touch_updated_at();

CREATE TABLE iam.permissions (
  key text PRIMARY KEY CHECK (key ~ '^[a-z0-9][a-z0-9._-]*$'),
  description text NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 500)
);

CREATE TABLE iam.roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_key text NOT NULL REFERENCES iam.applications(key) ON DELETE RESTRICT,
  key text NOT NULL CHECK (key ~ '^[a-z0-9][a-z0-9._-]*$'),
  label text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 120),
  description text NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 500),
  UNIQUE (application_key, key)
);

CREATE TABLE iam.role_permissions (
  role_id uuid NOT NULL REFERENCES iam.roles(id) ON DELETE CASCADE,
  permission_key text NOT NULL REFERENCES iam.permissions(key) ON DELETE RESTRICT,
  PRIMARY KEY (role_id, permission_key)
);

CREATE TABLE iam.role_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  principal_id uuid NOT NULL REFERENCES iam.principals(id) ON DELETE CASCADE,
  role_id uuid NOT NULL REFERENCES iam.roles(id) ON DELETE CASCADE,
  resource_type text,
  resource_id text,
  effect iam.grant_effect NOT NULL DEFAULT 'ALLOW',
  source text NOT NULL CHECK (length(source) BETWEEN 1 AND 240),
  expires_at timestamptz,
  created_by uuid REFERENCES iam.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((resource_type IS NULL) = (resource_id IS NULL)),
  CHECK (resource_type IS NULL OR resource_type ~ '^[a-z0-9][a-z0-9._-]*$')
);

CREATE UNIQUE INDEX iam_role_grants_unique_global
ON iam.role_grants (principal_id, role_id, effect, source)
WHERE resource_type IS NULL;

CREATE UNIQUE INDEX iam_role_grants_unique_resource
ON iam.role_grants (principal_id, role_id, resource_type, resource_id, effect, source)
WHERE resource_type IS NOT NULL;

CREATE INDEX iam_role_grants_principal_idx ON iam.role_grants (principal_id);
CREATE INDEX iam_role_grants_expiry_idx ON iam.role_grants (expires_at) WHERE expires_at IS NOT NULL;

CREATE TABLE iam.permission_overrides (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  principal_id uuid NOT NULL REFERENCES iam.principals(id) ON DELETE CASCADE,
  application_key text NOT NULL REFERENCES iam.applications(key) ON DELETE CASCADE,
  permission_key text NOT NULL REFERENCES iam.permissions(key) ON DELETE CASCADE,
  resource_type text,
  resource_id text,
  effect iam.grant_effect NOT NULL,
  source text NOT NULL CHECK (length(source) BETWEEN 1 AND 240),
  expires_at timestamptz,
  created_by uuid REFERENCES iam.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((resource_type IS NULL) = (resource_id IS NULL)),
  CHECK (resource_type IS NULL OR resource_type ~ '^[a-z0-9][a-z0-9._-]*$')
);

CREATE UNIQUE INDEX iam_permission_overrides_unique_global
ON iam.permission_overrides (principal_id, application_key, permission_key, effect, source)
WHERE resource_type IS NULL;

CREATE UNIQUE INDEX iam_permission_overrides_unique_resource
ON iam.permission_overrides (principal_id, application_key, permission_key, resource_type, resource_id, effect, source)
WHERE resource_type IS NOT NULL;

CREATE TABLE audit.events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_user_id uuid REFERENCES iam.users(id) ON DELETE SET NULL,
  actor_service text,
  action text NOT NULL CHECK (action ~ '^[a-z0-9][a-z0-9._-]*$'),
  target_type text NOT NULL CHECK (target_type ~ '^[a-z0-9][a-z0-9._-]*$'),
  target_id text NOT NULL CHECK (length(target_id) BETWEEN 1 AND 512),
  request_id uuid,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((actor_user_id IS NOT NULL) OR (actor_service IS NOT NULL))
);

CREATE INDEX audit_events_target_idx ON audit.events (target_type, target_id, occurred_at DESC);
CREATE INDEX audit_events_actor_idx ON audit.events (actor_user_id, occurred_at DESC)
WHERE actor_user_id IS NOT NULL;
