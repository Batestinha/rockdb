CREATE TYPE rockdev.mergin_poll_outcome AS ENUM (
  'UP_TO_DATE',
  'REPLAYED',
  'APPLIED',
  'APPLIED_WITH_QUARANTINE',
  'FAILED'
);

CREATE TABLE rockdev.mergin_poll_attempts (
  id uuid PRIMARY KEY,
  cycle_id uuid NOT NULL,
  project_id text NOT NULL REFERENCES rockdev.mergin_projects(id) ON DELETE RESTRICT,
  requested_version bigint NOT NULL CHECK (requested_version >= 0),
  worker_instance_id text NOT NULL
    CHECK (worker_instance_id ~ '^[a-z0-9][a-z0-9._-]{0,127}$'),
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  finalized_at timestamptz,
  outcome rockdev.mergin_poll_outcome,
  intake_batch_id uuid REFERENCES rockdev.intake_batches(id) ON DELETE RESTRICT,
  change_count integer CHECK (change_count IS NULL OR change_count >= 0),
  applied_count integer CHECK (applied_count IS NULL OR applied_count >= 0),
  quarantined_count integer CHECK (quarantined_count IS NULL OR quarantined_count >= 0),
  error_kind text CHECK (
    error_kind IS NULL OR error_kind ~ '^[A-Za-z][A-Za-z0-9]{0,127}$'
  ),
  error_code text CHECK (
    error_code IS NULL OR error_code ~ '^[a-z0-9][a-z0-9._-]{0,127}$'
  ),
  failure_fingerprint_sha256 text CHECK (
    failure_fingerprint_sha256 IS NULL
    OR failure_fingerprint_sha256 ~ '^[a-f0-9]{64}$'
  ),
  consecutive_failure_count integer NOT NULL DEFAULT 0
    CHECK (consecutive_failure_count >= 0),
  retry_not_before timestamptz,
  UNIQUE (cycle_id, project_id, requested_version),
  CHECK (
    (
      finalized_at IS NULL
      AND outcome IS NULL
      AND intake_batch_id IS NULL
      AND change_count IS NULL
      AND applied_count IS NULL
      AND quarantined_count IS NULL
      AND error_kind IS NULL
      AND error_code IS NULL
      AND failure_fingerprint_sha256 IS NULL
      AND consecutive_failure_count = 0
      AND retry_not_before IS NULL
    )
    OR
    (
      finalized_at IS NOT NULL
      AND outcome IS NOT NULL
      AND finalized_at >= started_at
      AND (
        (
          outcome = 'FAILED'
          AND intake_batch_id IS NULL
          AND change_count IS NULL
          AND applied_count IS NULL
          AND quarantined_count IS NULL
          AND error_kind IS NOT NULL
          AND error_code IS NOT NULL
          AND failure_fingerprint_sha256 IS NOT NULL
          AND consecutive_failure_count > 0
          AND retry_not_before IS NOT NULL
          AND retry_not_before >= finalized_at
        )
        OR
        (
          outcome <> 'FAILED'
          AND error_kind IS NULL
          AND error_code IS NULL
          AND failure_fingerprint_sha256 IS NULL
          AND consecutive_failure_count = 0
          AND retry_not_before IS NULL
          AND change_count IS NOT NULL
          AND applied_count IS NOT NULL
          AND quarantined_count IS NOT NULL
          AND change_count = applied_count + quarantined_count
          AND (
            (outcome = 'UP_TO_DATE' AND intake_batch_id IS NULL AND change_count = 0)
            OR
            (outcome <> 'UP_TO_DATE' AND intake_batch_id IS NOT NULL)
          )
        )
      )
    )
  )
);

CREATE INDEX rockdev_mergin_poll_attempts_project_history_idx
ON rockdev.mergin_poll_attempts (project_id, started_at DESC, id DESC);

CREATE INDEX rockdev_mergin_poll_attempts_retry_idx
ON rockdev.mergin_poll_attempts (retry_not_before, project_id)
WHERE outcome = 'FAILED';

CREATE FUNCTION rockdev.protect_mergin_poll_attempt()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Mergin poll attempt evidence cannot be deleted';
  END IF;
  IF OLD.finalized_at IS NOT NULL THEN
    RAISE EXCEPTION 'finalized Mergin poll attempt evidence is immutable';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.cycle_id IS DISTINCT FROM OLD.cycle_id
     OR NEW.project_id IS DISTINCT FROM OLD.project_id
     OR NEW.requested_version IS DISTINCT FROM OLD.requested_version
     OR NEW.worker_instance_id IS DISTINCT FROM OLD.worker_instance_id
     OR NEW.started_at IS DISTINCT FROM OLD.started_at THEN
    RAISE EXCEPTION 'Mergin poll attempt identity is immutable during finalization';
  END IF;
  IF NEW.finalized_at IS NULL OR NEW.outcome IS NULL THEN
    RAISE EXCEPTION 'Mergin poll attempt finalization must be atomic';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER rockdev_mergin_poll_attempt_evidence_immutable
BEFORE UPDATE OR DELETE ON rockdev.mergin_poll_attempts
FOR EACH ROW EXECUTE FUNCTION rockdev.protect_mergin_poll_attempt();

CREATE FUNCTION rockdev.reject_mergin_poll_attempt_truncate()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Mergin poll attempt evidence cannot be truncated';
END;
$$;

CREATE TRIGGER rockdev_mergin_poll_attempt_reject_truncate
BEFORE TRUNCATE ON rockdev.mergin_poll_attempts
FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_mergin_poll_attempt_truncate();

CREATE FUNCTION rockdev.validate_mergin_poll_attempt_batch()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.intake_batch_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM rockdev.intake_batches AS batch
    WHERE batch.id = NEW.intake_batch_id
      AND batch.project_id = NEW.project_id
      AND batch.project_version = NEW.requested_version
      AND batch.finalized_at IS NOT NULL
      AND batch.change_count = NEW.change_count
      AND batch.applied_count = NEW.applied_count
      AND batch.quarantined_count = NEW.quarantined_count
      AND (
        NEW.outcome = 'REPLAYED'
        OR batch.outcome::text = NEW.outcome::text
      )
  ) THEN
    RAISE EXCEPTION 'Mergin poll attempt does not match its exact finalized intake batch';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER rockdev_mergin_poll_attempt_exact_batch
BEFORE INSERT OR UPDATE ON rockdev.mergin_poll_attempts
FOR EACH ROW EXECUTE FUNCTION rockdev.validate_mergin_poll_attempt_batch();
