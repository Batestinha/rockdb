\set ON_ERROR_STOP on

DO $$
DECLARE
  role_name text;
BEGIN
  IF current_user <> 'topomare_owner' THEN
    RAISE EXCEPTION 'runtime grants must be applied by topomare_owner';
  END IF;
  FOREACH role_name IN ARRAY ARRAY[
    'topomare_runtime',
    'topomare_catalog_publisher',
    'topomare_mergin_worker'
  ] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_roles
      WHERE rolname = role_name
        AND rolcanlogin
        AND NOT rolinherit
        AND NOT rolsuper
        AND NOT rolcreaterole
        AND NOT rolcreatedb
        AND NOT rolreplication
        AND NOT rolbypassrls
    ) OR EXISTS (
      SELECT 1
      FROM pg_auth_members AS membership
      JOIN pg_roles AS member ON member.oid = membership.member
      JOIN pg_roles AS granted_role ON granted_role.oid = membership.roleid
      WHERE member.rolname = role_name OR granted_role.rolname = role_name
    ) OR EXISTS (
      SELECT 1
      FROM pg_db_role_setting AS role_setting
      JOIN pg_roles AS configured_role ON configured_role.oid = role_setting.setrole
      WHERE configured_role.rolname = role_name
    ) OR EXISTS (
      SELECT 1 FROM pg_roles
      WHERE rolname = role_name AND rolconfig IS NOT NULL
    ) THEN
      RAISE EXCEPTION '% role is absent, overprivileged, a role member, or configured', role_name;
    END IF;
  END LOOP;
END;
$$;

BEGIN;
REVOKE ALL ON DATABASE topomare FROM PUBLIC;
REVOKE ALL ON DATABASE topomare
  FROM topomare_runtime, topomare_catalog_publisher, topomare_mergin_worker;
GRANT CONNECT ON DATABASE topomare
  TO topomare_runtime, topomare_catalog_publisher, topomare_mergin_worker;
REVOKE CREATE ON SCHEMA public, iam, catalog, rockdev, audit, platform FROM PUBLIC;
REVOKE ALL ON SCHEMA public, iam, catalog, rockdev, audit, platform
  FROM topomare_runtime, topomare_catalog_publisher, topomare_mergin_worker;
GRANT USAGE ON SCHEMA iam, catalog, rockdev, audit
  TO topomare_runtime, topomare_catalog_publisher;
GRANT USAGE ON SCHEMA iam, rockdev, audit TO topomare_mergin_worker;

REVOKE ALL ON ALL TABLES IN SCHEMA iam, catalog, rockdev, audit, platform
  FROM topomare_runtime, topomare_catalog_publisher, topomare_mergin_worker;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA iam, catalog, rockdev, audit, platform
  FROM topomare_runtime, topomare_catalog_publisher, topomare_mergin_worker;
-- Table-level REVOKE does not remove historical column ACLs. Clear every
-- column grant before rebuilding each service role's exact allowlist.
SELECT format(
  'REVOKE %s (%I) ON TABLE %I.%I FROM topomare_runtime, topomare_catalog_publisher, topomare_mergin_worker',
  privilege.name, attribute.attname, namespace.nspname, relation.relname
)
FROM pg_attribute AS attribute
JOIN pg_class AS relation ON relation.oid = attribute.attrelid
JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'REFERENCES']::text[])
  AS privilege(name)
WHERE namespace.nspname IN ('iam', 'catalog', 'rockdev', 'audit', 'platform')
  AND relation.relkind IN ('r', 'p', 'v', 'm', 'f')
  AND attribute.attnum > 0
  AND NOT attribute.attisdropped
  AND attribute.attacl IS NOT NULL
ORDER BY namespace.nspname, relation.relname, attribute.attnum, privilege.name
\gexec

