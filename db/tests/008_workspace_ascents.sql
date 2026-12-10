BEGIN;
DO $$
DECLARE
  eid uuid:=gen_random_uuid(); uid uuid:=gen_random_uuid(); seen text[];
BEGIN
  INSERT INTO community.logbook_entries(id,owner_id,climb_ref,climb_id,climb_name,kind,style,climbed_on,visibility,payload_sha256)
    VALUES(eid,uid,'fixture-route','fixture-route','Pilot','ASCENT','REDPOINT',current_date,'PRIVATE',repeat('0',64));
  IF EXISTS(SELECT 1 FROM community.workspace_ascent_outbox WHERE entry_id=eid) THEN RAISE EXCEPTION 'private insert emitted'; END IF;
  UPDATE community.logbook_entries SET visibility='MEMBERS',version=version+1,roped_log='{"completion":"PARTIAL"}' WHERE id=eid;
  UPDATE community.logbook_entries SET version=version WHERE id=eid;
  UPDATE community.logbook_entries SET roped_log='{}',version=version+1 WHERE id=eid;
  UPDATE community.logbook_entries SET deleted_at=clock_timestamp(), quarantine_after=clock_timestamp()+interval '30 days' WHERE id=eid;
  SELECT array_agg(change||'/'||completion ORDER BY sequence) INTO seen FROM community.workspace_ascent_outbox WHERE entry_id=eid;
  IF seen IS DISTINCT FROM ARRAY['logged/PARTIAL','updated/COMPLETE','withdrawn/COMPLETE'] THEN
    RAISE EXCEPTION 'unexpected ascent events: %',seen;
  END IF;
END $$;
ROLLBACK;
