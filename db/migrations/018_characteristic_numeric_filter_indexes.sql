-- Numeric characteristic filters exclude unmeasured assertions and use the
-- same payload fields as the shared characteristic predicate.
CREATE INDEX catalog_entity_characteristics_highball_height_idx
  ON catalog.entity_characteristics (((payload->>'heightMetres')::double precision))
  WHERE key='HIGHBALL' AND payload ? 'heightMetres';

CREATE INDEX catalog_entity_characteristics_tide_height_idx
  ON catalog.entity_characteristics (((payload->>'maximumUsableHeightMetres')::double precision))
  WHERE key='TIDE_DEPENDENT' AND payload ? 'maximumUsableHeightMetres';
