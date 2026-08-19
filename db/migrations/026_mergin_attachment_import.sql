-- The pre-026 outbox declaration trusted five client-supplied byte facts and
-- had no immutable historical-file or gateway receipt checkpoint. It was a
-- temporary pre-production guard, never an import ledger. Refuse to adopt or
-- reinterpret any row from that incomplete path.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM rockdev.photo_submissions
    WHERE source_kind = 'MERGIN'
  ) OR EXISTS (
    SELECT 1
    FROM rockdev.outbox
    WHERE topic = 'rockdev.mergin.photo.verification.requested'
  ) THEN
    RAISE EXCEPTION
      '026_mergin_attachment_import refuses pre-026 Mergin photo declarations; replay the exact immutable source versions through the authoritative attachment importer';
  END IF;
END;
$$;

ALTER TABLE rockdev.photo_submissions
  ALTER COLUMN submitted_sha256 DROP NOT NULL,
  ADD COLUMN submitted_byte_size bigint CHECK (
    submitted_byte_size IS NULL OR submitted_byte_size BETWEEN 1 AND 9007199254740991
  ),
  ADD COLUMN submitted_mime_type text CHECK (
    submitted_mime_type IS NULL
    OR submitted_mime_type IN ('image/jpeg', 'image/png', 'image/webp')
  ),
  ADD COLUMN submitted_width integer CHECK (
    submitted_width IS NULL OR submitted_width BETWEEN 1 AND 2147483647
  ),
  ADD COLUMN submitted_height integer CHECK (
    submitted_height IS NULL OR submitted_height BETWEEN 1 AND 2147483647
  ),
  ADD CONSTRAINT rockdev_photo_submission_direct_sha256_required CHECK (
    source_kind <> 'DIRECT' OR submitted_sha256 IS NOT NULL
  ),
  ADD CONSTRAINT rockdev_photo_submission_relative_path_canonical CHECK (
    relative_path IS NULL OR (
      relative_path = btrim(relative_path)
      AND length(relative_path) BETWEEN 1 AND 1000
      AND left(relative_path, 1) <> '/'
      AND position(E'\\' IN relative_path) = 0
      AND position(':' IN relative_path) = 0
      AND position('?' IN relative_path) = 0
      AND position('#' IN relative_path) = 0
      AND position('//' IN relative_path) = 0
      AND relative_path !~ '(^|/)[.]{1,2}(/|$)'
      AND relative_path !~ '%[0-9A-Fa-f]{2}'
      AND relative_path !~ '[[:cntrl:]]'
    )
  );

CREATE TYPE rockdev.mergin_attachment_import_state AS ENUM (
  'PENDING',
  'CLAIMED',
  'PUBLISHING',
  'RETRY_WAIT',
  'STALE',
  'QUARANTINED',
  'COMPLETED'
);

CREATE TYPE rockdev.mergin_attachment_import_event_kind AS ENUM (
  'REQUESTED',
  'CLAIMED',
  'LEASE_RECLAIMED',
  'STAGED',
  'FAILED',
  'STALE',
  'QUARANTINED',
  'SOURCE_RECEIPT_BOUND',
  'PROMOTION_INTENT_STARTED',
  'PROTECTED_RECEIPT_BOUND',
  'PROMOTION_REJECTED',
  'COMPLETED',
  'REPLAYED'
);

CREATE TYPE rockdev.mergin_attachment_failure_code AS ENUM (
  'upstream_unavailable',
  'upstream_timeout',
  'upstream_authentication_failed',
  'gateway_unavailable',
  'gateway_response_invalid'
);

CREATE TYPE rockdev.mergin_attachment_quarantine_code AS ENUM (
  'historical_identity_mismatch',
  'historical_attachment_missing',
  'manifest_integrity_failure',
  'attachment_too_large',
  'image_decode_rejected',
  'declared_hint_mismatch',
  'gateway_binding_rejected',
  'retry_exhausted',
  'storage_binding_conflict'
);

CREATE TABLE rockdev.mergin_attachment_imports (
  id uuid PRIMARY KEY,
  photo_submission_id uuid NOT NULL
    REFERENCES rockdev.photo_submissions(id) ON DELETE RESTRICT,
  source_intake_batch_id uuid NOT NULL
    REFERENCES rockdev.intake_batches(id) ON DELETE RESTRICT,
  source_accepted_event_id bigint NOT NULL UNIQUE
    REFERENCES rockdev.accepted_events(id) ON DELETE RESTRICT,
  source_feature_id uuid NOT NULL,
  source_boulder_id uuid NOT NULL
    REFERENCES rockdev.boulders(id) ON DELETE RESTRICT,
  source_boulder_feature_id uuid NOT NULL,
  uploader_user_id uuid NOT NULL REFERENCES iam.users(id) ON DELETE RESTRICT,
  provider_namespace text NOT NULL CHECK (length(provider_namespace) BETWEEN 1 AND 255),
  local_project_id text NOT NULL
    REFERENCES rockdev.mergin_projects(id) ON DELETE RESTRICT,
  upstream_project_id uuid NOT NULL,
  project_path text NOT NULL CHECK (length(project_path) BETWEEN 3 AND 500),
  project_version bigint NOT NULL CHECK (project_version > 0),
  version_manifest_sha256 text NOT NULL CHECK (
    version_manifest_sha256 ~ '^[a-f0-9]{64}$'
  ),
  mergin_author text NOT NULL CHECK (length(mergin_author) BETWEEN 1 AND 255),
  relative_path text NOT NULL CHECK (length(relative_path) BETWEEN 1 AND 1000),
  captured_at timestamptz NOT NULL,
  submitted_sha256 text CHECK (
    submitted_sha256 IS NULL OR submitted_sha256 ~ '^[a-f0-9]{64}$'
  ),
  submitted_byte_size bigint CHECK (
    submitted_byte_size IS NULL OR submitted_byte_size BETWEEN 1 AND 9007199254740991
  ),
  submitted_mime_type text CHECK (
    submitted_mime_type IS NULL
    OR submitted_mime_type IN ('image/jpeg', 'image/png', 'image/webp')
  ),
  submitted_width integer CHECK (
    submitted_width IS NULL OR submitted_width BETWEEN 1 AND 2147483647
  ),
  submitted_height integer CHECK (
    submitted_height IS NULL OR submitted_height BETWEEN 1 AND 2147483647
  ),
  source_binding jsonb NOT NULL CHECK (jsonb_typeof(source_binding) = 'object'),
  source_binding_sha256 text NOT NULL CHECK (
    source_binding_sha256 ~ '^[a-f0-9]{64}$'
  ),
  state rockdev.mergin_attachment_import_state NOT NULL DEFAULT 'PENDING',
  active_lease_token uuid,
  active_worker_instance_id text CHECK (
    active_worker_instance_id IS NULL
    OR active_worker_instance_id ~ '^[a-z0-9][a-z0-9._-]{0,127}$'
  ),
  lease_expires_at timestamptz,
  claim_attempts integer NOT NULL DEFAULT 0 CHECK (claim_attempts BETWEEN 0 AND 10),
  failure_attempts integer NOT NULL DEFAULT 0 CHECK (failure_attempts BETWEEN 0 AND 5),
  last_result_lease_token uuid,
  last_failure_code rockdev.mergin_attachment_failure_code,
  last_failure_at timestamptz,
  next_attempt_at timestamptz,
  version_created_at timestamptz,
  manifest_file_change_kind rockdev.mergin_source_change_kind CHECK (
    manifest_file_change_kind IS NULL
    OR manifest_file_change_kind IN ('ADDED', 'UPDATED')
  ),
  previous_manifest_file_sha1 text CHECK (
    previous_manifest_file_sha1 IS NULL
    OR previous_manifest_file_sha1 ~ '^[a-f0-9]{40}$'
  ),
  manifest_file_sha1 text CHECK (
    manifest_file_sha1 IS NULL OR manifest_file_sha1 ~ '^[a-f0-9]{40}$'
  ),
  manifest_file_byte_size bigint CHECK (
    manifest_file_byte_size IS NULL
    OR manifest_file_byte_size BETWEEN 1 AND 9007199254740991
  ),
  derived_sha256 text CHECK (
    derived_sha256 IS NULL OR derived_sha256 ~ '^[a-f0-9]{64}$'
  ),
  derived_byte_size bigint CHECK (
    derived_byte_size IS NULL OR derived_byte_size BETWEEN 1 AND 9007199254740991
  ),
  derived_mime_type text CHECK (
    derived_mime_type IS NULL
    OR derived_mime_type IN ('image/jpeg', 'image/png', 'image/webp')
  ),
  derived_width integer CHECK (
    derived_width IS NULL OR derived_width BETWEEN 1 AND 2147483647
  ),
  derived_height integer CHECK (
    derived_height IS NULL OR derived_height BETWEEN 1 AND 2147483647
  ),
  canonical_pixel_sha256 text CHECK (
    canonical_pixel_sha256 IS NULL OR canonical_pixel_sha256 ~ '^[a-f0-9]{64}$'
  ),
  pixel_decoder_sha256 text CHECK (
    pixel_decoder_sha256 IS NULL OR pixel_decoder_sha256 ~ '^[a-f0-9]{64}$'
  ),
  gateway_request jsonb CHECK (
    gateway_request IS NULL OR jsonb_typeof(gateway_request) = 'object'
  ),
  gateway_request_sha256 text CHECK (
    gateway_request_sha256 IS NULL OR gateway_request_sha256 ~ '^[a-f0-9]{64}$'
  ),
  source_gateway_receipt jsonb CHECK (
    source_gateway_receipt IS NULL OR jsonb_typeof(source_gateway_receipt) = 'object'
  ),
  source_gateway_receipt_sha256 text CHECK (
    source_gateway_receipt_sha256 IS NULL
    OR source_gateway_receipt_sha256 ~ '^[a-f0-9]{64}$'
  ),
  promotion_intent jsonb CHECK (
    promotion_intent IS NULL OR jsonb_typeof(promotion_intent) = 'object'
  ),
  promotion_intent_sha256 text CHECK (
    promotion_intent_sha256 IS NULL OR promotion_intent_sha256 ~ '^[a-f0-9]{64}$'
  ),
  protected_gateway_receipt jsonb CHECK (
    protected_gateway_receipt IS NULL
    OR jsonb_typeof(protected_gateway_receipt) = 'object'
  ),
  protected_gateway_receipt_sha256 text CHECK (
    protected_gateway_receipt_sha256 IS NULL
    OR protected_gateway_receipt_sha256 ~ '^[a-f0-9]{64}$'
  ),
  promotion_rejection jsonb CHECK (
    promotion_rejection IS NULL OR jsonb_typeof(promotion_rejection) = 'object'
  ),
  promotion_rejection_sha256 text CHECK (
    promotion_rejection_sha256 IS NULL
    OR promotion_rejection_sha256 ~ '^[a-f0-9]{64}$'
  ),
  quarantine_code rockdev.mergin_attachment_quarantine_code,
  terminal_evidence jsonb CHECK (
    terminal_evidence IS NULL OR jsonb_typeof(terminal_evidence) = 'object'
  ),
  terminal_evidence_sha256 text CHECK (
    terminal_evidence_sha256 IS NULL OR terminal_evidence_sha256 ~ '^[a-f0-9]{64}$'
  ),
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  terminal_at timestamptz,
  completed_at timestamptz,
  UNIQUE (id, photo_submission_id),
  UNIQUE (
    photo_submission_id, source_intake_batch_id, source_accepted_event_id,
    project_version, version_manifest_sha256
  ),
  CHECK (
    (active_lease_token IS NULL AND active_worker_instance_id IS NULL AND lease_expires_at IS NULL)
    OR
    (active_lease_token IS NOT NULL AND active_worker_instance_id IS NOT NULL AND lease_expires_at IS NOT NULL)
  ),
  CHECK (
    (state IN ('CLAIMED', 'PUBLISHING')) = (active_lease_token IS NOT NULL)
  ),
  CHECK (state <> 'CLAIMED' OR gateway_request IS NULL),
  CHECK (state <> 'PUBLISHING' OR gateway_request IS NOT NULL),
  CHECK (source_binding_sha256 = catalog.canonical_json_sha256(source_binding)),
  CHECK (
    (gateway_request IS NULL) = (gateway_request_sha256 IS NULL)
    AND (gateway_request IS NULL) = (version_created_at IS NULL)
    AND (gateway_request IS NULL) = (manifest_file_change_kind IS NULL)
    AND (gateway_request IS NULL) = (manifest_file_sha1 IS NULL)
    AND (gateway_request IS NULL) = (manifest_file_byte_size IS NULL)
    AND (gateway_request IS NULL) = (derived_sha256 IS NULL)
    AND (gateway_request IS NULL) = (derived_byte_size IS NULL)
    AND (gateway_request IS NULL) = (derived_mime_type IS NULL)
    AND (gateway_request IS NULL) = (derived_width IS NULL)
    AND (gateway_request IS NULL) = (derived_height IS NULL)
    AND (gateway_request IS NULL) = (canonical_pixel_sha256 IS NULL)
    AND (gateway_request IS NULL) = (pixel_decoder_sha256 IS NULL)
  ),
  CHECK (
    (gateway_request IS NULL AND previous_manifest_file_sha1 IS NULL)
    OR (
      gateway_request IS NOT NULL
      AND (
        (
          manifest_file_change_kind = 'ADDED'
          AND previous_manifest_file_sha1 IS NULL
        )
        OR (
          manifest_file_change_kind = 'UPDATED'
          AND previous_manifest_file_sha1 IS NOT NULL
          AND previous_manifest_file_sha1 <> manifest_file_sha1
        )
      )
    )
  ),
  CHECK (
    gateway_request IS NULL
    OR gateway_request_sha256 = catalog.canonical_json_sha256(gateway_request)
  ),
  CHECK (
    (source_gateway_receipt IS NULL) = (source_gateway_receipt_sha256 IS NULL)
  ),
  CHECK (source_gateway_receipt IS NULL OR gateway_request IS NOT NULL),
  CHECK (
    source_gateway_receipt IS NULL OR (
      source_gateway_receipt ? 'receiptSha256'
      AND
      source_gateway_receipt_sha256 =
        catalog.canonical_json_sha256(source_gateway_receipt - 'receiptSha256')
      AND source_gateway_receipt ->> 'receiptSha256' = source_gateway_receipt_sha256
    )
  ),
  CHECK ((promotion_intent IS NULL) = (promotion_intent_sha256 IS NULL)),
  CHECK (promotion_intent IS NULL OR source_gateway_receipt IS NOT NULL),
  CHECK (
    promotion_intent IS NULL
    OR promotion_intent_sha256 = catalog.canonical_json_sha256(promotion_intent)
  ),
  CHECK (
    (protected_gateway_receipt IS NULL) =
      (protected_gateway_receipt_sha256 IS NULL)
  ),
  CHECK (protected_gateway_receipt IS NULL OR promotion_intent IS NOT NULL),
  CHECK (
    protected_gateway_receipt IS NULL OR (
      protected_gateway_receipt ? 'receiptSha256'
      AND protected_gateway_receipt_sha256 =
        catalog.canonical_json_sha256(protected_gateway_receipt - 'receiptSha256')
      AND protected_gateway_receipt ->> 'receiptSha256' =
        protected_gateway_receipt_sha256
    )
  ),
  CHECK (
    (promotion_rejection IS NULL) = (promotion_rejection_sha256 IS NULL)
  ),
  CHECK (promotion_rejection IS NULL OR promotion_intent IS NOT NULL),
  CHECK (
    promotion_rejection IS NULL OR (
      promotion_rejection ? 'receiptSha256'
      AND promotion_rejection_sha256 =
        catalog.canonical_json_sha256(promotion_rejection - 'receiptSha256')
      AND promotion_rejection ->> 'receiptSha256' = promotion_rejection_sha256
    )
  ),
  CHECK (
    protected_gateway_receipt IS NULL OR promotion_rejection IS NULL
  ),
  CHECK ((terminal_evidence IS NULL) = (terminal_evidence_sha256 IS NULL)),
  CHECK (
    terminal_evidence IS NULL
    OR terminal_evidence_sha256 = catalog.canonical_json_sha256(terminal_evidence)
  ),
  CHECK (
    (state = 'COMPLETED') = (completed_at IS NOT NULL)
    AND (state <> 'COMPLETED' OR protected_gateway_receipt IS NOT NULL)
  ),
  CHECK (
    (state IN ('STALE', 'QUARANTINED', 'COMPLETED')) = (terminal_at IS NOT NULL)
  ),
  CHECK (
    (state = 'QUARANTINED') = (quarantine_code IS NOT NULL)
    AND (state IN ('STALE', 'QUARANTINED')) = (terminal_evidence IS NOT NULL)
    AND (state IN ('STALE', 'QUARANTINED')) = (terminal_evidence_sha256 IS NOT NULL)
  )
);

