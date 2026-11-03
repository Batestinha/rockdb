-- Orthophoto warming ran on every API start as well as daily, so each release asked for it again.
-- Recording a run now also means the release applying this does not warm straight away.
CREATE TABLE catalog.imagery_warm_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  last_run_at timestamptz NOT NULL,
  paused boolean NOT NULL DEFAULT false
);
INSERT INTO catalog.imagery_warm_state(last_run_at) VALUES (clock_timestamp());
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdb_api_write') THEN
    GRANT SELECT,UPDATE ON catalog.imagery_warm_state TO rockdb_api_write;
  END IF;
END $$;
