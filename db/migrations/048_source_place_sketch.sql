-- A place whose position is only the arrangement of a guide's sketch says so, and the tree says which.
ALTER TABLE catalog.source_places ADD COLUMN sketch boolean NOT NULL DEFAULT false;
DELETE FROM catalog.source_place_tree_state;
