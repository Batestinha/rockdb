\set ON_ERROR_STOP on

BEGIN;

DO $authority$
BEGIN
  IF current_user <> 'topomare_owner' OR current_database() <> 'topomare' THEN
    RAISE EXCEPTION 'media reconciler retirement must run as topomare_owner on topomare';
  END IF;
END;
$authority$;

ALTER ROLE topomare_media_reconciler
  NOLOGIN PASSWORD NULL VALID UNTIL '1970-01-01 00:00:00+00';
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
REVOKE ALL ON SCHEMA public, platform, iam, audit, catalog, rockdev
  FROM topomare_media_reconciler;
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

DO $postcondition$
DECLARE
  reconciler pg_catalog.pg_roles%ROWTYPE;
BEGIN
  SELECT * INTO STRICT reconciler FROM pg_catalog.pg_roles
  WHERE rolname = 'topomare_media_reconciler';
  IF reconciler.rolcanlogin OR reconciler.rolvaliduntil IS NULL
     OR reconciler.rolvaliduntil > clock_timestamp()
     OR reconciler.rolconfig IS NOT NULL
     OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_auth_members
       WHERE member = reconciler.oid OR roleid = reconciler.oid
     )
     OR pg_catalog.has_database_privilege(reconciler.oid, 'topomare', 'TEMPORARY')
     OR pg_catalog.has_database_privilege(reconciler.oid, 'topomare', 'CREATE')
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.pg_namespace AS namespace
       WHERE namespace.nspname <> 'information_schema'
         AND namespace.nspname !~ '^pg_'
         AND pg_catalog.has_schema_privilege(reconciler.oid, namespace.oid, 'CREATE')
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
       FROM pg_catalog.pg_class AS sequence
       JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = sequence.relnamespace
       WHERE namespace.nspname <> 'information_schema'
         AND namespace.nspname !~ '^pg_'
         AND CASE WHEN sequence.relkind = 'S' THEN
           pg_catalog.has_sequence_privilege(reconciler.oid, sequence.oid, 'USAGE,UPDATE')
         ELSE false END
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
     )
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.pg_proc AS routine
       JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = routine.pronamespace
       WHERE namespace.nspname <> 'information_schema'
         AND namespace.nspname !~ '^pg_'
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
       WHERE namespace.nspname <> 'information_schema'
         AND namespace.nspname !~ '^pg_'
         AND relation.relkind IN ('r','p','v','m','f')
         AND pg_catalog.has_table_privilege(reconciler.oid, relation.oid, 'SELECT')
         AND (
           NOT EXISTS (
             SELECT 1
             FROM pg_catalog.aclexplode(coalesce(
               relation.relacl, pg_catalog.acldefault('r', relation.relowner)
             )) AS privilege
             WHERE privilege.grantee = 0 AND privilege.privilege_type = 'SELECT'
           )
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
         AND CASE WHEN sequence.relkind = 'S' THEN
           pg_catalog.has_sequence_privilege(reconciler.oid, sequence.oid, 'SELECT')
           AND (
             NOT EXISTS (
               SELECT 1
               FROM pg_catalog.aclexplode(coalesce(
                 sequence.relacl, pg_catalog.acldefault('s', sequence.relowner)
               )) AS privilege
               WHERE privilege.grantee = 0 AND privilege.privilege_type = 'SELECT'
             )
             OR NOT EXISTS (
               SELECT 1
               FROM pg_catalog.pg_depend AS dependency
               JOIN pg_catalog.pg_extension AS extension ON extension.oid = dependency.refobjid
               WHERE dependency.classid = 'pg_catalog.pg_class'::regclass
                 AND dependency.objid = sequence.oid
                 AND dependency.deptype = 'e'
             )
           )
         ELSE false END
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
           reconciler.oid, relation.oid, attribute.attnum, 'SELECT'
         )
         AND (
           NOT EXISTS (
             SELECT 1
             FROM pg_catalog.aclexplode(attribute.attacl) AS privilege
             WHERE privilege.grantee = 0 AND privilege.privilege_type = 'SELECT'
           )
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
       SELECT 1 FROM pg_catalog.pg_database AS database_row
       CROSS JOIN LATERAL pg_catalog.aclexplode(database_row.datacl) AS privilege
       WHERE privilege.grantee = reconciler.oid
     )
     OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_namespace AS namespace
       CROSS JOIN LATERAL pg_catalog.aclexplode(namespace.nspacl) AS privilege
       WHERE privilege.grantee = reconciler.oid
     )
     OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_class AS relation
       CROSS JOIN LATERAL pg_catalog.aclexplode(relation.relacl) AS privilege
       WHERE privilege.grantee = reconciler.oid
     )
     OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_proc AS routine
       CROSS JOIN LATERAL pg_catalog.aclexplode(routine.proacl) AS privilege
       WHERE privilege.grantee = reconciler.oid
     )
     OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_attribute AS attribute
       CROSS JOIN LATERAL pg_catalog.aclexplode(attribute.attacl) AS privilege
       WHERE privilege.grantee = reconciler.oid
     ) THEN
    RAISE EXCEPTION 'media reconciler retirement postcondition failed';
  END IF;
END;
$postcondition$;

WITH inherited_public_privileges(kind, identity, privilege_type) AS (
  SELECT 'DATABASE', database_row.datname, privilege.privilege_type
  FROM pg_catalog.pg_database AS database_row
  CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(
    database_row.datacl, pg_catalog.acldefault('d', database_row.datdba)
  )) AS privilege
  WHERE database_row.datname = current_database() AND privilege.grantee = 0
  UNION ALL
  SELECT 'SCHEMA', namespace.nspname, privilege.privilege_type
  FROM pg_catalog.pg_namespace AS namespace
  CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(
    namespace.nspacl, pg_catalog.acldefault('n', namespace.nspowner)
  )) AS privilege
  WHERE namespace.nspname <> 'information_schema'
    AND namespace.nspname !~ '^pg_'
    AND privilege.grantee = 0
  UNION ALL
  SELECT 'RELATION', namespace.nspname || '.' || relation.relname, privilege.privilege_type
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
  UNION ALL
  SELECT 'EXTENSION_ROUTINE', routine.oid::regprocedure::text, privilege.privilege_type
  FROM pg_catalog.pg_proc AS routine
  JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = routine.pronamespace
  CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(
    routine.proacl, pg_catalog.acldefault('f', routine.proowner)
  )) AS privilege
  WHERE namespace.nspname <> 'information_schema'
    AND namespace.nspname !~ '^pg_'
    AND privilege.grantee = 0
    AND EXISTS (
      SELECT 1
      FROM pg_catalog.pg_depend AS dependency
      JOIN pg_catalog.pg_extension AS extension ON extension.oid = dependency.refobjid
      WHERE dependency.classid = 'pg_catalog.pg_proc'::regclass
        AND dependency.objid = routine.oid
        AND dependency.deptype = 'e'
    )
)
SELECT jsonb_build_object(
  'schemaVersion', 1,
  'role', 'topomare_media_reconciler',
  'status', 'RETIRED_NOLOGIN',
  'inheritedPublicPrivileges', coalesce(jsonb_agg(jsonb_build_object(
    'kind', kind, 'identity', identity, 'privilegeType', privilege_type
  ) ORDER BY convert_to(kind, 'UTF8'), convert_to(identity, 'UTF8'),
             convert_to(privilege_type, 'UTF8')), '[]'::jsonb)
) AS inherited_public_privilege_inventory
FROM inherited_public_privileges;

COMMIT;
