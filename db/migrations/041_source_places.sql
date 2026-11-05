-- The one tree of places from sources, built by Rockexplorer from the reviewed facts each audience
-- may see. Every application reads this, so none works out its own.
CREATE TABLE catalog.source_places(
  audience text NOT NULL CHECK(audience IN('PUBLIC','MEMBERS')),
  id text NOT NULL,
  source_id uuid NOT NULL,
  subject_id text NOT NULL,
  kind text NOT NULL,
  name text NOT NULL,
  parent_id text,
  position jsonb,
  footprint jsonb,
  boulder_count integer NOT NULL,
  subjects jsonb NOT NULL,
  PRIMARY KEY(audience,id)
);
CREATE TABLE catalog.source_place_tree_state(
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  digest text NOT NULL,
  built_at timestamptz NOT NULL
);
GRANT SELECT ON catalog.source_places,catalog.source_place_tree_state TO rockdb_api_read,rockdb_api_write;
GRANT INSERT,UPDATE,DELETE ON catalog.source_places,catalog.source_place_tree_state TO rockdb_api_write;
