\set ON_ERROR_STOP on

BEGIN;

DO $mergin_attachment_worker_credential$
DECLARE
  target_password text;
BEGIN
  IF current_user <> 'topomare_owner' OR current_database() <> 'topomare' THEN
    RAISE EXCEPTION 'Mergin attachment worker access must be provisioned by topomare_owner on topomare';
  END IF;
  SELECT value INTO STRICT target_password
  FROM pg_temp.mergin_attachment_worker_password_input;
  IF target_password !~ '^[A-Za-z0-9._~-]{32,255}$' THEN
    RAISE EXCEPTION 'Mergin attachment worker database password is invalid';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles
    WHERE rolname = 'topomare_mergin_attachment_worker'
      AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'refusing to repurpose an elevated Mergin attachment worker role';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles
    WHERE rolname = 'topomare_mergin_attachment_worker'
  ) THEN
    EXECUTE 'CREATE ROLE topomare_mergin_attachment_worker LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 4';
  END IF;
  EXECUTE format(
    'ALTER ROLE topomare_mergin_attachment_worker LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 4 VALID UNTIL %L PASSWORD %L',
    'infinity', target_password
  );
  target_password := NULL;
  TRUNCATE TABLE pg_temp.mergin_attachment_worker_password_input;
END;
$mergin_attachment_worker_credential$;

ALTER ROLE topomare_mergin_attachment_worker RESET ALL;

SELECT format(
  'ALTER ROLE topomare_mergin_attachment_worker IN DATABASE %I RESET ALL',
  database_row.datname
)
FROM pg_catalog.pg_db_role_setting AS role_setting
JOIN pg_catalog.pg_roles AS worker ON worker.oid = role_setting.setrole
JOIN pg_catalog.pg_database AS database_row ON database_row.oid = role_setting.setdatabase
WHERE worker.rolname = 'topomare_mergin_attachment_worker'
ORDER BY database_row.datname
\gexec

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

REVOKE ALL ON DATABASE topomare FROM PUBLIC;
REVOKE ALL ON DATABASE topomare FROM topomare_mergin_attachment_worker;
GRANT CONNECT ON DATABASE topomare TO topomare_mergin_attachment_worker;
REVOKE CREATE ON SCHEMA public, iam, catalog, rockdev, audit, platform FROM PUBLIC;
REVOKE ALL ON SCHEMA public, iam, catalog, rockdev, audit, platform
  FROM topomare_mergin_attachment_worker;
GRANT USAGE ON SCHEMA rockdev TO topomare_mergin_attachment_worker;
REVOKE ALL ON ALL TABLES IN SCHEMA public, iam, catalog, rockdev, audit, platform
  FROM topomare_mergin_attachment_worker;
SELECT format(
  'REVOKE %s (%I) ON TABLE %I.%I FROM topomare_mergin_attachment_worker',
  privilege.name, attribute.attname, namespace.nspname, relation.relname
)
FROM pg_catalog.pg_attribute AS attribute
JOIN pg_catalog.pg_class AS relation ON relation.oid = attribute.attrelid
JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = relation.relnamespace
CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','REFERENCES']::text[]) AS privilege(name)
WHERE namespace.nspname IN ('public','iam','catalog','rockdev','audit','platform')
  AND relation.relkind IN ('r','p','v','m','f')
  AND attribute.attnum > 0 AND NOT attribute.attisdropped
  AND attribute.attacl IS NOT NULL
\gexec
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public, iam, catalog, rockdev, audit, platform
  FROM topomare_mergin_attachment_worker;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA iam, catalog, rockdev, audit, platform FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public, iam, catalog, rockdev, audit, platform
  FROM topomare_mergin_attachment_worker;

