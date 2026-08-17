CREATE TABLE iam.identity_migration_ledgers (
  singleton_slot smallint PRIMARY KEY DEFAULT 1 CHECK (singleton_slot = 1),
  ledger_version smallint NOT NULL CHECK (ledger_version = 2),
  content_sha256 text NOT NULL UNIQUE
    CHECK (content_sha256 ~ '^[a-f0-9]{64}$'),
  signature_algorithm text NOT NULL CHECK (signature_algorithm = 'Ed25519'),
  signature_key_id text NOT NULL
    CHECK (signature_key_id ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,254}$'),
  public_key_spki_sha256 text NOT NULL
    CHECK (public_key_spki_sha256 ~ '^[a-f0-9]{64}$'),
  signature_base64 text NOT NULL
    CHECK (signature_base64 ~ '^[A-Za-z0-9+/]{85}[AQgw]==$'),
  issuer text NOT NULL CHECK (
    length(issuer) BETWEEN 1 AND 1_000
    AND issuer = btrim(issuer)
    AND issuer ~ '^https://[^/@?#[:space:]]+/realms/[A-Za-z0-9][A-Za-z0-9._-]*$'
    AND issuer !~ ':443/realms/'
  ),
  generated_at timestamptz NOT NULL,
  oidc_enrollment_sha256 text NOT NULL
    CHECK (oidc_enrollment_sha256 ~ '^[a-f0-9]{64}$'),
  piwigo_evidence_sha256 text NOT NULL
    CHECK (piwigo_evidence_sha256 ~ '^[a-f0-9]{64}$'),
  wabp_evidence_sha256 text NOT NULL
    CHECK (wabp_evidence_sha256 ~ '^[a-f0-9]{64}$'),
  piwigo_provider_namespace text NOT NULL
    CHECK (piwigo_provider_namespace ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,254}$'),
  wabp_provider_namespace text NOT NULL
    CHECK (wabp_provider_namespace ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,254}$'),
  row_count integer NOT NULL CHECK (row_count > 0),
  plan_sha256 text NOT NULL CHECK (plan_sha256 ~ '^[a-f0-9]{64}$'),
  applied_audit_event_id bigint NOT NULL UNIQUE REFERENCES audit.events(id) ON DELETE RESTRICT,
  applied_transaction_id xid8 NOT NULL DEFAULT pg_current_xact_id(),
  UNIQUE (content_sha256, piwigo_provider_namespace),
  UNIQUE (content_sha256, wabp_provider_namespace),
  UNIQUE (content_sha256, piwigo_provider_namespace, applied_audit_event_id),
  UNIQUE (content_sha256, wabp_provider_namespace, applied_audit_event_id),
  applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

COMMENT ON TABLE iam.identity_migration_ledgers IS
  'Singleton proof of the signed, one-shot identity ledger applied to central IAM.';

CREATE TABLE iam.piwigo_user_links (
  provider_namespace text NOT NULL
    CHECK (provider_namespace ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,254}$'),
  provider_subject bigint NOT NULL
    CHECK (provider_subject > 0 AND provider_subject <= 9007199254740991),
  user_id uuid NOT NULL REFERENCES iam.users(id) ON DELETE RESTRICT,
  provenance text NOT NULL CHECK (provenance IN ('LEDGER', 'VERIFIED')),
  ledger_content_sha256 text,
  created_audit_event_id bigint NOT NULL REFERENCES audit.events(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (provider_namespace, provider_subject),
  UNIQUE (provider_namespace, user_id),
  CHECK ((provenance = 'LEDGER') = (ledger_content_sha256 IS NOT NULL)),
  FOREIGN KEY (ledger_content_sha256, provider_namespace)
    REFERENCES iam.identity_migration_ledgers(content_sha256, piwigo_provider_namespace)
    ON DELETE RESTRICT,
  FOREIGN KEY (ledger_content_sha256, provider_namespace, created_audit_event_id)
    REFERENCES iam.identity_migration_ledgers(
      content_sha256,
      piwigo_provider_namespace,
      applied_audit_event_id
    ) ON DELETE RESTRICT
);

COMMENT ON TABLE iam.piwigo_user_links IS
  'Immutable permanent projection from a namespaced Piwigo numeric user ID to an opaque Topomare user, created by the ledger import or a post-cutover verified workflow.';

CREATE TABLE iam.wabp_identity_links (
  provider_namespace text NOT NULL
    CHECK (provider_namespace ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,254}$'),
  provider_subject text NOT NULL
    CHECK (provider_subject ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,254}$'),
  user_id uuid NOT NULL REFERENCES iam.users(id) ON DELETE RESTRICT,
  provenance text NOT NULL CHECK (provenance IN ('LEDGER', 'VERIFIED')),
  ledger_content_sha256 text,
  created_audit_event_id bigint NOT NULL REFERENCES audit.events(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (provider_namespace, provider_subject),
  CHECK ((provenance = 'LEDGER') = (ledger_content_sha256 IS NOT NULL)),
  FOREIGN KEY (ledger_content_sha256, provider_namespace)
    REFERENCES iam.identity_migration_ledgers(content_sha256, wabp_provider_namespace)
    ON DELETE RESTRICT,
  FOREIGN KEY (ledger_content_sha256, provider_namespace, created_audit_event_id)
    REFERENCES iam.identity_migration_ledgers(
      content_sha256,
      wabp_provider_namespace,
      applied_audit_event_id
    ) ON DELETE RESTRICT
);

CREATE INDEX iam_wabp_identity_links_user_idx
ON iam.wabp_identity_links (user_id, provider_namespace);

COMMENT ON TABLE iam.wabp_identity_links IS
  'Immutable permanent projection from a namespaced stable WABP identity ID to an opaque Topomare user, created by the ledger import or a post-cutover verified workflow; this table permits many WABP subjects per user unlike generic external identities.';

CREATE FUNCTION iam.reject_identity_migration_receipt_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'identity migration receipts are immutable';
END;
$$;

CREATE FUNCTION iam.reject_identity_projection_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'identity projections are immutable';
END;
$$;

CREATE FUNCTION iam.validate_ledger_projection_insert()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.provenance = 'LEDGER' AND NOT EXISTS (
    SELECT 1
    FROM iam.identity_migration_ledgers AS ledgers
    WHERE ledgers.content_sha256 = NEW.ledger_content_sha256
      AND ledgers.applied_audit_event_id = NEW.created_audit_event_id
      AND ledgers.applied_transaction_id = pg_current_xact_id()
      AND (
        (TG_TABLE_NAME = 'piwigo_user_links'
          AND ledgers.piwigo_provider_namespace = NEW.provider_namespace)
        OR
        (TG_TABLE_NAME = 'wabp_identity_links'
          AND ledgers.wabp_provider_namespace = NEW.provider_namespace)
      )
  ) THEN
    RAISE EXCEPTION
      'ledger-origin identity projections must be created with their receipt transaction';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER identity_migration_ledgers_immutable
BEFORE UPDATE OR DELETE ON iam.identity_migration_ledgers
FOR EACH ROW EXECUTE FUNCTION iam.reject_identity_migration_receipt_mutation();

CREATE TRIGGER identity_migration_ledgers_reject_truncate
BEFORE TRUNCATE ON iam.identity_migration_ledgers
FOR EACH STATEMENT EXECUTE FUNCTION iam.reject_identity_migration_receipt_mutation();

CREATE TRIGGER piwigo_user_links_immutable
BEFORE UPDATE OR DELETE ON iam.piwigo_user_links
FOR EACH ROW EXECUTE FUNCTION iam.reject_identity_projection_mutation();

CREATE TRIGGER piwigo_user_links_validate_ledger_insert
BEFORE INSERT ON iam.piwigo_user_links
FOR EACH ROW EXECUTE FUNCTION iam.validate_ledger_projection_insert();

CREATE TRIGGER piwigo_user_links_reject_truncate
BEFORE TRUNCATE ON iam.piwigo_user_links
FOR EACH STATEMENT EXECUTE FUNCTION iam.reject_identity_projection_mutation();

CREATE TRIGGER wabp_identity_links_immutable
BEFORE UPDATE OR DELETE ON iam.wabp_identity_links
FOR EACH ROW EXECUTE FUNCTION iam.reject_identity_projection_mutation();

CREATE TRIGGER wabp_identity_links_validate_ledger_insert
BEFORE INSERT ON iam.wabp_identity_links
FOR EACH ROW EXECUTE FUNCTION iam.validate_ledger_projection_insert();

CREATE TRIGGER wabp_identity_links_reject_truncate
BEFORE TRUNCATE ON iam.wabp_identity_links
FOR EACH STATEMENT EXECUTE FUNCTION iam.reject_identity_projection_mutation();
