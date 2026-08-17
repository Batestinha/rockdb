-- The pre-cutover purge queue did not bind a reviewed decision, an exact
-- storage target, or a deletion receipt. Refuse to guess evidence for rows
-- created against that incomplete boundary.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM rockdev.media_purge_requests) THEN
    RAISE EXCEPTION
      '023_audited_media_retention requires an empty pre-cutover purge queue; export and explicitly review every request before retrying';
  END IF;
END;
$$;

-- The gateway hashes the RFC-8259 JSON object after recursively sorting object
-- keys and omitting all insignificant whitespace. This fixed-shape serializer
-- deliberately reproduces that contract instead of hashing PostgreSQL's
-- implementation-specific jsonb display form.
CREATE FUNCTION rockdev.canonical_upload_gateway_rejection_receipt(receipt jsonb)
RETURNS text
LANGUAGE sql
IMMUTABLE
STRICT
AS $$
  SELECT
    '{"expectedByteSize":' || (receipt->>'expectedByteSize')::bigint::text ||
    ',"expectedHeight":' || (receipt->>'expectedHeight')::integer::text ||
    ',"expectedMimeType":' || to_jsonb(receipt->>'expectedMimeType')::text ||
    ',"expectedSha256":' || to_jsonb(receipt->>'expectedSha256')::text ||
    ',"expectedWidth":' || (receipt->>'expectedWidth')::integer::text ||
    ',"observedByteSize":' || (receipt->>'observedByteSize')::bigint::text ||
    ',"observedImageEvidence":' || CASE
      WHEN receipt->'observedImageEvidence' = 'null'::jsonb THEN 'null'
      ELSE
        '{"canonicalPixelSha256":' ||
          to_jsonb(receipt#>>'{observedImageEvidence,canonicalPixelSha256}')::text ||
        ',"height":' ||
          (receipt#>>'{observedImageEvidence,height}')::integer::text ||
        ',"mimeType":' ||
          to_jsonb(receipt#>>'{observedImageEvidence,mimeType}')::text ||
        ',"width":' ||
          (receipt#>>'{observedImageEvidence,width}')::integer::text || '}'
    END ||
    ',"observedSha256":' || to_jsonb(receipt->>'observedSha256')::text ||
    ',"pixelDecoderSha256":' || to_jsonb(receipt->>'pixelDecoderSha256')::text ||
    ',"reason":' || to_jsonb(receipt->>'reason')::text ||
    ',"rejectedAt":' || to_jsonb(receipt->>'rejectedAt')::text ||
    ',"schemaVersion":' || (receipt->>'schemaVersion')::integer::text ||
    ',"stagedObjectKey":' || to_jsonb(receipt->>'stagedObjectKey')::text ||
    ',"uploadId":' || to_jsonb(receipt->>'uploadId')::text || '}'
$$;

CREATE FUNCTION rockdev.upload_gateway_rejection_receipt_sha256(receipt jsonb)
RETURNS text
LANGUAGE sql
IMMUTABLE
STRICT
AS $$
  SELECT encode(
    public.digest(
      convert_to(rockdev.canonical_upload_gateway_rejection_receipt(receipt), 'UTF8'),
      'sha256'
    ),
    'hex'
  )
$$;

CREATE FUNCTION rockdev.jsonb_object_key_count(value jsonb)
RETURNS bigint
LANGUAGE sql
IMMUTABLE
STRICT
AS $$
  SELECT count(*) FROM jsonb_object_keys(value)
$$;

DROP FUNCTION rockdev.schedule_media_blob_purge(uuid, uuid, text, interval);
DROP TABLE rockdev.media_purge_requests;
DROP TYPE rockdev.media_purge_state;

CREATE TYPE rockdev.media_cleanup_target_kind AS ENUM (
  'STAGED_UPLOAD',
  'PROTECTED_OBJECT'
);
CREATE TYPE rockdev.media_cleanup_state AS ENUM (
  'REQUESTED',
  'APPROVED',
  'CLAIMED',
  'RECONCILIATION_REQUIRED',
  'COMPLETED',
  'INTEGRITY_INCIDENT',
  'CANCELLED'
);
CREATE TYPE rockdev.media_cleanup_event_kind AS ENUM (
  'REQUESTED',
  'APPROVED',
  'CANCELLED',
  'CLAIMED',
  'LEASE_RECLAIMED',
  'FAILED',
  'RECONCILIATION_REQUIRED',
  'COMPLETED',
  'LATE_RECEIPT_RECONCILED',
  'INTEGRITY_INCIDENT'
);
CREATE TYPE rockdev.media_cleanup_cancellation_code AS ENUM (
  'REVIEW_REJECTED',
  'TARGET_STALE',
  'OPERATOR_CANCELLED'
);
CREATE TYPE rockdev.media_cleanup_reconciliation_code AS ENUM (
  'MAX_FAILURE_ATTEMPTS',
  'MAX_CLAIM_ATTEMPTS',
  'TARGET_CHANGED_AFTER_CLAIM',
  'APPROVAL_EVIDENCE_MISSING'
);
CREATE TYPE rockdev.media_cleanup_completion_disposition AS ENUM (
  'ON_TIME',
  'LATE_RECONCILED',
  'INTEGRITY_INCIDENT'
);
CREATE TYPE rockdev.media_cleanup_failure_code AS ENUM (
  'gateway_unavailable',
  'gateway_response_invalid',
  'storage_integrity_failure',
  'target_mismatch'
);
CREATE TYPE rockdev.upload_gateway_rejection_code AS ENUM (
  'upload_bytes_rejected',
  'image_decode_rejected',
  'image_evidence_rejected'
);

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM rockdev.media_blobs AS blob
    WHERE blob.object_key <> 'sha256/' || left(blob.sha256, 2) || '/' || blob.sha256
  ) THEN
    RAISE EXCEPTION
      '023_audited_media_retention requires every verified blob to use its canonical content-addressed object key';
  END IF;
END;
$$;

ALTER TABLE rockdev.media_blobs
  ADD CONSTRAINT rockdev_media_blob_canonical_object_key CHECK (
    object_key = 'sha256/' || left(sha256, 2) || '/' || sha256
  );

-- Terminal rows from the old incomplete model lack durable gateway evidence.
-- Completed rows are already bound to protected objects and do not need a
-- staged cleanup request; expired/cancelled rows require explicit replay.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM rockdev.photo_upload_intents
    WHERE state IN ('EXPIRED', 'CANCELLED')
  ) THEN
    RAISE EXCEPTION
      '023_audited_media_retention cannot infer evidence for existing expired or cancelled uploads; explicit terminal replay is required';
  END IF;
END;
$$;

ALTER TABLE rockdev.photo_upload_intents
  ADD COLUMN terminal_at timestamptz,
  ADD COLUMN gateway_rejection_code rockdev.upload_gateway_rejection_code,
  ADD COLUMN gateway_rejection_receipt jsonb,
  ADD COLUMN gateway_rejection_receipt_sha256 text CHECK (
    gateway_rejection_receipt_sha256 IS NULL
    OR gateway_rejection_receipt_sha256 ~ '^[a-f0-9]{64}$'
  ),
  ADD CONSTRAINT rockdev_upload_intent_terminal_evidence_shape CHECK (
    (
      state = 'PENDING'
      AND completed_at IS NULL
      AND terminal_at IS NULL
      AND gateway_rejection_code IS NULL
      AND gateway_rejection_receipt IS NULL
      AND gateway_rejection_receipt_sha256 IS NULL
    )
    OR
    (
      state = 'COMPLETED'
      AND completed_at IS NOT NULL
      AND terminal_at IS NULL
      AND gateway_rejection_code IS NULL
      AND gateway_rejection_receipt IS NULL
      AND gateway_rejection_receipt_sha256 IS NULL
    )
    OR
    (
      state = 'EXPIRED'
      AND completed_at IS NULL
      AND terminal_at IS NOT NULL
      AND gateway_rejection_code IS NULL
      AND gateway_rejection_receipt IS NULL
      AND gateway_rejection_receipt_sha256 IS NULL
    )
    OR
    (
      state = 'CANCELLED'
      AND completed_at IS NULL
      AND terminal_at IS NOT NULL
      AND gateway_rejection_code IS NOT NULL
      AND gateway_rejection_receipt IS NOT NULL
      AND gateway_rejection_receipt_sha256 IS NOT NULL
    )
  ),
  ADD CONSTRAINT rockdev_upload_intent_gateway_rejection_receipt_exact CHECK (
    gateway_rejection_receipt IS NULL
    OR (
      jsonb_typeof(gateway_rejection_receipt) = 'object'
      AND rockdev.jsonb_object_key_count(gateway_rejection_receipt) = 14
      AND gateway_rejection_receipt ?& ARRAY[
        'schemaVersion', 'uploadId', 'stagedObjectKey', 'expectedSha256',
        'expectedByteSize', 'expectedMimeType', 'expectedWidth', 'expectedHeight',
        'observedSha256', 'observedByteSize', 'pixelDecoderSha256',
        'observedImageEvidence', 'reason', 'rejectedAt'
      ]
      AND jsonb_typeof(gateway_rejection_receipt->'schemaVersion') = 'number'
      AND jsonb_typeof(gateway_rejection_receipt->'uploadId') = 'string'
      AND jsonb_typeof(gateway_rejection_receipt->'stagedObjectKey') = 'string'
      AND jsonb_typeof(gateway_rejection_receipt->'expectedSha256') = 'string'
      AND jsonb_typeof(gateway_rejection_receipt->'expectedByteSize') = 'number'
      AND jsonb_typeof(gateway_rejection_receipt->'expectedMimeType') = 'string'
      AND jsonb_typeof(gateway_rejection_receipt->'expectedWidth') = 'number'
      AND jsonb_typeof(gateway_rejection_receipt->'expectedHeight') = 'number'
      AND jsonb_typeof(gateway_rejection_receipt->'observedSha256') = 'string'
      AND jsonb_typeof(gateway_rejection_receipt->'observedByteSize') = 'number'
      AND jsonb_typeof(gateway_rejection_receipt->'pixelDecoderSha256') = 'string'
      AND jsonb_typeof(gateway_rejection_receipt->'reason') = 'string'
      AND jsonb_typeof(gateway_rejection_receipt->'rejectedAt') = 'string'
      AND gateway_rejection_receipt->>'schemaVersion' = '1'
      AND gateway_rejection_receipt->>'uploadId' = id::text
      AND gateway_rejection_receipt->>'stagedObjectKey' = staged_object_key
      AND gateway_rejection_receipt->>'expectedSha256' = expected_sha256
      AND (gateway_rejection_receipt->>'expectedByteSize')::bigint = expected_byte_size
      AND gateway_rejection_receipt->>'expectedMimeType' = expected_mime_type
      AND (gateway_rejection_receipt->>'expectedWidth')::integer = expected_width
      AND (gateway_rejection_receipt->>'expectedHeight')::integer = expected_height
      AND gateway_rejection_receipt->>'reason' = gateway_rejection_code::text
      AND gateway_rejection_receipt->>'observedSha256' ~ '^[a-f0-9]{64}$'
      AND gateway_rejection_receipt->>'pixelDecoderSha256' ~ '^[a-f0-9]{64}$'
      AND (gateway_rejection_receipt->>'observedByteSize')::bigint >= 0
      AND (gateway_rejection_receipt->>'rejectedAt')::timestamptz IS NOT NULL
      AND (
        (
          gateway_rejection_code = 'upload_bytes_rejected'
          AND gateway_rejection_receipt->'observedImageEvidence' = 'null'::jsonb
          AND (
            gateway_rejection_receipt->>'observedSha256' <> expected_sha256
            OR (gateway_rejection_receipt->>'observedByteSize')::bigint <> expected_byte_size
          )
        )
        OR
        (
          gateway_rejection_code = 'image_decode_rejected'
          AND gateway_rejection_receipt->'observedImageEvidence' = 'null'::jsonb
          AND gateway_rejection_receipt->>'observedSha256' = expected_sha256
          AND (gateway_rejection_receipt->>'observedByteSize')::bigint = expected_byte_size
        )
        OR
        (
          gateway_rejection_code = 'image_evidence_rejected'
          AND jsonb_typeof(gateway_rejection_receipt->'observedImageEvidence') = 'object'
          AND rockdev.jsonb_object_key_count(
            gateway_rejection_receipt->'observedImageEvidence'
          ) = 4
          AND gateway_rejection_receipt->'observedImageEvidence' ?& ARRAY[
            'mimeType', 'width', 'height', 'canonicalPixelSha256'
          ]
          AND jsonb_typeof(
            gateway_rejection_receipt#>'{observedImageEvidence,mimeType}'
          ) = 'string'
          AND jsonb_typeof(
            gateway_rejection_receipt#>'{observedImageEvidence,width}'
          ) = 'number'
          AND jsonb_typeof(
            gateway_rejection_receipt#>'{observedImageEvidence,height}'
          ) = 'number'
          AND jsonb_typeof(
            gateway_rejection_receipt#>'{observedImageEvidence,canonicalPixelSha256}'
          ) = 'string'
          AND gateway_rejection_receipt#>>'{observedImageEvidence,mimeType}'
            IN ('image/jpeg', 'image/png', 'image/webp')
          AND (gateway_rejection_receipt#>>'{observedImageEvidence,width}')::integer > 0
          AND (gateway_rejection_receipt#>>'{observedImageEvidence,height}')::integer > 0
          AND gateway_rejection_receipt#>>'{observedImageEvidence,canonicalPixelSha256}'
            ~ '^[a-f0-9]{64}$'
          AND gateway_rejection_receipt->>'observedSha256' = expected_sha256
          AND (gateway_rejection_receipt->>'observedByteSize')::bigint = expected_byte_size
          AND (
            gateway_rejection_receipt#>>'{observedImageEvidence,mimeType}' <> expected_mime_type
            OR (gateway_rejection_receipt#>>'{observedImageEvidence,width}')::integer <> expected_width
            OR (gateway_rejection_receipt#>>'{observedImageEvidence,height}')::integer <> expected_height
          )
        )
      )
      AND gateway_rejection_receipt_sha256 =
        rockdev.upload_gateway_rejection_receipt_sha256(gateway_rejection_receipt)
    )
  );

CREATE TABLE rockdev.media_cleanup_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  target_kind rockdev.media_cleanup_target_kind NOT NULL,
  upload_intent_id uuid REFERENCES rockdev.photo_upload_intents(id) ON DELETE RESTRICT,
  blob_id uuid REFERENCES rockdev.media_blobs(id) ON DELETE RESTRICT,
  storage_key text NOT NULL CHECK (length(storage_key) BETWEEN 1 AND 1_000),
  expected_sha256 text NOT NULL CHECK (expected_sha256 ~ '^[a-f0-9]{64}$'),
  expected_byte_size bigint NOT NULL CHECK (expected_byte_size > 0),
  expected_mime_type text NOT NULL CHECK (length(expected_mime_type) BETWEEN 1 AND 255),
  expected_width integer NOT NULL CHECK (expected_width > 0),
  expected_height integer NOT NULL CHECK (expected_height > 0),
  expected_verified_at timestamptz,
  upload_expires_at timestamptz,
  upload_terminal_state rockdev.upload_intent_state,
  gateway_rejection_code rockdev.upload_gateway_rejection_code,
  gateway_rejection_receipt jsonb,
  gateway_rejection_receipt_sha256 text CHECK (
    gateway_rejection_receipt_sha256 IS NULL
    OR gateway_rejection_receipt_sha256 ~ '^[a-f0-9]{64}$'
  ),
  target_binding_sha256 text NOT NULL CHECK (target_binding_sha256 ~ '^[a-f0-9]{64}$'),
  state rockdev.media_cleanup_state NOT NULL DEFAULT 'REQUESTED',
  requested_by uuid NOT NULL REFERENCES iam.users(id) ON DELETE RESTRICT,
  request_reason text NOT NULL CHECK (length(btrim(request_reason)) BETWEEN 1 AND 2_000),
  minimum_retention interval NOT NULL CHECK (
    minimum_retention >= interval '1 day'
    AND minimum_retention <= interval '10 years'
  ),
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  reviewed_by uuid REFERENCES iam.users(id) ON DELETE RESTRICT,
  reviewed_at timestamptz,
  review_reason text CHECK (review_reason IS NULL OR length(btrim(review_reason)) BETWEEN 1 AND 2_000),
  review_retention interval CHECK (
    review_retention IS NULL
    OR (
      review_retention >= interval '1 day'
      AND review_retention <= interval '10 years'
    )
  ),
  review_request_sha256 text CHECK (
    review_request_sha256 IS NULL OR review_request_sha256 ~ '^[a-f0-9]{64}$'
  ),
  not_before timestamptz,
  active_lease_token uuid,
  active_worker_instance_id uuid,
  lease_expires_at timestamptz,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  failure_attempts integer NOT NULL DEFAULT 0 CHECK (failure_attempts BETWEEN 0 AND 5),
  last_result_lease_token uuid,
  last_failure_code rockdev.media_cleanup_failure_code,
  last_failure_at timestamptz,
  next_attempt_at timestamptz,
  reconciliation_code rockdev.media_cleanup_reconciliation_code,
  reconciliation_required_at timestamptz,
  completed_at timestamptz,
  completion_lease_token uuid,
  completion_disposition rockdev.media_cleanup_completion_disposition,
  completion_receipt jsonb,
  completion_receipt_sha256 text CHECK (
    completion_receipt_sha256 IS NULL OR completion_receipt_sha256 ~ '^[a-f0-9]{64}$'
  ),
  cancellation_code rockdev.media_cleanup_cancellation_code,
  cancelled_at timestamptz,
  CHECK (reviewed_by IS NULL OR reviewed_by <> requested_by),
  CHECK (
    (
      target_kind = 'STAGED_UPLOAD'
      AND upload_intent_id IS NOT NULL
      AND blob_id IS NULL
      AND storage_key = 'staged/rockdev/' || upload_intent_id::text
      AND expected_verified_at IS NULL
      AND upload_expires_at IS NOT NULL
      AND upload_terminal_state IN ('EXPIRED', 'CANCELLED')
      AND (
        (
          upload_terminal_state = 'EXPIRED'
          AND gateway_rejection_code IS NULL
          AND gateway_rejection_receipt IS NULL
          AND gateway_rejection_receipt_sha256 IS NULL
        )
        OR
        (
          upload_terminal_state = 'CANCELLED'
          AND gateway_rejection_code IS NOT NULL
          AND gateway_rejection_receipt IS NOT NULL
          AND gateway_rejection_receipt_sha256 IS NOT NULL
        )
      )
    )
    OR
    (
      target_kind = 'PROTECTED_OBJECT'
      AND upload_intent_id IS NULL
      AND blob_id IS NOT NULL
      AND storage_key = 'sha256/' || left(expected_sha256, 2) || '/' || expected_sha256
      AND expected_verified_at IS NOT NULL
      AND upload_expires_at IS NULL
      AND upload_terminal_state IS NULL
      AND gateway_rejection_code IS NULL
      AND gateway_rejection_receipt IS NULL
      AND gateway_rejection_receipt_sha256 IS NULL
    )
  ),
  CHECK (
    gateway_rejection_receipt IS NULL
    OR (
      jsonb_typeof(gateway_rejection_receipt) = 'object'
      AND gateway_rejection_receipt->>'uploadId' = upload_intent_id::text
      AND gateway_rejection_receipt->>'stagedObjectKey' = storage_key
      AND gateway_rejection_receipt->>'expectedSha256' = expected_sha256
      AND (gateway_rejection_receipt->>'expectedByteSize')::bigint = expected_byte_size
      AND gateway_rejection_receipt->>'expectedMimeType' = expected_mime_type
      AND (gateway_rejection_receipt->>'expectedWidth')::integer = expected_width
      AND (gateway_rejection_receipt->>'expectedHeight')::integer = expected_height
      AND gateway_rejection_receipt->>'reason' = gateway_rejection_code::text
      AND gateway_rejection_receipt_sha256 =
        rockdev.upload_gateway_rejection_receipt_sha256(gateway_rejection_receipt)
    )
  ),
  CHECK (
    (
      state = 'REQUESTED'
      AND reviewed_by IS NULL
      AND reviewed_at IS NULL
      AND review_reason IS NULL
      AND review_retention IS NULL
      AND review_request_sha256 IS NULL
      AND not_before IS NULL
      AND active_lease_token IS NULL
      AND active_worker_instance_id IS NULL
      AND lease_expires_at IS NULL
      AND completed_at IS NULL
      AND completion_lease_token IS NULL
      AND completion_disposition IS NULL
      AND completion_receipt IS NULL
      AND completion_receipt_sha256 IS NULL
      AND cancellation_code IS NULL
      AND cancelled_at IS NULL
    )
    OR
    (
      state = 'CANCELLED'
      AND reviewed_by IS NOT NULL
      AND reviewed_at IS NOT NULL
      AND review_reason IS NOT NULL
      AND review_request_sha256 IS NOT NULL
      AND active_lease_token IS NULL
      AND active_worker_instance_id IS NULL
      AND lease_expires_at IS NULL
      AND completed_at IS NULL
      AND completion_lease_token IS NULL
      AND completion_disposition IS NULL
      AND completion_receipt IS NULL
      AND completion_receipt_sha256 IS NULL
      AND cancellation_code IS NOT NULL
      AND cancelled_at IS NOT NULL
      AND (
        (
          cancellation_code = 'REVIEW_REJECTED'
          AND review_retention IS NULL
          AND not_before IS NULL
        )
        OR
        (
          cancellation_code IN ('TARGET_STALE', 'OPERATOR_CANCELLED')
          AND review_retention IS NOT NULL
          AND not_before IS NOT NULL
        )
      )
    )
    OR
    (
      state = 'APPROVED'
      AND reviewed_by IS NOT NULL
      AND reviewed_at IS NOT NULL
      AND review_reason IS NOT NULL
      AND review_retention IS NOT NULL
      AND review_request_sha256 IS NOT NULL
      AND not_before IS NOT NULL
      AND active_lease_token IS NULL
      AND active_worker_instance_id IS NULL
      AND lease_expires_at IS NULL
      AND completed_at IS NULL
      AND completion_lease_token IS NULL
      AND completion_disposition IS NULL
      AND completion_receipt IS NULL
      AND completion_receipt_sha256 IS NULL
      AND cancellation_code IS NULL
      AND cancelled_at IS NULL
    )
    OR
    (
      state = 'CLAIMED'
      AND reviewed_by IS NOT NULL
      AND reviewed_at IS NOT NULL
      AND review_reason IS NOT NULL
      AND review_retention IS NOT NULL
      AND review_request_sha256 IS NOT NULL
      AND not_before IS NOT NULL
      AND active_lease_token IS NOT NULL
      AND active_worker_instance_id IS NOT NULL
      AND lease_expires_at IS NOT NULL
      AND completed_at IS NULL
      AND completion_lease_token IS NULL
      AND completion_disposition IS NULL
      AND completion_receipt IS NULL
      AND completion_receipt_sha256 IS NULL
      AND cancellation_code IS NULL
      AND cancelled_at IS NULL
    )
    OR
    (
      state = 'RECONCILIATION_REQUIRED'
      AND reviewed_by IS NOT NULL
      AND reviewed_at IS NOT NULL
      AND review_reason IS NOT NULL
      AND review_retention IS NOT NULL
      AND review_request_sha256 IS NOT NULL
      AND not_before IS NOT NULL
      AND active_lease_token IS NULL
      AND active_worker_instance_id IS NULL
      AND lease_expires_at IS NULL
      AND completed_at IS NULL
      AND completion_lease_token IS NULL
      AND completion_disposition IS NULL
      AND completion_receipt IS NULL
      AND completion_receipt_sha256 IS NULL
      AND cancellation_code IS NULL
      AND cancelled_at IS NULL
    )
    OR
    (
      state = 'COMPLETED'
      AND reviewed_by IS NOT NULL
      AND reviewed_at IS NOT NULL
      AND review_reason IS NOT NULL
      AND review_retention IS NOT NULL
      AND review_request_sha256 IS NOT NULL
      AND not_before IS NOT NULL
      AND active_lease_token IS NULL
      AND active_worker_instance_id IS NULL
      AND lease_expires_at IS NULL
      AND completed_at IS NOT NULL
      AND completion_lease_token IS NOT NULL
      AND completion_disposition IN ('ON_TIME', 'LATE_RECONCILED')
      AND completion_receipt IS NOT NULL
      AND completion_receipt_sha256 IS NOT NULL
      AND cancellation_code IS NULL
      AND cancelled_at IS NULL
    )
    OR
    (
      state = 'INTEGRITY_INCIDENT'
      AND reviewed_by IS NOT NULL
      AND reviewed_at IS NOT NULL
      AND review_reason IS NOT NULL
      AND review_retention IS NOT NULL
      AND review_request_sha256 IS NOT NULL
      AND not_before IS NOT NULL
      AND active_lease_token IS NULL
      AND active_worker_instance_id IS NULL
      AND lease_expires_at IS NULL
      AND completed_at IS NOT NULL
      AND completion_lease_token IS NOT NULL
      AND completion_disposition = 'INTEGRITY_INCIDENT'
      AND completion_receipt IS NOT NULL
      AND completion_receipt_sha256 IS NOT NULL
      AND cancellation_code IS NULL
      AND cancelled_at IS NULL
    )
  ),
  CHECK (
    (
      reconciliation_code IS NULL
      AND reconciliation_required_at IS NULL
      AND state <> 'RECONCILIATION_REQUIRED'
    )
    OR
    (
      reconciliation_code IS NOT NULL
      AND reconciliation_required_at IS NOT NULL
      AND state IN (
        'RECONCILIATION_REQUIRED', 'COMPLETED', 'INTEGRITY_INCIDENT', 'CANCELLED'
      )
    )
  ),
  CHECK (
    (last_failure_code IS NULL AND last_failure_at IS NULL AND next_attempt_at IS NULL)
    OR
    (
      last_failure_code IS NOT NULL
      AND last_failure_at IS NOT NULL
      AND (
        (state = 'APPROVED' AND next_attempt_at IS NOT NULL)
        OR
        (state <> 'APPROVED' AND next_attempt_at IS NULL)
      )
    )
  )
);

CREATE UNIQUE INDEX rockdev_media_cleanup_active_upload_unique
ON rockdev.media_cleanup_requests (upload_intent_id)
WHERE upload_intent_id IS NOT NULL AND state <> 'CANCELLED';

CREATE UNIQUE INDEX rockdev_media_cleanup_active_blob_unique
ON rockdev.media_cleanup_requests (blob_id)
WHERE blob_id IS NOT NULL AND state <> 'CANCELLED';

CREATE INDEX rockdev_media_cleanup_claimable_idx
ON rockdev.media_cleanup_requests (not_before, next_attempt_at, requested_at, id)
WHERE state IN ('APPROVED', 'CLAIMED');

CREATE TABLE rockdev.media_cleanup_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  request_id uuid NOT NULL REFERENCES rockdev.media_cleanup_requests(id) ON DELETE RESTRICT,
  event_kind rockdev.media_cleanup_event_kind NOT NULL,
  actor_user_id uuid REFERENCES iam.users(id) ON DELETE RESTRICT,
  actor_service text CHECK (
    actor_service IS NULL OR actor_service ~ '^[a-z0-9][a-z0-9._-]{0,119}$'
  ),
  worker_instance_id uuid,
  lease_token uuid,
  evidence_sha256 text NOT NULL CHECK (evidence_sha256 ~ '^[a-f0-9]{64}$'),
  detail jsonb NOT NULL CHECK (jsonb_typeof(detail) = 'object'),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((actor_user_id IS NOT NULL) <> (actor_service IS NOT NULL))
);

CREATE UNIQUE INDEX rockdev_media_cleanup_event_lease_terminal_unique
ON rockdev.media_cleanup_events (request_id, lease_token, event_kind)
WHERE lease_token IS NOT NULL AND event_kind IN ('FAILED', 'COMPLETED');

CREATE TRIGGER rockdev_media_cleanup_event_immutable
BEFORE UPDATE OR DELETE ON rockdev.media_cleanup_events
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();

CREATE TRIGGER rockdev_media_cleanup_event_reject_truncate
BEFORE TRUNCATE ON rockdev.media_cleanup_events
FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();

CREATE TRIGGER rockdev_media_cleanup_request_no_delete
BEFORE DELETE ON rockdev.media_cleanup_requests
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();

CREATE TRIGGER rockdev_media_cleanup_request_reject_truncate
BEFORE TRUNCATE ON rockdev.media_cleanup_requests
FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();

CREATE FUNCTION rockdev.compute_media_cleanup_target_binding_sha256(
  target_kind rockdev.media_cleanup_target_kind,
  target_id uuid,
  storage_key text,
  expected_sha256 text,
  expected_byte_size bigint,
  expected_mime_type text,
  expected_width integer,
  expected_height integer,
  expected_verified_at timestamptz,
  upload_expires_at timestamptz,
  upload_terminal_state rockdev.upload_intent_state,
  gateway_rejection_code rockdev.upload_gateway_rejection_code,
  gateway_rejection_receipt_sha256 text
)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT encode(
    public.digest(
      convert_to(
        concat_ws(
          E'\n',
          'topomare.media-cleanup-target.v1',
          target_kind::text,
          target_id::text,
          storage_key,
          expected_sha256,
          expected_byte_size::text,
          expected_mime_type,
          expected_width::text,
          expected_height::text,
          coalesce(extract(epoch FROM expected_verified_at)::text, '-'),
          coalesce(extract(epoch FROM upload_expires_at)::text, '-'),
          coalesce(upload_terminal_state::text, '-'),
          coalesce(gateway_rejection_code::text, '-'),
          coalesce(gateway_rejection_receipt_sha256, '-')
        ),
        'UTF8'
      ),
      'sha256'
    ),
    'hex'
  );
$$;

CREATE FUNCTION rockdev.prevent_media_cleanup_request_evidence_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id <> OLD.id
     OR NEW.target_kind <> OLD.target_kind
     OR NEW.upload_intent_id IS DISTINCT FROM OLD.upload_intent_id
     OR NEW.blob_id IS DISTINCT FROM OLD.blob_id
     OR NEW.storage_key <> OLD.storage_key
     OR NEW.expected_sha256 <> OLD.expected_sha256
     OR NEW.expected_byte_size <> OLD.expected_byte_size
     OR NEW.expected_mime_type <> OLD.expected_mime_type
     OR NEW.expected_width <> OLD.expected_width
     OR NEW.expected_height <> OLD.expected_height
     OR NEW.expected_verified_at IS DISTINCT FROM OLD.expected_verified_at
     OR NEW.upload_expires_at IS DISTINCT FROM OLD.upload_expires_at
     OR NEW.upload_terminal_state IS DISTINCT FROM OLD.upload_terminal_state
     OR NEW.gateway_rejection_code IS DISTINCT FROM OLD.gateway_rejection_code
     OR NEW.gateway_rejection_receipt IS DISTINCT FROM OLD.gateway_rejection_receipt
     OR NEW.gateway_rejection_receipt_sha256 IS DISTINCT FROM OLD.gateway_rejection_receipt_sha256
     OR NEW.target_binding_sha256 <> OLD.target_binding_sha256
     OR NEW.requested_by <> OLD.requested_by
     OR NEW.request_reason <> OLD.request_reason
     OR NEW.minimum_retention <> OLD.minimum_retention
     OR NEW.requested_at <> OLD.requested_at THEN
    RAISE EXCEPTION 'media cleanup target evidence cannot be changed';
  END IF;
  IF OLD.reviewed_at IS NOT NULL AND (
    NEW.reviewed_by IS DISTINCT FROM OLD.reviewed_by
    OR NEW.reviewed_at IS DISTINCT FROM OLD.reviewed_at
    OR NEW.review_reason IS DISTINCT FROM OLD.review_reason
    OR NEW.review_retention IS DISTINCT FROM OLD.review_retention
    OR NEW.review_request_sha256 IS DISTINCT FROM OLD.review_request_sha256
    OR NEW.not_before IS DISTINCT FROM OLD.not_before
  ) THEN
    RAISE EXCEPTION 'media cleanup review evidence cannot be changed';
  END IF;
  IF OLD.reconciliation_required_at IS NOT NULL AND (
    NEW.reconciliation_code IS DISTINCT FROM OLD.reconciliation_code
    OR NEW.reconciliation_required_at IS DISTINCT FROM OLD.reconciliation_required_at
  ) THEN
    RAISE EXCEPTION 'media cleanup reconciliation evidence cannot be changed';
  END IF;
  IF (OLD.state = 'REQUESTED' AND NEW.state NOT IN ('REQUESTED', 'APPROVED', 'CANCELLED'))
     OR (OLD.state = 'APPROVED' AND NEW.state NOT IN (
       'APPROVED', 'CLAIMED', 'CANCELLED', 'RECONCILIATION_REQUIRED',
       'COMPLETED', 'INTEGRITY_INCIDENT'
     ))
     OR (OLD.state = 'CLAIMED' AND NEW.state NOT IN (
       'CLAIMED', 'APPROVED', 'RECONCILIATION_REQUIRED',
       'COMPLETED', 'INTEGRITY_INCIDENT'
     ))
     OR (OLD.state = 'RECONCILIATION_REQUIRED' AND NEW.state NOT IN (
       'RECONCILIATION_REQUIRED', 'COMPLETED', 'INTEGRITY_INCIDENT', 'CANCELLED'
     )) THEN
    RAISE EXCEPTION 'invalid media cleanup state transition';
  END IF;
  IF OLD.state IN ('COMPLETED', 'INTEGRITY_INCIDENT', 'CANCELLED')
     AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'terminal media cleanup request cannot be changed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER rockdev_media_cleanup_request_evidence_immutable
BEFORE UPDATE ON rockdev.media_cleanup_requests
FOR EACH ROW EXECUTE FUNCTION rockdev.prevent_media_cleanup_request_evidence_mutation();

CREATE FUNCTION rockdev.prevent_rockdev_outbox_evidence_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Rockdev outbox evidence is retained';
  END IF;
  IF NEW.id <> OLD.id
     OR NEW.topic <> OLD.topic
     OR NEW.aggregate_id <> OLD.aggregate_id
     OR NEW.payload <> OLD.payload
     OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'Rockdev outbox evidence fields are immutable';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER rockdev_outbox_evidence_immutable
BEFORE UPDATE OR DELETE ON rockdev.outbox
FOR EACH ROW EXECUTE FUNCTION rockdev.prevent_rockdev_outbox_evidence_mutation();

CREATE TRIGGER rockdev_outbox_reject_truncate
BEFORE TRUNCATE ON rockdev.outbox
FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();

CREATE FUNCTION rockdev.record_media_cleanup_evidence(
  target_request_id uuid,
  target_event_kind rockdev.media_cleanup_event_kind,
  target_actor_user_id uuid,
  target_actor_service text,
  target_worker_instance_id uuid,
  target_lease_token uuid,
  target_detail jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, rockdev, audit
AS $$
DECLARE
  evidence_sha256 text;
  action_name text;
BEGIN
  IF (target_actor_user_id IS NOT NULL) = (target_actor_service IS NOT NULL) THEN
    RAISE EXCEPTION 'media cleanup evidence requires exactly one actor';
  END IF;
  IF jsonb_typeof(target_detail) <> 'object' THEN
    RAISE EXCEPTION 'media cleanup evidence detail must be an object';
  END IF;
  evidence_sha256 := encode(
    public.digest(convert_to(target_detail::text, 'UTF8'), 'sha256'),
    'hex'
  );
  action_name := 'rockdev.media.cleanup.' || lower(target_event_kind::text);

  INSERT INTO rockdev.media_cleanup_events (
    request_id, event_kind, actor_user_id, actor_service,
    worker_instance_id, lease_token, evidence_sha256, detail
  ) VALUES (
    target_request_id, target_event_kind, target_actor_user_id,
    target_actor_service, target_worker_instance_id, target_lease_token,
    evidence_sha256, target_detail
  );
  INSERT INTO audit.events (
    actor_user_id, actor_service, action, target_type, target_id, detail
  ) VALUES (
    target_actor_user_id, target_actor_service, action_name,
    'rockdev.media.cleanup_request', target_request_id::text, target_detail
  );
  INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
  VALUES (action_name, target_request_id, target_detail);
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
  );
$$;

CREATE FUNCTION rockdev.media_cleanup_target_is_current(target_request_id uuid)
RETURNS boolean
LANGUAGE sql
VOLATILE
AS $$
  SELECT coalesce((
    SELECT CASE request.target_kind
      WHEN 'STAGED_UPLOAD' THEN EXISTS (
        SELECT 1
        FROM rockdev.photo_upload_intents AS intent
        WHERE intent.id = request.upload_intent_id
          AND intent.staged_object_key = request.storage_key
          AND intent.expected_sha256 = request.expected_sha256
          AND intent.expected_byte_size = request.expected_byte_size
          AND intent.expected_mime_type = request.expected_mime_type
          AND intent.expected_width = request.expected_width
          AND intent.expected_height = request.expected_height
          AND intent.expires_at = request.upload_expires_at
          AND intent.state = request.upload_terminal_state
          AND intent.gateway_rejection_code IS NOT DISTINCT FROM request.gateway_rejection_code
          AND intent.gateway_rejection_receipt IS NOT DISTINCT FROM request.gateway_rejection_receipt
          AND intent.gateway_rejection_receipt_sha256 IS NOT DISTINCT FROM
            request.gateway_rejection_receipt_sha256
          AND intent.terminal_at IS NOT NULL
          AND (
            intent.state <> 'EXPIRED'
            OR clock_timestamp() >= intent.expires_at
          )
      )
      WHEN 'PROTECTED_OBJECT' THEN EXISTS (
        SELECT 1
        FROM rockdev.media_blobs AS blob
        WHERE blob.id = request.blob_id
          AND blob.object_key = request.storage_key
          AND blob.sha256 = request.expected_sha256
          AND blob.byte_size = request.expected_byte_size
          AND blob.mime_type = request.expected_mime_type
          AND blob.width = request.expected_width
          AND blob.height = request.expected_height
          AND blob.verified_at = request.expected_verified_at
          AND blob.purged_at IS NULL
          AND rockdev.media_blob_is_purgeable(blob.id)
      )
    END
    FROM rockdev.media_cleanup_requests AS request
    WHERE request.id = target_request_id
  ), false);
$$;

CREATE FUNCTION rockdev.media_cleanup_has_exact_approval(target_request_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM rockdev.media_cleanup_requests AS request
    JOIN rockdev.media_cleanup_events AS event
      ON event.request_id = request.id
     AND event.event_kind = 'APPROVED'
     AND event.actor_user_id = request.reviewed_by
     AND event.detail->>'reviewRequestSha256' = request.review_request_sha256
     AND event.detail->>'targetBindingSha256' = request.target_binding_sha256
    JOIN audit.events AS audit_event
      ON audit_event.actor_user_id = request.reviewed_by
     AND audit_event.action = 'rockdev.media.cleanup.approved'
     AND audit_event.target_type = 'rockdev.media.cleanup_request'
     AND audit_event.target_id = request.id::text
     AND audit_event.detail = event.detail
    JOIN rockdev.outbox AS outbox
      ON outbox.topic = 'rockdev.media.cleanup.approved'
     AND outbox.aggregate_id = request.id
     AND outbox.payload = event.detail
    WHERE request.id = target_request_id
      AND request.reviewed_by <> request.requested_by
  );
$$;

CREATE FUNCTION rockdev.reject_locked_or_purged_media_reference()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  target_blob_id uuid;
BEGIN
  IF TG_TABLE_NAME = 'protected_photos' THEN
    target_blob_id := NEW.blob_id;
  ELSIF TG_TABLE_NAME = 'drawing_documents' THEN
    target_blob_id := NEW.background_blob_id;
  ELSIF TG_TABLE_NAME = 'promotion_snapshot_blobs' THEN
    target_blob_id := NEW.blob_id;
  ELSIF TG_TABLE_SCHEMA = 'catalog'
        AND TG_TABLE_NAME = 'rockdev_topo_media_checkpoints' THEN
    target_blob_id := NEW.photo_source_blob_id;
  ELSE
    RAISE EXCEPTION 'unsupported protected-media reference table %.%',
      TG_TABLE_SCHEMA, TG_TABLE_NAME;
  END IF;

  PERFORM 1
  FROM rockdev.media_blobs AS blob
  WHERE blob.id = target_blob_id
    AND blob.purged_at IS NULL
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'purged or missing media blob cannot be referenced';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM rockdev.media_cleanup_requests AS request
    WHERE request.blob_id = target_blob_id
      AND request.state IN (
        'APPROVED', 'CLAIMED', 'RECONCILIATION_REQUIRED',
        'COMPLETED', 'INTEGRITY_INCIDENT'
      )
  ) THEN
    RAISE EXCEPTION 'media blob is locked for reviewed cleanup';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER rockdev_protected_photo_rejects_cleanup_locked_blob
BEFORE INSERT OR UPDATE OF blob_id ON rockdev.protected_photos
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_locked_or_purged_media_reference();

CREATE TRIGGER rockdev_drawing_rejects_cleanup_locked_blob
BEFORE INSERT OR UPDATE OF background_blob_id ON rockdev.drawing_documents
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_locked_or_purged_media_reference();

CREATE TRIGGER rockdev_promotion_snapshot_rejects_cleanup_locked_blob
BEFORE INSERT OR UPDATE OF blob_id ON rockdev.promotion_snapshot_blobs
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_locked_or_purged_media_reference();

CREATE TRIGGER catalog_topo_media_checkpoint_rejects_cleanup_locked_blob
BEFORE INSERT OR UPDATE OF photo_source_blob_id
ON catalog.rockdev_topo_media_checkpoints
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_locked_or_purged_media_reference();

CREATE OR REPLACE FUNCTION rockdev.prevent_upload_intent_identity_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.boulder_id <> OLD.boulder_id
     OR NEW.uploader_user_id <> OLD.uploader_user_id
     OR NEW.mutation_id <> OLD.mutation_id
     OR NEW.request_sha256 <> OLD.request_sha256
     OR NEW.original_file_name <> OLD.original_file_name
     OR NEW.staged_object_key <> OLD.staged_object_key
     OR NEW.expected_sha256 <> OLD.expected_sha256
     OR NEW.expected_byte_size <> OLD.expected_byte_size
     OR NEW.expected_mime_type <> OLD.expected_mime_type
     OR NEW.expected_width <> OLD.expected_width
     OR NEW.expected_height <> OLD.expected_height
     OR NEW.captured_at <> OLD.captured_at
     OR NEW.created_at <> OLD.created_at
     OR NEW.expires_at <> OLD.expires_at THEN
    RAISE EXCEPTION 'photo upload intent identity cannot be changed';
  END IF;
  IF OLD.state <> 'PENDING' AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'terminal photo upload intent cannot be changed';
  END IF;
  IF OLD.state = 'PENDING' AND NEW.state NOT IN ('PENDING', 'COMPLETED', 'CANCELLED', 'EXPIRED') THEN
    RAISE EXCEPTION 'invalid photo upload intent transition';
  END IF;
  IF OLD.state = 'PENDING' AND NEW.state = 'EXPIRED' THEN
    IF NEW.gateway_rejection_code IS NOT NULL
       OR NEW.gateway_rejection_receipt IS NOT NULL
       OR NEW.gateway_rejection_receipt_sha256 IS NOT NULL THEN
      RAISE EXCEPTION 'expired upload cannot carry gateway rejection evidence';
    END IF;
    NEW.terminal_at := coalesce(NEW.terminal_at, clock_timestamp());
  ELSIF OLD.state = 'PENDING' AND NEW.state = 'CANCELLED' THEN
    IF NEW.gateway_rejection_code IS NULL
       OR NEW.gateway_rejection_receipt IS NULL
       OR NEW.gateway_rejection_receipt_sha256 IS NULL THEN
      RAISE EXCEPTION 'cancelled upload requires gateway rejection evidence';
    END IF;
    NEW.terminal_at := coalesce(NEW.terminal_at, clock_timestamp());
  ELSIF OLD.state = 'PENDING' AND NEW.state IN ('PENDING', 'COMPLETED') THEN
    IF NEW.terminal_at IS NOT NULL
       OR NEW.gateway_rejection_code IS NOT NULL
       OR NEW.gateway_rejection_receipt IS NOT NULL
       OR NEW.gateway_rejection_receipt_sha256 IS NOT NULL THEN
      RAISE EXCEPTION 'non-rejected upload cannot carry terminal rejection evidence';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION rockdev.request_terminal_upload_cleanup()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, rockdev, audit
AS $$
DECLARE
  cleanup_request_id uuid;
  binding_sha256 text;
  request_reason text;
  evidence jsonb;
BEGIN
  IF OLD.state <> 'PENDING' OR NEW.state NOT IN ('EXPIRED', 'CANCELLED') THEN
    RETURN NEW;
  END IF;
  cleanup_request_id := gen_random_uuid();
  request_reason := CASE NEW.state
    WHEN 'EXPIRED' THEN 'Expired staged upload retention review'
    ELSE 'Gateway-rejected staged upload retention review'
  END;
  binding_sha256 := rockdev.compute_media_cleanup_target_binding_sha256(
    'STAGED_UPLOAD', NEW.id, NEW.staged_object_key, NEW.expected_sha256,
    NEW.expected_byte_size, NEW.expected_mime_type, NEW.expected_width,
    NEW.expected_height, NULL, NEW.expires_at, NEW.state,
    NEW.gateway_rejection_code, NEW.gateway_rejection_receipt_sha256
  );
  INSERT INTO rockdev.media_cleanup_requests (
    id, target_kind, upload_intent_id, storage_key, expected_sha256,
    expected_byte_size, expected_mime_type, expected_width, expected_height,
    upload_expires_at, upload_terminal_state, gateway_rejection_code,
    gateway_rejection_receipt, gateway_rejection_receipt_sha256,
    target_binding_sha256, requested_by, request_reason, minimum_retention
  ) VALUES (
    cleanup_request_id, 'STAGED_UPLOAD', NEW.id, NEW.staged_object_key,
    NEW.expected_sha256, NEW.expected_byte_size, NEW.expected_mime_type,
    NEW.expected_width, NEW.expected_height, NEW.expires_at, NEW.state,
    NEW.gateway_rejection_code, NEW.gateway_rejection_receipt,
    NEW.gateway_rejection_receipt_sha256, binding_sha256, NEW.uploader_user_id,
    request_reason, interval '7 days'
  );
  evidence := jsonb_build_object(
    'schemaVersion', 1,
    'cleanupRequestId', cleanup_request_id,
    'targetKind', 'STAGED_UPLOAD',
    'uploadId', NEW.id,
    'targetBindingSha256', binding_sha256,
    'minimumRetentionSeconds', 604800,
    'terminalState', NEW.state,
    'gatewayRejectionCode', NEW.gateway_rejection_code,
    'gatewayRejectionReceiptSha256', NEW.gateway_rejection_receipt_sha256,
    'gatewayRejectionReceipt', NEW.gateway_rejection_receipt
  );
  PERFORM rockdev.record_media_cleanup_evidence(
    cleanup_request_id, 'REQUESTED', NEW.uploader_user_id, NULL,
    NULL, NULL, evidence
  );
  RETURN NEW;
END;
$$;

CREATE TRIGGER rockdev_terminal_upload_requests_reviewed_cleanup
AFTER UPDATE OF state ON rockdev.photo_upload_intents
FOR EACH ROW EXECUTE FUNCTION rockdev.request_terminal_upload_cleanup();

CREATE FUNCTION rockdev.schedule_media_blob_purge(
  target_blob_id uuid,
  actor_user_id uuid,
  reason text,
  retention_interval interval DEFAULT interval '30 days'
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, rockdev, iam, audit
AS $$
DECLARE
  blob rockdev.media_blobs%ROWTYPE;
  request_id uuid;
  binding_sha256 text;
  evidence jsonb;
BEGIN
  IF reason IS NULL OR length(btrim(reason)) = 0 THEN
    RAISE EXCEPTION 'purge reason is required';
  END IF;
  IF retention_interval < interval '1 day' OR retention_interval > interval '10 years' THEN
    RAISE EXCEPTION 'media purge retention must be from one day to ten years';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM iam.users AS actor
    WHERE actor.id = actor_user_id AND actor.status = 'ACTIVE'
  ) THEN
    RAISE EXCEPTION 'media purge requester is not an active user';
  END IF;

  SELECT * INTO blob
  FROM rockdev.media_blobs
  WHERE id = target_blob_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'media blob not found';
  END IF;
  IF NOT rockdev.media_blob_is_purgeable(target_blob_id) THEN
    RAISE EXCEPTION 'media blob is still referenced';
  END IF;
  IF NOT iam.has_effective_global_permission(actor_user_id, 'rockdev', 'rockdev.admin')
     AND NOT EXISTS (
       SELECT 1
       FROM rockdev.protected_photos AS photo
       WHERE photo.blob_id = target_blob_id
         AND photo.deleted_at IS NOT NULL
         AND photo.deleted_by = actor_user_id
     ) THEN
    RAISE EXCEPTION 'media purge requester lacks authority for this blob';
  END IF;

  SELECT request.id INTO request_id
  FROM rockdev.media_cleanup_requests AS request
  WHERE request.blob_id = target_blob_id
    AND request.state <> 'CANCELLED';
  IF request_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1
      FROM rockdev.media_cleanup_requests AS request
      WHERE request.id = request_id
        AND request.requested_by = actor_user_id
        AND request.request_reason = btrim(reason)
        AND request.minimum_retention = retention_interval
        AND request.target_binding_sha256 =
          rockdev.compute_media_cleanup_target_binding_sha256(
            'PROTECTED_OBJECT', blob.id, blob.object_key, blob.sha256,
            blob.byte_size, blob.mime_type, blob.width, blob.height,
            blob.verified_at, NULL, NULL, NULL, NULL
          )
    ) THEN
      RAISE EXCEPTION 'media cleanup request replay conflicts with existing evidence';
    END IF;
    RETURN request_id;
  END IF;

  request_id := gen_random_uuid();
  binding_sha256 := rockdev.compute_media_cleanup_target_binding_sha256(
    'PROTECTED_OBJECT', blob.id, blob.object_key, blob.sha256, blob.byte_size,
    blob.mime_type, blob.width, blob.height, blob.verified_at,
    NULL, NULL, NULL, NULL
  );
  INSERT INTO rockdev.media_cleanup_requests (
    id, target_kind, blob_id, storage_key, expected_sha256,
    expected_byte_size, expected_mime_type, expected_width, expected_height,
    expected_verified_at, target_binding_sha256, requested_by,
    request_reason, minimum_retention
  ) VALUES (
    request_id, 'PROTECTED_OBJECT', blob.id, blob.object_key, blob.sha256,
    blob.byte_size, blob.mime_type, blob.width, blob.height, blob.verified_at,
    binding_sha256, actor_user_id, btrim(reason), retention_interval
  );
  evidence := jsonb_build_object(
    'schemaVersion', 1,
    'cleanupRequestId', request_id,
    'targetKind', 'PROTECTED_OBJECT',
    'blobId', blob.id,
    'targetBindingSha256', binding_sha256,
    'minimumRetentionSeconds', extract(epoch FROM retention_interval)::bigint
  );
  PERFORM rockdev.record_media_cleanup_evidence(
    request_id, 'REQUESTED', actor_user_id, NULL, NULL, NULL, evidence
  );
  RETURN request_id;
END;
$$;

CREATE FUNCTION rockdev.review_media_cleanup_request(
  target_request_id uuid,
  reviewer_user_id uuid,
  approve boolean,
  reason text,
  retention_interval interval DEFAULT interval '30 days'
)
RETURNS rockdev.media_cleanup_state
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, rockdev, iam, audit
AS $$
DECLARE
  request rockdev.media_cleanup_requests%ROWTYPE;
  review_sha256 text;
  resulting_state rockdev.media_cleanup_state;
  review_time timestamptz;
  eligibility_time timestamptz;
  evidence jsonb;
BEGIN
  IF reason IS NULL OR length(btrim(reason)) = 0 THEN
    RAISE EXCEPTION 'media cleanup review reason is required';
  END IF;
  IF NOT iam.has_effective_global_permission(
    reviewer_user_id, 'rockdev', 'rockdev.admin'
  ) THEN
    RAISE EXCEPTION 'media cleanup review requires rockdev.admin';
  END IF;

  SELECT * INTO request
  FROM rockdev.media_cleanup_requests
  WHERE id = target_request_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'media cleanup request not found';
  END IF;
  IF request.requested_by = reviewer_user_id THEN
    RAISE EXCEPTION 'media cleanup requires an independent reviewer';
  END IF;

  IF approve AND (
    retention_interval < request.minimum_retention
    OR retention_interval > interval '10 years'
  ) THEN
    RAISE EXCEPTION 'reviewed retention is outside the request policy';
  END IF;
  review_sha256 := encode(
    public.digest(
      convert_to(
        concat_ws(
          E'\n',
          'topomare.media-cleanup-review.v1',
          request.id::text,
          reviewer_user_id::text,
          approve::text,
          btrim(reason),
          CASE WHEN approve THEN extract(epoch FROM retention_interval)::text ELSE '-' END
        ),
        'UTF8'
      ),
      'sha256'
    ),
    'hex'
  );
  IF request.state <> 'REQUESTED' THEN
    IF request.review_request_sha256 = review_sha256
       AND request.state = (
         CASE WHEN approve
           THEN 'APPROVED'::rockdev.media_cleanup_state
           ELSE 'CANCELLED'::rockdev.media_cleanup_state
         END
       ) THEN
      RETURN request.state;
    END IF;
    RAISE EXCEPTION 'media cleanup request was already reviewed differently';
  END IF;

  IF approve THEN
    IF request.target_kind = 'PROTECTED_OBJECT' THEN
      PERFORM 1
      FROM rockdev.media_blobs
      WHERE id = request.blob_id
      FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'media cleanup target blob is missing';
      END IF;
    ELSE
      PERFORM 1
      FROM rockdev.photo_upload_intents
      WHERE id = request.upload_intent_id
      FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'media cleanup target upload is missing';
      END IF;
    END IF;
    IF NOT rockdev.media_cleanup_target_is_current(request.id) THEN
      RAISE EXCEPTION 'media cleanup target changed or gained a live reference';
    END IF;
  END IF;

  review_time := clock_timestamp();
  resulting_state := CASE WHEN approve THEN 'APPROVED' ELSE 'CANCELLED' END;
  eligibility_time := CASE
    WHEN approve THEN review_time + retention_interval
    ELSE NULL
  END;
  UPDATE rockdev.media_cleanup_requests
  SET state = resulting_state,
      reviewed_by = reviewer_user_id,
      reviewed_at = review_time,
      review_reason = btrim(reason),
      review_retention = CASE WHEN approve THEN retention_interval ELSE NULL END,
      review_request_sha256 = review_sha256,
      not_before = eligibility_time,
      cancellation_code = CASE
        WHEN approve THEN NULL::rockdev.media_cleanup_cancellation_code
        ELSE 'REVIEW_REJECTED'::rockdev.media_cleanup_cancellation_code
      END,
      cancelled_at = CASE WHEN approve THEN NULL ELSE review_time END
  WHERE id = request.id;

  evidence := jsonb_build_object(
    'schemaVersion', 1,
    'cleanupRequestId', request.id,
    'targetKind', request.target_kind,
    'targetBindingSha256', request.target_binding_sha256,
    'decision', CASE WHEN approve THEN 'APPROVED' ELSE 'CANCELLED' END,
    'reviewRequestSha256', review_sha256,
    'notBefore', eligibility_time
  );
  PERFORM rockdev.record_media_cleanup_evidence(
    request.id,
    CASE
      WHEN approve THEN 'APPROVED'::rockdev.media_cleanup_event_kind
      ELSE 'CANCELLED'::rockdev.media_cleanup_event_kind
    END,
    reviewer_user_id, NULL, NULL, NULL, evidence
  );
  RETURN resulting_state;
END;
$$;

CREATE FUNCTION rockdev.cancel_media_cleanup_request(
  target_request_id uuid,
  cancelling_user_id uuid,
  reason text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, rockdev, iam, audit
AS $$
DECLARE
  request rockdev.media_cleanup_requests%ROWTYPE;
  cancellation_time timestamptz;
  cancellation_request_sha256 text;
  evidence jsonb;
BEGIN
  IF reason IS NULL OR length(btrim(reason)) = 0 THEN
    RAISE EXCEPTION 'media cleanup cancellation reason is required';
  END IF;
  IF NOT iam.has_effective_global_permission(
    cancelling_user_id, 'rockdev', 'rockdev.admin'
  ) THEN
    RAISE EXCEPTION 'media cleanup cancellation requires rockdev.admin';
  END IF;

  SELECT * INTO request
  FROM rockdev.media_cleanup_requests
  WHERE id = target_request_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'media cleanup request not found';
  END IF;
  IF request.requested_by = cancelling_user_id THEN
    RAISE EXCEPTION 'media cleanup cancellation requires an independent operator';
  END IF;
  cancellation_request_sha256 := encode(
    public.digest(
      convert_to(
        concat_ws(
          E'\n',
          'topomare.media-cleanup-cancellation.v1',
          request.id::text,
          cancelling_user_id::text,
          btrim(reason),
          request.target_binding_sha256
        ),
        'UTF8'
      ),
      'sha256'
    ),
    'hex'
  );
  IF request.state = 'CANCELLED' THEN
    IF request.cancellation_code = 'OPERATOR_CANCELLED'
       AND EXISTS (
         SELECT 1
         FROM rockdev.media_cleanup_events AS event
         WHERE event.request_id = request.id
           AND event.event_kind = 'CANCELLED'
           AND event.actor_user_id = cancelling_user_id
           AND event.detail->>'cancellationRequestSha256' = cancellation_request_sha256
       ) THEN
      RETURN true;
    END IF;
    RAISE EXCEPTION 'media cleanup request was already cancelled differently';
  END IF;
  IF request.state NOT IN ('APPROVED', 'RECONCILIATION_REQUIRED') THEN
    RAISE EXCEPTION 'media cleanup request is not operator-cancellable';
  END IF;
  IF request.attempts <> 0 THEN
    RAISE EXCEPTION 'media cleanup may have reached the gateway and requires reconciliation';
  END IF;
  IF request.state = 'RECONCILIATION_REQUIRED'
     AND request.reconciliation_code <> 'APPROVAL_EVIDENCE_MISSING' THEN
    RAISE EXCEPTION 'media cleanup reconciliation cannot be safely cancelled';
  END IF;

  cancellation_time := clock_timestamp();
  UPDATE rockdev.media_cleanup_requests
  SET state = 'CANCELLED',
      next_attempt_at = NULL,
      cancellation_code = 'OPERATOR_CANCELLED',
      cancelled_at = cancellation_time
  WHERE id = request.id;
  evidence := jsonb_build_object(
    'schemaVersion', 1,
    'cleanupRequestId', request.id,
    'targetBindingSha256', request.target_binding_sha256,
    'cancellationCode', 'OPERATOR_CANCELLED',
    'cancellationRequestSha256', cancellation_request_sha256,
    'reason', btrim(reason),
    'priorState', request.state,
    'attempts', request.attempts
  );
  PERFORM rockdev.record_media_cleanup_evidence(
    request.id, 'CANCELLED', cancelling_user_id, NULL, NULL, NULL, evidence
  );
  RETURN true;
END;
$$;

CREATE FUNCTION rockdev.claim_media_cleanup(
  worker_instance_id uuid,
  lease_interval interval DEFAULT interval '5 minutes'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, rockdev, audit
AS $$
DECLARE
  request rockdev.media_cleanup_requests%ROWTYPE;
  lease_token uuid;
  lease_deadline timestamptz;
  reclaimed boolean;
  target_current boolean;
  approval_current boolean;
  terminal_reconciliation_code rockdev.media_cleanup_reconciliation_code;
  claim jsonb;
  evidence jsonb;
BEGIN
  IF worker_instance_id IS NULL THEN
    RAISE EXCEPTION 'media cleanup worker instance is required';
  END IF;
  IF lease_interval < interval '30 seconds' OR lease_interval > interval '15 minutes' THEN
    RAISE EXCEPTION 'media cleanup lease must be from 30 seconds to 15 minutes';
  END IF;

  LOOP
    SELECT candidate.* INTO request
    FROM rockdev.media_cleanup_requests AS candidate
    WHERE (
        candidate.state = 'APPROVED'
        AND candidate.not_before <= clock_timestamp()
        AND coalesce(candidate.next_attempt_at, '-infinity'::timestamptz) <= clock_timestamp()
      )
      OR (
        candidate.state = 'CLAIMED'
        AND candidate.lease_expires_at <= clock_timestamp()
      )
    ORDER BY candidate.not_before, candidate.requested_at, candidate.id
    FOR UPDATE SKIP LOCKED
    LIMIT 1;
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;

    IF request.target_kind = 'PROTECTED_OBJECT' THEN
      PERFORM 1
      FROM rockdev.media_blobs
      WHERE id = request.blob_id
      FOR UPDATE;
    ELSE
      PERFORM 1
      FROM rockdev.photo_upload_intents
      WHERE id = request.upload_intent_id
      FOR UPDATE;
    END IF;
    target_current := FOUND
      AND rockdev.media_cleanup_target_is_current(request.id);
    approval_current := rockdev.media_cleanup_has_exact_approval(request.id);
    terminal_reconciliation_code := CASE
      WHEN request.attempts >= 5 THEN
        'MAX_CLAIM_ATTEMPTS'::rockdev.media_cleanup_reconciliation_code
      WHEN NOT approval_current THEN
        'APPROVAL_EVIDENCE_MISSING'::rockdev.media_cleanup_reconciliation_code
      WHEN request.attempts > 0 AND NOT target_current THEN
        'TARGET_CHANGED_AFTER_CLAIM'::rockdev.media_cleanup_reconciliation_code
      ELSE NULL::rockdev.media_cleanup_reconciliation_code
    END;
    IF terminal_reconciliation_code IS NOT NULL THEN
      UPDATE rockdev.media_cleanup_requests
      SET state = 'RECONCILIATION_REQUIRED',
          active_lease_token = NULL,
          active_worker_instance_id = NULL,
          lease_expires_at = NULL,
          next_attempt_at = NULL,
          reconciliation_code = terminal_reconciliation_code,
          reconciliation_required_at = clock_timestamp()
      WHERE id = request.id;
      evidence := jsonb_build_object(
        'schemaVersion', 1,
        'cleanupRequestId', request.id,
        'targetBindingSha256', request.target_binding_sha256,
        'reconciliationCode', terminal_reconciliation_code,
        'attempts', request.attempts,
        'failureAttempts', request.failure_attempts,
        'targetCurrent', target_current,
        'approvalCurrent', approval_current
      );
      PERFORM rockdev.record_media_cleanup_evidence(
        request.id, 'RECONCILIATION_REQUIRED', NULL, 'media-retention-worker',
        worker_instance_id, request.active_lease_token, evidence
      );
      CONTINUE;
    END IF;
    IF target_current THEN
      EXIT;
    END IF;

    UPDATE rockdev.media_cleanup_requests
    SET state = 'CANCELLED',
        active_lease_token = NULL,
        active_worker_instance_id = NULL,
        lease_expires_at = NULL,
        next_attempt_at = NULL,
        cancellation_code = 'TARGET_STALE',
        cancelled_at = clock_timestamp()
    WHERE id = request.id;
    evidence := jsonb_build_object(
      'schemaVersion', 1,
      'cleanupRequestId', request.id,
      'targetBindingSha256', request.target_binding_sha256,
      'cancellationCode', 'TARGET_STALE',
      'attempts', request.attempts,
      'failureAttempts', request.failure_attempts,
      'targetCurrent', false
    );
    PERFORM rockdev.record_media_cleanup_evidence(
      request.id, 'CANCELLED', NULL, 'media-retention-worker',
      worker_instance_id, request.active_lease_token, evidence
    );
  END LOOP;

  reclaimed := request.state = 'CLAIMED';
  lease_token := gen_random_uuid();
  lease_deadline := clock_timestamp() + lease_interval;
  UPDATE rockdev.media_cleanup_requests
  SET state = 'CLAIMED',
      active_lease_token = lease_token,
      active_worker_instance_id = worker_instance_id,
      lease_expires_at = lease_deadline,
      next_attempt_at = NULL,
      attempts = attempts + 1
  WHERE id = request.id
  RETURNING * INTO request;

  claim := jsonb_build_object(
    'schemaVersion', 1,
    'cleanupRequestId', request.id,
    'leaseToken', lease_token,
    'workerInstanceId', worker_instance_id,
    'leaseExpiresAt', lease_deadline,
    'targetBindingSha256', request.target_binding_sha256,
    'target', CASE request.target_kind
      WHEN 'STAGED_UPLOAD' THEN jsonb_build_object(
        'kind', 'STAGED_UPLOAD',
        'uploadId', request.upload_intent_id,
        'storageKey', request.storage_key,
        'sha256', request.expected_sha256,
        'byteSize', request.expected_byte_size,
        'mimeType', request.expected_mime_type,
        'width', request.expected_width,
        'height', request.expected_height,
        'expiresAt', request.upload_expires_at,
        'terminalState', request.upload_terminal_state,
        'gatewayRejectionCode', request.gateway_rejection_code,
        'gatewayRejectionReceipt', request.gateway_rejection_receipt,
        'gatewayRejectionReceiptSha256', request.gateway_rejection_receipt_sha256
      )
      WHEN 'PROTECTED_OBJECT' THEN jsonb_build_object(
        'kind', 'PROTECTED_OBJECT',
        'blobId', request.blob_id,
        'storageKey', request.storage_key,
        'sha256', request.expected_sha256,
        'byteSize', request.expected_byte_size,
        'mimeType', request.expected_mime_type,
        'width', request.expected_width,
        'height', request.expected_height,
        'verifiedAt', request.expected_verified_at
      )
    END
  );
  evidence := jsonb_build_object(
    'schemaVersion', 1,
    'cleanupRequestId', request.id,
    'targetKind', request.target_kind,
    'targetBindingSha256', request.target_binding_sha256,
    'workerInstanceId', worker_instance_id,
    'leaseToken', lease_token,
    'leaseExpiresAt', lease_deadline,
    'attempt', request.attempts
  );
  PERFORM rockdev.record_media_cleanup_evidence(
    request.id,
    CASE
      WHEN reclaimed THEN 'LEASE_RECLAIMED'::rockdev.media_cleanup_event_kind
      ELSE 'CLAIMED'::rockdev.media_cleanup_event_kind
    END,
    NULL, 'media-retention-worker', worker_instance_id, lease_token, evidence
  );
  RETURN claim;
END;
$$;

CREATE FUNCTION rockdev.fail_media_cleanup(
  target_request_id uuid,
  target_lease_token uuid,
  target_failure_code rockdev.media_cleanup_failure_code
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, rockdev, audit
AS $$
DECLARE
  request rockdev.media_cleanup_requests%ROWTYPE;
  retry_time timestamptz;
  new_failure_attempts integer;
  exhausted boolean;
  evidence jsonb;
BEGIN
  SELECT * INTO request
  FROM rockdev.media_cleanup_requests
  WHERE id = target_request_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'media cleanup request not found';
  END IF;
  IF request.state IN ('APPROVED', 'RECONCILIATION_REQUIRED')
     AND request.last_result_lease_token = target_lease_token
     AND request.last_failure_code = target_failure_code THEN
    RETURN true;
  END IF;
  IF request.state <> 'CLAIMED' OR request.active_lease_token <> target_lease_token THEN
    RAISE EXCEPTION 'media cleanup lease is not active';
  END IF;

  new_failure_attempts := request.failure_attempts + 1;
  exhausted := new_failure_attempts >= 5;
  retry_time := CASE new_failure_attempts
    WHEN 1 THEN clock_timestamp() + interval '1 minute'
    WHEN 2 THEN clock_timestamp() + interval '5 minutes'
    WHEN 3 THEN clock_timestamp() + interval '30 minutes'
    WHEN 4 THEN clock_timestamp() + interval '2 hours'
    ELSE NULL
  END;
  UPDATE rockdev.media_cleanup_requests
  SET state = CASE
        WHEN exhausted THEN 'RECONCILIATION_REQUIRED'::rockdev.media_cleanup_state
        ELSE 'APPROVED'::rockdev.media_cleanup_state
      END,
      active_lease_token = NULL,
      active_worker_instance_id = NULL,
      lease_expires_at = NULL,
      last_result_lease_token = target_lease_token,
      last_failure_code = target_failure_code,
      last_failure_at = clock_timestamp(),
      next_attempt_at = retry_time,
      failure_attempts = new_failure_attempts,
      reconciliation_code = CASE
        WHEN exhausted THEN 'MAX_FAILURE_ATTEMPTS'::rockdev.media_cleanup_reconciliation_code
        ELSE NULL::rockdev.media_cleanup_reconciliation_code
      END,
      reconciliation_required_at = CASE
        WHEN exhausted THEN clock_timestamp()
        ELSE NULL
      END
  WHERE id = request.id;
  evidence := jsonb_build_object(
    'schemaVersion', 1,
    'cleanupRequestId', request.id,
    'targetBindingSha256', request.target_binding_sha256,
    'leaseToken', target_lease_token,
    'failureCode', target_failure_code,
    'failureAttempt', new_failure_attempts,
    'nextAttemptAt', retry_time,
    'reconciliationRequired', exhausted
  );
  PERFORM rockdev.record_media_cleanup_evidence(
    request.id, 'FAILED', NULL, 'media-retention-worker',
    request.active_worker_instance_id, target_lease_token, evidence
  );
  IF exhausted THEN
    PERFORM rockdev.record_media_cleanup_evidence(
      request.id, 'RECONCILIATION_REQUIRED', NULL, 'media-retention-worker',
      request.active_worker_instance_id, target_lease_token,
      evidence || jsonb_build_object('reconciliationCode', 'MAX_FAILURE_ATTEMPTS')
    );
  END IF;
  RETURN true;
END;
$$;

CREATE FUNCTION rockdev.complete_media_cleanup(
  target_request_id uuid,
  target_lease_token uuid,
  gateway_receipt jsonb
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, rockdev, audit
AS $$
DECLARE
  request rockdev.media_cleanup_requests%ROWTYPE;
  submitted_claim rockdev.media_cleanup_events%ROWTYPE;
  submitted_lease_expires_at timestamptz;
  receipt_sha256 text;
  receipt_outcome text;
  receipt_byte_size bigint;
  prepared_time timestamptz;
  gateway_completed_time timestamptz;
  database_completed_time timestamptz;
  target_row_found boolean;
  target_current boolean;
  approval_current boolean;
  final_disposition rockdev.media_cleanup_completion_disposition;
  final_event_kind rockdev.media_cleanup_event_kind;
  evidence jsonb;
BEGIN
  IF jsonb_typeof(gateway_receipt) <> 'object'
     OR (SELECT count(*) FROM jsonb_object_keys(gateway_receipt)) <> 12
     OR NOT gateway_receipt ?& ARRAY[
       'schemaVersion', 'cleanupRequestId', 'leaseToken', 'workerInstanceId',
       'targetBindingSha256', 'targetKind', 'storageKey', 'sha256', 'byteSize',
       'outcome', 'preparedAt', 'completedAt'
     ]
     OR jsonb_typeof(gateway_receipt->'schemaVersion') <> 'number'
     OR jsonb_typeof(gateway_receipt->'cleanupRequestId') <> 'string'
     OR jsonb_typeof(gateway_receipt->'leaseToken') <> 'string'
     OR jsonb_typeof(gateway_receipt->'workerInstanceId') <> 'string'
     OR jsonb_typeof(gateway_receipt->'targetBindingSha256') <> 'string'
     OR jsonb_typeof(gateway_receipt->'targetKind') <> 'string'
     OR jsonb_typeof(gateway_receipt->'storageKey') <> 'string'
     OR jsonb_typeof(gateway_receipt->'sha256') <> 'string'
     OR jsonb_typeof(gateway_receipt->'byteSize') <> 'number'
     OR jsonb_typeof(gateway_receipt->'outcome') <> 'string'
     OR jsonb_typeof(gateway_receipt->'preparedAt') <> 'string'
     OR jsonb_typeof(gateway_receipt->'completedAt') <> 'string' THEN
    RAISE EXCEPTION 'media cleanup gateway receipt shape is invalid';
  END IF;

  SELECT * INTO request
  FROM rockdev.media_cleanup_requests
  WHERE id = target_request_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'media cleanup request not found';
  END IF;
  receipt_sha256 := encode(
    public.digest(convert_to(gateway_receipt::text, 'UTF8'), 'sha256'),
    'hex'
  );

  BEGIN
    prepared_time := (gateway_receipt->>'preparedAt')::timestamptz;
    gateway_completed_time := (gateway_receipt->>'completedAt')::timestamptz;
    receipt_byte_size := (gateway_receipt->>'byteSize')::bigint;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'media cleanup gateway receipt values are invalid';
  END;
  receipt_outcome := gateway_receipt->>'outcome';
  IF (gateway_receipt->>'schemaVersion') <> '1'
     OR gateway_receipt->>'cleanupRequestId' <> request.id::text
     OR gateway_receipt->>'leaseToken' <> target_lease_token::text
     OR gateway_receipt->>'targetBindingSha256' <> request.target_binding_sha256
     OR gateway_receipt->>'targetKind' <> request.target_kind::text
     OR gateway_receipt->>'storageKey' <> request.storage_key
     OR gateway_receipt->>'sha256' <> request.expected_sha256
     OR receipt_byte_size <> request.expected_byte_size
     OR receipt_outcome NOT IN ('DELETED', 'ABSENT')
     OR (request.target_kind = 'PROTECTED_OBJECT' AND receipt_outcome <> 'DELETED')
     OR prepared_time < request.not_before
     OR prepared_time > gateway_completed_time
     OR prepared_time > clock_timestamp() + interval '5 minutes'
     OR gateway_completed_time > clock_timestamp() + interval '5 minutes' THEN
    RAISE EXCEPTION 'media cleanup gateway receipt does not match the reviewed target';
  END IF;

  SELECT event.* INTO submitted_claim
  FROM rockdev.media_cleanup_events AS event
  WHERE event.request_id = request.id
    AND event.lease_token = target_lease_token
    AND event.worker_instance_id::text = gateway_receipt->>'workerInstanceId'
    AND event.event_kind IN ('CLAIMED', 'LEASE_RECLAIMED')
  ORDER BY event.occurred_at DESC, event.id DESC
  LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'media cleanup receipt lacks an exact claim lease';
  END IF;
  BEGIN
    submitted_lease_expires_at :=
      (submitted_claim.detail->>'leaseExpiresAt')::timestamptz;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'media cleanup claim lease evidence is invalid';
  END;
  IF submitted_claim.detail->>'cleanupRequestId' <> request.id::text
     OR submitted_claim.detail->>'targetBindingSha256' <> request.target_binding_sha256
     OR submitted_claim.detail->>'workerInstanceId' <>
       submitted_claim.worker_instance_id::text
     OR submitted_claim.detail->>'leaseToken' <> target_lease_token::text
     OR submitted_claim.occurred_at > prepared_time
     OR prepared_time > submitted_lease_expires_at THEN
    RAISE EXCEPTION 'media cleanup receipt is outside its exact reviewed claim lease';
  END IF;

  IF request.state IN ('COMPLETED', 'INTEGRITY_INCIDENT') THEN
    IF request.completion_receipt_sha256 = receipt_sha256
       AND request.completion_receipt = gateway_receipt THEN
      RETURN true;
    END IF;
    RAISE EXCEPTION 'media cleanup request already has a different deletion receipt';
  END IF;
  IF request.state NOT IN ('APPROVED', 'CLAIMED', 'RECONCILIATION_REQUIRED') THEN
    RAISE EXCEPTION 'media cleanup request cannot accept a deletion receipt';
  END IF;

  IF request.target_kind = 'PROTECTED_OBJECT' THEN
    PERFORM 1
    FROM rockdev.media_blobs
    WHERE id = request.blob_id
    FOR UPDATE;
  ELSE
    PERFORM 1
    FROM rockdev.photo_upload_intents
    WHERE id = request.upload_intent_id
    FOR UPDATE;
  END IF;
  target_row_found := FOUND;
  target_current := target_row_found
    AND rockdev.media_cleanup_target_is_current(request.id);
  approval_current := rockdev.media_cleanup_has_exact_approval(request.id);

  database_completed_time := clock_timestamp();
  IF NOT target_current OR NOT approval_current THEN
    final_disposition := 'INTEGRITY_INCIDENT';
    final_event_kind := 'INTEGRITY_INCIDENT';
  ELSIF request.state = 'CLAIMED'
        AND request.active_lease_token = target_lease_token
        AND prepared_time <= submitted_lease_expires_at
        AND database_completed_time <= request.lease_expires_at THEN
    final_disposition := 'ON_TIME';
    final_event_kind := 'COMPLETED';
  ELSE
    final_disposition := 'LATE_RECONCILED';
    final_event_kind := 'LATE_RECEIPT_RECONCILED';
  END IF;
  evidence := jsonb_build_object(
    'schemaVersion', 1,
    'cleanupRequestId', request.id,
    'targetKind', request.target_kind,
    'targetBindingSha256', request.target_binding_sha256,
    'leaseToken', target_lease_token,
    'priorState', request.state,
    'completionDisposition', final_disposition,
    'targetCurrent', target_current,
    'approvalCurrent', approval_current,
    'submittedClaimedAt', submitted_claim.occurred_at,
    'gatewayReceiptSha256', receipt_sha256,
    'gatewayReceipt', gateway_receipt
  );
  PERFORM rockdev.record_media_cleanup_evidence(
    request.id, final_event_kind, NULL, 'media-retention-worker',
    submitted_claim.worker_instance_id, target_lease_token, evidence
  );
  UPDATE rockdev.media_cleanup_requests
  SET state = CASE
        WHEN final_disposition = 'INTEGRITY_INCIDENT'
          THEN 'INTEGRITY_INCIDENT'::rockdev.media_cleanup_state
        ELSE 'COMPLETED'::rockdev.media_cleanup_state
      END,
      active_lease_token = NULL,
      active_worker_instance_id = NULL,
      lease_expires_at = NULL,
      next_attempt_at = NULL,
      last_result_lease_token = target_lease_token,
      completed_at = database_completed_time,
      completion_lease_token = target_lease_token,
      completion_disposition = final_disposition,
      completion_receipt = gateway_receipt,
      completion_receipt_sha256 = receipt_sha256
  WHERE id = request.id;
  IF request.target_kind = 'PROTECTED_OBJECT' THEN
    UPDATE rockdev.media_blobs
    SET purged_at = database_completed_time
    WHERE id = request.blob_id;
  END IF;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION rockdev.prevent_media_blob_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.object_key <> OLD.object_key
     OR NEW.sha256 <> OLD.sha256
     OR NEW.byte_size <> OLD.byte_size
     OR NEW.mime_type <> OLD.mime_type
     OR NEW.width <> OLD.width
     OR NEW.height <> OLD.height
     OR NEW.verified_at <> OLD.verified_at
     OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'verified media blob fields cannot be changed';
  END IF;
  IF NEW.purged_at IS DISTINCT FROM OLD.purged_at THEN
    IF OLD.purged_at IS NOT NULL OR NEW.purged_at IS NULL THEN
      RAISE EXCEPTION 'media blob purge evidence cannot be changed';
    END IF;
    IF NOT EXISTS (
      SELECT 1
      FROM rockdev.media_cleanup_requests AS request
      WHERE request.blob_id = OLD.id
        AND request.target_binding_sha256 =
          rockdev.compute_media_cleanup_target_binding_sha256(
            'PROTECTED_OBJECT', OLD.id, OLD.object_key, OLD.sha256,
            OLD.byte_size, OLD.mime_type, OLD.width, OLD.height,
            OLD.verified_at, NULL, NULL, NULL, NULL
          )
        AND request.state IN ('COMPLETED', 'INTEGRITY_INCIDENT')
        AND request.completed_at = NEW.purged_at
        AND request.completion_receipt->>'outcome' = 'DELETED'
    ) THEN
      RAISE EXCEPTION 'media blob purge lacks exact completed cleanup evidence';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- This is intentionally a database-side startup assertion. The worker cannot
-- inspect role memberships, ownership, indirect PUBLIC grants, or column ACLs
-- reliably from application code, while a SECURITY DEFINER function owned by
-- topomare_owner can fail closed over the complete PostgreSQL catalog view.
CREATE FUNCTION rockdev.assert_media_retention_worker_access()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  worker pg_catalog.pg_roles%ROWTYPE;
  expected_functions oid[] := ARRAY[
    'rockdev.assert_media_retention_worker_access()'::regprocedure::oid,
    'rockdev.claim_media_cleanup(uuid,interval)'::regprocedure::oid,
    'rockdev.fail_media_cleanup(uuid,uuid,rockdev.media_cleanup_failure_code)'::regprocedure::oid,
    'rockdev.complete_media_cleanup(uuid,uuid,jsonb)'::regprocedure::oid
  ];
BEGIN
  IF session_user <> 'topomare_media_retention_worker'
     OR current_database() <> 'topomare' THEN
    RAISE EXCEPTION 'media retention worker database identity is invalid';
  END IF;

  SELECT * INTO STRICT worker
  FROM pg_catalog.pg_roles
  WHERE rolname = session_user;
  IF NOT worker.rolcanlogin OR worker.rolinherit OR worker.rolsuper
     OR worker.rolcreatedb OR worker.rolcreaterole OR worker.rolreplication
     OR worker.rolbypassrls OR worker.rolconnlimit <> 4
     OR (
       worker.rolvaliduntil IS NOT NULL
       AND worker.rolvaliduntil <> 'infinity'::timestamptz
     )
     OR worker.rolconfig IS NOT NULL
     OR NOT pg_catalog.has_database_privilege(worker.rolname, 'topomare', 'CONNECT')
     OR pg_catalog.has_database_privilege(worker.rolname, 'topomare', 'CREATE')
     OR pg_catalog.has_database_privilege(worker.rolname, 'topomare', 'TEMP')
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.pg_auth_members
       WHERE member = worker.oid OR roleid = worker.oid
     )
     OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_database WHERE datdba = worker.oid
     )
     OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_namespace WHERE nspowner = worker.oid
     )
     OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_class WHERE relowner = worker.oid
     )
     OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_proc WHERE proowner = worker.oid
     ) THEN
    RAISE EXCEPTION 'media retention worker role boundary is unsafe';
  END IF;

  IF NOT pg_catalog.has_schema_privilege(worker.rolname, 'rockdev', 'USAGE')
     OR pg_catalog.has_schema_privilege(worker.rolname, 'rockdev', 'CREATE')
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.pg_namespace AS namespace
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
             worker.rolname, relation.oid,
             'SELECT,INSERT,UPDATE,REFERENCES'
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
         AND pg_catalog.has_function_privilege(worker.rolname, procedure.oid, 'EXECUTE')
         AND NOT procedure.oid = ANY(expected_functions)
     )
     OR EXISTS (
       SELECT 1
       FROM unnest(expected_functions) AS expected(function_oid)
       WHERE NOT pg_catalog.has_function_privilege(
         worker.rolname, expected.function_oid, 'EXECUTE'
       )
     ) THEN
    RAISE EXCEPTION 'media retention worker privilege allowlist is unsafe';
  END IF;

  RETURN true;
