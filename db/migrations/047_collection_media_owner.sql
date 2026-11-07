-- Retain the exact provider reference authorized when an edition was frozen.
-- The immutable asset row can recover bytes without impersonating its reader.
ALTER TABLE catalog.collection_assets ADD COLUMN provider_reference jsonb
  CHECK(provider_reference IS NULL OR jsonb_typeof(provider_reference)='object');
