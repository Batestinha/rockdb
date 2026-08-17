\set ON_ERROR_STOP on

DO $$
BEGIN
  IF current_user <> 'topomare_owner' THEN
    RAISE EXCEPTION 'runtime grants must be applied by topomare_owner';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname = 'topomare_runtime'
      AND rolcanlogin
      AND NOT rolsuper
      AND NOT rolcreaterole
      AND NOT rolcreatedb
      AND NOT rolbypassrls
  ) THEN
    RAISE EXCEPTION 'topomare_runtime role is absent or overprivileged';
  END IF;
END;
$$;

BEGIN;
REVOKE ALL ON DATABASE topomare FROM PUBLIC;
GRANT CONNECT ON DATABASE topomare TO topomare_runtime;
REVOKE CREATE ON SCHEMA public, iam, catalog, rockdev, audit, platform FROM PUBLIC;
GRANT USAGE ON SCHEMA iam, catalog, rockdev, audit TO topomare_runtime;

REVOKE ALL ON ALL TABLES IN SCHEMA iam, catalog, rockdev, audit, platform
  FROM topomare_runtime;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA iam, catalog, rockdev, audit, platform
  FROM topomare_runtime;

GRANT SELECT ON ALL TABLES IN SCHEMA iam TO topomare_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON
  iam.oidc_login_transactions
TO topomare_runtime;
GRANT SELECT, INSERT, UPDATE ON
  iam.web_sessions
TO topomare_runtime;

GRANT SELECT ON ALL TABLES IN SCHEMA catalog, rockdev, audit TO topomare_runtime;
GRANT INSERT ON
  catalog.entities,
  catalog.entity_versions,
  catalog.outbox,
  catalog.places,
  catalog.problems,
  catalog.proposal_decisions,
  catalog.proposal_entity_links,
  catalog.publication_proposals,
  catalog.publication_receipts,
  catalog.source_observations,
  catalog.source_references,
  rockdev.accepted_events,
  rockdev.areas,
  rockdev.boulder_actions,
  rockdev.boulders,
  rockdev.catalog_submissions,
  rockdev.development_sites,
  rockdev.drawing_documents,
  rockdev.intake_batches,
  rockdev.media_blobs,
  rockdev.media_purge_requests,
  rockdev.outbox,
  rockdev.photo_submissions,
  rockdev.photo_upload_intents,
  rockdev.promotion_snapshot_blobs,
  rockdev.promotion_snapshot_exports,
  rockdev.promotion_snapshots,
  rockdev.promotion_state_events,
  rockdev.protected_photos,
  rockdev.quarantined_changes,
  rockdev.scouting_visits,
  rockdev.site_actions,
  rockdev.site_state_events,
  rockdev.topo_lines,
  audit.events
TO topomare_runtime;
GRANT UPDATE ON
  catalog.entities,
  catalog.places,
  catalog.problems,
  catalog.publication_proposals,
  rockdev.areas,
  rockdev.boulders,
  rockdev.development_sites,
  rockdev.intake_batches,
  rockdev.media_blobs,
  rockdev.media_purge_requests,
  rockdev.photo_submissions,
  rockdev.photo_upload_intents,
  rockdev.protected_photos
TO topomare_runtime;
GRANT USAGE, SELECT ON SEQUENCE
  audit.events_id_seq,
  catalog.outbox_id_seq,
  catalog.source_observations_id_seq,
  rockdev.accepted_events_id_seq,
  rockdev.outbox_id_seq,
  rockdev.promotion_state_events_id_seq
TO topomare_runtime;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA iam, catalog, rockdev, audit, platform FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA iam, catalog, rockdev, audit, platform
  FROM topomare_runtime;
GRANT EXECUTE ON FUNCTION
  iam.has_effective_global_permission(uuid, text, text),
  rockdev.media_blob_is_purgeable(uuid),
  rockdev.schedule_media_blob_purge(uuid, uuid, text, interval),
  rockdev.start_topo(uuid, uuid, text)
TO topomare_runtime;

ALTER DEFAULT PRIVILEGES FOR ROLE topomare_owner IN SCHEMA iam
  REVOKE ALL ON TABLES FROM topomare_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE topomare_owner IN SCHEMA catalog, rockdev, audit
  REVOKE ALL ON TABLES FROM topomare_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE topomare_owner IN SCHEMA catalog, rockdev, audit
  REVOKE ALL ON SEQUENCES FROM topomare_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE topomare_owner IN SCHEMA iam, catalog, rockdev, audit, platform
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE topomare_owner IN SCHEMA iam, catalog, rockdev
  REVOKE ALL ON FUNCTIONS FROM topomare_runtime;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON
  iam.applications,
  iam.principals,
  iam.users,
  iam.external_identities,
  iam.groups,
  iam.group_memberships,
  iam.permissions,
  iam.roles,
  iam.role_permissions,
  iam.role_grants,
  iam.permission_overrides,
  iam.identity_migration_ledgers,
  iam.piwigo_user_links,
  iam.wabp_identity_links,
  platform.schema_migrations
FROM topomare_runtime;
COMMIT;

DO $$
DECLARE
  role_record record;
BEGIN
  SELECT rolsuper, rolcreaterole, rolcreatedb, rolreplication, rolbypassrls
  INTO role_record
  FROM pg_roles
  WHERE rolname = 'topomare_runtime';
  IF role_record.rolsuper OR role_record.rolcreaterole OR role_record.rolcreatedb
     OR role_record.rolreplication OR role_record.rolbypassrls THEN
    RAISE EXCEPTION 'topomare_runtime gained an elevated role attribute';
  END IF;
END;
$$;
