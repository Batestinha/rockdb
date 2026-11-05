-- A place whose position is only roughly known says so, and the tree says which.
ALTER TABLE catalog.source_places ADD COLUMN approximate boolean NOT NULL DEFAULT false;
DELETE FROM catalog.source_place_tree_state;
