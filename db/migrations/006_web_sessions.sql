INSERT INTO iam.applications (key, label, auto_redirect_eligible, sort_order)
VALUES ('hub', 'Topomare', false, 0)
ON CONFLICT (key) DO NOTHING;

UPDATE iam.roles
SET description = 'Create locations, transition states, add photos, and draw topos'
WHERE application_key = 'rockdev' AND key = 'contributor';

CREATE TABLE iam.oidc_login_transactions (
  state_sha256 text PRIMARY KEY CHECK (state_sha256 ~ '^[a-f0-9]{64}$'),
  browser_nonce_sha256 text NOT NULL CHECK (browser_nonce_sha256 ~ '^[a-f0-9]{64}$'),
  application_key text NOT NULL REFERENCES iam.applications(key) ON DELETE CASCADE,
  request_origin text NOT NULL CHECK (request_origin ~ '^https?://'),
  code_verifier text NOT NULL CHECK (length(code_verifier) BETWEEN 43 AND 128),
  nonce text NOT NULL CHECK (length(nonce) BETWEEN 16 AND 255),
  return_to text NOT NULL CHECK (return_to ~ '^/[^/]' OR return_to = '/'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  CHECK (expires_at > created_at)
);

CREATE INDEX iam_oidc_login_expiry_idx ON iam.oidc_login_transactions (expires_at);

CREATE TABLE iam.web_sessions (
  session_sha256 text PRIMARY KEY CHECK (session_sha256 ~ '^[a-f0-9]{64}$'),
  csrf_sha256 text NOT NULL CHECK (csrf_sha256 ~ '^[a-f0-9]{64}$'),
  user_id uuid NOT NULL REFERENCES iam.users(id) ON DELETE CASCADE,
  external_identity_id uuid NOT NULL REFERENCES iam.external_identities(id) ON DELETE RESTRICT,
  application_key text NOT NULL REFERENCES iam.applications(key) ON DELETE CASCADE,
  request_origin text NOT NULL CHECK (request_origin ~ '^https?://'),
  oidc_session_id text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_seen_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  idle_expires_at timestamptz NOT NULL,
  absolute_expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  revocation_reason text,
  CHECK (idle_expires_at > created_at),
  CHECK (absolute_expires_at > created_at),
  CHECK (idle_expires_at <= absolute_expires_at),
  CHECK ((revoked_at IS NULL) = (revocation_reason IS NULL))
);

CREATE INDEX iam_web_sessions_user_idx ON iam.web_sessions (user_id, created_at DESC);
CREATE INDEX iam_web_sessions_expiry_idx ON iam.web_sessions (idle_expires_at, absolute_expires_at)
WHERE revoked_at IS NULL;
CREATE INDEX iam_web_sessions_oidc_sid_idx ON iam.web_sessions (oidc_session_id)
WHERE oidc_session_id IS NOT NULL AND revoked_at IS NULL;