-- The ordinary API runtime may read Catalog, but it owns no Catalog
-- table writes. Rockdev proposal submission crosses the boundary only through
-- catalog.submit_sealed_rockdev_proposal below.
GRANT SELECT ON ALL TABLES IN SCHEMA iam, catalog, rockdev, audit TO topomare_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON iam.oidc_login_transactions TO topomare_runtime;
GRANT SELECT, INSERT, UPDATE ON iam.web_sessions TO topomare_runtime;
GRANT INSERT ON
  rockdev.boulder_actions,
  rockdev.boulders,
  rockdev.catalog_submissions,
  rockdev.development_sites,
  rockdev.drawing_documents,
  rockdev.media_blobs,
  rockdev.outbox,
  rockdev.photo_submissions,
  rockdev.photo_upload_intents,
  rockdev.promotion_snapshot_blobs,
  rockdev.promotion_snapshot_exports,
  rockdev.promotion_snapshots,
  rockdev.promotion_state_events,
  rockdev.protected_photos,
  rockdev.scouting_visits,
  rockdev.site_actions,
  rockdev.site_state_events,
  rockdev.topo_lines,
  audit.events
TO topomare_runtime;

-- The Mergin poller has its own login. It can reconcile only the exact
-- untrusted-intake tables it consumes and cannot read promotion snapshots,
-- mutate Catalog, or invoke the sealed Catalog submission bridge.
GRANT SELECT ON
  iam.applications,
  iam.group_memberships,
  iam.permission_overrides,
  iam.role_grants,
  iam.role_permissions,
  iam.roles,
  iam.users,
  rockdev.accepted_events,
  rockdev.areas,
  rockdev.boulders,
  rockdev.development_sites,
  rockdev.intake_batches,
  rockdev.mergin_account_projections,
  rockdev.mergin_poll_attempts,
  rockdev.mergin_project_memberships,
  rockdev.mergin_projects,
  rockdev.photo_submissions,
  rockdev.protected_photos,
  rockdev.quarantined_changes,
  rockdev.scouting_visits,
  rockdev.site_state_events
TO topomare_mergin_worker;
GRANT INSERT ON
  rockdev.accepted_events,
  rockdev.areas,
  rockdev.boulders,
  rockdev.development_sites,
  rockdev.intake_batches,
  rockdev.mergin_poll_attempts,
  rockdev.outbox,
  rockdev.photo_submissions,
  rockdev.quarantined_changes,
  rockdev.scouting_visits,
  rockdev.site_state_events,
  audit.events
TO topomare_mergin_worker;
GRANT UPDATE (parent_id, name, current_source_version)
  ON rockdev.areas TO topomare_mergin_worker;
GRANT UPDATE (site_id, name, notes, current_source_version)
  ON rockdev.boulders TO topomare_mergin_worker;
GRANT UPDATE (
  area_id, name, location, current_state, current_state_version,
  current_potential, current_source_version
) ON rockdev.development_sites TO topomare_mergin_worker;
GRANT UPDATE (outcome, applied_count, quarantined_count, finalized_at)
  ON rockdev.intake_batches TO topomare_mergin_worker;
GRANT UPDATE (
  finalized_at, outcome, intake_batch_id, change_count, applied_count,
  quarantined_count, error_kind, error_code, failure_fingerprint_sha256,
  consecutive_failure_count, retry_not_before
) ON rockdev.mergin_poll_attempts TO topomare_mergin_worker;
GRANT UPDATE (
  last_reconciled_version, last_changeset_sha256, last_reconciled_at,
  last_reconciled_batch_id
) ON rockdev.mergin_projects TO topomare_mergin_worker;
GRANT UPDATE (
  boulder_id, relative_path, submitted_sha256, submitted_byte_size,
  submitted_mime_type, submitted_width, submitted_height,
  source_version, captured_at
) ON rockdev.photo_submissions TO topomare_mergin_worker;
GRANT USAGE, SELECT ON SEQUENCE
  audit.events_id_seq,
  rockdev.accepted_events_id_seq,
  rockdev.outbox_id_seq
TO topomare_mergin_worker;
GRANT UPDATE ON
  rockdev.boulders,
  rockdev.development_sites,
  rockdev.media_blobs,
  rockdev.photo_submissions,
  rockdev.photo_upload_intents,
  rockdev.protected_photos
