\set ON_ERROR_STOP on

DO $$
BEGIN
  IF current_user <> 'topomare_owner' OR current_database() <> 'topomare' THEN
    RAISE EXCEPTION 'Mergin attachment worker access must be revoked by topomare_owner on topomare';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles
    WHERE rolname = 'topomare_mergin_attachment_worker'
  ) THEN
    RAISE EXCEPTION 'Mergin attachment worker role does not exist';
  END IF;
END;
$$;

BEGIN;
REVOKE ALL ON DATABASE topomare FROM topomare_mergin_attachment_worker;
REVOKE ALL ON SCHEMA public, iam, catalog, rockdev, audit, platform
  FROM topomare_mergin_attachment_worker;
REVOKE ALL ON ALL TABLES IN SCHEMA iam, catalog, rockdev, audit, platform
  FROM topomare_mergin_attachment_worker;
SELECT format(
  'REVOKE %s (%I) ON TABLE %I.%I FROM topomare_mergin_attachment_worker',
  privilege.name, attribute.attname, namespace.nspname, relation.relname
)
FROM pg_catalog.pg_attribute AS attribute
JOIN pg_catalog.pg_class AS relation ON relation.oid = attribute.attrelid
JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = relation.relnamespace
CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','REFERENCES']::text[]) AS privilege(name)
WHERE namespace.nspname IN ('iam','catalog','rockdev','audit','platform')
  AND relation.relkind IN ('r','p','v','m','f')
  AND attribute.attnum > 0 AND NOT attribute.attisdropped
  AND attribute.attacl IS NOT NULL
\gexec
REVOKE ALL ON ALL SEQUENCES IN SCHEMA iam, catalog, rockdev, audit, platform
  FROM topomare_mergin_attachment_worker;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA iam, catalog, rockdev, audit, platform
  FROM topomare_mergin_attachment_worker;
SELECT format('REVOKE %I FROM topomare_mergin_attachment_worker', granted.rolname)
FROM pg_catalog.pg_auth_members AS membership
JOIN pg_catalog.pg_roles AS granted ON granted.oid = membership.roleid
JOIN pg_catalog.pg_roles AS worker ON worker.oid = membership.member
WHERE worker.rolname = 'topomare_mergin_attachment_worker'
\gexec
SELECT format('REVOKE topomare_mergin_attachment_worker FROM %I', member_role.rolname)
FROM pg_catalog.pg_auth_members AS membership
JOIN pg_catalog.pg_roles AS worker ON worker.oid = membership.roleid
JOIN pg_catalog.pg_roles AS member_role ON member_role.oid = membership.member
WHERE worker.rolname = 'topomare_mergin_attachment_worker'
\gexec
ALTER ROLE topomare_mergin_attachment_worker
  NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT
  NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 4 VALID UNTIL 'infinity'
  PASSWORD NULL;
ALTER ROLE topomare_mergin_attachment_worker RESET ALL;
COMMIT;

SELECT pg_catalog.pg_terminate_backend(pid)
FROM pg_catalog.pg_stat_activity
WHERE usename = 'topomare_mergin_attachment_worker'
  AND pid <> pg_catalog.pg_backend_pid();

\echo 'Mergin attachment worker login, password, sessions, and access revoked'
