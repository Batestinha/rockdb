\set ON_ERROR_STOP on

\if :{?identity_importer_role}
\else
  \echo 'identity_importer_role is required'
  \quit 3
\endif

\if :{?runtime_role}
\else
  \echo 'runtime_role is required'
  \quit 3
\endif

SELECT
  :'identity_importer_role' ~ '^[a-z][a-z0-9_]{0,62}$'
  AND :'runtime_role' ~ '^[a-z][a-z0-9_]{0,62}$'
  AND :'identity_importer_role' <> :'runtime_role'
  AND :'identity_importer_role' <> current_user
  AND :'runtime_role' <> current_user
  AS role_inputs_are_safe
\gset identity_cutover_

\if :identity_cutover_role_inputs_are_safe
\else
  \echo 'database role names must be distinct, non-administrative PostgreSQL identifiers'
  \quit 4
\endif

SELECT NOT EXISTS (
  SELECT 1
  FROM pg_roles
  WHERE rolname IN (:'identity_importer_role', :'runtime_role')
    AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
) AS existing_roles_are_unprivileged
\gset identity_cutover_

\if :identity_cutover_existing_roles_are_unprivileged
\else
  \echo 'refusing to repurpose an existing privileged database role'
  \quit 5
\endif

BEGIN;

SELECT format(
  'CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 1',
  :'identity_importer_role'
)
WHERE NOT EXISTS (
  SELECT 1 FROM pg_roles WHERE rolname = :'identity_importer_role'
)
\gexec

SELECT format(
  'CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT NOREPLICATION NOBYPASSRLS',
  :'runtime_role'
)
WHERE NOT EXISTS (
  SELECT 1 FROM pg_roles WHERE rolname = :'runtime_role'
)
\gexec

SELECT format(
  'ALTER ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 1',
  :'identity_importer_role'
)
\gexec

SELECT (
  (SELECT rolcanlogin FROM pg_roles WHERE rolname = :'identity_importer_role')
  AND (SELECT rolcanlogin FROM pg_roles WHERE rolname = :'runtime_role')
  AND NOT EXISTS (
    SELECT 1
    FROM pg_auth_members AS membership
    JOIN pg_roles AS candidate
      ON candidate.oid = membership.member
      OR candidate.oid = membership.roleid
    WHERE candidate.rolname IN (:'identity_importer_role', :'runtime_role')
  )
) AS roles_are_login_only_without_memberships
\gset identity_cutover_

\if :identity_cutover_roles_are_login_only_without_memberships
\else
  \echo 'cutover roles must be LOGIN principals without any role memberships'
  \quit 6
\endif

SELECT NOT EXISTS (
  SELECT 1
  FROM pg_roles AS candidate
  JOIN pg_roles AS dangerous
    ON dangerous.rolsuper
    OR dangerous.oid IN (
      SELECT relations.relowner
      FROM pg_class AS relations
      JOIN pg_namespace AS namespaces ON namespaces.oid = relations.relnamespace
      WHERE (namespaces.nspname, relations.relname) IN (
        ('iam', 'identity_migration_ledgers'),
        ('iam', 'piwigo_user_links'),
        ('iam', 'wabp_identity_links')
      )
    )
  WHERE candidate.rolname IN (:'identity_importer_role', :'runtime_role')
    AND pg_has_role(candidate.oid, dangerous.oid, 'MEMBER')
) AS roles_are_not_privileged_or_owners
\gset identity_cutover_

\if :identity_cutover_roles_are_not_privileged_or_owners
\else
  \echo 'cutover roles must not own protected tables or belong to an owner/superuser role'
  \quit 7
\endif

REVOKE ALL PRIVILEGES ON TABLE
  iam.identity_migration_ledgers,
  iam.piwigo_user_links,
  iam.wabp_identity_links
FROM PUBLIC;

REVOKE CREATE ON SCHEMA iam, audit FROM PUBLIC;

SELECT format(
  'REVOKE ALL PRIVILEGES ON SCHEMA iam, audit FROM %I',
  :'identity_importer_role'
)
\gexec

SELECT format(
  'REVOKE ALL PRIVILEGES ON TABLE iam.identity_migration_ledgers, iam.piwigo_user_links, iam.wabp_identity_links, iam.principals, iam.users, iam.group_memberships, iam.external_identities, iam.roles, iam.role_permissions, iam.role_grants, iam.permission_overrides, audit.events FROM %I',
  :'identity_importer_role'
)
\gexec

SELECT format(
  'REVOKE ALL PRIVILEGES ON SEQUENCE audit.events_id_seq FROM %I',
  :'identity_importer_role'
)
\gexec

SELECT format('GRANT USAGE ON SCHEMA iam, audit TO %I', :'identity_importer_role')
\gexec

SELECT format(
  'GRANT SELECT, INSERT, UPDATE ON TABLE iam.identity_migration_ledgers TO %I',
  :'identity_importer_role'
)
\gexec

SELECT format(
  'GRANT SELECT, INSERT ON TABLE iam.piwigo_user_links, iam.wabp_identity_links, iam.principals, iam.users, iam.external_identities, iam.role_grants TO %I',
  :'identity_importer_role'
)
\gexec

SELECT format(
  'GRANT SELECT ON TABLE iam.group_memberships, iam.roles, iam.role_permissions, iam.permission_overrides TO %I',
  :'identity_importer_role'
)
\gexec

SELECT format('GRANT SELECT, INSERT ON TABLE audit.events TO %I', :'identity_importer_role')
\gexec

