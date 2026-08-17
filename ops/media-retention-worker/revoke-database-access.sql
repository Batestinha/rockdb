\set ON_ERROR_STOP on

DO $$
BEGIN
  IF current_user <> 'topomare_owner' OR current_database() <> 'topomare' THEN
    RAISE EXCEPTION 'media retention worker access must be revoked by topomare_owner on topomare';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_roles
    WHERE rolname = 'topomare_media_retention_worker'
  ) THEN
    RAISE EXCEPTION 'media retention worker role does not exist';
  END IF;
END;
$$;

BEGIN;
REVOKE ALL ON DATABASE topomare FROM topomare_media_retention_worker;
REVOKE ALL ON SCHEMA public, iam, catalog, rockdev, audit, platform
  FROM topomare_media_retention_worker;
REVOKE ALL ON ALL TABLES IN SCHEMA iam, catalog, rockdev, audit, platform
  FROM topomare_media_retention_worker;
SELECT format(
  'REVOKE %s (%I) ON TABLE %I.%I FROM topomare_media_retention_worker',
  privilege.name, attribute.attname, namespace.nspname, relation.relname
)
FROM pg_catalog.pg_attribute AS attribute
JOIN pg_catalog.pg_class AS relation ON relation.oid = attribute.attrelid
JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = relation.relnamespace
CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'REFERENCES']::text[])
  AS privilege(name)
WHERE namespace.nspname IN ('iam', 'catalog', 'rockdev', 'audit', 'platform')
  AND relation.relkind IN ('r', 'p', 'v', 'm', 'f')
  AND attribute.attnum > 0
  AND NOT attribute.attisdropped
  AND attribute.attacl IS NOT NULL
\gexec
REVOKE ALL ON ALL SEQUENCES IN SCHEMA iam, catalog, rockdev, audit, platform
  FROM topomare_media_retention_worker;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA iam, catalog, rockdev, audit, platform
  FROM topomare_media_retention_worker;

SELECT format('REVOKE %I FROM topomare_media_retention_worker', granted.rolname)
FROM pg_catalog.pg_auth_members AS membership
JOIN pg_catalog.pg_roles AS granted ON granted.oid = membership.roleid
JOIN pg_catalog.pg_roles AS worker ON worker.oid = membership.member
WHERE worker.rolname = 'topomare_media_retention_worker'
\gexec

SELECT format('REVOKE topomare_media_retention_worker FROM %I', member_role.rolname)
FROM pg_catalog.pg_auth_members AS membership
JOIN pg_catalog.pg_roles AS worker ON worker.oid = membership.roleid
JOIN pg_catalog.pg_roles AS member_role ON member_role.oid = membership.member
WHERE worker.rolname = 'topomare_media_retention_worker'
\gexec

ALTER ROLE topomare_media_retention_worker
  NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT
  NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 4 VALID UNTIL 'infinity'
  PASSWORD NULL;
ALTER ROLE topomare_media_retention_worker RESET ALL;

DO $$
DECLARE
  worker pg_catalog.pg_roles%ROWTYPE;
BEGIN
  SELECT * INTO STRICT worker
  FROM pg_catalog.pg_roles
  WHERE rolname = 'topomare_media_retention_worker';
  IF worker.rolcanlogin OR worker.rolinherit OR worker.rolsuper
     OR worker.rolcreatedb OR worker.rolcreaterole OR worker.rolreplication
     OR worker.rolbypassrls OR worker.rolconnlimit <> 4
     OR (
       worker.rolvaliduntil IS NOT NULL
       AND worker.rolvaliduntil <> 'infinity'::timestamptz
     )
     OR worker.rolconfig IS NOT NULL
     OR pg_catalog.has_database_privilege(worker.rolname, 'topomare', 'CONNECT')
     OR pg_catalog.has_database_privilege(worker.rolname, 'topomare', 'CREATE')
     OR pg_catalog.has_database_privilege(worker.rolname, 'topomare', 'TEMP')
     OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_auth_members
       WHERE member = worker.oid OR roleid = worker.oid
     )
     OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_database WHERE datdba = worker.oid
     )
     OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_namespace WHERE nspowner = worker.oid
     )
     OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_class WHERE relowner = worker.oid
     )
     OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_proc WHERE proowner = worker.oid
     )
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.pg_namespace AS namespace
       WHERE namespace.nspname IN ('iam', 'catalog', 'rockdev', 'audit', 'platform')
         AND (
           pg_catalog.has_schema_privilege(worker.rolname, namespace.oid, 'USAGE')
           OR pg_catalog.has_schema_privilege(worker.rolname, namespace.oid, 'CREATE')
         )
     )
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.pg_class AS relation
       JOIN pg_catalog.pg_namespace AS namespace
         ON namespace.oid = relation.relnamespace
       WHERE namespace.nspname IN ('iam', 'catalog', 'rockdev', 'audit', 'platform')
         AND relation.relkind IN ('r', 'p', 'v', 'm', 'f')
         AND (
           pg_catalog.has_table_privilege(
             worker.rolname, relation.oid,
             'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'
           )
           OR pg_catalog.has_any_column_privilege(
             worker.rolname, relation.oid, 'SELECT,INSERT,UPDATE,REFERENCES'
           )
         )
     )
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.pg_class AS sequence
       JOIN pg_catalog.pg_namespace AS namespace
         ON namespace.oid = sequence.relnamespace
       WHERE namespace.nspname IN ('iam', 'catalog', 'rockdev', 'audit', 'platform')
         AND CASE WHEN sequence.relkind = 'S' THEN
           pg_catalog.has_sequence_privilege(
             worker.rolname, sequence.oid, 'SELECT,USAGE,UPDATE'
           )
         ELSE false END
     )
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.pg_proc AS procedure
       JOIN pg_catalog.pg_namespace AS namespace
         ON namespace.oid = procedure.pronamespace
       WHERE namespace.nspname IN ('iam', 'catalog', 'rockdev', 'audit', 'platform')
         AND pg_catalog.has_function_privilege(worker.rolname, procedure.oid, 'EXECUTE')
     ) THEN
    RAISE EXCEPTION 'media retention worker credential or privileges survived revocation';
  END IF;
END;
$$;

COMMIT;

SELECT pg_catalog.pg_terminate_backend(activity.pid)
FROM pg_catalog.pg_stat_activity AS activity
WHERE activity.usename = 'topomare_media_retention_worker'
  AND activity.pid <> pg_catalog.pg_backend_pid();

\echo 'media retention worker login, password, sessions, and access revoked'
