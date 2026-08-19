import type { Pool } from "pg";
import { z } from "zod";

const EXPECTED_ROLE = "topomare_drawpile_worker";
const EXPECTED_TABLE_PRIVILEGES = [
  "rockdev.boulders:SELECT",
  "rockdev.development_sites:SELECT",
  "rockdev.drawing_documents:SELECT",
  "rockdev.media_blobs:SELECT",
  "rockdev.photo_submissions:SELECT",
  "rockdev.protected_photos:SELECT",
  "rockdev.topo_lines:SELECT",
] as const;
const EXPECTED_FUNCTIONS = [
  "rockdev.claim_next_drawpile_command(text,integer,integer,integer,integer)",
  "rockdev.complete_drawpile_document_provision(bigint,text,text,integer,text,uuid,text,bigint,jsonb)",
  "rockdev.complete_drawpile_route_layer(bigint,text,text,integer,text,uuid,uuid,text,bigint,jsonb)",
  "rockdev.fail_drawpile_command(bigint,text,text,integer,text,uuid,rockdev.drawpile_command_failure_code,boolean)",
] as const;

const RoleContractSchema = z
  .object({
    role_name: z.literal(EXPECTED_ROLE),
    can_login: z.literal(true),
    inherits: z.literal(false),
    is_superuser: z.literal(false),
    can_create_role: z.literal(false),
    can_create_database: z.literal(false),
    can_replicate: z.literal(false),
    bypasses_rls: z.literal(false),
    connection_limit: z.literal(4),
    credential_valid_without_expiry: z.literal(true),
    has_role_settings: z.literal(false),
    can_connect_database: z.literal(true),
    can_create_in_database: z.literal(false),
    can_create_temporary: z.literal(false),
    owns_database: z.literal(false),
    owns_schema: z.literal(false),
    owns_relation: z.literal(false),
    owns_function: z.literal(false),
    has_memberships: z.literal(false),
  })
  .strict();

const SchemaPrivilegeSchema = z
  .object({
    schema_name: z.enum(["iam", "catalog", "rockdev", "audit", "platform"]),
    can_use: z.boolean(),
    can_create: z.literal(false),
  })
  .strict();

const TablePrivilegeSchema = z
  .object({
    object_name: z.string(),
    privilege: z.enum([
      "SELECT",
      "INSERT",
      "UPDATE",
      "DELETE",
      "TRUNCATE",
      "REFERENCES",
      "TRIGGER",
    ]),
  })
  .strict();

const FunctionPrivilegeSchema = z.object({ signature: z.string() }).strict();
const SequencePrivilegeSchema = z
  .object({ object_name: z.string(), privilege: z.enum(["SELECT", "USAGE", "UPDATE"]) })
  .strict();