SELECT format(
  'GRANT USAGE, SELECT ON SEQUENCE audit.events_id_seq TO %I',
  :'identity_importer_role'
)
\gexec

SELECT format(
  'REVOKE ALL PRIVILEGES ON TABLE iam.identity_migration_ledgers, iam.piwigo_user_links, iam.wabp_identity_links FROM %I',
  :'runtime_role'
)
\gexec

SELECT format('GRANT USAGE ON SCHEMA iam TO %I', :'runtime_role')
\gexec

SELECT format(
  'GRANT SELECT ON TABLE iam.identity_migration_ledgers, iam.piwigo_user_links, iam.wabp_identity_links TO %I',
  :'runtime_role'
)
\gexec

SELECT (
  has_schema_privilege(:'identity_importer_role', 'iam', 'USAGE')
  AND has_schema_privilege(:'identity_importer_role', 'audit', 'USAGE')
  AND NOT has_schema_privilege(:'identity_importer_role', 'iam', 'CREATE')
  AND NOT has_schema_privilege(:'identity_importer_role', 'audit', 'CREATE')
  AND (
    SELECT bool_and(has_table_privilege(:'identity_importer_role', required.object_name, required.privilege_name))
    FROM (VALUES
      ('iam.identity_migration_ledgers', 'SELECT'),
      ('iam.identity_migration_ledgers', 'INSERT'),
      ('iam.identity_migration_ledgers', 'UPDATE'),
      ('iam.piwigo_user_links', 'SELECT'),
      ('iam.piwigo_user_links', 'INSERT'),
      ('iam.wabp_identity_links', 'SELECT'),
      ('iam.wabp_identity_links', 'INSERT'),
      ('iam.principals', 'SELECT'),
      ('iam.principals', 'INSERT'),
      ('iam.users', 'SELECT'),
      ('iam.users', 'INSERT'),
      ('iam.external_identities', 'SELECT'),
      ('iam.external_identities', 'INSERT'),
      ('iam.group_memberships', 'SELECT'),
      ('iam.roles', 'SELECT'),
      ('iam.role_permissions', 'SELECT'),
      ('iam.role_grants', 'SELECT'),
      ('iam.role_grants', 'INSERT'),
      ('iam.permission_overrides', 'SELECT'),
      ('audit.events', 'SELECT'),
      ('audit.events', 'INSERT')
    ) AS required(object_name, privilege_name)
  )
  AND has_sequence_privilege(:'identity_importer_role', 'audit.events_id_seq', 'USAGE')
  AND has_sequence_privilege(:'identity_importer_role', 'audit.events_id_seq', 'SELECT')
  AND NOT EXISTS (
    SELECT 1
    FROM (VALUES
      ('iam.identity_migration_ledgers', 'DELETE'),
      ('iam.identity_migration_ledgers', 'TRUNCATE'),
      ('iam.piwigo_user_links', 'UPDATE'),
      ('iam.piwigo_user_links', 'DELETE'),
      ('iam.piwigo_user_links', 'TRUNCATE'),
      ('iam.wabp_identity_links', 'UPDATE'),
      ('iam.wabp_identity_links', 'DELETE'),
      ('iam.wabp_identity_links', 'TRUNCATE')
    ) AS forbidden(object_name, privilege_name)
    WHERE has_table_privilege(:'identity_importer_role', forbidden.object_name, forbidden.privilege_name)
  )
) AS importer_acl_is_exact
\gset identity_cutover_

\if :identity_cutover_importer_acl_is_exact
\else
  \echo 'identity importer effective privileges do not match the cutover contract'
  \quit 8
\endif

SELECT (
  has_schema_privilege(:'runtime_role', 'iam', 'USAGE')
  AND NOT has_schema_privilege(:'runtime_role', 'iam', 'CREATE')
  AND (
    SELECT bool_and(has_table_privilege(:'runtime_role', object_name, 'SELECT'))
    FROM (VALUES
      ('iam.identity_migration_ledgers'),
      ('iam.piwigo_user_links'),
      ('iam.wabp_identity_links')
    ) AS readable(object_name)
  )
  AND NOT EXISTS (
    SELECT 1
    FROM (VALUES
      ('iam.identity_migration_ledgers', 'INSERT'),
      ('iam.identity_migration_ledgers', 'UPDATE'),
      ('iam.identity_migration_ledgers', 'DELETE'),
      ('iam.identity_migration_ledgers', 'TRUNCATE'),
      ('iam.piwigo_user_links', 'INSERT'),
      ('iam.piwigo_user_links', 'UPDATE'),
      ('iam.piwigo_user_links', 'DELETE'),
      ('iam.piwigo_user_links', 'TRUNCATE'),
      ('iam.wabp_identity_links', 'INSERT'),
      ('iam.wabp_identity_links', 'UPDATE'),
      ('iam.wabp_identity_links', 'DELETE'),
      ('iam.wabp_identity_links', 'TRUNCATE')
    ) AS forbidden(object_name, privilege_name)
    WHERE has_table_privilege(:'runtime_role', forbidden.object_name, forbidden.privilege_name)
  )
) AS runtime_acl_is_exact
\gset identity_cutover_

\if :identity_cutover_runtime_acl_is_exact
\else
  \echo 'runtime effective privileges do not match the protected-table contract'
  \quit 9
\endif

COMMIT;

\echo 'identity cutover database privilege contract provisioned'
