DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM iam.identity_migration_ledgers) THEN
    RAISE EXCEPTION
      'identity migration receipt table must be empty before applying migration 016';
  END IF;
END;
$$;

ALTER TABLE iam.identity_migration_ledgers
  ADD COLUMN operator_console_owner_user_id uuid NOT NULL,
  ADD COLUMN capture_epoch_sha256 text NOT NULL
    CHECK (capture_epoch_sha256 ~ '^[a-f0-9]{64}$'),
  ADD COLUMN operator_mapping_sha256 text NOT NULL
    CHECK (operator_mapping_sha256 ~ '^[a-f0-9]{64}$'),
  ADD COLUMN reconciliation_report_sha256 text NOT NULL
    CHECK (reconciliation_report_sha256 ~ '^[a-f0-9]{64}$'),
  ADD COLUMN join_token_algorithm text NOT NULL
    CHECK (join_token_algorithm = 'HMAC-SHA-256'),
  ADD COLUMN join_token_domain text NOT NULL
    CHECK (
      join_token_domain = 'topomare.identity-migration.wabp-piwigo-join.v1'
    ),
  ADD CONSTRAINT identity_migration_ledgers_operator_owner_fk
    FOREIGN KEY (operator_console_owner_user_id)
    REFERENCES iam.users(id)
    ON DELETE RESTRICT
    DEFERRABLE INITIALLY DEFERRED;

COMMENT ON COLUMN iam.identity_migration_ledgers.operator_mapping_sha256 IS
  'Digest of the explicit private operator mapping and cutover decisions consumed by the composer.';

COMMENT ON COLUMN iam.identity_migration_ledgers.capture_epoch_sha256 IS
  'Digest of the operator-approved coordinated-freeze manifest shared by every source snapshot.';

COMMENT ON COLUMN iam.identity_migration_ledgers.reconciliation_report_sha256 IS
  'Digest of the private deterministic reconciliation report bound into the signed ledger.';
