-- Existing names and immutable proposals remain unchanged. Display labels belong
-- to read projections; an unnamed approach carries NULL as its canonical name.
ALTER TABLE catalog.rockdev_access_features ALTER COLUMN canonical_name DROP NOT NULL;
ALTER TABLE catalog.rockdev_access_features ADD CONSTRAINT access_name_required_except_approach
 CHECK (feature_kind='APPROACH' OR canonical_name IS NOT NULL);
