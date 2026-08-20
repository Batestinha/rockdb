CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS unaccent;

CREATE SCHEMA IF NOT EXISTS rockdb;
CREATE SCHEMA IF NOT EXISTS audit;
CREATE SCHEMA IF NOT EXISTS catalog;

CREATE TABLE IF NOT EXISTS rockdb.schema_migrations (
  version text PRIMARY KEY,
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE FUNCTION rockdb.touch_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END;
$$;

CREATE FUNCTION rockdb.reject_immutable_row_change()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '% rows are immutable', TG_TABLE_SCHEMA || '.' || TG_TABLE_NAME
    USING ERRCODE = '23514';
END;
$$;

CREATE TABLE audit.events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_user_id uuid,
  authorization_decision_id uuid,
  actor_service text CHECK (
    actor_service IS NULL
    OR actor_service ~ '^[a-z][a-z0-9._-]{0,119}$'
  ),
  action text NOT NULL CHECK (action ~ '^[a-z][a-z0-9._-]{0,159}$'),
  target_type text NOT NULL CHECK (length(target_type) BETWEEN 1 AND 160),
  target_id text NOT NULL CHECK (length(target_id) BETWEEN 1 AND 512),
  request_id uuid,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(detail) = 'object'),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((actor_user_id IS NOT NULL) <> (actor_service IS NOT NULL)),
  CHECK ((actor_user_id IS NULL) = (authorization_decision_id IS NULL))
);

CREATE INDEX audit_events_target_idx
ON audit.events (target_type, target_id, occurred_at DESC);
CREATE INDEX audit_events_actor_idx
ON audit.events (actor_user_id, occurred_at DESC)
WHERE actor_user_id IS NOT NULL;

CREATE TRIGGER audit_events_immutable
BEFORE UPDATE OR DELETE ON audit.events
FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER audit_events_reject_truncate
BEFORE TRUNCATE ON audit.events
FOR EACH STATEMENT EXECUTE FUNCTION rockdb.reject_immutable_row_change();

CREATE TABLE catalog.actor_snapshots (
  provider_decision_id uuid PRIMARY KEY,
  topomare_user_id uuid NOT NULL,
  display_name text NOT NULL CHECK (length(btrim(display_name)) BETWEEN 1 AND 240),
  provider_decision_sha256 text NOT NULL UNIQUE
    CHECK (provider_decision_sha256 ~ '^[a-f0-9]{64}$'),
  observed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (provider_decision_id, topomare_user_id)
);
ALTER TABLE audit.events
ADD CONSTRAINT audit_events_authorization_actor_fk
FOREIGN KEY (authorization_decision_id, actor_user_id)
REFERENCES catalog.actor_snapshots (provider_decision_id, topomare_user_id)
ON DELETE RESTRICT;
CREATE INDEX catalog_actor_snapshots_user_idx
ON catalog.actor_snapshots (topomare_user_id, observed_at DESC);
CREATE TRIGGER catalog_actor_snapshots_immutable
BEFORE UPDATE OR DELETE ON catalog.actor_snapshots
FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER catalog_actor_snapshots_reject_truncate
BEFORE TRUNCATE ON catalog.actor_snapshots
FOR EACH STATEMENT EXECUTE FUNCTION rockdb.reject_immutable_row_change();

CREATE FUNCTION catalog.canonical_json(value jsonb)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
STRICT
AS $$
DECLARE
  result text;
BEGIN
  CASE jsonb_typeof(value)
    WHEN 'null' THEN RETURN 'null';
    WHEN 'boolean' THEN RETURN value::text;
    WHEN 'number' THEN RETURN trim_scale((value #>> '{}')::numeric)::text;
    WHEN 'string' THEN RETURN to_json(value #>> '{}')::text;
    WHEN 'array' THEN
      SELECT '[' || coalesce(
        string_agg(catalog.canonical_json(element.value), ',' ORDER BY element.ordinal),
        ''
      ) || ']'
      INTO result
      FROM jsonb_array_elements(value) WITH ORDINALITY AS element(value, ordinal);
      RETURN result;
    WHEN 'object' THEN
      SELECT '{' || coalesce(
        string_agg(
          to_json(entry.key)::text || ':' || catalog.canonical_json(entry.value),
          ',' ORDER BY entry.key COLLATE "C"
        ),
        ''
      ) || '}'
      INTO result
      FROM jsonb_each(value) AS entry(key, value);
      RETURN result;
    ELSE RAISE EXCEPTION 'unsupported JSON value';
  END CASE;
END;
$$;

CREATE FUNCTION catalog.canonical_json_sha256(value jsonb)
RETURNS text
LANGUAGE sql
IMMUTABLE
STRICT
AS $$
  SELECT encode(digest(convert_to(catalog.canonical_json(value), 'UTF8'), 'sha256'), 'hex');
$$;

CREATE FUNCTION catalog.length_prefixed_utf8(value text)
RETURNS text
LANGUAGE sql
IMMUTABLE
STRICT
AS $$
  SELECT octet_length(convert_to(value, 'UTF8'))::text || ':' || value;
$$;
