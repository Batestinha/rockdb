ALTER TABLE catalog.problems
  ADD COLUMN fall_zone smallint,
  ADD COLUMN crashpad_count bigint,
  ADD COLUMN sitpad_count bigint,
  ADD CONSTRAINT catalog_problem_safety_complete CHECK (
    (fall_zone IS NULL AND crashpad_count IS NULL AND sitpad_count IS NULL)
    OR (fall_zone BETWEEN 1 AND 3
      AND (crashpad_count IS NULL OR crashpad_count BETWEEN 1 AND 9007199254740991)
      AND (sitpad_count IS NULL OR sitpad_count BETWEEN 1 AND 9007199254740991))
  );
