\set ON_ERROR_STOP on

BEGIN;

DO $credential$
DECLARE
  target_password text;
  target_expiry_text text;
  target_expiry timestamptz;
BEGIN
  IF current_user <> 'topomare_owner' OR current_database() <> 'topomare' THEN
    RAISE EXCEPTION 'media reconciler access must be provisioned by topomare_owner on topomare';
  END IF;
  SELECT value INTO STRICT target_password
  FROM pg_temp.media_reconciler_password_input;
  SELECT value INTO STRICT target_expiry_text
  FROM pg_temp.media_reconciler_expiry_input;
  IF target_password !~ '^[A-Za-z0-9._~-]{32,255}$' THEN
    RAISE EXCEPTION 'media reconciler database password is invalid';
  END IF;
  IF target_expiry_text !~
       '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.]000Z$' THEN
    RAISE EXCEPTION 'media reconciler expiry is not canonical UTC milliseconds';
  END IF;
  target_expiry := target_expiry_text::timestamptz;
  IF target_expiry <= clock_timestamp() + interval '15 minutes'
     OR target_expiry > clock_timestamp() + interval '8 hours' THEN
    RAISE EXCEPTION 'media reconciler expiry must be 15 minutes to 8 hours in the future';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles
    WHERE rolname = 'topomare_media_reconciler'
      AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'refusing to repurpose an elevated media reconciler role';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'topomare_media_reconciler'
  ) THEN
    CREATE ROLE topomare_media_reconciler
      LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION
      NOBYPASSRLS CONNECTION LIMIT 2;
  END IF;
  EXECUTE format(
    'ALTER ROLE topomare_media_reconciler LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 2 VALID UNTIL %L PASSWORD %L',
    target_expiry, target_password
  );
  target_password := NULL;
  TRUNCATE TABLE pg_temp.media_reconciler_password_input;
  TRUNCATE TABLE pg_temp.media_reconciler_expiry_input;
END;
$credential$;

ALTER ROLE topomare_media_reconciler RESET ALL;
SELECT format(
  'ALTER ROLE topomare_media_reconciler IN DATABASE %I RESET ALL',
  database_row.datname
)
FROM pg_catalog.pg_db_role_setting AS role_setting
JOIN pg_catalog.pg_roles AS reconciler ON reconciler.oid = role_setting.setrole
JOIN pg_catalog.pg_database AS database_row ON database_row.oid = role_setting.setdatabase
WHERE reconciler.rolname = 'topomare_media_reconciler'
ORDER BY database_row.datname
\gexec

SELECT format('REVOKE %I FROM topomare_media_reconciler', granted.rolname)
FROM pg_catalog.pg_auth_members AS membership
JOIN pg_catalog.pg_roles AS granted ON granted.oid = membership.roleid
JOIN pg_catalog.pg_roles AS reconciler ON reconciler.oid = membership.member
WHERE reconciler.rolname = 'topomare_media_reconciler'
\gexec
SELECT format('REVOKE topomare_media_reconciler FROM %I', member_role.rolname)
FROM pg_catalog.pg_auth_members AS membership
JOIN pg_catalog.pg_roles AS reconciler ON reconciler.oid = membership.roleid
JOIN pg_catalog.pg_roles AS member_role ON member_role.oid = membership.member
WHERE reconciler.rolname = 'topomare_media_reconciler'
\gexec

REVOKE ALL ON DATABASE topomare FROM topomare_media_reconciler;
REVOKE TEMPORARY ON DATABASE topomare FROM topomare_media_reconciler;
GRANT CONNECT ON DATABASE topomare TO topomare_media_reconciler;
REVOKE ALL ON SCHEMA public, platform, iam, audit, catalog, rockdev
  FROM topomare_media_reconciler;
GRANT USAGE ON SCHEMA public, platform, iam, audit, catalog, rockdev
  TO topomare_media_reconciler;
REVOKE ALL ON ALL TABLES IN SCHEMA public, platform, iam, audit, catalog, rockdev
  FROM topomare_media_reconciler;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public, platform, iam, audit, catalog, rockdev
  FROM topomare_media_reconciler;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public, platform, iam, audit, catalog, rockdev
  FROM topomare_media_reconciler;
