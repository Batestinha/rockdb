\set ON_ERROR_STOP on

\if :{?identity_importer_role}
\else
  \echo 'identity_importer_role is required'
  \quit 3
\endif

SELECT
  :'identity_importer_role' ~ '^[a-z][a-z0-9_]{0,62}$'
  AND :'identity_importer_role' <> current_user
  AND EXISTS (
    SELECT 1 FROM pg_roles WHERE rolname = :'identity_importer_role'
  ) AS role_input_is_safe
\gset identity_cutover_

\if :identity_cutover_role_input_is_safe
\else
  \echo 'identity importer role is missing or unsafe to revoke'
  \quit 4
\endif

BEGIN;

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

SELECT format(
  'REVOKE ALL PRIVILEGES ON SCHEMA iam, audit FROM %I',
  :'identity_importer_role'
)
\gexec

SELECT format('REVOKE %I FROM %I', granted.rolname, importer.rolname)
FROM pg_auth_members AS membership
JOIN pg_roles AS granted ON granted.oid = membership.roleid
JOIN pg_roles AS importer ON importer.oid = membership.member
WHERE importer.rolname = :'identity_importer_role'
\gexec

SELECT format('REVOKE %I FROM %I', importer.rolname, member_role.rolname)
FROM pg_auth_members AS membership
JOIN pg_roles AS importer ON importer.oid = membership.roleid
JOIN pg_roles AS member_role ON member_role.oid = membership.member
WHERE importer.rolname = :'identity_importer_role'
\gexec

SELECT format(
  'ALTER ROLE %I NOLOGIN PASSWORD NULL',
  :'identity_importer_role'
)
\gexec

SELECT (
  NOT roles.rolcanlogin
  AND NOT has_schema_privilege(roles.rolname, 'iam', 'USAGE')
  AND NOT has_schema_privilege(roles.rolname, 'audit', 'USAGE')
  AND NOT EXISTS (
    SELECT 1
    FROM (VALUES
      ('iam.identity_migration_ledgers'),
      ('iam.piwigo_user_links'),
      ('iam.wabp_identity_links'),
      ('iam.principals'),
      ('iam.users'),
      ('iam.external_identities'),
      ('iam.group_memberships'),
      ('iam.roles'),
      ('iam.role_permissions'),
      ('iam.role_grants'),
      ('iam.permission_overrides'),
      ('audit.events')
    ) AS objects(object_name)
    CROSS JOIN (VALUES
      ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE')
    ) AS privileges(privilege_name)
    WHERE has_table_privilege(roles.rolname, objects.object_name, privileges.privilege_name)
  )
  AND NOT has_sequence_privilege(roles.rolname, 'audit.events_id_seq', 'USAGE')
  AND NOT has_sequence_privilege(roles.rolname, 'audit.events_id_seq', 'SELECT')
  AND NOT has_sequence_privilege(roles.rolname, 'audit.events_id_seq', 'UPDATE')
) AS importer_is_disabled
FROM pg_roles AS roles
WHERE roles.rolname = :'identity_importer_role'
\gset identity_cutover_

\if :identity_cutover_importer_is_disabled
\else
  \echo 'identity importer retained an effective login or object privilege'
  \quit 5
\endif

COMMIT;

SELECT pg_terminate_backend(pid)
FROM pg_stat_activity
WHERE usename = :'identity_importer_role'
  AND pid <> pg_backend_pid();

\echo 'identity importer login and privileges revoked'
