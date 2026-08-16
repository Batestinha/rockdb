CREATE TYPE catalog.entity_kind AS ENUM ('PLACE', 'PROBLEM', 'TOPO');
CREATE TYPE catalog.place_kind AS ENUM ('REGION', 'AREA', 'CRAG', 'SECTOR', 'BOULDER');
CREATE TYPE catalog.visibility AS ENUM ('PRIVATE', 'MEMBERS', 'PUBLIC');
CREATE TYPE catalog.entity_state AS ENUM ('PUBLISHED', 'RETIRED');
CREATE TYPE catalog.proposal_source AS ENUM ('CLIMBING_INGEST', 'ROCKDEV');
CREATE TYPE catalog.proposal_state AS ENUM (
  'SUBMITTED',
  'IN_REVIEW',
  'CHANGES_REQUESTED',
  'ACCEPTED',
  'REJECTED',
  'WITHDRAWN'
);
CREATE TYPE catalog.proposal_decision AS ENUM ('CREATE', 'UPDATE', 'MERGE', 'REQUEST_CHANGES', 'REJECT');

CREATE TABLE catalog.publication_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_system catalog.proposal_source NOT NULL,
  source_record_id text NOT NULL CHECK (length(source_record_id) BETWEEN 1 AND 255),
  source_version text NOT NULL CHECK (length(source_version) BETWEEN 1 AND 255),
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 255),
  schema_version integer NOT NULL CHECK (schema_version > 0),
  submitted_by uuid NOT NULL REFERENCES iam.users(id) ON DELETE RESTRICT,
  state catalog.proposal_state NOT NULL DEFAULT 'SUBMITTED',
  payload jsonb NOT NULL,
  payload_sha256 text NOT NULL CHECK (payload_sha256 ~ '^[a-f0-9]{64}$'),
  submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (source_system, idempotency_key),
  UNIQUE (source_system, source_record_id, source_version)
);

CREATE TRIGGER catalog_proposals_touch_updated_at
BEFORE UPDATE ON catalog.publication_proposals
FOR EACH ROW EXECUTE FUNCTION platform.touch_updated_at();

CREATE INDEX catalog_proposals_review_queue_idx
ON catalog.publication_proposals (state, submitted_at)
WHERE state IN ('SUBMITTED', 'IN_REVIEW', 'CHANGES_REQUESTED');

CREATE TABLE catalog.proposal_decisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  proposal_id uuid NOT NULL REFERENCES catalog.publication_proposals(id) ON DELETE RESTRICT,
  decision catalog.proposal_decision NOT NULL,
  decided_by uuid NOT NULL REFERENCES iam.users(id) ON DELETE RESTRICT,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 10_000),
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  decided_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE catalog.entities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind catalog.entity_kind NOT NULL,
  visibility catalog.visibility NOT NULL,
  state catalog.entity_state NOT NULL DEFAULT 'PUBLISHED',
  current_version integer NOT NULL CHECK (current_version > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TRIGGER catalog_entities_touch_updated_at
BEFORE UPDATE ON catalog.entities
FOR EACH ROW EXECUTE FUNCTION platform.touch_updated_at();

CREATE TABLE catalog.places (
  entity_id uuid PRIMARY KEY REFERENCES catalog.entities(id) ON DELETE RESTRICT,
  place_kind catalog.place_kind NOT NULL,
  parent_entity_id uuid REFERENCES catalog.places(entity_id) ON DELETE RESTRICT,
  canonical_name text NOT NULL CHECK (length(btrim(canonical_name)) BETWEEN 1 AND 240),
  aliases text[] NOT NULL DEFAULT ARRAY[]::text[],
  location geometry(Geometry, 4326),
  CHECK (parent_entity_id IS NULL OR parent_entity_id <> entity_id)
);

CREATE INDEX catalog_places_parent_idx ON catalog.places (parent_entity_id);
CREATE INDEX catalog_places_location_idx ON catalog.places USING gist (location);
CREATE INDEX catalog_places_name_trgm_idx ON catalog.places USING gin (canonical_name gin_trgm_ops);

CREATE TABLE catalog.problems (
  entity_id uuid PRIMARY KEY REFERENCES catalog.entities(id) ON DELETE RESTRICT,
  boulder_entity_id uuid NOT NULL REFERENCES catalog.places(entity_id) ON DELETE RESTRICT,
  canonical_name text NOT NULL CHECK (length(btrim(canonical_name)) BETWEEN 1 AND 240),
  grade_system text,
  grade_value text,
  description text,
  search_document tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('simple', coalesce(canonical_name, '')), 'A') ||
    setweight(to_tsvector('simple', coalesce(description, '')), 'B')
  ) STORED
);