SELECT format(
  'REVOKE %s (%I) ON TABLE %I.%I FROM topomare_media_reconciler',
  privilege.name, attribute.attname, namespace.nspname, relation.relname
)
FROM pg_catalog.pg_attribute AS attribute
JOIN pg_catalog.pg_class AS relation ON relation.oid = attribute.attrelid
JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = relation.relnamespace
CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','REFERENCES']::text[]) AS privilege(name)
WHERE namespace.nspname IN ('public','platform','iam','audit','catalog','rockdev')
  AND relation.relkind IN ('r','p','v','m','f')
  AND attribute.attnum > 0 AND NOT attribute.attisdropped
  AND attribute.attacl IS NOT NULL
\gexec
GRANT SELECT ON ALL TABLES IN SCHEMA public, platform, iam, audit, catalog, rockdev
  TO topomare_media_reconciler;
GRANT SELECT ON ALL SEQUENCES IN SCHEMA public, platform, iam, audit, catalog, rockdev
  TO topomare_media_reconciler;
GRANT EXECUTE ON FUNCTION
  catalog.record_media_reconciliation_plan(jsonb),
  catalog.record_media_quarantine_event(uuid, text, catalog.media_quarantine_event_kind, jsonb),
  catalog.assert_media_quarantine_move_allowed(uuid, text),
  public.digest(bytea, text)
TO topomare_media_reconciler;

DO $boundary$
DECLARE
  reconciler pg_catalog.pg_roles%ROWTYPE;