CREATE INDEX rockdev_mergin_attachment_import_claim_idx
ON rockdev.mergin_attachment_imports (next_attempt_at, requested_at, id)
WHERE state IN ('PENDING', 'RETRY_WAIT');

CREATE INDEX rockdev_mergin_attachment_import_expired_lease_idx
ON rockdev.mergin_attachment_imports (lease_expires_at, id)
WHERE state IN ('CLAIMED', 'PUBLISHING');

CREATE TABLE rockdev.mergin_attachment_import_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  import_id uuid NOT NULL
    REFERENCES rockdev.mergin_attachment_imports(id) ON DELETE RESTRICT,
  event_kind rockdev.mergin_attachment_import_event_kind NOT NULL,
  worker_instance_id text CHECK (
    worker_instance_id IS NULL
    OR worker_instance_id ~ '^[a-z0-9][a-z0-9._-]{0,127}$'
  ),
  lease_token uuid,
  detail jsonb NOT NULL CHECK (jsonb_typeof(detail) = 'object'),
  detail_sha256 text NOT NULL CHECK (detail_sha256 ~ '^[a-f0-9]{64}$'),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE NULLS NOT DISTINCT (import_id, event_kind, lease_token)
);

CREATE INDEX rockdev_mergin_attachment_import_event_history_idx
ON rockdev.mergin_attachment_import_events (import_id, id);

CREATE FUNCTION rockdev.mergin_attachment_request_uuid(
  target_submission_id uuid,
  target_source_event_id bigint,
  target_version_manifest_sha256 text,
  target_relative_path text
)
RETURNS uuid
LANGUAGE plpgsql
IMMUTABLE
STRICT
SET search_path = pg_catalog
AS $$
DECLARE
  bytes bytea;
BEGIN
  bytes := public.digest(
    convert_to(
      'TOPOMARE_MERGIN_ATTACHMENT_IMPORT_V1' || E'\n' ||
      target_submission_id::text || E'\n' || target_source_event_id::text || E'\n' ||
      target_version_manifest_sha256 || E'\n' || target_relative_path,
      'UTF8'
    ),
    'sha256'
  );
  bytes := set_byte(bytes, 6, (get_byte(bytes, 6) & 15) | 80);
  bytes := set_byte(bytes, 8, (get_byte(bytes, 8) & 63) | 128);
  RETURN encode(substring(bytes FROM 1 FOR 16), 'hex')::uuid;
END;
$$;