export async function assertDrawpileWorkerDatabaseContract(pool: Pool): Promise<void> {
  const roleResult = await pool.query(`
    SELECT role.rolname AS role_name,
           role.rolcanlogin AS can_login,
           role.rolinherit AS inherits,
           role.rolsuper AS is_superuser,
           role.rolcreaterole AS can_create_role,
           role.rolcreatedb AS can_create_database,
           role.rolreplication AS can_replicate,
           role.rolbypassrls AS bypasses_rls,
           role.rolconnlimit AS connection_limit,
           (
             role.rolvaliduntil IS NULL
             OR role.rolvaliduntil = 'infinity'::timestamptz
           ) AS credential_valid_without_expiry,
           role.rolconfig IS NOT NULL AS has_role_settings,
           has_database_privilege(current_user, current_database(), 'CONNECT') AS can_connect_database,
           has_database_privilege(current_user, current_database(), 'CREATE') AS can_create_in_database,
           has_database_privilege(current_user, current_database(), 'TEMP') AS can_create_temporary,
           EXISTS (
             SELECT 1 FROM pg_catalog.pg_database AS owned_database
             WHERE owned_database.datdba = role.oid
           ) AS owns_database,
           EXISTS (
             SELECT 1 FROM pg_catalog.pg_namespace AS owned_schema
             WHERE owned_schema.nspowner = role.oid
           ) AS owns_schema,
           EXISTS (
             SELECT 1 FROM pg_catalog.pg_class AS owned_relation
             WHERE owned_relation.relowner = role.oid
           ) AS owns_relation,
           EXISTS (
             SELECT 1 FROM pg_catalog.pg_proc AS owned_function
             WHERE owned_function.proowner = role.oid
           ) AS owns_function,
           EXISTS (
             SELECT 1 FROM pg_catalog.pg_auth_members AS membership
             WHERE membership.member = role.oid OR membership.roleid = role.oid
           ) AS has_memberships
    FROM pg_catalog.pg_roles AS role
    WHERE role.rolname = current_user
  `);
  RoleContractSchema.parse(roleResult.rows[0]);

  const schemaResult = await pool.query(`
    SELECT namespace.nspname AS schema_name,
           has_schema_privilege(current_user, namespace.oid, 'USAGE') AS can_use,
           has_schema_privilege(current_user, namespace.oid, 'CREATE') AS can_create
    FROM pg_catalog.pg_namespace AS namespace
    WHERE namespace.nspname IN ('iam', 'catalog', 'rockdev', 'audit', 'platform')
    ORDER BY namespace.nspname
  `);
  const schemaPrivileges = z.array(SchemaPrivilegeSchema).length(5).parse(schemaResult.rows);
  for (const privilege of schemaPrivileges) {
    if (privilege.can_use !== (privilege.schema_name === "rockdev")) {
      throw new Error("Drawpile worker database schema privileges do not match the contract");
    }
  }

  const tableResult = await pool.query(`
    SELECT namespace.nspname || '.' || relation.relname AS object_name,
           privilege.name AS privilege
    FROM pg_catalog.pg_class AS relation
    JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = relation.relnamespace
    CROSS JOIN unnest(ARRAY[
      'SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'
    ]::text[]) AS privilege(name)
    WHERE namespace.nspname IN ('iam', 'catalog', 'rockdev', 'audit', 'platform')
      AND relation.relkind IN ('r', 'p', 'v', 'm', 'f')
      AND has_table_privilege(current_user, relation.oid, privilege.name)
    ORDER BY object_name, privilege.name
  `);
  const tablePrivileges = z.array(TablePrivilegeSchema).parse(tableResult.rows);
  assertExactSet(
    tablePrivileges.map((row) => `${row.object_name}:${row.privilege}`),
    EXPECTED_TABLE_PRIVILEGES,
    "table privileges",
  );

  const unexpectedColumnResult = await pool.query(`
    SELECT EXISTS (
      SELECT 1
      FROM pg_catalog.pg_attribute AS attribute
      JOIN pg_catalog.pg_class AS relation ON relation.oid = attribute.attrelid
      JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = relation.relnamespace
      CROSS JOIN unnest(ARRAY[
        'SELECT', 'INSERT', 'UPDATE', 'REFERENCES'
      ]::text[]) AS privilege(name)
      WHERE namespace.nspname IN ('iam', 'catalog', 'rockdev', 'audit', 'platform')
        AND relation.relkind IN ('r', 'p', 'v', 'm', 'f')
        AND attribute.attnum > 0
        AND NOT attribute.attisdropped
        AND has_column_privilege(
          current_user, relation.oid, attribute.attnum, privilege.name
        )
        AND (
          namespace.nspname || '.' || relation.relname NOT IN (
            'rockdev.boulders',
            'rockdev.development_sites',
            'rockdev.drawing_documents',
            'rockdev.media_blobs',
            'rockdev.photo_submissions',
            'rockdev.protected_photos',
            'rockdev.topo_lines'
          )
          OR privilege.name <> 'SELECT'
        )
    ) AS has_unexpected_column_privileges
  `);
  z.object({ has_unexpected_column_privileges: z.literal(false) })
    .strict()
    .parse(unexpectedColumnResult.rows[0]);

  const sequenceResult = await pool.query(`
    SELECT namespace.nspname || '.' || sequence.relname AS object_name,
           privilege.name AS privilege
    FROM pg_catalog.pg_class AS sequence
    JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = sequence.relnamespace
    CROSS JOIN unnest(ARRAY['SELECT', 'USAGE', 'UPDATE']::text[]) AS privilege(name)
    WHERE namespace.nspname IN ('iam', 'catalog', 'rockdev', 'audit', 'platform')
      AND CASE WHEN sequence.relkind = 'S' THEN
        has_sequence_privilege(current_user, sequence.oid, privilege.name)
      ELSE false END
    ORDER BY object_name, privilege.name
  `);
  const sequencePrivileges = z.array(SequencePrivilegeSchema).parse(sequenceResult.rows);
  assertExactSet(
    sequencePrivileges.map((row) => `${row.object_name}:${row.privilege}`),
    [],
    "sequence privileges",
  );

  const functionResult = await pool.query(`
    SELECT procedure.oid::regprocedure::text AS signature
    FROM pg_catalog.pg_proc AS procedure
    JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = procedure.pronamespace
    WHERE namespace.nspname IN ('iam', 'catalog', 'rockdev', 'audit', 'platform')
      AND has_function_privilege(current_user, procedure.oid, 'EXECUTE')
    ORDER BY signature
  `);
  const functions = z.array(FunctionPrivilegeSchema).parse(functionResult.rows);
  assertExactSet(
    functions.map((row) => row.signature),
    EXPECTED_FUNCTIONS,
    "function privileges",
  );
}

function assertExactSet(
  actual: readonly string[],
  expected: readonly string[],
  label: string,
): void {
  const actualSet = new Set(actual);
  if (
    actualSet.size !== actual.length ||
    actualSet.size !== expected.length ||
    expected.some((value) => !actualSet.has(value))
  ) {
    throw new Error(`Drawpile worker database ${label} do not match the contract`);
  }
}