BEGIN
  SELECT * INTO STRICT reconciler FROM pg_catalog.pg_roles
  WHERE rolname = 'topomare_media_reconciler';
  IF NOT reconciler.rolcanlogin OR reconciler.rolinherit OR reconciler.rolsuper
     OR reconciler.rolcreatedb OR reconciler.rolcreaterole OR reconciler.rolreplication
     OR reconciler.rolbypassrls OR reconciler.rolconnlimit <> 2
     OR reconciler.rolconfig IS NOT NULL OR reconciler.rolvaliduntil IS NULL
     OR reconciler.rolvaliduntil <= clock_timestamp() + interval '14 minutes'
     OR reconciler.rolvaliduntil > clock_timestamp() + interval '8 hours'
     OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_auth_members
       WHERE member = reconciler.oid OR roleid = reconciler.oid
     )
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_database WHERE datdba = reconciler.oid)
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspowner = reconciler.oid)
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_class WHERE relowner = reconciler.oid)
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_proc WHERE proowner = reconciler.oid)
     OR pg_catalog.has_database_privilege(reconciler.oid, 'topomare', 'TEMPORARY')
     OR pg_catalog.has_database_privilege(reconciler.oid, 'topomare', 'CREATE')
     OR NOT pg_catalog.has_database_privilege(reconciler.oid, 'topomare', 'CONNECT')
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.pg_namespace AS namespace
       WHERE namespace.nspname <> 'information_schema'
         AND namespace.nspname !~ '^pg_'
         AND pg_catalog.has_schema_privilege(reconciler.oid, namespace.oid, 'CREATE')
     )
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.pg_database AS database_row
       CROSS JOIN LATERAL pg_catalog.aclexplode(database_row.datacl) AS privilege
       WHERE privilege.grantee = reconciler.oid
         AND (database_row.datname <> 'topomare' OR privilege.privilege_type <> 'CONNECT')
     )
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.pg_namespace AS namespace
       CROSS JOIN LATERAL pg_catalog.aclexplode(namespace.nspacl) AS privilege
       WHERE privilege.grantee = reconciler.oid
         AND (
           namespace.nspname NOT IN ('public','platform','iam','audit','catalog','rockdev')
           OR privilege.privilege_type <> 'USAGE'
         )
     )
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.pg_class AS relation
       JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = relation.relnamespace
       WHERE namespace.nspname IN ('public','platform','iam','audit','catalog','rockdev')
         AND relation.relkind IN ('r','p','v','m','f')
         AND (
           NOT pg_catalog.has_table_privilege(reconciler.oid, relation.oid, 'SELECT')
           OR pg_catalog.has_table_privilege(
             reconciler.oid, relation.oid,
             'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'
           )
         )
     )
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.pg_class AS relation
       JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = relation.relnamespace
       WHERE namespace.nspname <> 'information_schema'
         AND namespace.nspname !~ '^pg_'
         AND relation.relkind IN ('r','p','v','m','f')
         AND pg_catalog.has_table_privilege(
           reconciler.oid, relation.oid,
           'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'
         )
     )
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.pg_attribute AS attribute
       JOIN pg_catalog.pg_class AS relation ON relation.oid = attribute.attrelid
       JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = relation.relnamespace
       WHERE namespace.nspname <> 'information_schema'
         AND namespace.nspname !~ '^pg_'
         AND relation.relkind IN ('r','p','v','m','f')
         AND attribute.attnum > 0 AND NOT attribute.attisdropped
         AND pg_catalog.has_column_privilege(
           reconciler.oid, relation.oid, attribute.attnum, 'INSERT,UPDATE,REFERENCES'
         )
     )
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.pg_class AS relation
       JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = relation.relnamespace
       CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(
         relation.relacl,
         pg_catalog.acldefault(
           CASE relation.relkind WHEN 'S' THEN 's'::"char" ELSE 'r'::"char" END,
           relation.relowner
         )
       )) AS privilege
       WHERE namespace.nspname <> 'information_schema'
         AND namespace.nspname !~ '^pg_'
         AND relation.relkind IN ('r','p','v','m','f','S')
         AND privilege.grantee = 0
         AND (
           privilege.privilege_type <> 'SELECT'
           OR NOT EXISTS (
             SELECT 1
             FROM pg_catalog.pg_depend AS dependency
             JOIN pg_catalog.pg_extension AS extension ON extension.oid = dependency.refobjid
             WHERE dependency.classid = 'pg_catalog.pg_class'::regclass
               AND dependency.objid = relation.oid
               AND dependency.deptype = 'e'
           )
         )
     )
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.pg_attribute AS attribute
       JOIN pg_catalog.pg_class AS relation ON relation.oid = attribute.attrelid
       JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = relation.relnamespace
       CROSS JOIN LATERAL pg_catalog.aclexplode(attribute.attacl) AS privilege
       WHERE namespace.nspname <> 'information_schema'
         AND namespace.nspname !~ '^pg_'
         AND relation.relkind IN ('r','p','v','m','f')
         AND privilege.grantee = 0
         AND (
           privilege.privilege_type <> 'SELECT'
           OR NOT EXISTS (
             SELECT 1
             FROM pg_catalog.pg_depend AS dependency
             JOIN pg_catalog.pg_extension AS extension ON extension.oid = dependency.refobjid
             WHERE dependency.classid = 'pg_catalog.pg_class'::regclass
               AND dependency.objid = relation.oid
               AND dependency.deptype = 'e'
           )
         )
     )
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.pg_class AS sequence
       JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = sequence.relnamespace
       WHERE namespace.nspname <> 'information_schema'
         AND namespace.nspname !~ '^pg_'
         AND CASE WHEN sequence.relkind = 'S' THEN (
           (namespace.nspname IN ('public','platform','iam','audit','catalog','rockdev') AND
             NOT pg_catalog.has_sequence_privilege(reconciler.oid, sequence.oid, 'SELECT'))
           OR
           pg_catalog.has_sequence_privilege(reconciler.oid, sequence.oid, 'USAGE,UPDATE')
         ) ELSE false END
     )
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.pg_proc AS routine
       JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = routine.pronamespace
       WHERE namespace.nspname <> 'information_schema'
         AND namespace.nspname !~ '^pg_'
         AND NOT EXISTS (
           SELECT 1
           FROM pg_catalog.pg_depend AS dependency
           JOIN pg_catalog.pg_extension AS extension ON extension.oid = dependency.refobjid
           WHERE dependency.classid = 'pg_catalog.pg_proc'::regclass
             AND dependency.objid = routine.oid
             AND dependency.deptype = 'e'
         )
         AND pg_catalog.has_function_privilege(reconciler.oid, routine.oid, 'EXECUTE')
           IS DISTINCT FROM
           (routine.oid = ANY (ARRAY[
             pg_catalog.to_regprocedure('catalog.record_media_reconciliation_plan(jsonb)'),
             pg_catalog.to_regprocedure('catalog.record_media_quarantine_event(uuid,text,catalog.media_quarantine_event_kind,jsonb)'),
             pg_catalog.to_regprocedure('catalog.assert_media_quarantine_move_allowed(uuid,text)')
           ]::oid[]))
     )
     OR (
       SELECT count(*)
       FROM unnest(ARRAY[
         pg_catalog.to_regprocedure('catalog.record_media_reconciliation_plan(jsonb)'),
         pg_catalog.to_regprocedure('catalog.record_media_quarantine_event(uuid,text,catalog.media_quarantine_event_kind,jsonb)'),
         pg_catalog.to_regprocedure('catalog.assert_media_quarantine_move_allowed(uuid,text)')
       ]::oid[]) AS allowed(routine_oid)
       WHERE allowed.routine_oid IS NOT NULL
         AND pg_catalog.has_function_privilege(reconciler.oid, allowed.routine_oid, 'EXECUTE')
     ) <> 3
     OR pg_catalog.to_regprocedure('public.digest(bytea,text)') IS NULL
     OR NOT pg_catalog.has_function_privilege(
       reconciler.oid, pg_catalog.to_regprocedure('public.digest(bytea,text)'), 'EXECUTE'
     )
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.pg_proc AS routine
       JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = routine.pronamespace
       WHERE namespace.nspname <> 'information_schema'
         AND namespace.nspname !~ '^pg_'
         AND routine.oid <> pg_catalog.to_regprocedure('public.digest(bytea,text)')
         AND pg_catalog.has_function_privilege(reconciler.oid, routine.oid, 'EXECUTE')
         AND EXISTS (
           SELECT 1
           FROM pg_catalog.pg_depend AS dependency
           JOIN pg_catalog.pg_extension AS extension ON extension.oid = dependency.refobjid
           WHERE dependency.classid = 'pg_catalog.pg_proc'::regclass
             AND dependency.objid = routine.oid
             AND dependency.deptype = 'e'
         )
         AND NOT EXISTS (
           SELECT 1
           FROM pg_catalog.aclexplode(coalesce(
             routine.proacl, pg_catalog.acldefault('f', routine.proowner)
           )) AS privilege
           WHERE privilege.grantee = 0 AND privilege.privilege_type = 'EXECUTE'
         )
     )
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.pg_class AS relation
       JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = relation.relnamespace
       CROSS JOIN LATERAL pg_catalog.aclexplode(relation.relacl) AS privilege
       WHERE privilege.grantee = reconciler.oid
         AND (
           privilege.privilege_type <> 'SELECT'
           OR namespace.nspname NOT IN ('public','platform','iam','audit','catalog','rockdev')
         )
     )
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.pg_attribute AS attribute
       CROSS JOIN LATERAL pg_catalog.aclexplode(attribute.attacl) AS privilege
       WHERE privilege.grantee = reconciler.oid
     )
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.pg_proc AS routine
       CROSS JOIN LATERAL pg_catalog.aclexplode(routine.proacl) AS privilege
       WHERE privilege.grantee = reconciler.oid
         AND routine.oid <> ALL (ARRAY[
           pg_catalog.to_regprocedure('catalog.record_media_reconciliation_plan(jsonb)'),
           pg_catalog.to_regprocedure('catalog.record_media_quarantine_event(uuid,text,catalog.media_quarantine_event_kind,jsonb)'),
           pg_catalog.to_regprocedure('catalog.assert_media_quarantine_move_allowed(uuid,text)'),
           pg_catalog.to_regprocedure('public.digest(bytea,text)')
         ]::oid[])
     )
     OR (
       SELECT count(DISTINCT routine.oid)
       FROM pg_catalog.pg_proc AS routine
       CROSS JOIN LATERAL pg_catalog.aclexplode(routine.proacl) AS privilege
       WHERE privilege.grantee = reconciler.oid
         AND privilege.privilege_type = 'EXECUTE'
         AND routine.oid = ANY (ARRAY[
           pg_catalog.to_regprocedure('catalog.record_media_reconciliation_plan(jsonb)'),
           pg_catalog.to_regprocedure('catalog.record_media_quarantine_event(uuid,text,catalog.media_quarantine_event_kind,jsonb)'),
           pg_catalog.to_regprocedure('catalog.assert_media_quarantine_move_allowed(uuid,text)'),
           pg_catalog.to_regprocedure('public.digest(bytea,text)')
         ]::oid[])
     ) <> 4 THEN
    RAISE EXCEPTION 'media reconciler database role boundary is unsafe';
  END IF;
END;
$boundary$;

COMMIT;
