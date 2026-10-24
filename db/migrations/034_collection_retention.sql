-- Only an audited, delayed retention operation may remove frozen payloads.
ALTER TABLE catalog.collection_editions ADD COLUMN purged_at timestamptz;
ALTER TABLE catalog.guidebook_jobs ADD COLUMN purged_at timestamptz;
CREATE FUNCTION catalog.guard_collection_payload() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' AND current_user=(SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid=TG_RELID)
    AND current_setting('rockdb.collection_retention',true)='on' THEN RETURN OLD; END IF;
 RAISE EXCEPTION 'Frozen collection payload is immutable' USING ERRCODE='23514';
END; $$;
DROP TRIGGER collection_chunks_immutable ON catalog.collection_chunks;
DROP TRIGGER collection_assets_immutable ON catalog.collection_assets;
DROP TRIGGER guidebook_files_immutable ON catalog.guidebook_files;
CREATE TRIGGER collection_chunks_immutable BEFORE UPDATE OR DELETE ON catalog.collection_chunks FOR EACH ROW EXECUTE FUNCTION catalog.guard_collection_payload();
CREATE TRIGGER collection_assets_immutable BEFORE UPDATE OR DELETE ON catalog.collection_assets FOR EACH ROW EXECUTE FUNCTION catalog.guard_collection_payload();
CREATE TRIGGER guidebook_files_immutable BEFORE UPDATE OR DELETE ON catalog.guidebook_files FOR EACH ROW EXECUTE FUNCTION catalog.guard_collection_payload();
CREATE FUNCTION catalog.guard_collection_edition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF current_user=(SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid=TG_RELID) AND current_setting('rockdb.collection_retention',true)='on' THEN RETURN NEW; END IF;
 IF (NEW.id,NEW.collection_id,NEW.owner_id,NEW.definition,NEW.visibilities,NEW.created_at) IS DISTINCT FROM (OLD.id,OLD.collection_id,OLD.owner_id,OLD.definition,OLD.visibilities,OLD.created_at)
    OR OLD.manifest IS NOT NULL AND NEW.manifest IS DISTINCT FROM OLD.manifest THEN
  RAISE EXCEPTION 'Frozen collection definition or manifest is immutable' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END; $$;
CREATE TRIGGER collection_editions_frozen BEFORE UPDATE ON catalog.collection_editions FOR EACH ROW EXECUTE FUNCTION catalog.guard_collection_edition();
CREATE FUNCTION catalog.reconcile_collection_retention() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE target record; edition_count integer:=0; file_count integer:=0; removed integer;
BEGIN
 PERFORM set_config('rockdb.collection_retention','on',true);
 FOR target IN SELECT * FROM catalog.guidebook_jobs WHERE deleted_at IS NOT NULL AND quarantine_after<=clock_timestamp() AND purged_at IS NULL ORDER BY quarantine_after LIMIT 20 FOR UPDATE SKIP LOCKED LOOP
  INSERT INTO audit.events(actor_service,action,target_type,target_id,detail) VALUES('rockdb.collection-retention','catalog.collection.guidebook_purged','catalog.guidebook',target.id::text,jsonb_build_object('requestedAt',target.deleted_at,'quarantineAfter',target.quarantine_after,'files',(SELECT coalesce(jsonb_agg(jsonb_build_object('format',format,'sha256',sha256,'bytes',octet_length(bytes))),'[]') FROM catalog.guidebook_files WHERE job_id=target.id)));
  DELETE FROM catalog.guidebook_files WHERE job_id=target.id;GET DIAGNOSTICS removed=ROW_COUNT;file_count:=file_count+removed;
  UPDATE catalog.guidebook_jobs SET purged_at=clock_timestamp() WHERE id=target.id;
 END LOOP;
 FOR target IN SELECT * FROM catalog.collection_editions WHERE deleted_at IS NOT NULL AND quarantine_after<=clock_timestamp() AND purged_at IS NULL
  AND NOT EXISTS(SELECT 1 FROM catalog.guidebook_jobs j WHERE j.edition_id=collection_editions.id AND j.purged_at IS NULL) ORDER BY quarantine_after LIMIT 10 FOR UPDATE SKIP LOCKED LOOP
  INSERT INTO audit.events(actor_service,action,target_type,target_id,detail) VALUES('rockdb.collection-retention','catalog.collection.edition_purged','catalog.collection-edition',target.id::text,jsonb_build_object('requestedAt',target.deleted_at,'quarantineAfter',target.quarantine_after,'revision',target.manifest->>'revision'));
  DELETE FROM catalog.collection_chunks WHERE edition_id=target.id;
  -- These are retention references. Shared content-addressed media remains subject to its own reconciliation policy.
  DELETE FROM catalog.collection_assets WHERE edition_id=target.id;
  UPDATE catalog.collection_editions SET purged_at=clock_timestamp(),manifest=NULL,definition='{}' WHERE id=target.id;edition_count:=edition_count+1;
 END LOOP;
 UPDATE catalog.collections c SET definition='{}' WHERE c.deleted_at<clock_timestamp()-interval '30 days' AND c.definition<>'{}' AND NOT EXISTS(SELECT 1 FROM catalog.collection_editions e WHERE e.collection_id=c.id AND e.purged_at IS NULL);
 PERFORM set_config('rockdb.collection_retention','off',true);
 RETURN jsonb_build_object('editions',edition_count,'files',file_count);
END; $$;
REVOKE ALL ON FUNCTION catalog.reconcile_collection_retention() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION catalog.reconcile_collection_retention() TO rockdb_api_write,rockdb_reconciliation;
