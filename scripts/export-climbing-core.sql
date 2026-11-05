-- Stream one JSON object per line with psql -XAtq. No whole-table JSON aggregate.
\set ON_ERROR_STOP on
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout='60s';
SELECT jsonb_build_object('type','header','application','rockdb','capturedAt',clock_timestamp(),'watermark',txid_current_snapshot()::text);
SELECT jsonb_build_object('type','facts','data',to_jsonb(t)-'geometry'||jsonb_build_object('geometry',ST_AsGeoJSON(t.geometry)::jsonb)) FROM catalog.reviewed_fact_revisions t ORDER BY sequence;
SELECT jsonb_build_object('type','heads','data',to_jsonb(t)) FROM catalog.reviewed_fact_heads t ORDER BY source_id,observation_id;
SELECT jsonb_build_object('type','places','data',to_jsonb(t)) FROM catalog.source_places t ORDER BY audience,id;
SELECT jsonb_build_object('type','nodes','data',body) FROM catalog.rockdev_explorer_nodes t ORDER BY source_id,id;
SELECT jsonb_build_object('type','projection','data',to_jsonb(t)) FROM catalog.rockdev_projection_head t ORDER BY singleton;
SELECT jsonb_build_object('type','labels','data',to_jsonb(t)) FROM catalog.source_labels t ORDER BY source_id;
COMMIT;