TO topomare_runtime;
GRANT USAGE, SELECT ON SEQUENCE
  audit.events_id_seq,
  rockdev.outbox_id_seq,
  rockdev.promotion_state_events_id_seq
TO topomare_runtime;

-- Only Catalog proposal/review/publication/media-import services use this
-- login. It can mutate Catalog and append audit events, but cannot mutate IAM
-- or Rockdev.
GRANT SELECT ON ALL TABLES IN SCHEMA iam, catalog, rockdev, audit
  TO topomare_catalog_publisher;

-- Provisioning and media reconciliation are operator-only boundaries. The
-- broad read grants above must not expose manifests, operation intent,
-- quarantine plans/evidence, or immutable CE evidence to an ordinary runtime
-- service role.
REVOKE ALL ON TABLE
  rockdev.mergin_provisioning_runs,
  rockdev.mergin_provisioning_operations,
  catalog.media_reconciliation_runs,
  catalog.media_quarantine_events
FROM topomare_runtime, topomare_catalog_publisher, topomare_mergin_worker;
GRANT INSERT ON
  catalog.entities,
  catalog.entity_versions,
  catalog.media_assets,
  catalog.media_import_asset_verifications,
  catalog.media_import_receipts,
  catalog.outbox,
  catalog.places,
  catalog.problems,
  catalog.proposal_decisions,
  catalog.proposal_entity_links,
  catalog.publication_proposals,
  catalog.publication_receipts,
  catalog.rockdev_topo_line_evidence,
  catalog.rockdev_topo_media_checkpoints,
  catalog.source_observations,
  catalog.source_references,
  catalog.topo_lines,
  catalog.topos,
  audit.events
TO topomare_catalog_publisher;
GRANT UPDATE ON
  catalog.entities,
  catalog.places,
  catalog.problems,
  catalog.publication_proposals,
  catalog.topos
TO topomare_catalog_publisher;
GRANT DELETE ON catalog.topo_lines TO topomare_catalog_publisher;
GRANT USAGE, SELECT ON SEQUENCE
  audit.events_id_seq,
  catalog.outbox_id_seq,
  catalog.source_observations_id_seq
TO topomare_catalog_publisher;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA iam, catalog, rockdev, audit, platform FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA iam, catalog, rockdev, audit, platform
  FROM topomare_runtime, topomare_catalog_publisher, topomare_mergin_worker;
GRANT EXECUTE ON FUNCTION
  iam.has_effective_global_permission(uuid, text, text),
  rockdev.export_bundle_has_exact_line_mapping(uuid),
  rockdev.export_bundle_is_promotion_usable(uuid),
  rockdev.media_blob_is_purgeable(uuid),
  rockdev.schedule_media_blob_purge(uuid, uuid, text, interval),
  rockdev.start_topo(uuid, uuid, text),
  rockdev.drawpile_route_layer_name(text, text),
  catalog.submit_sealed_rockdev_proposal(uuid, text)
TO topomare_runtime;
GRANT EXECUTE ON FUNCTION
  iam.has_effective_global_permission(uuid, text, text),
  iam.rockdev_mergin_intake_is_enabled(),
  rockdev.drawpile_route_layer_name(text, text),
  rockdev.enqueue_mergin_attachment_import(uuid, uuid, bigint)
TO topomare_mergin_worker;
GRANT EXECUTE ON FUNCTION
  catalog.canonical_json(jsonb),
  catalog.canonical_json_sha256(jsonb),
  catalog.deterministic_uuid_v5(text, text),
  catalog.length_prefixed_utf8(text),
  catalog.lock_rockdev_media_import_source(uuid),
  catalog.rockdev_topo_line_evidence_sha256(uuid),
  rockdev.export_bundle_has_exact_line_mapping(uuid),
  rockdev.export_bundle_is_promotion_usable(uuid)
TO topomare_catalog_publisher;

