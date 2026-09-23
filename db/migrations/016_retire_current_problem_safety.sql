-- Retain proposal/entity-version JSON evidence while removing the unused
-- safety model from current canonical problem state.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM catalog.problems
    WHERE fall_zone IS NOT NULL OR crashpad_count IS NOT NULL OR sitpad_count IS NOT NULL) THEN
    RAISE EXCEPTION 'cannot retire problem safety while live canonical values exist';
  END IF;
  IF EXISTS (
    SELECT 1 FROM catalog.publication_proposals proposal
    CROSS JOIN LATERAL jsonb_array_elements(proposal.payload->'changes') change(value)
    WHERE proposal.state IN ('SUBMITTED','IN_REVIEW','CHANGES_REQUESTED')
      AND change.value->>'entityKind'='PROBLEM' AND change.value ? 'safety'
  ) THEN
    RAISE EXCEPTION 'cannot retire problem safety while a pending proposal contains safety';
  END IF;
END;
$$;

ALTER TABLE catalog.problems
  DROP CONSTRAINT catalog_problem_safety_complete,
  DROP COLUMN fall_zone,
  DROP COLUMN crashpad_count,
  DROP COLUMN sitpad_count;
