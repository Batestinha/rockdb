-- Places the tree created so that a boulder has somewhere to belong, and the names chosen for them from the map.
ALTER TABLE catalog.source_places ADD COLUMN auto boolean NOT NULL DEFAULT false;
DELETE FROM catalog.source_place_tree_state;
CREATE TABLE catalog.source_place_names(
  id text PRIMARY KEY,
  name text NOT NULL,
  chosen_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
GRANT SELECT ON catalog.source_place_names TO rockdb_api_read,rockdb_api_write;
GRANT INSERT ON catalog.source_place_names TO rockdb_api_write;