GRANT EXECUTE ON FUNCTION
  rockdev.assert_mergin_attachment_worker_access(),
  rockdev.claim_mergin_attachment_import(text, interval),
  rockdev.stage_mergin_attachment_import(uuid, uuid, jsonb, jsonb),
  rockdev.fail_mergin_attachment_import(
    uuid, uuid, rockdev.mergin_attachment_failure_code
  ),
  rockdev.quarantine_mergin_attachment_import(
    uuid, uuid, rockdev.mergin_attachment_quarantine_code, jsonb
  ),
  rockdev.bind_mergin_attachment_source_receipt(uuid, uuid, jsonb),
  rockdev.begin_mergin_attachment_promotion(uuid, uuid),
  rockdev.bind_mergin_attachment_protected_receipt(uuid, uuid, jsonb),
  rockdev.bind_mergin_attachment_promotion_rejection(uuid, uuid, jsonb),
  rockdev.resolve_mergin_attachment_import(uuid, uuid)
TO topomare_mergin_attachment_worker;

ALTER DEFAULT PRIVILEGES FOR ROLE topomare_owner
  IN SCHEMA public, iam, catalog, rockdev, audit, platform
  REVOKE ALL ON TABLES FROM topomare_mergin_attachment_worker;
ALTER DEFAULT PRIVILEGES FOR ROLE topomare_owner
  IN SCHEMA public, iam, catalog, rockdev, audit, platform
  REVOKE ALL ON SEQUENCES FROM topomare_mergin_attachment_worker;
ALTER DEFAULT PRIVILEGES FOR ROLE topomare_owner
  IN SCHEMA public, iam, catalog, rockdev, audit, platform
  REVOKE ALL ON FUNCTIONS FROM topomare_mergin_attachment_worker;
ALTER DEFAULT PRIVILEGES FOR ROLE topomare_owner
  IN SCHEMA iam, catalog, rockdev, audit, platform
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

DO $$
DECLARE
  worker pg_catalog.pg_roles%ROWTYPE;
BEGIN
  SELECT * INTO STRICT worker FROM pg_catalog.pg_roles
  WHERE rolname = 'topomare_mergin_attachment_worker';
  IF NOT worker.rolcanlogin OR worker.rolinherit OR worker.rolsuper
     OR worker.rolcreatedb OR worker.rolcreaterole OR worker.rolreplication
     OR worker.rolbypassrls OR worker.rolconnlimit <> 4
     OR (worker.rolvaliduntil IS NOT NULL
         AND worker.rolvaliduntil <> 'infinity'::timestamptz)
     OR worker.rolconfig IS NOT NULL
     OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_db_role_setting
       WHERE setrole = worker.oid
     )
     OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_auth_members
       WHERE member = worker.oid OR roleid = worker.oid
     )
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_database WHERE datdba = worker.oid)
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspowner = worker.oid)
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_class WHERE relowner = worker.oid)
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_proc WHERE proowner = worker.oid)
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.pg_namespace AS namespace
       CROSS JOIN LATERAL pg_catalog.aclexplode(namespace.nspacl) AS privilege
       WHERE namespace.nspname = 'public' AND privilege.grantee = worker.oid
     )
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.pg_class AS relation
       JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = relation.relnamespace
       CROSS JOIN LATERAL pg_catalog.aclexplode(relation.relacl) AS privilege
       WHERE namespace.nspname = 'public' AND privilege.grantee = worker.oid
     )
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.pg_attribute AS attribute
       JOIN pg_catalog.pg_class AS relation ON relation.oid = attribute.attrelid
       JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = relation.relnamespace
       CROSS JOIN LATERAL pg_catalog.aclexplode(attribute.attacl) AS privilege
       WHERE namespace.nspname = 'public' AND privilege.grantee = worker.oid
     )
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.pg_proc AS procedure
       JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = procedure.pronamespace
       CROSS JOIN LATERAL pg_catalog.aclexplode(procedure.proacl) AS privilege
       WHERE namespace.nspname = 'public' AND privilege.grantee = worker.oid
     ) THEN
    RAISE EXCEPTION 'Mergin attachment worker role boundary is unsafe';
  END IF;
END;
$$;

COMMIT;

SELECT pg_catalog.pg_terminate_backend(pid)
FROM pg_catalog.pg_stat_activity
WHERE usename = 'topomare_mergin_attachment_worker'
  AND pid <> pg_catalog.pg_backend_pid();

\echo 'Mergin attachment worker credential rotated and exact access provisioned'
