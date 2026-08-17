\set ON_ERROR_STOP on

BEGIN;

DO $media_retention_worker_credential$
DECLARE
  target_password text;
BEGIN
  IF current_user <> 'topomare_owner' OR current_database() <> 'topomare' THEN
    RAISE EXCEPTION 'media retention worker access must be provisioned by topomare_owner on topomare';
  END IF;
  SELECT password_input.value
  INTO STRICT target_password
  FROM pg_temp.media_retention_worker_password_input AS password_input;
  IF target_password !~ '^[A-Za-z0-9._~-]{32,255}$' THEN
    RAISE EXCEPTION 'media retention worker database password is invalid';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_roles
    WHERE rolname = 'topomare_media_retention_worker'
      AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'refusing to repurpose an elevated media retention worker role';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_roles
    WHERE rolname = 'topomare_media_retention_worker'
  ) THEN
    EXECUTE 'CREATE ROLE topomare_media_retention_worker LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 4';
  END IF;
  EXECUTE format(
    'ALTER ROLE topomare_media_retention_worker LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 4 VALID UNTIL %L PASSWORD %L',
    'infinity',
    target_password
  );
  target_password := NULL;
  TRUNCATE TABLE pg_temp.media_retention_worker_password_input;
END;
$media_retention_worker_credential$;

ALTER ROLE topomare_media_retention_worker RESET ALL;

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

REVOKE ALL ON DATABASE topomare FROM PUBLIC;
REVOKE ALL ON DATABASE topomare FROM topomare_media_retention_worker;
GRANT CONNECT ON DATABASE topomare TO topomare_media_retention_worker;

REVOKE CREATE ON SCHEMA public, iam, catalog, rockdev, audit, platform FROM PUBLIC;
REVOKE ALL ON SCHEMA public, iam, catalog, rockdev, audit, platform
  FROM topomare_media_retention_worker;
GRANT USAGE ON SCHEMA rockdev TO topomare_media_retention_worker;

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
  FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA iam, catalog, rockdev, audit, platform
  FROM topomare_media_retention_worker;

GRANT EXECUTE ON FUNCTION
  rockdev.assert_media_retention_worker_access(),
  rockdev.claim_media_cleanup(uuid, interval),
  rockdev.fail_media_cleanup(uuid, uuid, rockdev.media_cleanup_failure_code),
  rockdev.complete_media_cleanup(uuid, uuid, jsonb)
TO topomare_media_retention_worker;

ALTER DEFAULT PRIVILEGES FOR ROLE topomare_owner IN SCHEMA iam, catalog, rockdev, audit, platform
  REVOKE ALL ON TABLES FROM topomare_media_retention_worker;
ALTER DEFAULT PRIVILEGES FOR ROLE topomare_owner IN SCHEMA iam, catalog, rockdev, audit, platform
  REVOKE ALL ON SEQUENCES FROM topomare_media_retention_worker;
ALTER DEFAULT PRIVILEGES FOR ROLE topomare_owner IN SCHEMA iam, catalog, rockdev, audit, platform
  REVOKE ALL ON FUNCTIONS FROM topomare_media_retention_worker;
ALTER DEFAULT PRIVILEGES FOR ROLE topomare_owner IN SCHEMA iam, catalog, rockdev, audit, platform
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

DO $$
DECLARE
  worker pg_catalog.pg_roles%ROWTYPE;
BEGIN
  SELECT * INTO STRICT worker
  FROM pg_catalog.pg_roles
  WHERE rolname = 'topomare_media_retention_worker';
  IF NOT worker.rolcanlogin OR worker.rolinherit OR worker.rolsuper
     OR worker.rolcreatedb OR worker.rolcreaterole OR worker.rolreplication
     OR worker.rolbypassrls OR worker.rolconnlimit <> 4
     OR (
       worker.rolvaliduntil IS NOT NULL
       AND worker.rolvaliduntil <> 'infinity'::timestamptz
     )
     OR worker.rolconfig IS NOT NULL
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
     ) THEN
    RAISE EXCEPTION 'media retention worker role attributes, memberships, or ownership are unsafe';
  END IF;
END;
$$;

COMMIT;

SELECT pg_catalog.pg_terminate_backend(activity.pid)
FROM pg_catalog.pg_stat_activity AS activity
WHERE activity.usename = 'topomare_media_retention_worker'
  AND activity.pid <> pg_catalog.pg_backend_pid();

\echo 'media retention worker database credential rotated and exact access provisioned'
