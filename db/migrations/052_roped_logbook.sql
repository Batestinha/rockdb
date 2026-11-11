-- Missing metadata retains the meaning of historical entries; no backfill.
ALTER TABLE community.logbook_entries ADD COLUMN roped_log jsonb NOT NULL DEFAULT '{}'::jsonb
 CHECK (jsonb_typeof(roped_log)='object' AND
  coalesce(roped_log->>'completion','COMPLETE') IN ('COMPLETE','PARTIAL') AND
  (roped_log->>'role' IS NULL OR roped_log->>'role' IN ('LEAD','FOLLOW','ALTERNATING')) AND
  jsonb_typeof(coalesce(roped_log->'pitches','[]'::jsonb))='array' AND
  jsonb_array_length(coalesce(roped_log->'pitches','[]'::jsonb))<=100);