CREATE INDEX catalog_problems_boulder_idx ON catalog.problems (boulder_entity_id);
CREATE INDEX catalog_problems_name_trgm_idx ON catalog.problems USING gin (canonical_name gin_trgm_ops);
CREATE INDEX catalog_problems_search_idx ON catalog.problems USING gin (search_document);

CREATE TABLE catalog.media_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  object_key text NOT NULL UNIQUE CHECK (length(object_key) BETWEEN 1 AND 1_000),
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  mime_type text NOT NULL CHECK (length(mime_type) BETWEEN 1 AND 255),
  byte_size bigint NOT NULL CHECK (byte_size >= 0),
  width integer CHECK (width > 0),
  height integer CHECK (height > 0),
  rights_statement text NOT NULL CHECK (length(btrim(rights_statement)) BETWEEN 1 AND 2_000),
  created_by uuid NOT NULL REFERENCES iam.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (sha256, byte_size)
);

CREATE TABLE catalog.topos (
  entity_id uuid PRIMARY KEY REFERENCES catalog.entities(id) ON DELETE RESTRICT,
  photo_asset_id uuid NOT NULL REFERENCES catalog.media_assets(id) ON DELETE RESTRICT,
  export_asset_id uuid NOT NULL REFERENCES catalog.media_assets(id) ON DELETE RESTRICT,
  background_sha256 text NOT NULL CHECK (background_sha256 ~ '^[a-f0-9]{64}$'),
  drawing_document_id uuid NOT NULL,
  UNIQUE (drawing_document_id, export_asset_id)
);

CREATE TABLE catalog.topo_lines (
  topo_entity_id uuid NOT NULL REFERENCES catalog.topos(entity_id) ON DELETE RESTRICT,
  problem_entity_id uuid NOT NULL REFERENCES catalog.problems(entity_id) ON DELETE RESTRICT,
  layer_id text NOT NULL CHECK (length(layer_id) BETWEEN 1 AND 255),
  label text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 120),
  sort_order integer NOT NULL DEFAULT 0,
  PRIMARY KEY (topo_entity_id, layer_id),
  UNIQUE (topo_entity_id, problem_entity_id)
);

CREATE TABLE catalog.entity_versions (
  entity_id uuid NOT NULL REFERENCES catalog.entities(id) ON DELETE RESTRICT,
  version integer NOT NULL CHECK (version > 0),
  proposal_id uuid NOT NULL REFERENCES catalog.publication_proposals(id) ON DELETE RESTRICT,
  snapshot jsonb NOT NULL,
  snapshot_sha256 text NOT NULL CHECK (snapshot_sha256 ~ '^[a-f0-9]{64}$'),
  published_by uuid NOT NULL REFERENCES iam.users(id) ON DELETE RESTRICT,
  published_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (entity_id, version)
);

CREATE TABLE catalog.source_references (
  entity_id uuid NOT NULL REFERENCES catalog.entities(id) ON DELETE RESTRICT,
  source_system catalog.proposal_source NOT NULL,
  source_record_id text NOT NULL CHECK (length(source_record_id) BETWEEN 1 AND 255),
  source_entity_ref text NOT NULL CHECK (length(source_entity_ref) BETWEEN 1 AND 255),
  source_version text NOT NULL CHECK (length(source_version) BETWEEN 1 AND 255),
  linked_by_proposal_id uuid NOT NULL REFERENCES catalog.publication_proposals(id) ON DELETE RESTRICT,
  linked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (source_system, source_record_id, source_entity_ref),
  UNIQUE (entity_id, source_system, source_record_id, source_entity_ref)
);

CREATE TABLE catalog.proposal_entity_links (
  proposal_id uuid NOT NULL REFERENCES catalog.publication_proposals(id) ON DELETE RESTRICT,
  source_entity_ref text NOT NULL CHECK (length(source_entity_ref) BETWEEN 1 AND 255),
  entity_id uuid NOT NULL REFERENCES catalog.entities(id) ON DELETE RESTRICT,
  decision_id uuid NOT NULL REFERENCES catalog.proposal_decisions(id) ON DELETE RESTRICT,
  PRIMARY KEY (proposal_id, source_entity_ref)
);

CREATE TABLE catalog.outbox (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  topic text NOT NULL CHECK (topic ~ '^[a-z0-9][a-z0-9._-]*$'),
  aggregate_id uuid NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  delivered_at timestamptz,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error text
);

CREATE INDEX catalog_outbox_pending_idx ON catalog.outbox (id) WHERE delivered_at IS NULL;