ALTER DEFAULT PRIVILEGES FOR ROLE topomare_owner IN SCHEMA iam, catalog, rockdev, audit, platform
  REVOKE ALL ON TABLES FROM topomare_runtime, topomare_catalog_publisher;
ALTER DEFAULT PRIVILEGES FOR ROLE topomare_owner IN SCHEMA iam, catalog, rockdev, audit, platform
  REVOKE ALL ON SEQUENCES FROM topomare_runtime, topomare_catalog_publisher;
ALTER DEFAULT PRIVILEGES FOR ROLE topomare_owner IN SCHEMA iam, catalog, rockdev, audit, platform
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE topomare_owner IN SCHEMA iam, catalog, rockdev, audit, platform
  REVOKE ALL ON FUNCTIONS FROM topomare_runtime, topomare_catalog_publisher;

ALTER DEFAULT PRIVILEGES FOR ROLE topomare_owner IN SCHEMA iam, catalog, rockdev, audit, platform
  REVOKE ALL ON TABLES FROM topomare_mergin_worker;
ALTER DEFAULT PRIVILEGES FOR ROLE topomare_owner IN SCHEMA iam, catalog, rockdev, audit, platform
  REVOKE ALL ON SEQUENCES FROM topomare_mergin_worker;
ALTER DEFAULT PRIVILEGES FOR ROLE topomare_owner IN SCHEMA iam, catalog, rockdev, audit, platform
  REVOKE ALL ON FUNCTIONS FROM topomare_mergin_worker;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON ALL TABLES IN SCHEMA catalog
  FROM topomare_runtime;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON ALL TABLES IN SCHEMA iam, rockdev, platform
  FROM topomare_catalog_publisher;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON ALL TABLES IN SCHEMA catalog, iam, platform
  FROM topomare_mergin_worker;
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
FROM topomare_runtime, topomare_catalog_publisher, topomare_mergin_worker;
COMMIT;

DO $$
DECLARE
  role_record record;
  role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY[
    'topomare_runtime',
    'topomare_catalog_publisher',
    'topomare_mergin_worker'
  ] LOOP
    SELECT rolcanlogin, rolinherit, rolsuper, rolcreaterole, rolcreatedb,
           rolreplication, rolbypassrls, rolconfig
    INTO role_record
    FROM pg_roles
    WHERE rolname = role_name;
    IF NOT role_record.rolcanlogin OR role_record.rolinherit
       OR role_record.rolsuper OR role_record.rolcreaterole OR role_record.rolcreatedb
       OR role_record.rolreplication OR role_record.rolbypassrls THEN
      RAISE EXCEPTION '% gained an elevated role attribute', role_name;
    END IF;
    IF role_record.rolconfig IS NOT NULL OR EXISTS (
      SELECT 1 FROM pg_auth_members AS membership
      JOIN pg_roles AS member ON member.oid = membership.member
      JOIN pg_roles AS granted_role ON granted_role.oid = membership.roleid
      WHERE member.rolname = role_name OR granted_role.rolname = role_name
    ) OR EXISTS (
      SELECT 1 FROM pg_db_role_setting AS role_setting
      JOIN pg_roles AS configured_role ON configured_role.oid = role_setting.setrole
      WHERE configured_role.rolname = role_name
    ) THEN
      RAISE EXCEPTION '% gained a membership or role configuration', role_name;
    END IF;
    IF NOT has_database_privilege(role_name, 'topomare', 'CONNECT')
       OR has_database_privilege(role_name, 'topomare', 'CREATE')
       OR has_database_privilege(role_name, 'topomare', 'TEMP')
       OR EXISTS (
         SELECT 1
         FROM unnest(ARRAY['public', 'iam', 'catalog', 'rockdev', 'audit', 'platform'])
           AS protected_schema(schema_name)
         WHERE has_schema_privilege(role_name, protected_schema.schema_name, 'CREATE')
       ) THEN
      RAISE EXCEPTION '% has unexpected database or schema authority', role_name;
    END IF;
  END LOOP;
END;
$$;