END;
$$;

REVOKE ALL ON TABLE rockdev.media_cleanup_requests, rockdev.media_cleanup_events FROM PUBLIC;
REVOKE ALL ON SEQUENCE rockdev.media_cleanup_events_id_seq FROM PUBLIC;
REVOKE ALL ON FUNCTION
  rockdev.compute_media_cleanup_target_binding_sha256(
    rockdev.media_cleanup_target_kind, uuid, text, text, bigint, text,
    integer, integer, timestamptz, timestamptz, rockdev.upload_intent_state,
    rockdev.upload_gateway_rejection_code, text
  ),
  rockdev.canonical_upload_gateway_rejection_receipt(jsonb),
  rockdev.upload_gateway_rejection_receipt_sha256(jsonb),
  rockdev.jsonb_object_key_count(jsonb),
  rockdev.media_cleanup_target_is_current(uuid),
  rockdev.media_cleanup_has_exact_approval(uuid),
  rockdev.record_media_cleanup_evidence(
    uuid, rockdev.media_cleanup_event_kind, uuid, text, uuid, uuid, jsonb
  ),
  rockdev.reject_locked_or_purged_media_reference(),
  rockdev.request_terminal_upload_cleanup(),
  rockdev.schedule_media_blob_purge(uuid, uuid, text, interval),
  rockdev.review_media_cleanup_request(uuid, uuid, boolean, text, interval),
  rockdev.cancel_media_cleanup_request(uuid, uuid, text),
  rockdev.claim_media_cleanup(uuid, interval),
  rockdev.fail_media_cleanup(uuid, uuid, rockdev.media_cleanup_failure_code),
  rockdev.complete_media_cleanup(uuid, uuid, jsonb),
  rockdev.assert_media_retention_worker_access()
FROM PUBLIC;

COMMENT ON TABLE rockdev.media_cleanup_requests IS
  'Retained reviewed cleanup ledger. Physical media deletion is forbidden outside an exact claimed request and gateway receipt.';
COMMENT ON FUNCTION rockdev.claim_media_cleanup(uuid, interval) IS
  'Dedicated media-retention worker boundary; never grant to the shared application runtime role.';