CREATE FUNCTION rockdev.record_mergin_attachment_import_event(
  target_import_id uuid,
  target_event_kind rockdev.mergin_attachment_import_event_kind,
  target_worker_instance_id text,
  target_lease_token uuid,
  target_detail jsonb
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, rockdev, catalog
AS $$
DECLARE
  event_id bigint;
BEGIN
  IF jsonb_typeof(target_detail) <> 'object'
     OR octet_length(target_detail::text) > 65536 THEN
    RAISE EXCEPTION 'Mergin attachment event detail is invalid';
  END IF;
  INSERT INTO rockdev.mergin_attachment_import_events (
    import_id, event_kind, worker_instance_id, lease_token,
    detail, detail_sha256
  ) VALUES (
    target_import_id, target_event_kind, target_worker_instance_id,
    target_lease_token, target_detail,
    catalog.canonical_json_sha256(target_detail)
  )
  ON CONFLICT (import_id, event_kind, lease_token) DO NOTHING
  RETURNING id INTO event_id;
  IF event_id IS NULL THEN
    SELECT event.id INTO event_id
    FROM rockdev.mergin_attachment_import_events AS event
    WHERE event.import_id = target_import_id
      AND event.event_kind = target_event_kind
      AND event.lease_token IS NOT DISTINCT FROM target_lease_token
      AND event.worker_instance_id IS NOT DISTINCT FROM target_worker_instance_id
      AND event.detail = target_detail
      AND event.detail_sha256 = catalog.canonical_json_sha256(target_detail);
    IF event_id IS NULL THEN
      RAISE EXCEPTION 'Mergin attachment event replay conflicts with retained evidence';
    END IF;
  END IF;
  RETURN event_id;
END;
$$;

CREATE FUNCTION rockdev.reject_mergin_attachment_event_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Mergin attachment import events are immutable';
END;
$$;

CREATE TRIGGER rockdev_mergin_attachment_event_immutable
BEFORE UPDATE OR DELETE ON rockdev.mergin_attachment_import_events
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_mergin_attachment_event_mutation();

CREATE TRIGGER rockdev_mergin_attachment_event_reject_truncate
BEFORE TRUNCATE ON rockdev.mergin_attachment_import_events
FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_mergin_attachment_event_mutation();

CREATE FUNCTION rockdev.protect_mergin_attachment_import()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Mergin attachment imports cannot be deleted';
  END IF;
  IF OLD.state IN ('STALE', 'QUARANTINED', 'COMPLETED')
     AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'terminal Mergin attachment import is immutable';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.photo_submission_id IS DISTINCT FROM OLD.photo_submission_id
     OR NEW.source_intake_batch_id IS DISTINCT FROM OLD.source_intake_batch_id
     OR NEW.source_accepted_event_id IS DISTINCT FROM OLD.source_accepted_event_id
     OR NEW.source_feature_id IS DISTINCT FROM OLD.source_feature_id
     OR NEW.source_boulder_id IS DISTINCT FROM OLD.source_boulder_id
     OR NEW.source_boulder_feature_id IS DISTINCT FROM OLD.source_boulder_feature_id
     OR NEW.uploader_user_id IS DISTINCT FROM OLD.uploader_user_id
     OR NEW.provider_namespace IS DISTINCT FROM OLD.provider_namespace
     OR NEW.local_project_id IS DISTINCT FROM OLD.local_project_id
     OR NEW.upstream_project_id IS DISTINCT FROM OLD.upstream_project_id
     OR NEW.project_path IS DISTINCT FROM OLD.project_path
     OR NEW.project_version IS DISTINCT FROM OLD.project_version
     OR NEW.version_manifest_sha256 IS DISTINCT FROM OLD.version_manifest_sha256
     OR NEW.mergin_author IS DISTINCT FROM OLD.mergin_author
     OR NEW.relative_path IS DISTINCT FROM OLD.relative_path
     OR NEW.captured_at IS DISTINCT FROM OLD.captured_at
     OR NEW.submitted_sha256 IS DISTINCT FROM OLD.submitted_sha256
     OR NEW.submitted_byte_size IS DISTINCT FROM OLD.submitted_byte_size
     OR NEW.submitted_mime_type IS DISTINCT FROM OLD.submitted_mime_type
     OR NEW.submitted_width IS DISTINCT FROM OLD.submitted_width
     OR NEW.submitted_height IS DISTINCT FROM OLD.submitted_height
     OR NEW.source_binding IS DISTINCT FROM OLD.source_binding
     OR NEW.source_binding_sha256 IS DISTINCT FROM OLD.source_binding_sha256
     OR NEW.requested_at IS DISTINCT FROM OLD.requested_at THEN
    RAISE EXCEPTION 'Mergin attachment source identity is immutable';
  END IF;
  IF OLD.gateway_request IS NOT NULL AND (
    NEW.gateway_request IS DISTINCT FROM OLD.gateway_request
    OR NEW.gateway_request_sha256 IS DISTINCT FROM OLD.gateway_request_sha256
    OR NEW.version_created_at IS DISTINCT FROM OLD.version_created_at
    OR NEW.manifest_file_change_kind IS DISTINCT FROM OLD.manifest_file_change_kind
    OR NEW.previous_manifest_file_sha1 IS DISTINCT FROM OLD.previous_manifest_file_sha1
    OR NEW.manifest_file_sha1 IS DISTINCT FROM OLD.manifest_file_sha1
    OR NEW.manifest_file_byte_size IS DISTINCT FROM OLD.manifest_file_byte_size
    OR NEW.derived_sha256 IS DISTINCT FROM OLD.derived_sha256
    OR NEW.derived_byte_size IS DISTINCT FROM OLD.derived_byte_size
    OR NEW.derived_mime_type IS DISTINCT FROM OLD.derived_mime_type
    OR NEW.derived_width IS DISTINCT FROM OLD.derived_width
    OR NEW.derived_height IS DISTINCT FROM OLD.derived_height
    OR NEW.canonical_pixel_sha256 IS DISTINCT FROM OLD.canonical_pixel_sha256
    OR NEW.pixel_decoder_sha256 IS DISTINCT FROM OLD.pixel_decoder_sha256
  ) THEN
    RAISE EXCEPTION 'staged Mergin attachment evidence is immutable';
  END IF;
  IF OLD.source_gateway_receipt IS NOT NULL AND (
    NEW.source_gateway_receipt IS DISTINCT FROM OLD.source_gateway_receipt
    OR NEW.source_gateway_receipt_sha256 IS DISTINCT FROM OLD.source_gateway_receipt_sha256
  ) THEN
    RAISE EXCEPTION 'Mergin attachment source receipt is immutable';
  END IF;
  IF OLD.promotion_intent IS NOT NULL AND (
    NEW.promotion_intent IS DISTINCT FROM OLD.promotion_intent
    OR NEW.promotion_intent_sha256 IS DISTINCT FROM OLD.promotion_intent_sha256
  ) THEN
    RAISE EXCEPTION 'Mergin attachment promotion intent is immutable';
  END IF;
  IF OLD.protected_gateway_receipt IS NOT NULL AND (
    NEW.protected_gateway_receipt IS DISTINCT FROM OLD.protected_gateway_receipt
    OR NEW.protected_gateway_receipt_sha256 IS DISTINCT FROM
      OLD.protected_gateway_receipt_sha256
  ) THEN
    RAISE EXCEPTION 'Mergin attachment protected receipt is immutable';
  END IF;
  IF OLD.promotion_rejection IS NOT NULL AND (
    NEW.promotion_rejection IS DISTINCT FROM OLD.promotion_rejection
    OR NEW.promotion_rejection_sha256 IS DISTINCT FROM OLD.promotion_rejection_sha256
  ) THEN
    RAISE EXCEPTION 'Mergin attachment promotion rejection is immutable';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER rockdev_mergin_attachment_import_immutable
BEFORE UPDATE OR DELETE ON rockdev.mergin_attachment_imports
FOR EACH ROW EXECUTE FUNCTION rockdev.protect_mergin_attachment_import();

CREATE TRIGGER rockdev_mergin_attachment_import_reject_truncate
BEFORE TRUNCATE ON rockdev.mergin_attachment_imports
FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();

CREATE FUNCTION rockdev.enqueue_mergin_attachment_import(
  target_submission_id uuid,
  target_source_intake_batch_id uuid,
  target_source_accepted_event_id bigint
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, rockdev, catalog
AS $$
DECLARE
  submission rockdev.photo_submissions%ROWTYPE;
  batch rockdev.intake_batches%ROWTYPE;
  project rockdev.mergin_projects%ROWTYPE;
  boulder rockdev.boulders%ROWTYPE;
  site rockdev.development_sites%ROWTYPE;
  accepted rockdev.accepted_events%ROWTYPE;
  target_id uuid;
  binding jsonb;
  newly_inserted boolean := false;
BEGIN
  IF target_source_accepted_event_id > 9007199254740991 THEN
    RAISE EXCEPTION 'accepted source event identifier exceeds the worker contract';
  END IF;

  SELECT * INTO STRICT submission
  FROM rockdev.photo_submissions
  WHERE id = target_submission_id
  FOR UPDATE;
  SELECT * INTO STRICT batch
  FROM rockdev.intake_batches
  WHERE id = target_source_intake_batch_id;
  SELECT * INTO STRICT project
  FROM rockdev.mergin_projects
  WHERE id = submission.source_project_id;
  SELECT * INTO STRICT boulder
  FROM rockdev.boulders
  WHERE id = submission.boulder_id;
  SELECT * INTO STRICT site
  FROM rockdev.development_sites
  WHERE id = boulder.site_id;
  SELECT * INTO STRICT accepted
  FROM rockdev.accepted_events
  WHERE id = target_source_accepted_event_id;

  IF submission.source_kind <> 'MERGIN'
     OR submission.source_feature_id IS NULL
     OR submission.source_version IS NULL
     OR submission.relative_path IS NULL
     OR submission.archived_at IS NOT NULL
     OR boulder.source_project_id <> project.id
     OR boulder.source_feature_id IS NULL
     OR boulder.archived_at IS NOT NULL
     OR site.archived_at IS NOT NULL
     OR batch.project_id <> project.id
     OR batch.project_version <> submission.source_version
     OR batch.project_version <= 0
     OR batch.provenance_kind <> 'MERGIN_NATIVE_GPKG_V1'
     OR batch.actor_user_id <> submission.uploader_user_id
     OR batch.payload ->> 'providerNamespace' IS DISTINCT FROM project.provider_namespace
     OR batch.payload ->> 'upstreamProjectId' IS DISTINCT FROM project.upstream_project_id::text
     OR batch.payload ->> 'projectPath' IS DISTINCT FROM project.project_path
     OR batch.payload ->> 'projectVersion' IS DISTINCT FROM batch.project_version::text
     OR batch.payload ->> 'versionManifestSha256' IS DISTINCT FROM batch.version_manifest_sha256
     OR batch.payload ->> 'merginAuthor' IS DISTINCT FROM batch.mergin_author
     OR accepted.intake_batch_id <> batch.id
     OR accepted.entity_type <> 'photo_submission'
     OR accepted.entity_id <> submission.id
     OR accepted.event_type NOT IN (
          'mergin.photo_submission.created', 'mergin.photo_submission.updated'
        )
     OR accepted.actor_user_id <> submission.uploader_user_id
     OR accepted.occurred_at <> submission.captured_at
     OR accepted.payload ->> 'sourceProjectId' IS DISTINCT FROM project.id
     OR accepted.payload ->> 'sourceProjectVersion' IS DISTINCT FROM batch.project_version::text
     OR accepted.payload #>> '{change,entityKind}' IS DISTINCT FROM 'PHOTO_SUBMISSION'
     OR accepted.payload #>> '{change,featureId}' IS DISTINCT FROM submission.source_feature_id::text
     OR accepted.payload #>> '{change,payload,boulderFeatureId}' IS DISTINCT FROM boulder.source_feature_id::text
     OR accepted.payload #>> '{change,payload,relativePath}' IS DISTINCT FROM submission.relative_path
     OR accepted.payload #>> '{change,payload,capturedAt}' IS NULL
     OR (accepted.payload #>> '{change,payload,capturedAt}')::timestamptz <> submission.captured_at
     OR accepted.payload #>> '{change,payload,sha256}' IS DISTINCT FROM submission.submitted_sha256
     OR accepted.payload #>> '{change,payload,byteSize}' IS DISTINCT FROM submission.submitted_byte_size::text
     OR accepted.payload #>> '{change,payload,mimeType}' IS DISTINCT FROM submission.submitted_mime_type
     OR accepted.payload #>> '{change,payload,width}' IS DISTINCT FROM submission.submitted_width::text
     OR accepted.payload #>> '{change,payload,height}' IS DISTINCT FROM submission.submitted_height::text
     OR accepted.payload_sha256 <> catalog.canonical_json_sha256(accepted.payload) THEN
    RAISE EXCEPTION 'Mergin attachment source event/row/path binding is inconsistent';
  END IF;

  binding := jsonb_build_object(
    'schemaVersion', 1,
    'kind', 'MERGIN_ATTACHMENT_SOURCE_EVENT_ROW_PATH',
    'sourceIntakeBatchId', batch.id,
    'sourceAcceptedEventId', accepted.id,
    'photoSubmissionId', submission.id,
    'sourceFeatureId', submission.source_feature_id,
    'sourceBoulderId', boulder.id,
    'sourceBoulderFeatureId', boulder.source_feature_id,
    'uploaderUserId', submission.uploader_user_id,
    'providerNamespace', project.provider_namespace,
    'localProjectId', project.id,
    'upstreamProjectId', project.upstream_project_id,
    'projectPath', project.project_path,
    'projectVersion', batch.project_version,
    'versionManifestSha256', batch.version_manifest_sha256,
    'merginAuthor', batch.mergin_author,
    'relativePath', submission.relative_path,
    'capturedAt', submission.captured_at,
    'hints', jsonb_build_object(
      'sha256', submission.submitted_sha256,
      'byteSize', submission.submitted_byte_size,
      'mimeType', submission.submitted_mime_type,
      'width', submission.submitted_width,
      'height', submission.submitted_height
    )
  );
  target_id := rockdev.mergin_attachment_request_uuid(
    submission.id, accepted.id, batch.version_manifest_sha256, submission.relative_path
  );

  INSERT INTO rockdev.mergin_attachment_imports (
    id, photo_submission_id, source_intake_batch_id, source_accepted_event_id,
    source_feature_id, source_boulder_id, source_boulder_feature_id,
    uploader_user_id, provider_namespace, local_project_id,
    upstream_project_id, project_path, project_version, version_manifest_sha256,
    mergin_author, relative_path, captured_at, submitted_sha256,
    submitted_byte_size, submitted_mime_type, submitted_width, submitted_height,
    source_binding, source_binding_sha256
  ) VALUES (
    target_id, submission.id, batch.id, accepted.id,
    submission.source_feature_id, boulder.id, boulder.source_feature_id,
    submission.uploader_user_id,
    project.provider_namespace, project.id, project.upstream_project_id,
    project.project_path, batch.project_version, batch.version_manifest_sha256,
    batch.mergin_author, submission.relative_path, submission.captured_at,
    submission.submitted_sha256, submission.submitted_byte_size,
    submission.submitted_mime_type, submission.submitted_width,
    submission.submitted_height, binding, catalog.canonical_json_sha256(binding)
  )
  ON CONFLICT (id) DO NOTHING
  RETURNING true INTO newly_inserted;

  IF NOT EXISTS (
    SELECT 1 FROM rockdev.mergin_attachment_imports AS request
    WHERE request.id = target_id
      AND request.photo_submission_id = submission.id
      AND request.source_intake_batch_id = batch.id
      AND request.source_accepted_event_id = accepted.id
      AND request.source_binding = binding
      AND request.source_binding_sha256 = catalog.canonical_json_sha256(binding)
  ) THEN
    RAISE EXCEPTION 'Mergin attachment enqueue replay conflicts with retained identity';
  END IF;

  PERFORM rockdev.record_mergin_attachment_import_event(
    target_id, 'REQUESTED', NULL, NULL,
    jsonb_build_object(
      'schemaVersion', 1,
      'sourceIntakeBatchId', batch.id,
      'sourceAcceptedEventId', accepted.id,
      'photoSubmissionId', submission.id,
      'sourceFeatureId', submission.source_feature_id,
      'sourceBoulderId', boulder.id,
      'sourceBoulderFeatureId', boulder.source_feature_id,
      'relativePath', submission.relative_path,
      'sourceBindingSha256', catalog.canonical_json_sha256(binding)
    )
  );
  IF NOT coalesce(newly_inserted, false) THEN
    RETURN target_id;
  END IF;
  INSERT INTO audit.events (
    actor_user_id, actor_service, action, target_type, target_id, detail
  ) VALUES (
    submission.uploader_user_id, 'mergin-ce-2025.7.3-reconciler',
    'rockdev.mergin.attachment_import.requested',
    'rockdev.mergin_attachment_import', target_id::text,
    jsonb_build_object(
      'sourceIntakeBatchId', batch.id,
      'sourceAcceptedEventId', accepted.id,
      'photoSubmissionId', submission.id,
      'sourceBindingSha256', catalog.canonical_json_sha256(binding)
    )
  );
  INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
  VALUES (
    'rockdev.mergin.attachment_import.requested', target_id,
    jsonb_build_object(
      'importId', target_id,
      'photoSubmissionId', submission.id,
      'sourceIntakeBatchId', batch.id,
      'sourceAcceptedEventId', accepted.id,
      'sourceBindingSha256', catalog.canonical_json_sha256(binding)
    )
  );
  RETURN target_id;
END;
$$;

CREATE FUNCTION rockdev.mergin_attachment_import_source_is_current(target_import_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM rockdev.mergin_attachment_imports AS request
    JOIN rockdev.photo_submissions AS submission
      ON submission.id = request.photo_submission_id
    JOIN rockdev.intake_batches AS batch
      ON batch.id = request.source_intake_batch_id
    JOIN rockdev.accepted_events AS accepted
      ON accepted.id = request.source_accepted_event_id
    JOIN rockdev.mergin_projects AS project
      ON project.id = request.local_project_id
    JOIN rockdev.boulders AS boulder ON boulder.id = submission.boulder_id
    JOIN rockdev.development_sites AS site ON site.id = boulder.site_id
    WHERE request.id = target_import_id
      AND request.state NOT IN ('STALE', 'QUARANTINED')
      AND submission.source_kind = 'MERGIN'
      AND submission.source_project_id = request.local_project_id
      AND submission.source_feature_id = request.source_feature_id
      AND submission.boulder_id = request.source_boulder_id
      AND submission.source_version = request.project_version
      AND submission.relative_path = request.relative_path
      AND submission.captured_at = request.captured_at
      AND submission.uploader_user_id = request.uploader_user_id
      AND submission.submitted_sha256 IS NOT DISTINCT FROM request.submitted_sha256
      AND submission.submitted_byte_size IS NOT DISTINCT FROM request.submitted_byte_size
      AND submission.submitted_mime_type IS NOT DISTINCT FROM request.submitted_mime_type
      AND submission.submitted_width IS NOT DISTINCT FROM request.submitted_width
      AND submission.submitted_height IS NOT DISTINCT FROM request.submitted_height
      AND submission.archived_at IS NULL
      AND boulder.id = request.source_boulder_id
      AND boulder.source_project_id = request.local_project_id
      AND boulder.source_feature_id = request.source_boulder_feature_id
      AND boulder.archived_at IS NULL
      AND site.archived_at IS NULL
      AND project.provider_namespace = request.provider_namespace
      AND project.upstream_project_id = request.upstream_project_id
      AND project.project_path = request.project_path
      AND batch.project_id = request.local_project_id
      AND batch.project_version = request.project_version
      AND batch.version_manifest_sha256 = request.version_manifest_sha256
      AND batch.mergin_author = request.mergin_author
      AND batch.actor_user_id = request.uploader_user_id
      AND batch.finalized_at IS NOT NULL
      AND batch.provenance_kind = 'MERGIN_NATIVE_GPKG_V1'
      AND batch.payload ->> 'providerNamespace' = request.provider_namespace
      AND batch.payload ->> 'upstreamProjectId' = request.upstream_project_id::text
      AND batch.payload ->> 'projectPath' = request.project_path
      AND batch.payload ->> 'projectVersion' = request.project_version::text
      AND batch.payload ->> 'versionManifestSha256' = request.version_manifest_sha256
      AND batch.payload ->> 'merginAuthor' = request.mergin_author
      AND accepted.intake_batch_id = batch.id
      AND accepted.entity_type = 'photo_submission'
      AND accepted.entity_id = submission.id
      AND accepted.event_type IN (
        'mergin.photo_submission.created', 'mergin.photo_submission.updated'
      )
      AND accepted.actor_user_id = request.uploader_user_id
      AND accepted.occurred_at = request.captured_at
      AND accepted.payload ->> 'sourceProjectId' = request.local_project_id
      AND accepted.payload ->> 'sourceProjectVersion' = request.project_version::text
      AND accepted.payload #>> '{change,entityKind}' = 'PHOTO_SUBMISSION'
      AND accepted.payload #>> '{change,featureId}' = request.source_feature_id::text
      AND accepted.payload #>> '{change,payload,boulderFeatureId}' =
          request.source_boulder_feature_id::text
      AND accepted.payload #>> '{change,payload,relativePath}' = request.relative_path
      AND accepted.payload #>> '{change,payload,capturedAt}' IS NOT NULL
      AND (accepted.payload #>> '{change,payload,capturedAt}')::timestamptz =
          request.captured_at
      AND accepted.payload #>> '{change,payload,sha256}' IS NOT DISTINCT FROM
          request.submitted_sha256
      AND accepted.payload #>> '{change,payload,byteSize}' IS NOT DISTINCT FROM
          request.submitted_byte_size::text
      AND accepted.payload #>> '{change,payload,mimeType}' IS NOT DISTINCT FROM
          request.submitted_mime_type
      AND accepted.payload #>> '{change,payload,width}' IS NOT DISTINCT FROM
          request.submitted_width::text
      AND accepted.payload #>> '{change,payload,height}' IS NOT DISTINCT FROM
          request.submitted_height::text
      AND accepted.payload_sha256 = catalog.canonical_json_sha256(accepted.payload)
      AND NOT EXISTS (
        SELECT 1 FROM rockdev.protected_photos AS photo
        WHERE photo.submission_id = submission.id
      )
  );
$$;

CREATE FUNCTION rockdev.mark_mergin_attachment_import_stale(
  target_import_id uuid,
  target_worker_instance_id text,
  target_lease_token uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, rockdev
AS $$
DECLARE
  request rockdev.mergin_attachment_imports%ROWTYPE;
  detail jsonb;
BEGIN
  SELECT * INTO STRICT request
  FROM rockdev.mergin_attachment_imports
  WHERE id = target_import_id
  FOR UPDATE;
  IF request.state IN ('STALE', 'QUARANTINED', 'COMPLETED') THEN
    RETURN request.state = 'STALE';
  END IF;
  IF request.promotion_intent IS NOT NULL THEN
    RAISE EXCEPTION 'promotion-intent Mergin attachment must resolve storage before terminal state';
  END IF;
  detail := jsonb_build_object(
    'schemaVersion', 1,
    'reason', 'source_event_row_path_no_longer_current',
    'sourceBindingSha256', request.source_binding_sha256
  );
  UPDATE rockdev.mergin_attachment_imports
  SET state = 'STALE', active_lease_token = NULL,
      active_worker_instance_id = NULL, lease_expires_at = NULL,
      next_attempt_at = NULL, terminal_evidence = detail,
      terminal_evidence_sha256 = catalog.canonical_json_sha256(detail),
      terminal_at = clock_timestamp()
  WHERE id = target_import_id;
  PERFORM rockdev.record_mergin_attachment_import_event(
    target_import_id, 'STALE', target_worker_instance_id, target_lease_token, detail
  );
  INSERT INTO audit.events (
    actor_user_id, actor_service, action, target_type, target_id, detail
  ) VALUES (
    request.uploader_user_id, 'mergin-attachment-worker',
    'rockdev.mergin.attachment_import.stale',
    'rockdev.mergin_attachment_import', target_import_id::text, detail
  );
  INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
  VALUES ('rockdev.mergin.attachment_import.stale', target_import_id, detail);
  RETURN true;
END;
$$;

CREATE FUNCTION rockdev.claim_mergin_attachment_import(
  target_worker_instance_id text,
  target_lease_duration interval
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, rockdev
AS $$
DECLARE
  request rockdev.mergin_attachment_imports%ROWTYPE;
  lease_token uuid;
  was_expired boolean;
  detail jsonb;
BEGIN
  IF target_worker_instance_id IS NULL
     OR target_worker_instance_id !~ '^[a-z0-9][a-z0-9._-]{0,127}$'
     OR target_lease_duration IS NULL
     OR target_lease_duration < interval '30 seconds'
     OR target_lease_duration > interval '15 minutes' THEN
    RAISE EXCEPTION 'invalid Mergin attachment worker claim parameters';
  END IF;
  LOOP
    SELECT * INTO request
    FROM rockdev.mergin_attachment_imports AS candidate
    WHERE (
      candidate.state = 'PENDING'
      OR (candidate.state = 'RETRY_WAIT' AND candidate.next_attempt_at <= clock_timestamp())
      OR (
        candidate.state IN ('CLAIMED', 'PUBLISHING')
        AND candidate.lease_expires_at <= clock_timestamp()
      )
    )
    ORDER BY candidate.requested_at, candidate.id
    FOR UPDATE SKIP LOCKED
    LIMIT 1;
    IF NOT FOUND THEN RETURN NULL; END IF;

    IF request.promotion_intent IS NULL
       AND NOT rockdev.mergin_attachment_import_source_is_current(request.id) THEN
      PERFORM rockdev.mark_mergin_attachment_import_stale(
        request.id, target_worker_instance_id, request.active_lease_token
      );
      CONTINUE;
    END IF;
    -- A staged request fixes all historical and decoded evidence. Its exact
    -- gateway replay (or receipt-bound DB completion) must remain reclaimable
    -- even when staging used the tenth and final external-work attempt.
    IF request.claim_attempts >= 10 AND request.gateway_request IS NULL THEN
      detail := jsonb_build_object(
        'schemaVersion', 1, 'reason', 'claim_attempts_exhausted',
        'claimAttempts', request.claim_attempts
      );
      UPDATE rockdev.mergin_attachment_imports
      SET state = 'QUARANTINED', quarantine_code = 'retry_exhausted',
          terminal_evidence = detail,
          terminal_evidence_sha256 = catalog.canonical_json_sha256(detail),
          active_lease_token = NULL, active_worker_instance_id = NULL,
          lease_expires_at = NULL, next_attempt_at = NULL,
          terminal_at = clock_timestamp()
      WHERE id = request.id;
      PERFORM rockdev.record_mergin_attachment_import_event(
        request.id, 'QUARANTINED', target_worker_instance_id,
        request.active_lease_token, detail
      );
      INSERT INTO audit.events (
        actor_user_id, actor_service, action, target_type, target_id, detail
      ) VALUES (
        request.uploader_user_id, 'mergin-attachment-worker',
        'rockdev.mergin.attachment_import.quarantined',
        'rockdev.mergin_attachment_import', request.id::text, detail
      );
      INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
      VALUES ('rockdev.mergin.attachment_import.quarantined', request.id, detail);
      CONTINUE;
    END IF;

    was_expired := request.state IN ('CLAIMED', 'PUBLISHING');
    lease_token := gen_random_uuid();
    UPDATE rockdev.mergin_attachment_imports
    SET state = CASE
          WHEN gateway_request IS NULL
            THEN 'CLAIMED'::rockdev.mergin_attachment_import_state
          ELSE 'PUBLISHING'::rockdev.mergin_attachment_import_state
        END,
        active_lease_token = lease_token,
        active_worker_instance_id = target_worker_instance_id,
        lease_expires_at = clock_timestamp() + target_lease_duration,
        claim_attempts = claim_attempts +
          CASE WHEN gateway_request IS NULL THEN 1 ELSE 0 END,
        next_attempt_at = NULL
    WHERE id = request.id
    RETURNING * INTO request;
    detail := jsonb_build_object(
      'schemaVersion', 1, 'attempt', request.claim_attempts,
      'leaseExpiresAt', request.lease_expires_at,
      'staged', request.gateway_request IS NOT NULL
    );
    PERFORM rockdev.record_mergin_attachment_import_event(
      request.id,
      (CASE WHEN was_expired THEN 'LEASE_RECLAIMED' ELSE 'CLAIMED' END)::rockdev.mergin_attachment_import_event_kind,
      target_worker_instance_id, lease_token, detail
    );
    RETURN jsonb_build_object(
      'schemaVersion', 1,
      'importId', request.id,
      'requestId', request.id,
      'photoSubmissionId', request.photo_submission_id,
      'sourceIntakeBatchId', request.source_intake_batch_id,
      'sourceAcceptedEventId', request.source_accepted_event_id,
      'sourceFeatureId', request.source_feature_id,
      'sourceBoulderId', request.source_boulder_id,
      'sourceBoulderFeatureId', request.source_boulder_feature_id,
      'uploaderUserId', request.uploader_user_id,
      'workerInstanceId', target_worker_instance_id,
      'leaseToken', lease_token,
      'leaseExpiresAt', request.lease_expires_at,
      'attempt', request.claim_attempts,
      'capturedAt', request.captured_at,
      'source', jsonb_build_object(
        'providerNamespace', request.provider_namespace,
        'localProjectId', request.local_project_id,
        'upstreamProjectId', request.upstream_project_id,
        'projectPath', request.project_path,
        'projectVersion', request.project_version,
        'versionManifestSha256', request.version_manifest_sha256,
        'merginAuthor', request.mergin_author,
        'relativePath', request.relative_path
      ),
      'hints', jsonb_build_object(
        'sha256', request.submitted_sha256,
        'byteSize', request.submitted_byte_size,
        'mimeType', request.submitted_mime_type,
        'width', request.submitted_width,
        'height', request.submitted_height
      ),
      'stagedRequest', request.gateway_request,
      'sourceReceipt', request.source_gateway_receipt,
      'promotionIntent', request.promotion_intent,
      'protectedReceipt', request.protected_gateway_receipt,
      'promotionRejection', request.promotion_rejection
    );
  END LOOP;
END;
$$;

CREATE FUNCTION rockdev.stage_mergin_attachment_import(
  target_import_id uuid,
  target_lease_token uuid,
  target_evidence jsonb,
  target_gateway_request jsonb
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, rockdev, catalog
AS $$
DECLARE
  request rockdev.mergin_attachment_imports%ROWTYPE;
  source_project_id rockdev.mergin_projects.id%TYPE;
  expected_gateway_request jsonb;
  evidence_key_count integer;
  evidence_version_created_at timestamptz;
BEGIN
  SELECT local_project_id INTO STRICT source_project_id
  FROM rockdev.mergin_attachment_imports
  WHERE id = target_import_id;
  PERFORM project.id
  FROM rockdev.mergin_projects AS project
  WHERE project.id = source_project_id
  FOR UPDATE;
  SELECT * INTO STRICT request
  FROM rockdev.mergin_attachment_imports
  WHERE id = target_import_id
  FOR UPDATE;
  IF request.state NOT IN ('CLAIMED', 'PUBLISHING')
     OR target_lease_token IS NULL
     OR request.active_lease_token IS DISTINCT FROM target_lease_token
     OR request.lease_expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'Mergin attachment stage lease is not active';
  END IF;
  PERFORM site.id
  FROM rockdev.boulders AS boulder
  JOIN rockdev.development_sites AS site ON site.id = boulder.site_id
  WHERE boulder.id = request.source_boulder_id
  FOR UPDATE OF site;
  PERFORM boulder.id
  FROM rockdev.boulders AS boulder
  WHERE boulder.id = request.source_boulder_id
  FOR UPDATE;
  PERFORM submission.id
  FROM rockdev.photo_submissions AS submission
  WHERE submission.id = request.photo_submission_id
  FOR UPDATE;
  IF NOT rockdev.mergin_attachment_import_source_is_current(target_import_id) THEN
    PERFORM rockdev.mark_mergin_attachment_import_stale(
      request.id, request.active_worker_instance_id, target_lease_token
    );
    RETURN false;
  END IF;
  IF jsonb_typeof(target_evidence) IS DISTINCT FROM 'object'
     OR octet_length(target_evidence::text) > 65536 THEN
    RAISE EXCEPTION 'Mergin attachment derived evidence is invalid';
  END IF;
  SELECT count(*) INTO evidence_key_count FROM jsonb_object_keys(target_evidence);
  IF jsonb_typeof(target_evidence -> 'versionCreatedAt') IS DISTINCT FROM 'string' THEN
    RAISE EXCEPTION 'Mergin attachment versionCreatedAt is invalid';
  END IF;
  BEGIN
    evidence_version_created_at := (target_evidence ->> 'versionCreatedAt')::timestamptz;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'Mergin attachment versionCreatedAt is invalid';
  END;
  IF NOT isfinite(evidence_version_created_at)
     OR target_evidence ->> 'versionCreatedAt' IS DISTINCT FROM to_char(
       evidence_version_created_at AT TIME ZONE 'UTC',
       'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
     ) THEN
    RAISE EXCEPTION 'Mergin attachment versionCreatedAt is not canonical UTC milliseconds';
  END IF;
  IF evidence_key_count <> 13
     OR jsonb_typeof(target_evidence -> 'schemaVersion') IS DISTINCT FROM 'number'
     OR jsonb_typeof(target_evidence -> 'versionCreatedAt') IS DISTINCT FROM 'string'
     OR jsonb_typeof(target_evidence -> 'manifestFileChangeKind') IS DISTINCT FROM 'string'
     OR jsonb_typeof(target_evidence -> 'manifestFileSha1') IS DISTINCT FROM 'string'
     OR jsonb_typeof(target_evidence -> 'manifestFileByteSize') IS DISTINCT FROM 'number'
     OR jsonb_typeof(target_evidence -> 'observedSha256') IS DISTINCT FROM 'string'
     OR jsonb_typeof(target_evidence -> 'observedByteSize') IS DISTINCT FROM 'number'
     OR jsonb_typeof(target_evidence -> 'mimeType') IS DISTINCT FROM 'string'
     OR jsonb_typeof(target_evidence -> 'width') IS DISTINCT FROM 'number'
     OR jsonb_typeof(target_evidence -> 'height') IS DISTINCT FROM 'number'
     OR jsonb_typeof(target_evidence -> 'canonicalPixelSha256') IS DISTINCT FROM 'string'
     OR jsonb_typeof(target_evidence -> 'pixelDecoderSha256') IS DISTINCT FROM 'string'
     OR target_evidence ->> 'schemaVersion' <> '1'
     OR target_evidence ->> 'manifestFileChangeKind' NOT IN ('ADDED', 'UPDATED')
     OR target_evidence ->> 'manifestFileSha1' !~ '^[a-f0-9]{40}$'
     OR target_evidence ->> 'observedSha256' !~ '^[a-f0-9]{64}$'
     OR target_evidence ->> 'canonicalPixelSha256' !~ '^[a-f0-9]{64}$'
     OR target_evidence ->> 'pixelDecoderSha256' !~ '^[a-f0-9]{64}$'
     OR target_evidence ->> 'mimeType' NOT IN ('image/jpeg', 'image/png', 'image/webp')
     OR (target_evidence ->> 'manifestFileByteSize')::bigint NOT BETWEEN 1 AND 9007199254740991
     OR (target_evidence ->> 'observedByteSize')::bigint NOT BETWEEN 1 AND 9007199254740991
     OR (target_evidence ->> 'width')::integer <= 0
     OR (target_evidence ->> 'height')::integer <= 0
     OR (
       target_evidence ->> 'manifestFileChangeKind' = 'ADDED'
       AND jsonb_typeof(target_evidence -> 'previousManifestFileSha1')
         IS DISTINCT FROM 'null'
     )
     OR (
       target_evidence ->> 'manifestFileChangeKind' = 'UPDATED'
       AND (
         jsonb_typeof(target_evidence -> 'previousManifestFileSha1')
           IS DISTINCT FROM 'string'
         OR target_evidence ->> 'previousManifestFileSha1' !~ '^[a-f0-9]{40}$'
         OR target_evidence ->> 'previousManifestFileSha1' =
              target_evidence ->> 'manifestFileSha1'
       )
     )
     OR (target_evidence ->> 'manifestFileByteSize')::bigint <>
          (target_evidence ->> 'observedByteSize')::bigint
     OR (request.submitted_sha256 IS NOT NULL AND
          request.submitted_sha256 <> target_evidence ->> 'observedSha256')
     OR (request.submitted_byte_size IS NOT NULL AND
          request.submitted_byte_size <> (target_evidence ->> 'observedByteSize')::bigint)
     OR (request.submitted_mime_type IS NOT NULL AND
          request.submitted_mime_type <> target_evidence ->> 'mimeType')
     OR (request.submitted_width IS NOT NULL AND
          request.submitted_width <> (target_evidence ->> 'width')::integer)
     OR (request.submitted_height IS NOT NULL AND
          request.submitted_height <> (target_evidence ->> 'height')::integer) THEN
    RAISE EXCEPTION 'Mergin attachment evidence conflicts with source binding';
  END IF;

  expected_gateway_request := jsonb_build_object(
    'schemaVersion', 1,
    'authority', 'MERGIN_IMPORT',
    'requestId', request.id,
    'sourceBinding', jsonb_build_object(
      'schemaVersion', 1,
      'kind', 'MERGIN_ATTACHMENT',
      'providerNamespace', request.provider_namespace,
      'upstreamProjectId', request.upstream_project_id,
      'projectPath', request.project_path,
      'projectVersion', request.project_version,
      'versionManifestSha256', request.version_manifest_sha256,
      'relativePath', request.relative_path,
      'manifestFileChangeKind', target_evidence ->> 'manifestFileChangeKind',
      'previousManifestFileSha1', target_evidence -> 'previousManifestFileSha1',
      'manifestFileSha1', target_evidence ->> 'manifestFileSha1',
      'manifestFileByteSize', (target_evidence ->> 'manifestFileByteSize')::bigint
    ),
    'expectedSha256', target_evidence ->> 'observedSha256',
    'expectedByteSize', (target_evidence ->> 'observedByteSize')::bigint
  );
  IF target_gateway_request IS DISTINCT FROM expected_gateway_request THEN
    RAISE EXCEPTION 'Mergin attachment gateway request is not the exact derived binding';
  END IF;

  IF request.gateway_request IS NOT NULL THEN
    IF request.gateway_request <> target_gateway_request
       OR request.gateway_request_sha256 <>
          catalog.canonical_json_sha256(target_gateway_request)
       OR request.version_created_at <> evidence_version_created_at
       OR request.manifest_file_change_kind IS DISTINCT FROM
          (target_evidence ->> 'manifestFileChangeKind')::rockdev.mergin_source_change_kind
       OR request.previous_manifest_file_sha1 IS DISTINCT FROM
          target_evidence ->> 'previousManifestFileSha1'
       OR request.manifest_file_sha1 <> target_evidence ->> 'manifestFileSha1'
       OR request.manifest_file_byte_size <>
          (target_evidence ->> 'manifestFileByteSize')::bigint
       OR request.derived_sha256 <> target_evidence ->> 'observedSha256'
       OR request.derived_byte_size <>
          (target_evidence ->> 'observedByteSize')::bigint
       OR request.derived_mime_type <> target_evidence ->> 'mimeType'
       OR request.derived_width <> (target_evidence ->> 'width')::integer
       OR request.derived_height <> (target_evidence ->> 'height')::integer
       OR request.canonical_pixel_sha256 <>
          target_evidence ->> 'canonicalPixelSha256'
       OR request.pixel_decoder_sha256 <>
          target_evidence ->> 'pixelDecoderSha256' THEN
      RAISE EXCEPTION 'Mergin attachment staged evidence replay conflicts';
    END IF;
  ELSE
    UPDATE rockdev.mergin_attachment_imports
    SET state = 'PUBLISHING',
        version_created_at = evidence_version_created_at,
        manifest_file_change_kind =
          (target_evidence ->> 'manifestFileChangeKind')::rockdev.mergin_source_change_kind,
        previous_manifest_file_sha1 =
          target_evidence ->> 'previousManifestFileSha1',
        manifest_file_sha1 = target_evidence ->> 'manifestFileSha1',
        manifest_file_byte_size =
          (target_evidence ->> 'manifestFileByteSize')::bigint,
        derived_sha256 = target_evidence ->> 'observedSha256',
        derived_byte_size = (target_evidence ->> 'observedByteSize')::bigint,
        derived_mime_type = target_evidence ->> 'mimeType',
        derived_width = (target_evidence ->> 'width')::integer,
        derived_height = (target_evidence ->> 'height')::integer,
        canonical_pixel_sha256 = target_evidence ->> 'canonicalPixelSha256',
        pixel_decoder_sha256 = target_evidence ->> 'pixelDecoderSha256',
        gateway_request = target_gateway_request,
        gateway_request_sha256 = catalog.canonical_json_sha256(target_gateway_request)
    WHERE id = target_import_id;
  END IF;
  PERFORM rockdev.record_mergin_attachment_import_event(
    target_import_id, 'STAGED', request.active_worker_instance_id,
    target_lease_token,
    jsonb_build_object(
      'schemaVersion', 1,
      'gatewayRequestSha256', catalog.canonical_json_sha256(target_gateway_request),
      'manifestFileChangeKind', target_evidence ->> 'manifestFileChangeKind',
      'previousManifestFileSha1', target_evidence -> 'previousManifestFileSha1',
      'derivedSha256', target_evidence ->> 'observedSha256',
      'derivedByteSize', (target_evidence ->> 'observedByteSize')::bigint,
      'canonicalPixelSha256', target_evidence ->> 'canonicalPixelSha256',
      'pixelDecoderSha256', target_evidence ->> 'pixelDecoderSha256'
    )
  );
  RETURN true;
END;
$$;

CREATE FUNCTION rockdev.fail_mergin_attachment_import(
  target_import_id uuid,
  target_lease_token uuid,
  target_failure_code rockdev.mergin_attachment_failure_code
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, rockdev, catalog
AS $$
DECLARE
  request rockdev.mergin_attachment_imports%ROWTYPE;
  attempts integer;
  detail jsonb;
BEGIN
  SELECT * INTO STRICT request FROM rockdev.mergin_attachment_imports
  WHERE id = target_import_id FOR UPDATE;
  IF target_failure_code IS NULL OR target_lease_token IS NULL THEN
    RAISE EXCEPTION 'Mergin attachment failure lease is not active';
  END IF;
  IF request.protected_gateway_receipt IS NOT NULL
     OR request.promotion_rejection IS NOT NULL THEN
    RAISE EXCEPTION 'promotion-outcome Mergin attachment cannot regress to failure';
  END IF;
  IF request.last_result_lease_token = target_lease_token THEN
    IF EXISTS (
      SELECT 1
      FROM rockdev.mergin_attachment_import_events AS event
      WHERE event.import_id = target_import_id
        AND event.lease_token = target_lease_token
        AND event.event_kind IN ('FAILED', 'QUARANTINED')
        AND event.detail ->> 'failureCode' = target_failure_code::text
    ) THEN
      RETURN true;
    END IF;
    RAISE EXCEPTION 'Mergin attachment failure replay conflicts with retained evidence';
  END IF;
  IF request.state NOT IN ('CLAIMED', 'PUBLISHING')
     OR request.active_lease_token IS DISTINCT FROM target_lease_token
     OR request.lease_expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'Mergin attachment failure lease is not active';
  END IF;
  IF request.promotion_intent IS NULL
     AND NOT rockdev.mergin_attachment_import_source_is_current(target_import_id) THEN
    RETURN rockdev.mark_mergin_attachment_import_stale(
      request.id, request.active_worker_instance_id, target_lease_token
    );
  END IF;
  attempts := LEAST(5, request.failure_attempts + 1);
  detail := jsonb_build_object(
    'schemaVersion', 1, 'failureCode', target_failure_code,
    'failureAttempt', attempts,
    'gatewayRequestSha256', request.gateway_request_sha256
  );
  IF attempts >= 5 AND request.gateway_request IS NULL THEN
    detail := detail || jsonb_build_object('reason', 'failure_attempts_exhausted');
    UPDATE rockdev.mergin_attachment_imports
    SET state = 'QUARANTINED', quarantine_code = 'retry_exhausted',
        failure_attempts = attempts, last_failure_code = target_failure_code,
        last_failure_at = clock_timestamp(),
        last_result_lease_token = target_lease_token,
        active_lease_token = NULL, active_worker_instance_id = NULL,
        lease_expires_at = NULL, next_attempt_at = NULL,
        terminal_evidence = detail,
        terminal_evidence_sha256 = catalog.canonical_json_sha256(detail),
        terminal_at = clock_timestamp()
    WHERE id = target_import_id;
    PERFORM rockdev.record_mergin_attachment_import_event(
      target_import_id, 'QUARANTINED', request.active_worker_instance_id,
      target_lease_token, detail
    );
    INSERT INTO audit.events (
      actor_user_id, actor_service, action, target_type, target_id, detail
    ) VALUES (
      request.uploader_user_id, 'mergin-attachment-worker',
      'rockdev.mergin.attachment_import.quarantined',
      'rockdev.mergin_attachment_import', target_import_id::text, detail
    );
    INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
    VALUES ('rockdev.mergin.attachment_import.quarantined', target_import_id, detail);
  ELSE
    UPDATE rockdev.mergin_attachment_imports
    SET state = 'RETRY_WAIT', failure_attempts = attempts,
        last_failure_code = target_failure_code,
        last_failure_at = clock_timestamp(),
        last_result_lease_token = target_lease_token,
        active_lease_token = NULL, active_worker_instance_id = NULL,
        lease_expires_at = NULL,
        next_attempt_at = clock_timestamp() +
          make_interval(secs => LEAST(300, (5 * power(2, attempts - 1))::integer))
    WHERE id = target_import_id;
    PERFORM rockdev.record_mergin_attachment_import_event(
      target_import_id, 'FAILED', request.active_worker_instance_id,
      target_lease_token, detail
    );
  END IF;
  RETURN true;
END;
$$;

CREATE FUNCTION rockdev.quarantine_mergin_attachment_import(
  target_import_id uuid,
  target_lease_token uuid,
  target_quarantine_code rockdev.mergin_attachment_quarantine_code,
  target_evidence jsonb
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, rockdev, catalog
AS $$
DECLARE
  request rockdev.mergin_attachment_imports%ROWTYPE;
  detail jsonb;
BEGIN
  SELECT * INTO STRICT request FROM rockdev.mergin_attachment_imports
  WHERE id = target_import_id FOR UPDATE;
  IF target_quarantine_code IS NULL OR target_quarantine_code NOT IN (
    'historical_identity_mismatch', 'historical_attachment_missing',
    'manifest_integrity_failure', 'attachment_too_large',
    'image_decode_rejected', 'declared_hint_mismatch',
    'gateway_binding_rejected'
  ) THEN
    RAISE EXCEPTION 'Mergin attachment worker quarantine code is invalid';
  END IF;
  IF request.promotion_intent IS NOT NULL
     OR request.protected_gateway_receipt IS NOT NULL
     OR request.promotion_rejection IS NOT NULL THEN
    RAISE EXCEPTION 'promotion-intent Mergin attachment cannot regress to quarantine';
  END IF;
  detail := jsonb_build_object(
    'schemaVersion', 1, 'quarantineCode', target_quarantine_code,
    'evidence', target_evidence,
    'sourceBindingSha256', request.source_binding_sha256,
    'gatewayRequestSha256', request.gateway_request_sha256
  );
  IF jsonb_typeof(target_evidence) IS DISTINCT FROM 'object'
     OR octet_length(detail::text) > 65536 THEN
    RAISE EXCEPTION 'Mergin attachment quarantine evidence is invalid';
  END IF;
  IF request.last_result_lease_token = target_lease_token
     AND request.state = 'QUARANTINED' THEN
    IF request.quarantine_code <> target_quarantine_code
       OR request.terminal_evidence <> detail THEN
      RAISE EXCEPTION 'Mergin attachment quarantine replay conflicts';
    END IF;
    RETURN true;
  END IF;
  IF request.state NOT IN ('CLAIMED', 'PUBLISHING')
     OR target_lease_token IS NULL
     OR request.active_lease_token IS DISTINCT FROM target_lease_token
     OR request.lease_expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'Mergin attachment quarantine lease is not active';
  END IF;
  UPDATE rockdev.mergin_attachment_imports
  SET state = 'QUARANTINED', quarantine_code = target_quarantine_code,
      terminal_evidence = detail,
      terminal_evidence_sha256 = catalog.canonical_json_sha256(detail),
      last_result_lease_token = target_lease_token,
      active_lease_token = NULL, active_worker_instance_id = NULL,
      lease_expires_at = NULL, next_attempt_at = NULL,
      terminal_at = clock_timestamp()
  WHERE id = target_import_id;
  PERFORM rockdev.record_mergin_attachment_import_event(
    target_import_id, 'QUARANTINED', request.active_worker_instance_id,
    target_lease_token, detail
  );
  INSERT INTO audit.events (
    actor_user_id, actor_service, action, target_type, target_id, detail
  ) VALUES (
    request.uploader_user_id, 'mergin-attachment-worker',
    'rockdev.mergin.attachment_import.quarantined',
    'rockdev.mergin_attachment_import', target_import_id::text, detail
  );
  INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
  VALUES ('rockdev.mergin.attachment_import.quarantined', target_import_id, detail);
  RETURN true;
END;
$$;

CREATE FUNCTION rockdev.bind_mergin_attachment_source_receipt(
  target_import_id uuid,
  target_lease_token uuid,
  target_receipt jsonb
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, rockdev, catalog
AS $$
DECLARE
  request rockdev.mergin_attachment_imports%ROWTYPE;
  source_project_id rockdev.mergin_projects.id%TYPE;
  receipt_body jsonb;
  expected_receipt jsonb;
  receipt_digest text;
  top_key_count integer;
  object_key_count integer;
  receipt_verified_at timestamptz;
BEGIN
  SELECT local_project_id INTO STRICT source_project_id
  FROM rockdev.mergin_attachment_imports
  WHERE id = target_import_id;
  PERFORM project.id
  FROM rockdev.mergin_projects AS project
  WHERE project.id = source_project_id
  FOR UPDATE;
  SELECT * INTO STRICT request FROM rockdev.mergin_attachment_imports
  WHERE id = target_import_id FOR UPDATE;
  IF request.state <> 'PUBLISHING'
     OR target_lease_token IS NULL
     OR request.active_lease_token IS DISTINCT FROM target_lease_token
     OR request.lease_expires_at <= clock_timestamp()
     OR request.gateway_request IS NULL THEN
    RAISE EXCEPTION 'Mergin attachment receipt lease is not active and staged';
  END IF;
  IF jsonb_typeof(target_receipt) IS DISTINCT FROM 'object'
     OR jsonb_typeof(target_receipt -> 'object') IS DISTINCT FROM 'object'
     OR octet_length(target_receipt::text) > 65536 THEN
    RAISE EXCEPTION 'Mergin attachment gateway receipt is invalid';
  END IF;
  SELECT count(*) INTO top_key_count FROM jsonb_object_keys(target_receipt);
  SELECT count(*) INTO object_key_count FROM jsonb_object_keys(target_receipt -> 'object');
  IF jsonb_typeof(target_receipt #> '{object,verifiedAt}') IS DISTINCT FROM 'string' THEN
    RAISE EXCEPTION 'Mergin attachment gateway receipt verifiedAt is invalid';
  END IF;
  BEGIN
    receipt_verified_at := (target_receipt #>> '{object,verifiedAt}')::timestamptz;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'Mergin attachment gateway receipt verifiedAt is invalid';
  END;
  IF NOT isfinite(receipt_verified_at)
     OR target_receipt #>> '{object,verifiedAt}' IS DISTINCT FROM to_char(
       receipt_verified_at AT TIME ZONE 'UTC',
       'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
     ) THEN
    RAISE EXCEPTION 'Mergin attachment gateway receipt verifiedAt is not canonical UTC milliseconds';
  END IF;
  receipt_body := target_receipt - 'receiptSha256';
  receipt_digest := catalog.canonical_json_sha256(receipt_body);
  expected_receipt := jsonb_build_object(
    'schemaVersion', 1,
    'authority', 'MERGIN_IMPORT',
    'requestId', request.id,
    'requestSha256', request.gateway_request_sha256,
    'sourceBindingSha256',
      catalog.canonical_json_sha256(request.gateway_request -> 'sourceBinding'),
    'object', jsonb_build_object(
      'schemaVersion', 1,
      'objectKey', 'sha256/' || left(request.derived_sha256, 2) || '/' || request.derived_sha256,
      'sha256', request.derived_sha256,
      'byteSize', request.derived_byte_size,
      'mimeType', request.derived_mime_type,
      'width', request.derived_width,
      'height', request.derived_height,
      'canonicalPixelSha256', request.canonical_pixel_sha256,
      'pixelDecoderSha256', request.pixel_decoder_sha256,
      'verifiedAt', target_receipt #> '{object,verifiedAt}'
    ),
    'receiptSha256', receipt_digest
  );
  IF top_key_count <> 7 OR object_key_count <> 10
     OR target_receipt IS DISTINCT FROM expected_receipt
     OR target_receipt ->> 'receiptSha256' IS DISTINCT FROM receipt_digest THEN
    RAISE EXCEPTION 'Mergin attachment receipt conflicts with staged evidence';
  END IF;
  IF request.source_gateway_receipt IS NOT NULL THEN
    IF request.source_gateway_receipt IS DISTINCT FROM target_receipt
       OR request.source_gateway_receipt_sha256 IS DISTINCT FROM receipt_digest THEN
      RAISE EXCEPTION 'Mergin attachment stable source receipt replay conflicts';
    END IF;
  ELSE
    UPDATE rockdev.mergin_attachment_imports
    SET source_gateway_receipt = target_receipt,
        source_gateway_receipt_sha256 = receipt_digest
    WHERE id = target_import_id;
  END IF;
  PERFORM rockdev.record_mergin_attachment_import_event(
    target_import_id, 'SOURCE_RECEIPT_BOUND', request.active_worker_instance_id,
    target_lease_token,
    jsonb_build_object(
      'schemaVersion', 1, 'receiptSha256', receipt_digest,
      'gatewayRequestSha256', request.gateway_request_sha256,
      'objectKey', target_receipt #>> '{object,objectKey}',
      'objectSha256', request.derived_sha256
    )
  );
  PERFORM site.id
  FROM rockdev.boulders AS boulder
  JOIN rockdev.development_sites AS site ON site.id = boulder.site_id
  WHERE boulder.id = request.source_boulder_id
  FOR UPDATE OF site;
  PERFORM boulder.id
  FROM rockdev.boulders AS boulder
  WHERE boulder.id = request.source_boulder_id
  FOR UPDATE;
  PERFORM submission.id
  FROM rockdev.photo_submissions AS submission
  WHERE submission.id = request.photo_submission_id
  FOR UPDATE;
  IF request.promotion_intent IS NULL
     AND NOT rockdev.mergin_attachment_import_source_is_current(target_import_id) THEN
    PERFORM rockdev.mark_mergin_attachment_import_stale(
      request.id, request.active_worker_instance_id, target_lease_token
    );
    RETURN false;
  END IF;
  RETURN true;
END;
$$;

CREATE FUNCTION rockdev.begin_mergin_attachment_promotion(
  target_import_id uuid,
  target_lease_token uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, rockdev, catalog
AS $$
DECLARE
  request rockdev.mergin_attachment_imports%ROWTYPE;
  source_project_id rockdev.mergin_projects.id%TYPE;
  blob rockdev.media_blobs%ROWTYPE;
  intent jsonb;
  detail jsonb;
BEGIN
  SELECT local_project_id INTO STRICT source_project_id
  FROM rockdev.mergin_attachment_imports
  WHERE id = target_import_id;
  PERFORM project.id
  FROM rockdev.mergin_projects AS project
  WHERE project.id = source_project_id
  FOR UPDATE;
  SELECT * INTO STRICT request FROM rockdev.mergin_attachment_imports
  WHERE id = target_import_id FOR UPDATE;
  IF request.state <> 'PUBLISHING'
     OR target_lease_token IS NULL
     OR request.active_lease_token IS DISTINCT FROM target_lease_token
     OR request.lease_expires_at <= clock_timestamp()
     OR request.gateway_request IS NULL
     OR request.source_gateway_receipt IS NULL THEN
    RAISE EXCEPTION 'Mergin attachment promotion requires an active source-receipt lease';
  END IF;
  intent := jsonb_build_object(
    'schemaVersion', 1,
    'authority', 'MERGIN_PROTECTED_PROMOTION',
    'requestId', request.id,
    'sourceRequestSha256', request.gateway_request_sha256,
    'sourceBindingSha256',
      catalog.canonical_json_sha256(request.gateway_request -> 'sourceBinding'),
    'sourceReceiptSha256', request.source_gateway_receipt_sha256,
    'sourceObjectSha256', request.derived_sha256,
    'sourceObjectByteSize', request.derived_byte_size
  );
  IF request.promotion_intent IS NOT NULL THEN
    IF request.promotion_intent <> intent
       OR request.promotion_intent_sha256 <>
          catalog.canonical_json_sha256(intent) THEN
      RAISE EXCEPTION 'Mergin attachment promotion intent replay conflicts';
    END IF;
    RETURN request.promotion_intent;
  END IF;

  PERFORM site.id
  FROM rockdev.boulders AS boulder
  JOIN rockdev.development_sites AS site ON site.id = boulder.site_id
  WHERE boulder.id = request.source_boulder_id
  FOR UPDATE OF site;
  PERFORM boulder.id
  FROM rockdev.boulders AS boulder
  WHERE boulder.id = request.source_boulder_id
  FOR UPDATE;
  PERFORM submission.id
  FROM rockdev.photo_submissions AS submission
  WHERE submission.id = request.photo_submission_id
  FOR UPDATE;
  IF NOT rockdev.mergin_attachment_import_source_is_current(target_import_id) THEN
    PERFORM rockdev.mark_mergin_attachment_import_stale(
      request.id, request.active_worker_instance_id, target_lease_token
    );
    RETURN NULL;
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('rockdev.media-blob:' || request.derived_sha256, 0)
  );
  SELECT * INTO blob FROM rockdev.media_blobs
  WHERE sha256 = request.derived_sha256
  FOR UPDATE;
  IF FOUND AND (
    blob.purged_at IS NOT NULL
    OR blob.object_key <> request.source_gateway_receipt #>> '{object,objectKey}'
    OR blob.byte_size <> request.derived_byte_size
    OR blob.mime_type <> request.derived_mime_type
    OR blob.width <> request.derived_width
    OR blob.height <> request.derived_height
    OR EXISTS (
      SELECT 1 FROM rockdev.media_cleanup_requests AS cleanup
      WHERE cleanup.blob_id = blob.id
        AND cleanup.state IN (
          'APPROVED', 'CLAIMED', 'RECONCILIATION_REQUIRED',
          'COMPLETED', 'INTEGRITY_INCIDENT'
        )
    )
  ) THEN
    detail := jsonb_build_object(
      'schemaVersion', 1,
      'quarantineCode', 'storage_binding_conflict',
      'reason', 'protected_digest_unavailable_before_promotion_intent',
      'sourceReceiptSha256', request.source_gateway_receipt_sha256,
      'derivedSha256', request.derived_sha256
    );
    UPDATE rockdev.mergin_attachment_imports
    SET state = 'QUARANTINED', quarantine_code = 'storage_binding_conflict',
        terminal_evidence = detail,
        terminal_evidence_sha256 = catalog.canonical_json_sha256(detail),
        last_result_lease_token = target_lease_token,
        active_lease_token = NULL, active_worker_instance_id = NULL,
        lease_expires_at = NULL, next_attempt_at = NULL,
        terminal_at = clock_timestamp()
    WHERE id = target_import_id;
    PERFORM rockdev.record_mergin_attachment_import_event(
      target_import_id, 'QUARANTINED', request.active_worker_instance_id,
      target_lease_token, detail
    );
    INSERT INTO audit.events (
      actor_user_id, actor_service, action, target_type, target_id, detail
    ) VALUES (
      request.uploader_user_id, 'mergin-attachment-worker',
      'rockdev.mergin.attachment_import.quarantined',
      'rockdev.mergin_attachment_import', target_import_id::text, detail
    );
    INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
    VALUES ('rockdev.mergin.attachment_import.quarantined', target_import_id, detail);
    RETURN NULL;
  END IF;

  UPDATE rockdev.mergin_attachment_imports
  SET promotion_intent = intent,
      promotion_intent_sha256 = catalog.canonical_json_sha256(intent)
  WHERE id = target_import_id;
  PERFORM rockdev.record_mergin_attachment_import_event(
    target_import_id, 'PROMOTION_INTENT_STARTED', request.active_worker_instance_id,
    target_lease_token,
    jsonb_build_object(
      'schemaVersion', 1,
      'promotionIntentSha256', catalog.canonical_json_sha256(intent),
      'sourceReceiptSha256', request.source_gateway_receipt_sha256,
      'derivedSha256', request.derived_sha256
    )
  );
  RETURN intent;
END;
$$;

CREATE FUNCTION rockdev.bind_mergin_attachment_protected_receipt(
  target_import_id uuid,
  target_lease_token uuid,
  target_receipt jsonb
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, rockdev, catalog
AS $$
DECLARE
  request rockdev.mergin_attachment_imports%ROWTYPE;
  receipt_digest text;
  expected_receipt jsonb;
  top_key_count integer;
  object_key_count integer;
  receipt_verified_at timestamptz;
BEGIN
  SELECT * INTO STRICT request FROM rockdev.mergin_attachment_imports
  WHERE id = target_import_id FOR UPDATE;
  IF request.state <> 'PUBLISHING'
     OR target_lease_token IS NULL
     OR request.active_lease_token IS DISTINCT FROM target_lease_token
     OR request.lease_expires_at <= clock_timestamp()
     OR request.promotion_intent IS NULL
     OR request.source_gateway_receipt IS NULL
     OR request.promotion_rejection IS NOT NULL THEN
    RAISE EXCEPTION 'Mergin attachment protected-receipt lease is not active';
  END IF;
  IF jsonb_typeof(target_receipt) IS DISTINCT FROM 'object'
     OR jsonb_typeof(target_receipt -> 'object') IS DISTINCT FROM 'object'
     OR octet_length(target_receipt::text) > 65536 THEN
    RAISE EXCEPTION 'Mergin attachment protected receipt is invalid';
  END IF;
  SELECT count(*) INTO top_key_count FROM jsonb_object_keys(target_receipt);
  SELECT count(*) INTO object_key_count FROM jsonb_object_keys(target_receipt -> 'object');
  IF jsonb_typeof(target_receipt #> '{object,verifiedAt}') IS DISTINCT FROM 'string' THEN
    RAISE EXCEPTION 'Mergin attachment protected receipt verifiedAt is invalid';
  END IF;
  BEGIN
    receipt_verified_at := (target_receipt #>> '{object,verifiedAt}')::timestamptz;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'Mergin attachment protected receipt verifiedAt is invalid';
  END;
  IF NOT isfinite(receipt_verified_at)
     OR target_receipt #>> '{object,verifiedAt}' IS DISTINCT FROM to_char(
       receipt_verified_at AT TIME ZONE 'UTC',
       'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
     ) THEN
    RAISE EXCEPTION 'Mergin attachment protected receipt verifiedAt is not canonical UTC milliseconds';
  END IF;
  receipt_digest := catalog.canonical_json_sha256(target_receipt - 'receiptSha256');
  expected_receipt := jsonb_build_object(
    'schemaVersion', 1,
    'authority', 'MERGIN_PROTECTED_PROMOTION',
    'outcome', 'PROMOTED',
    'requestId', request.id,
    'promotionIntentSha256', request.promotion_intent_sha256,
    'sourceRequestSha256', request.gateway_request_sha256,
    'sourceBindingSha256',
      catalog.canonical_json_sha256(request.gateway_request -> 'sourceBinding'),
    'sourceReceiptSha256', request.source_gateway_receipt_sha256,
    'object', jsonb_build_object(
      'schemaVersion', 1,
      'objectKey', request.source_gateway_receipt #>> '{object,objectKey}',
      'sha256', request.derived_sha256,
      'byteSize', request.derived_byte_size,
      'mimeType', request.derived_mime_type,
      'width', request.derived_width,
      'height', request.derived_height,
      'canonicalPixelSha256', request.canonical_pixel_sha256,
      'pixelDecoderSha256', target_receipt #>> '{object,pixelDecoderSha256}',
      'verifiedAt', target_receipt #> '{object,verifiedAt}'
    ),
    'receiptSha256', receipt_digest
  );
  IF top_key_count <> 10 OR object_key_count <> 10
     OR COALESCE(
       target_receipt #>> '{object,pixelDecoderSha256}' !~ '^[a-f0-9]{64}$',
       true
     )
     OR target_receipt IS DISTINCT FROM expected_receipt
     OR target_receipt ->> 'receiptSha256' IS DISTINCT FROM receipt_digest THEN
    RAISE EXCEPTION 'Mergin attachment protected receipt conflicts with promotion intent';
  END IF;
  IF request.protected_gateway_receipt IS NOT NULL THEN
    IF request.protected_gateway_receipt IS DISTINCT FROM target_receipt
       OR request.protected_gateway_receipt_sha256 IS DISTINCT FROM receipt_digest THEN
      RAISE EXCEPTION 'Mergin attachment protected receipt replay conflicts';
    END IF;
  ELSE
    UPDATE rockdev.mergin_attachment_imports
    SET protected_gateway_receipt = target_receipt,
        protected_gateway_receipt_sha256 = receipt_digest
    WHERE id = target_import_id;
  END IF;
  PERFORM rockdev.record_mergin_attachment_import_event(
    target_import_id, 'PROTECTED_RECEIPT_BOUND', request.active_worker_instance_id,
    target_lease_token,
    jsonb_build_object(
      'schemaVersion', 1,
      'promotionIntentSha256', request.promotion_intent_sha256,
      'protectedReceiptSha256', receipt_digest,
      'objectSha256', request.derived_sha256
    )
  );
  RETURN true;
END;
$$;

CREATE FUNCTION rockdev.bind_mergin_attachment_promotion_rejection(
  target_import_id uuid,
  target_lease_token uuid,
  target_receipt jsonb
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, rockdev, catalog
AS $$
DECLARE
  request rockdev.mergin_attachment_imports%ROWTYPE;
  cleanup rockdev.media_cleanup_requests%ROWTYPE;
  cleanup_id uuid;
  receipt_digest text;
  expected_receipt jsonb;
  top_key_count integer;
BEGIN
  SELECT * INTO STRICT request FROM rockdev.mergin_attachment_imports
  WHERE id = target_import_id FOR UPDATE;
  IF request.state <> 'PUBLISHING'
     OR target_lease_token IS NULL
     OR request.active_lease_token IS DISTINCT FROM target_lease_token
     OR request.lease_expires_at <= clock_timestamp()
     OR request.promotion_intent IS NULL
     OR request.source_gateway_receipt IS NULL
     OR request.protected_gateway_receipt IS NOT NULL THEN
    RAISE EXCEPTION 'Mergin attachment promotion-rejection lease is not active';
  END IF;
  IF jsonb_typeof(target_receipt) IS DISTINCT FROM 'object'
     OR octet_length(target_receipt::text) > 65536 THEN
    RAISE EXCEPTION 'Mergin attachment promotion rejection is invalid';
  END IF;
  SELECT count(*) INTO top_key_count FROM jsonb_object_keys(target_receipt);
  IF jsonb_typeof(target_receipt -> 'cleanupRequestId') IS DISTINCT FROM 'string'
     OR COALESCE(
       target_receipt ->> 'cleanupRequestId' !~
         '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',
       true
     ) THEN
    RAISE EXCEPTION 'Mergin attachment promotion rejection cleanup ID is invalid';
  END IF;
  cleanup_id := (target_receipt ->> 'cleanupRequestId')::uuid;
  SELECT cleanup_row.* INTO cleanup
  FROM rockdev.media_cleanup_requests AS cleanup_row
  WHERE cleanup_row.id = cleanup_id
  FOR SHARE;
  IF NOT FOUND
     OR cleanup.target_kind IS DISTINCT FROM 'PROTECTED_OBJECT'
     OR cleanup.blob_id IS NULL
     OR cleanup.target_binding_sha256 IS DISTINCT FROM
       target_receipt ->> 'targetBindingSha256'
     OR cleanup.target_binding_sha256 IS DISTINCT FROM
       rockdev.compute_media_cleanup_target_binding_sha256(
         'PROTECTED_OBJECT', cleanup.blob_id, cleanup.storage_key,
         cleanup.expected_sha256, cleanup.expected_byte_size,
         cleanup.expected_mime_type, cleanup.expected_width,
         cleanup.expected_height, cleanup.expected_verified_at,
         NULL, NULL, NULL, NULL
       )
     OR cleanup.expected_sha256 IS DISTINCT FROM request.derived_sha256
     OR cleanup.storage_key IS DISTINCT FROM
       request.source_gateway_receipt #>> '{object,objectKey}'
     OR cleanup.expected_byte_size IS DISTINCT FROM request.derived_byte_size
     OR cleanup.expected_mime_type IS DISTINCT FROM request.derived_mime_type
     OR cleanup.expected_width IS DISTINCT FROM request.derived_width
     OR cleanup.expected_height IS DISTINCT FROM request.derived_height
     OR NOT (
       cleanup.state IN (
         'CLAIMED', 'RECONCILIATION_REQUIRED', 'COMPLETED', 'INTEGRITY_INCIDENT'
       )
       OR (cleanup.state = 'APPROVED' AND cleanup.attempts > 0)
     ) THEN
    RAISE EXCEPTION 'Mergin attachment promotion rejection conflicts with retained cleanup';
  END IF;
  receipt_digest := catalog.canonical_json_sha256(target_receipt - 'receiptSha256');
  expected_receipt := jsonb_build_object(
    'schemaVersion', 1,
    'authority', 'MERGIN_PROTECTED_PROMOTION',
    'outcome', 'REJECTED',
    'rejectionCode', 'PROTECTED_DIGEST_TOMBSTONED',
    'requestId', request.id,
    'promotionIntentSha256', request.promotion_intent_sha256,
    'sourceRequestSha256', request.gateway_request_sha256,
    'sourceBindingSha256',
      catalog.canonical_json_sha256(request.gateway_request -> 'sourceBinding'),
    'sourceReceiptSha256', request.source_gateway_receipt_sha256,
    'sourceObjectSha256', request.derived_sha256,
    'cleanupRequestId', cleanup.id,
    'targetBindingSha256', cleanup.target_binding_sha256,
    'receiptSha256', receipt_digest
  );
  IF top_key_count <> 13
     OR COALESCE(target_receipt ->> 'targetBindingSha256' !~ '^[a-f0-9]{64}$', true)
     OR target_receipt IS DISTINCT FROM expected_receipt
     OR target_receipt ->> 'receiptSha256' IS DISTINCT FROM receipt_digest
     THEN
    RAISE EXCEPTION 'Mergin attachment promotion rejection conflicts with retained cleanup';
  END IF;
  IF request.promotion_rejection IS NOT NULL THEN
    IF request.promotion_rejection IS DISTINCT FROM target_receipt
       OR request.promotion_rejection_sha256 IS DISTINCT FROM receipt_digest THEN
      RAISE EXCEPTION 'Mergin attachment promotion rejection replay conflicts';
    END IF;
  ELSE
    UPDATE rockdev.mergin_attachment_imports
    SET promotion_rejection = target_receipt,
        promotion_rejection_sha256 = receipt_digest
    WHERE id = target_import_id;
  END IF;
  PERFORM rockdev.record_mergin_attachment_import_event(
    target_import_id, 'PROMOTION_REJECTED', request.active_worker_instance_id,
    target_lease_token,
    jsonb_build_object(
      'schemaVersion', 1,
      'promotionIntentSha256', request.promotion_intent_sha256,
      'promotionRejectionSha256', receipt_digest,
      'cleanupRequestId', target_receipt ->> 'cleanupRequestId',
      'targetBindingSha256', target_receipt ->> 'targetBindingSha256'
    )
  );
  RETURN true;
END;
$$;

CREATE FUNCTION rockdev.resolve_mergin_attachment_import(
  target_import_id uuid,
  target_lease_token uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, rockdev, catalog
AS $$
DECLARE
  request rockdev.mergin_attachment_imports%ROWTYPE;
  source_project_id rockdev.mergin_projects.id%TYPE;
  blob rockdev.media_blobs%ROWTYPE;
  cleanup rockdev.media_cleanup_requests%ROWTYPE;
  blob_id uuid;
  cleanup_request_id uuid;
  cleanup_binding_sha256 text;
  cleanup_detail jsonb;
  source_current boolean;
  cleanup_found boolean := false;
  cleanup_locked boolean := false;
  cleanup_binding_exact boolean := false;
  cleanup_terminal_purge_exact boolean := false;
  cleanup_receipt_byte_size bigint;
  cleanup_prepared_at timestamptz;
  cleanup_gateway_completed_at timestamptz;
  blob_inserted boolean := false;
  detail jsonb;
BEGIN
  SELECT local_project_id INTO STRICT source_project_id
  FROM rockdev.mergin_attachment_imports
  WHERE id = target_import_id;
  PERFORM project.id
  FROM rockdev.mergin_projects AS project
  WHERE project.id = source_project_id
  FOR UPDATE;
  SELECT * INTO STRICT request FROM rockdev.mergin_attachment_imports
  WHERE id = target_import_id FOR UPDATE;
  IF request.state IN ('STALE', 'QUARANTINED', 'COMPLETED') THEN
    IF target_lease_token IS NULL
       OR request.last_result_lease_token IS DISTINCT FROM target_lease_token THEN
      RAISE EXCEPTION 'resolved Mergin attachment replay uses an unknown lease';
    END IF;
    PERFORM rockdev.record_mergin_attachment_import_event(
      target_import_id, 'REPLAYED', NULL, target_lease_token,
      jsonb_build_object(
        'schemaVersion', 1,
        'protectedReceiptSha256', request.protected_gateway_receipt_sha256,
        'promotionRejectionSha256', request.promotion_rejection_sha256
      )
    );
    RETURN true;
  END IF;
  IF request.state <> 'PUBLISHING'
     OR target_lease_token IS NULL
     OR request.active_lease_token IS DISTINCT FROM target_lease_token
     OR request.lease_expires_at <= clock_timestamp()
     OR request.promotion_intent IS NULL
     OR ((request.protected_gateway_receipt IS NULL) =
         (request.promotion_rejection IS NULL)) THEN
    RAISE EXCEPTION 'Mergin attachment resolution requires one durable promotion outcome';
  END IF;

  -- Resolve currentness under the same source-row lock order used by
  -- reconciliation before classifying either promotion outcome.
  PERFORM site.id
  FROM rockdev.boulders AS boulder
  JOIN rockdev.development_sites AS site ON site.id = boulder.site_id
  WHERE boulder.id = request.source_boulder_id
  FOR UPDATE OF site;
  PERFORM boulder.id
  FROM rockdev.boulders AS boulder
  WHERE boulder.id = request.source_boulder_id
  FOR UPDATE;
  PERFORM submission.id
  FROM rockdev.photo_submissions AS submission
  WHERE submission.id = request.photo_submission_id
  FOR UPDATE;
  source_current := rockdev.mergin_attachment_import_source_is_current(target_import_id);

  IF request.promotion_rejection IS NOT NULL THEN
    detail := jsonb_build_object(
      'schemaVersion', 1,
      'terminalKind', CASE WHEN source_current THEN 'QUARANTINED' ELSE 'STALE' END,
      'quarantineCode', CASE WHEN source_current THEN 'storage_binding_conflict' ELSE NULL END,
      'reason', 'protected_digest_tombstoned',
      'promotionIntentSha256', request.promotion_intent_sha256,
      'promotionRejectionSha256', request.promotion_rejection_sha256,
      'derivedSha256', request.derived_sha256,
      'cleanupRequestId', request.promotion_rejection ->> 'cleanupRequestId',
      'targetBindingSha256', request.promotion_rejection ->> 'targetBindingSha256',
      'sourceCurrent', source_current
    );
    UPDATE rockdev.mergin_attachment_imports
    SET state = CASE
          WHEN source_current THEN 'QUARANTINED'::rockdev.mergin_attachment_import_state
          ELSE 'STALE'::rockdev.mergin_attachment_import_state
        END,
        quarantine_code = CASE
          WHEN source_current THEN 'storage_binding_conflict'::rockdev.mergin_attachment_quarantine_code
          ELSE NULL::rockdev.mergin_attachment_quarantine_code
        END,
        terminal_evidence = detail,
        terminal_evidence_sha256 = catalog.canonical_json_sha256(detail),
        last_result_lease_token = target_lease_token,
        active_lease_token = NULL, active_worker_instance_id = NULL,
        lease_expires_at = NULL, next_attempt_at = NULL,
        terminal_at = clock_timestamp()
    WHERE id = target_import_id;
    PERFORM rockdev.record_mergin_attachment_import_event(
      target_import_id,
      (CASE WHEN source_current THEN 'QUARANTINED' ELSE 'STALE' END)::rockdev.mergin_attachment_import_event_kind,
      request.active_worker_instance_id,
      target_lease_token, detail
    );
    INSERT INTO audit.events (
      actor_user_id, actor_service, action, target_type, target_id, detail
    ) VALUES (
      request.uploader_user_id, 'mergin-attachment-worker',
      CASE WHEN source_current
        THEN 'rockdev.mergin.attachment_import.quarantined'
        ELSE 'rockdev.mergin.attachment_import.stale'
      END,
      'rockdev.mergin_attachment_import', target_import_id::text, detail
    );
    INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
    VALUES (
      CASE WHEN source_current
        THEN 'rockdev.mergin.attachment_import.quarantined'
        ELSE 'rockdev.mergin.attachment_import.stale'
      END,
      target_import_id, detail
    );
    RETURN true;
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('rockdev.media-blob:' || request.derived_sha256, 0)
  );
  SELECT * INTO blob FROM rockdev.media_blobs
  WHERE sha256 = request.derived_sha256
  FOR UPDATE;
  IF FOUND THEN
    -- The blob row is the shared serialization point with cleanup review,
    -- claim, and completion. Do not lock cleanup rows here: migration 023
    -- deliberately takes cleanup before blob, so reversing that order would
    -- introduce a deadlock.
    SELECT cleanup_row.* INTO cleanup
    FROM rockdev.media_cleanup_requests AS cleanup_row
    WHERE cleanup_row.blob_id = blob.id
      AND cleanup_row.state <> 'CANCELLED';
    cleanup_found := FOUND;
    cleanup_locked := cleanup_found AND cleanup.state IN (
      'APPROVED', 'CLAIMED', 'RECONCILIATION_REQUIRED',
      'COMPLETED', 'INTEGRITY_INCIDENT'
    );
    cleanup_binding_exact := cleanup_found AND COALESCE(
      cleanup.target_kind = 'PROTECTED_OBJECT'
      AND cleanup.blob_id = blob.id
      AND cleanup.storage_key = blob.object_key
      AND cleanup.expected_sha256 = blob.sha256
      AND cleanup.expected_byte_size = blob.byte_size
      AND cleanup.expected_mime_type = blob.mime_type
      AND cleanup.expected_width = blob.width
      AND cleanup.expected_height = blob.height
      AND cleanup.expected_verified_at = blob.verified_at
      AND cleanup.target_binding_sha256 =
        rockdev.compute_media_cleanup_target_binding_sha256(
          'PROTECTED_OBJECT', blob.id, blob.object_key, blob.sha256,
          blob.byte_size, blob.mime_type, blob.width, blob.height,
          blob.verified_at, NULL, NULL, NULL, NULL
        ),
      false
    );
    IF cleanup_binding_exact
       AND cleanup.state IN ('COMPLETED', 'INTEGRITY_INCIDENT')
       AND jsonb_typeof(cleanup.completion_receipt) = 'object'
       AND jsonb_typeof(cleanup.completion_receipt -> 'byteSize') = 'number'
       AND jsonb_typeof(cleanup.completion_receipt -> 'preparedAt') = 'string'
       AND jsonb_typeof(cleanup.completion_receipt -> 'completedAt') = 'string'
       AND jsonb_typeof(cleanup.completion_receipt -> 'workerInstanceId') = 'string' THEN
      BEGIN
        cleanup_receipt_byte_size :=
          (cleanup.completion_receipt ->> 'byteSize')::bigint;
        cleanup_prepared_at :=
          (cleanup.completion_receipt ->> 'preparedAt')::timestamptz;
        cleanup_gateway_completed_at :=
          (cleanup.completion_receipt ->> 'completedAt')::timestamptz;
        cleanup_terminal_purge_exact := COALESCE(
          cleanup.completed_at IS NOT NULL
          AND cleanup.completed_at = blob.purged_at
          AND cleanup.completion_lease_token IS NOT NULL
          AND cleanup.completion_receipt_sha256 = encode(
            public.digest(
              convert_to(cleanup.completion_receipt::text, 'UTF8'),
              'sha256'
            ),
            'hex'
          )
          AND cleanup.completion_receipt = jsonb_build_object(
            'schemaVersion', 1,
            'cleanupRequestId', cleanup.id,
            'leaseToken', cleanup.completion_lease_token,
            'workerInstanceId', cleanup.completion_receipt -> 'workerInstanceId',
            'targetBindingSha256', cleanup.target_binding_sha256,
            'targetKind', 'PROTECTED_OBJECT',
            'storageKey', cleanup.storage_key,
            'sha256', cleanup.expected_sha256,
            'byteSize', cleanup.expected_byte_size,
            'outcome', 'DELETED',
            'preparedAt', cleanup.completion_receipt -> 'preparedAt',
            'completedAt', cleanup.completion_receipt -> 'completedAt'
          )
          AND cleanup_receipt_byte_size = cleanup.expected_byte_size
          AND isfinite(cleanup_prepared_at)
          AND isfinite(cleanup_gateway_completed_at)
          AND cleanup_prepared_at <= cleanup_gateway_completed_at
          AND cleanup_gateway_completed_at <= cleanup.completed_at
          AND (
            (cleanup.state = 'COMPLETED'
             AND cleanup.completion_disposition IN ('ON_TIME', 'LATE_RECONCILED'))
            OR
            (cleanup.state = 'INTEGRITY_INCIDENT'
             AND cleanup.completion_disposition = 'INTEGRITY_INCIDENT')
          )
          AND rockdev.media_cleanup_has_exact_approval(cleanup.id)
          AND EXISTS (
            SELECT 1
            FROM rockdev.media_cleanup_events AS claim_event
            WHERE claim_event.request_id = cleanup.id
              AND claim_event.lease_token = cleanup.completion_lease_token
              AND claim_event.worker_instance_id::text =
                cleanup.completion_receipt ->> 'workerInstanceId'
              AND claim_event.event_kind IN ('CLAIMED', 'LEASE_RECLAIMED')
          ),
          false
        );
      EXCEPTION WHEN OTHERS THEN
        cleanup_terminal_purge_exact := false;
      END;
    END IF;
    IF blob.object_key <> request.protected_gateway_receipt #>> '{object,objectKey}'
       OR blob.byte_size <>
          (request.protected_gateway_receipt #>> '{object,byteSize}')::bigint
       OR blob.mime_type <> request.protected_gateway_receipt #>> '{object,mimeType}'
       OR blob.width <>
          (request.protected_gateway_receipt #>> '{object,width}')::integer
       OR blob.height <>
          (request.protected_gateway_receipt #>> '{object,height}')::integer
       OR blob.verified_at <>
          (request.protected_gateway_receipt #>> '{object,verifiedAt}')::timestamptz
       OR (cleanup_found AND NOT cleanup_binding_exact)
       OR (source_current AND (blob.purged_at IS NOT NULL OR cleanup_locked))
       OR (
         NOT source_current
         AND blob.purged_at IS NOT NULL
         AND NOT cleanup_terminal_purge_exact
       )
       OR (
         NOT source_current
         AND cleanup.state IN ('COMPLETED', 'INTEGRITY_INCIDENT')
         AND NOT cleanup_terminal_purge_exact
       ) THEN
      detail := jsonb_build_object(
        'schemaVersion', 1, 'quarantineCode', 'storage_binding_conflict',
        'reason', 'protected_blob_binding_or_cleanup_conflict',
        'protectedReceiptSha256', request.protected_gateway_receipt_sha256,
        'derivedSha256', request.derived_sha256,
        'sourceCurrent', source_current,
        'cleanupLocked', cleanup_locked,
        'cleanupRequestId', CASE WHEN cleanup_found THEN cleanup.id ELSE NULL END,
        'cleanupBindingExact', cleanup_binding_exact,
        'cleanupTerminalPurgeExact', cleanup_terminal_purge_exact
      );
      UPDATE rockdev.mergin_attachment_imports
      SET state = 'QUARANTINED', quarantine_code = 'storage_binding_conflict',
          terminal_evidence = detail,
          terminal_evidence_sha256 = catalog.canonical_json_sha256(detail),
          last_result_lease_token = target_lease_token,
          active_lease_token = NULL, active_worker_instance_id = NULL,
          lease_expires_at = NULL, next_attempt_at = NULL,
          terminal_at = clock_timestamp()
      WHERE id = target_import_id;
      PERFORM rockdev.record_mergin_attachment_import_event(
        target_import_id, 'QUARANTINED', request.active_worker_instance_id,
        target_lease_token, detail
      );
      INSERT INTO audit.events (
        actor_user_id, actor_service, action, target_type, target_id, detail
      ) VALUES (
        request.uploader_user_id, 'mergin-attachment-worker',
        'rockdev.mergin.attachment_import.quarantined',
        'rockdev.mergin_attachment_import', target_import_id::text, detail
      );
      INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
      VALUES ('rockdev.mergin.attachment_import.quarantined', target_import_id, detail);
      RETURN true;
    END IF;
    blob_id := blob.id;
  ELSE
    blob_id := gen_random_uuid();
    INSERT INTO rockdev.media_blobs (
      id, object_key, sha256, byte_size, mime_type,
      width, height, verified_at
    ) VALUES (
      blob_id, request.protected_gateway_receipt #>> '{object,objectKey}',
      request.protected_gateway_receipt #>> '{object,sha256}',
      (request.protected_gateway_receipt #>> '{object,byteSize}')::bigint,
      request.protected_gateway_receipt #>> '{object,mimeType}',
      (request.protected_gateway_receipt #>> '{object,width}')::integer,
      (request.protected_gateway_receipt #>> '{object,height}')::integer,
      (request.protected_gateway_receipt #>> '{object,verifiedAt}')::timestamptz
    );
    blob_inserted := true;
  END IF;

  IF NOT source_current THEN
    IF cleanup_found THEN
      cleanup_request_id := cleanup.id;
      cleanup_binding_sha256 := cleanup.target_binding_sha256;
    END IF;
    IF cleanup_request_id IS NULL AND blob_inserted THEN
      cleanup_request_id := gen_random_uuid();
      cleanup_binding_sha256 := rockdev.compute_media_cleanup_target_binding_sha256(
        'PROTECTED_OBJECT', blob_id,
        request.protected_gateway_receipt #>> '{object,objectKey}',
        request.protected_gateway_receipt #>> '{object,sha256}',
        (request.protected_gateway_receipt #>> '{object,byteSize}')::bigint,
        request.protected_gateway_receipt #>> '{object,mimeType}',
        (request.protected_gateway_receipt #>> '{object,width}')::integer,
        (request.protected_gateway_receipt #>> '{object,height}')::integer,
        (request.protected_gateway_receipt #>> '{object,verifiedAt}')::timestamptz,
        NULL, NULL, NULL, NULL
      );
      INSERT INTO rockdev.media_cleanup_requests (
        id, target_kind, blob_id, storage_key, expected_sha256,
        expected_byte_size, expected_mime_type, expected_width, expected_height,
        expected_verified_at, target_binding_sha256, requested_by,
        request_reason, minimum_retention
      ) VALUES (
        cleanup_request_id, 'PROTECTED_OBJECT', blob_id,
        request.protected_gateway_receipt #>> '{object,objectKey}',
        request.protected_gateway_receipt #>> '{object,sha256}',
        (request.protected_gateway_receipt #>> '{object,byteSize}')::bigint,
        request.protected_gateway_receipt #>> '{object,mimeType}',
        (request.protected_gateway_receipt #>> '{object,width}')::integer,
        (request.protected_gateway_receipt #>> '{object,height}')::integer,
        (request.protected_gateway_receipt #>> '{object,verifiedAt}')::timestamptz,
        cleanup_binding_sha256, request.uploader_user_id,
        'stale Mergin attachment protected promotion', interval '30 days'
      );
      cleanup_detail := jsonb_build_object(
        'schemaVersion', 1,
        'cleanupRequestId', cleanup_request_id,
        'targetKind', 'PROTECTED_OBJECT',
        'blobId', blob_id,
        'targetBindingSha256', cleanup_binding_sha256,
        'minimumRetentionSeconds', 2592000,
        'sourceImportId', request.id
      );
      PERFORM rockdev.record_media_cleanup_evidence(
        cleanup_request_id, 'REQUESTED', request.uploader_user_id,
        NULL, NULL, NULL, cleanup_detail
      );
    END IF;
    detail := jsonb_build_object(
      'schemaVersion', 1,
      'reason', 'source_event_row_path_no_longer_current_after_promotion_intent',
      'sourceBindingSha256', request.source_binding_sha256,
      'promotionIntentSha256', request.promotion_intent_sha256,
      'protectedReceiptSha256', request.protected_gateway_receipt_sha256,
      'blobId', blob_id,
      'cleanupRequestId', cleanup_request_id,
      'cleanupTargetBindingSha256', cleanup_binding_sha256
    );
    UPDATE rockdev.mergin_attachment_imports
    SET state = 'STALE', last_result_lease_token = target_lease_token,
        active_lease_token = NULL, active_worker_instance_id = NULL,
        lease_expires_at = NULL, next_attempt_at = NULL,
        terminal_evidence = detail,
        terminal_evidence_sha256 = catalog.canonical_json_sha256(detail),
        terminal_at = clock_timestamp()
    WHERE id = target_import_id;
    PERFORM rockdev.record_mergin_attachment_import_event(
      target_import_id, 'STALE', request.active_worker_instance_id,
      target_lease_token, detail
    );
    INSERT INTO audit.events (
      actor_user_id, actor_service, action, target_type, target_id, detail
    ) VALUES (
      request.uploader_user_id, 'mergin-attachment-worker',
      'rockdev.mergin.attachment_import.stale',
      'rockdev.mergin_attachment_import', target_import_id::text, detail
    );
    INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
    VALUES ('rockdev.mergin.attachment_import.stale', target_import_id, detail);
    RETURN true;
  END IF;

  INSERT INTO rockdev.protected_photos (
    id, submission_id, blob_id, uploader_user_id,
    canonical_pixel_sha256, pixel_decoder_sha256
  ) VALUES (
    request.id, request.photo_submission_id, blob_id,
    request.uploader_user_id,
    request.protected_gateway_receipt #>> '{object,canonicalPixelSha256}',
    request.protected_gateway_receipt #>> '{object,pixelDecoderSha256}'
  );
  detail := jsonb_build_object(
    'schemaVersion', 1,
    'photoId', request.id,
    'blobId', blob_id,
    'sourceReceiptSha256', request.source_gateway_receipt_sha256,
    'promotionIntentSha256', request.promotion_intent_sha256,
    'protectedReceiptSha256', request.protected_gateway_receipt_sha256,
    'sourceBindingSha256', request.source_binding_sha256,
    'derivedSha256', request.derived_sha256,
    'canonicalPixelSha256',
      request.protected_gateway_receipt #>> '{object,canonicalPixelSha256}',
    'pixelDecoderSha256',
      request.protected_gateway_receipt #>> '{object,pixelDecoderSha256}'
  );
  UPDATE rockdev.mergin_attachment_imports
  SET state = 'COMPLETED', last_result_lease_token = target_lease_token,
      active_lease_token = NULL, active_worker_instance_id = NULL,
      lease_expires_at = NULL, next_attempt_at = NULL,
      completed_at = clock_timestamp(), terminal_at = clock_timestamp()
  WHERE id = target_import_id;
  PERFORM rockdev.record_mergin_attachment_import_event(
    target_import_id, 'COMPLETED', request.active_worker_instance_id,
    target_lease_token, detail
  );
  INSERT INTO audit.events (
    actor_user_id, actor_service, action, target_type, target_id, detail
  ) VALUES (
    request.uploader_user_id, 'mergin-attachment-worker',
    'rockdev.mergin.attachment_import.completed',
    'rockdev.protected_photo', target_import_id::text, detail
  );
  INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
  VALUES ('rockdev.mergin.attachment_import.completed', target_import_id, detail);
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION rockdev.media_blob_is_purgeable(target_blob_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM rockdev.media_blobs AS blob
    WHERE blob.id = target_blob_id
      AND blob.purged_at IS NULL
  )
  AND NOT EXISTS (
    SELECT 1
    FROM rockdev.protected_photos AS photo
    WHERE photo.blob_id = target_blob_id
      AND photo.deleted_at IS NULL
  )
  AND NOT EXISTS (
    SELECT 1
    FROM rockdev.drawing_documents AS document
    WHERE document.background_blob_id = target_blob_id
  )
  AND NOT EXISTS (
    SELECT 1
    FROM rockdev.promotion_snapshot_blobs AS snapshot_blob
    WHERE snapshot_blob.blob_id = target_blob_id
  )
  AND NOT EXISTS (
    SELECT 1
    FROM catalog.rockdev_topo_media_checkpoints AS checkpoint
    WHERE checkpoint.photo_source_blob_id = target_blob_id
  )
  AND NOT EXISTS (
    SELECT 1
    FROM rockdev.media_blobs AS blob
    JOIN rockdev.mergin_attachment_imports AS request
      ON request.derived_sha256 = blob.sha256
    WHERE blob.id = target_blob_id
      AND request.promotion_intent IS NOT NULL
      AND request.state NOT IN ('STALE', 'QUARANTINED', 'COMPLETED')
  );
$$;

CREATE FUNCTION rockdev.assert_mergin_attachment_worker_access()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  worker pg_catalog.pg_roles%ROWTYPE;
  expected_functions oid[] := ARRAY[
    'rockdev.assert_mergin_attachment_worker_access()'::regprocedure::oid,
    'rockdev.claim_mergin_attachment_import(text,interval)'::regprocedure::oid,
    'rockdev.stage_mergin_attachment_import(uuid,uuid,jsonb,jsonb)'::regprocedure::oid,
    'rockdev.fail_mergin_attachment_import(uuid,uuid,rockdev.mergin_attachment_failure_code)'::regprocedure::oid,
    'rockdev.quarantine_mergin_attachment_import(uuid,uuid,rockdev.mergin_attachment_quarantine_code,jsonb)'::regprocedure::oid,
    'rockdev.bind_mergin_attachment_source_receipt(uuid,uuid,jsonb)'::regprocedure::oid,
    'rockdev.begin_mergin_attachment_promotion(uuid,uuid)'::regprocedure::oid,
    'rockdev.bind_mergin_attachment_protected_receipt(uuid,uuid,jsonb)'::regprocedure::oid,
    'rockdev.bind_mergin_attachment_promotion_rejection(uuid,uuid,jsonb)'::regprocedure::oid,
    'rockdev.resolve_mergin_attachment_import(uuid,uuid)'::regprocedure::oid
  ];
BEGIN
  IF session_user <> 'topomare_mergin_attachment_worker'
     OR current_database() <> 'topomare' THEN
    RAISE EXCEPTION 'Mergin attachment worker database identity is invalid';
  END IF;
  SELECT * INTO STRICT worker FROM pg_catalog.pg_roles
  WHERE rolname = session_user;
  IF NOT worker.rolcanlogin OR worker.rolinherit OR worker.rolsuper
     OR worker.rolcreatedb OR worker.rolcreaterole OR worker.rolreplication
     OR worker.rolbypassrls OR worker.rolconnlimit <> 4
     OR (worker.rolvaliduntil IS NOT NULL
         AND worker.rolvaliduntil <> 'infinity'::timestamptz)
     OR worker.rolconfig IS NOT NULL
     OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_db_role_setting
       WHERE setrole = worker.oid
     )
     OR NOT pg_catalog.has_database_privilege(worker.rolname, 'topomare', 'CONNECT')
     OR pg_catalog.has_database_privilege(worker.rolname, 'topomare', 'CREATE')
     OR pg_catalog.has_database_privilege(worker.rolname, 'topomare', 'TEMP')
     OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_auth_members
       WHERE member = worker.oid OR roleid = worker.oid
     )
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_database WHERE datdba = worker.oid)
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspowner = worker.oid)
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_class WHERE relowner = worker.oid)
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_proc WHERE proowner = worker.oid)
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.pg_namespace AS namespace
       CROSS JOIN LATERAL pg_catalog.aclexplode(namespace.nspacl) AS privilege
       WHERE namespace.nspname = 'public' AND privilege.grantee = worker.oid
     )
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.pg_class AS relation
       JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = relation.relnamespace
       CROSS JOIN LATERAL pg_catalog.aclexplode(relation.relacl) AS privilege
       WHERE namespace.nspname = 'public' AND privilege.grantee = worker.oid
     )
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.pg_attribute AS attribute
       JOIN pg_catalog.pg_class AS relation ON relation.oid = attribute.attrelid
       JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = relation.relnamespace
       CROSS JOIN LATERAL pg_catalog.aclexplode(attribute.attacl) AS privilege
       WHERE namespace.nspname = 'public' AND privilege.grantee = worker.oid
     )
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.pg_proc AS procedure
       JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = procedure.pronamespace
       CROSS JOIN LATERAL pg_catalog.aclexplode(procedure.proacl) AS privilege
       WHERE namespace.nspname = 'public' AND privilege.grantee = worker.oid
     ) THEN
    RAISE EXCEPTION 'Mergin attachment worker role boundary is unsafe';
  END IF;
  IF NOT pg_catalog.has_schema_privilege(worker.rolname, 'rockdev', 'USAGE')
     OR pg_catalog.has_schema_privilege(worker.rolname, 'rockdev', 'CREATE')
     OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_namespace AS namespace
       WHERE namespace.nspname IN ('iam', 'catalog', 'audit', 'platform')
         AND (
           pg_catalog.has_schema_privilege(worker.rolname, namespace.oid, 'USAGE')
           OR pg_catalog.has_schema_privilege(worker.rolname, namespace.oid, 'CREATE')
         )
     )
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.pg_class AS relation
       JOIN pg_catalog.pg_namespace AS namespace
         ON namespace.oid = relation.relnamespace
       WHERE namespace.nspname IN ('iam', 'catalog', 'rockdev', 'audit', 'platform')
         AND relation.relkind IN ('r', 'p', 'v', 'm', 'f')
         AND (
           pg_catalog.has_table_privilege(
             worker.rolname, relation.oid,
             'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'
           )
           OR pg_catalog.has_any_column_privilege(
             worker.rolname, relation.oid, 'SELECT,INSERT,UPDATE,REFERENCES'
           )
         )
     )
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.pg_class AS sequence
       JOIN pg_catalog.pg_namespace AS namespace
         ON namespace.oid = sequence.relnamespace
       WHERE namespace.nspname IN ('iam', 'catalog', 'rockdev', 'audit', 'platform')
         AND CASE WHEN sequence.relkind = 'S' THEN
           pg_catalog.has_sequence_privilege(
             worker.rolname, sequence.oid, 'SELECT,USAGE,UPDATE'
           )
         ELSE false END
     )
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.pg_proc AS procedure
       JOIN pg_catalog.pg_namespace AS namespace
         ON namespace.oid = procedure.pronamespace
       WHERE namespace.nspname IN ('iam', 'catalog', 'rockdev', 'audit', 'platform')
         AND pg_catalog.has_function_privilege(
           worker.rolname, procedure.oid, 'EXECUTE'
         )
         AND NOT procedure.oid = ANY(expected_functions)
     )
     OR EXISTS (
       SELECT 1 FROM unnest(expected_functions) AS expected(function_oid)
       WHERE NOT pg_catalog.has_function_privilege(
         worker.rolname, expected.function_oid, 'EXECUTE'
       )
     ) THEN
    RAISE EXCEPTION 'Mergin attachment worker privilege allowlist is unsafe';
  END IF;
  RETURN true;
END;
$$;

REVOKE ALL ON TABLE
  rockdev.mergin_attachment_imports,
  rockdev.mergin_attachment_import_events
FROM PUBLIC;
REVOKE ALL ON SEQUENCE rockdev.mergin_attachment_import_events_id_seq FROM PUBLIC;
REVOKE ALL ON FUNCTION
  rockdev.mergin_attachment_request_uuid(uuid,bigint,text,text),
  rockdev.record_mergin_attachment_import_event(
    uuid,rockdev.mergin_attachment_import_event_kind,text,uuid,jsonb
  ),
  rockdev.reject_mergin_attachment_event_mutation(),
  rockdev.protect_mergin_attachment_import(),
  rockdev.enqueue_mergin_attachment_import(uuid,uuid,bigint),
  rockdev.mergin_attachment_import_source_is_current(uuid),
  rockdev.mark_mergin_attachment_import_stale(uuid,text,uuid),
  rockdev.claim_mergin_attachment_import(text,interval),
  rockdev.stage_mergin_attachment_import(uuid,uuid,jsonb,jsonb),
  rockdev.fail_mergin_attachment_import(
    uuid,uuid,rockdev.mergin_attachment_failure_code
  ),
  rockdev.quarantine_mergin_attachment_import(
    uuid,uuid,rockdev.mergin_attachment_quarantine_code,jsonb
  ),
  rockdev.bind_mergin_attachment_source_receipt(uuid,uuid,jsonb),
  rockdev.begin_mergin_attachment_promotion(uuid,uuid),
  rockdev.bind_mergin_attachment_protected_receipt(uuid,uuid,jsonb),
  rockdev.bind_mergin_attachment_promotion_rejection(uuid,uuid,jsonb),
  rockdev.resolve_mergin_attachment_import(uuid,uuid),
  rockdev.assert_mergin_attachment_worker_access()
FROM PUBLIC;

COMMENT ON TABLE rockdev.mergin_attachment_imports IS
  'Authoritative immutable Mergin source event/row/path attachment-import ledger with leased retries and stable source-image gateway receipts.';
COMMENT ON FUNCTION rockdev.enqueue_mergin_attachment_import(uuid,uuid,bigint) IS
  'Mergin reconciler boundary: binds the exact intake batch, accepted event, photo row UUID, project version manifest, author, and relative path; no legacy declarations are adopted.';
COMMENT ON FUNCTION rockdev.bind_mergin_attachment_source_receipt(uuid,uuid,jsonb) IS
  'Durably binds the exact stable MERGIN_IMPORT source-CAS receipt before any protected-store effect.';
COMMENT ON FUNCTION rockdev.begin_mergin_attachment_promotion(uuid,uuid) IS
  'Durably fixes the exact source-receipt-bound primary-store promotion intent before the gateway promotion route may be called.';
COMMENT ON FUNCTION rockdev.resolve_mergin_attachment_import(uuid,uuid) IS
  'Resolves a durable protected promotion outcome to a protected photo, a stale tracked blob with independently reviewed cleanup, or a tombstone storage conflict.';
COMMENT ON FUNCTION rockdev.claim_mergin_attachment_import(text,interval) IS
  'Dedicated Mergin attachment worker boundary; returns all durable source and protected promotion checkpoints so recovery after source receipt never requires CE; never grant to the shared runtime or reconciliation role.';
