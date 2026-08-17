\set ON_ERROR_STOP on

BEGIN;

DO $drawpile_worker_credential$
DECLARE
  target_password text;
BEGIN
  IF current_user <> 'topomare_owner' OR current_database() <> 'topomare' THEN
    RAISE EXCEPTION 'Drawpile worker access must be provisioned by topomare_owner on topomare';
  END IF;
  SELECT password_input.value
  INTO STRICT target_password
  FROM pg_temp.drawpile_worker_password_input AS password_input;
  IF target_password !~ '^[A-Za-z0-9._~-]{32,255}$' THEN
    RAISE EXCEPTION 'Drawpile worker database password is invalid';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_roles
    WHERE rolname = 'topomare_drawpile_worker'
      AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'refusing to repurpose an elevated Drawpile worker role';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'topomare_drawpile_worker'
  ) THEN
    EXECUTE 'CREATE ROLE topomare_drawpile_worker LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 4';
  END IF;
  EXECUTE format(
    'ALTER ROLE topomare_drawpile_worker LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 4 VALID UNTIL %L PASSWORD %L',
    'infinity',
    target_password
  );
  target_password := NULL;
  TRUNCATE TABLE pg_temp.drawpile_worker_password_input;
END;
$drawpile_worker_credential$;

ALTER ROLE topomare_drawpile_worker RESET ALL;

SELECT format('REVOKE %I FROM topomare_drawpile_worker', granted.rolname)
FROM pg_catalog.pg_auth_members AS membership
JOIN pg_catalog.pg_roles AS granted ON granted.oid = membership.roleid
JOIN pg_catalog.pg_roles AS worker ON worker.oid = membership.member
WHERE worker.rolname = 'topomare_drawpile_worker'
\gexec

SELECT format('REVOKE topomare_drawpile_worker FROM %I', member_role.rolname)
FROM pg_catalog.pg_auth_members AS membership
JOIN pg_catalog.pg_roles AS worker ON worker.oid = membership.roleid
JOIN pg_catalog.pg_roles AS member_role ON member_role.oid = membership.member
WHERE worker.rolname = 'topomare_drawpile_worker'
\gexec

REVOKE ALL ON DATABASE topomare FROM PUBLIC;
REVOKE ALL ON DATABASE topomare FROM topomare_drawpile_worker;
GRANT CONNECT ON DATABASE topomare TO topomare_drawpile_worker;

REVOKE CREATE ON SCHEMA public, iam, catalog, rockdev, audit, platform FROM PUBLIC;
REVOKE ALL ON SCHEMA iam, catalog, rockdev, audit, platform
  FROM topomare_drawpile_worker;
GRANT USAGE ON SCHEMA rockdev TO topomare_drawpile_worker;

REVOKE ALL ON ALL TABLES IN SCHEMA iam, catalog, rockdev, audit, platform
  FROM topomare_drawpile_worker;
SELECT format(
  'REVOKE %s (%I) ON TABLE %I.%I FROM topomare_drawpile_worker',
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
  FROM topomare_drawpile_worker;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA iam, catalog, rockdev, audit, platform
  FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA iam, catalog, rockdev, audit, platform
  FROM topomare_drawpile_worker;

GRANT SELECT ON TABLE
  rockdev.boulders,
  rockdev.development_sites,
  rockdev.drawing_documents,
  rockdev.media_blobs,
  rockdev.photo_submissions,
  rockdev.protected_photos,
  rockdev.topo_lines
TO topomare_drawpile_worker;

GRANT EXECUTE ON FUNCTION
  rockdev.claim_next_drawpile_command(text, integer, integer, integer, integer),
  rockdev.fail_drawpile_command(bigint, text, text, integer, text, uuid, rockdev.drawpile_command_failure_code, boolean),
  rockdev.complete_drawpile_document_provision(bigint, text, text, integer, text, uuid, text, bigint, jsonb),
  rockdev.complete_drawpile_route_layer(bigint, text, text, integer, text, uuid, uuid, text, bigint, jsonb)
TO topomare_drawpile_worker;

ALTER DEFAULT PRIVILEGES FOR ROLE topomare_owner IN SCHEMA iam, catalog, rockdev, audit, platform
  REVOKE ALL ON TABLES FROM topomare_drawpile_worker;
ALTER DEFAULT PRIVILEGES FOR ROLE topomare_owner IN SCHEMA iam, catalog, rockdev, audit, platform
  REVOKE ALL ON SEQUENCES FROM topomare_drawpile_worker;
ALTER DEFAULT PRIVILEGES FOR ROLE topomare_owner IN SCHEMA iam, catalog, rockdev, audit, platform
  REVOKE ALL ON FUNCTIONS FROM topomare_drawpile_worker;

DO $$
DECLARE
  worker pg_catalog.pg_roles%ROWTYPE;
BEGIN
  SELECT * INTO STRICT worker
  FROM pg_catalog.pg_roles
  WHERE rolname = 'topomare_drawpile_worker';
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
    RAISE EXCEPTION 'Drawpile worker role attributes, memberships, or ownership are unsafe';
  END IF;
END;
$$;

COMMIT;

SELECT pg_catalog.pg_terminate_backend(activity.pid)
FROM pg_catalog.pg_stat_activity AS activity
WHERE activity.usename = 'topomare_drawpile_worker'
  AND activity.pid <> pg_catalog.pg_backend_pid();

\echo 'Drawpile worker database credential rotated and exact access provisioned'
