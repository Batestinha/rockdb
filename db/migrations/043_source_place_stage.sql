-- How far along a place from a source is comes from the tree too, so every application shows the same.
ALTER TABLE catalog.source_places ADD COLUMN stage text;
DELETE FROM catalog.source_place_tree_state;
