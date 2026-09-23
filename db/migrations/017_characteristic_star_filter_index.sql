-- Registry v1 star values use the stable `stars` member. Migration 015 is
-- retained byte-for-byte as applied evidence, so correct its expression with
-- an append-only replacement.
DROP INDEX catalog.catalog_entity_characteristics_key_rating_idx;
CREATE INDEX catalog_entity_characteristics_key_rating_idx
  ON catalog.entity_characteristics(key,(payload->>'stars'));
