\set ON_ERROR_STOP on

BEGIN;
SET LOCAL search_path = pg_catalog, pg_temp;

DO $service_roles$
DECLARE
  credential record;
  service_role pg_catalog.pg_roles%ROWTYPE;
  expected_roles constant name[] := ARRAY[
    'topomare_runtime',
    'topomare_catalog_publisher',
    'topomare_mergin_worker'
  ]::name[];
BEGIN
  IF current_user <> 'topomare_owner' OR current_database() <> 'topomare' THEN
    RAISE EXCEPTION 'service roles must be provisioned by topomare_owner on topomare';
  END IF;
  IF (SELECT count(*) FROM pg_temp.topomare_service_role_password_input) <> 3
     OR EXISTS (
       SELECT 1
       FROM pg_temp.topomare_service_role_password_input AS input
       WHERE input.role_name <> ALL (expected_roles)
          OR length(input.password) NOT BETWEEN 32 AND 256
          OR input.password !~ '^[A-Za-z0-9_-]+$'
     )
     OR (
       SELECT count(DISTINCT input.password)
       FROM pg_temp.topomare_service_role_password_input AS input
     ) <> 3 THEN
    RAISE EXCEPTION 'service role credential input is incomplete, invalid, or reused';
  END IF;

  FOR credential IN
    SELECT input.role_name, input.password
    FROM pg_temp.topomare_service_role_password_input AS input
    ORDER BY input.role_name
  LOOP
    SELECT * INTO service_role
    FROM pg_catalog.pg_roles
    WHERE rolname = credential.role_name;
    IF FOUND AND (
      service_role.rolsuper
      OR service_role.rolcreatedb
      OR service_role.rolcreaterole
      OR service_role.rolreplication
      OR service_role.rolbypassrls
      OR EXISTS (
        SELECT 1
        FROM pg_catalog.pg_shdepend AS dependency
        WHERE dependency.refclassid = 'pg_catalog.pg_authid'::pg_catalog.regclass
          AND dependency.refobjid = service_role.oid
          AND dependency.deptype = 'o'
      )
    ) THEN
      RAISE EXCEPTION 'refusing to repurpose elevated or owning role %', credential.role_name;
    END IF;
    IF NOT FOUND THEN
      EXECUTE format('CREATE ROLE %I', credential.role_name);
    END IF;
    EXECUTE format(
      'ALTER ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS CONNECTION LIMIT -1 VALID UNTIL %L PASSWORD %L',
      credential.role_name,
      'infinity',
      credential.password
    );
  END LOOP;
  TRUNCATE TABLE pg_temp.topomare_service_role_password_input;
END;
$service_roles$;

SELECT format('ALTER ROLE %I RESET ALL', service_role.rolname)
FROM pg_catalog.pg_roles AS service_role
WHERE service_role.rolname IN (
  'topomare_runtime',
  'topomare_catalog_publisher',
  'topomare_mergin_worker'
)
ORDER BY service_role.rolname
\gexec

SELECT format(
  'ALTER ROLE %I IN DATABASE %I RESET ALL',
  service_role.rolname,
  database_row.datname
)
FROM pg_catalog.pg_db_role_setting AS role_setting
JOIN pg_catalog.pg_roles AS service_role ON service_role.oid = role_setting.setrole
JOIN pg_catalog.pg_database AS database_row ON database_row.oid = role_setting.setdatabase
WHERE service_role.rolname IN (
  'topomare_runtime',
  'topomare_catalog_publisher',
  'topomare_mergin_worker'
)
ORDER BY service_role.rolname, database_row.datname
\gexec

SELECT format('REVOKE %I FROM %I', granted_role.rolname, member_role.rolname)
FROM pg_catalog.pg_auth_members AS membership
JOIN pg_catalog.pg_roles AS granted_role ON granted_role.oid = membership.roleid
JOIN pg_catalog.pg_roles AS member_role ON member_role.oid = membership.member
WHERE granted_role.rolname IN (
    'topomare_runtime', 'topomare_catalog_publisher', 'topomare_mergin_worker'
  )
   OR member_role.rolname IN (
    'topomare_runtime', 'topomare_catalog_publisher', 'topomare_mergin_worker'
  )
ORDER BY granted_role.rolname, member_role.rolname
\gexec

DO $service_role_assertions$
DECLARE
  service_role pg_catalog.pg_roles%ROWTYPE;
BEGIN
  FOR service_role IN
    SELECT *
    FROM pg_catalog.pg_roles
    WHERE rolname IN (
      'topomare_runtime',
      'topomare_catalog_publisher',
      'topomare_mergin_worker'
    )
    ORDER BY rolname
  LOOP
    IF NOT service_role.rolcanlogin
       OR service_role.rolinherit
       OR service_role.rolsuper
       OR service_role.rolcreatedb
       OR service_role.rolcreaterole
       OR service_role.rolreplication
       OR service_role.rolbypassrls
       OR service_role.rolconnlimit <> -1
       OR (
         service_role.rolvaliduntil IS NOT NULL
         AND service_role.rolvaliduntil <> 'infinity'::timestamptz
       )
       OR service_role.rolconfig IS NOT NULL
       OR EXISTS (
         SELECT 1
         FROM pg_catalog.pg_auth_members AS membership
         WHERE membership.member = service_role.oid
            OR membership.roleid = service_role.oid
       )
       OR EXISTS (
         SELECT 1
         FROM pg_catalog.pg_db_role_setting AS role_setting
         WHERE role_setting.setrole = service_role.oid
       )
       OR EXISTS (
         SELECT 1
         FROM pg_catalog.pg_shdepend AS dependency
         WHERE dependency.refclassid = 'pg_catalog.pg_authid'::pg_catalog.regclass
           AND dependency.refobjid = service_role.oid
           AND dependency.deptype = 'o'
       ) THEN
      RAISE EXCEPTION 'service role % is not an exact unprivileged login', service_role.rolname;
    END IF;
  END LOOP;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'topomare_runtime'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'topomare_catalog_publisher'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'topomare_mergin_worker'
  ) THEN
    RAISE EXCEPTION 'one or more service roles are absent';
  END IF;
END;
$service_role_assertions$;

COMMIT;

SELECT pg_catalog.pg_terminate_backend(activity.pid)
FROM pg_catalog.pg_stat_activity AS activity
WHERE activity.usename IN (
    'topomare_runtime',
    'topomare_catalog_publisher',
    'topomare_mergin_worker'
  )
  AND activity.pid <> pg_catalog.pg_backend_pid();

\echo 'Topomare service database roles created/adopted and credentials rotated'
