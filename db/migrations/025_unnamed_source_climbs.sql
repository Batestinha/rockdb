-- A printed route or problem may have a number, grade and provenance but no
-- name. Preserve the empty source name; presentation labels are never facts.
ALTER TABLE catalog.problems DROP CONSTRAINT problems_canonical_name_check;
ALTER TABLE catalog.problems ADD CONSTRAINT catalog_problem_canonical_name_length
  CHECK (canonical_name IS NULL OR canonical_name = '' OR length(btrim(canonical_name)) BETWEEN 1 AND 240);

DROP INDEX catalog.catalog_problems_name_trgm_idx;
ALTER TABLE catalog.problems DROP COLUMN presentation_name;
ALTER TABLE catalog.problems ADD COLUMN presentation_name text GENERATED ALWAYS AS
  (coalesce(nullif(canonical_name, ''),
    CASE WHEN stable_code IS NOT NULL THEN 'Problem ' || stable_code END,
    'Unnamed problem')) STORED;
CREATE INDEX catalog_problems_name_trgm_idx ON catalog.problems USING gin(presentation_name gin_trgm_ops);

ALTER TABLE catalog.routes DROP CONSTRAINT routes_canonical_name_check;
ALTER TABLE catalog.routes ADD CONSTRAINT catalog_route_canonical_name_length
  CHECK (canonical_name = '' OR length(btrim(canonical_name)) BETWEEN 1 AND 240);
