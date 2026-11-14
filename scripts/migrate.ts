import pg from "pg";
import { readMigrationFiles } from "./migration-files.js";
import { sqlForRunnerTransaction } from "./migration-transaction.js";
import {concurrentIndex,applyConcurrentIndex} from './concurrent-index.js';

const { Client } = pg;
const databaseUrl = process.env.ROCKDB_MIGRATOR_DATABASE_URL;

if (!databaseUrl) {
  throw new Error("ROCKDB_MIGRATOR_DATABASE_URL is required");
}

const client = new Client({ connectionString: databaseUrl });
const migrations = (await readMigrationFiles()).map((migration) => ({
  ...migration,
  runnerSql: sqlForRunnerTransaction(migration.version, migration.sql),
}));

try {
  await client.connect();
  await client.query("SELECT pg_advisory_lock(hashtext('rockdb-migrations-v1'))");
  await client.query(`
    CREATE SCHEMA IF NOT EXISTS rockdb;
    CREATE TABLE IF NOT EXISTS rockdb.schema_migrations (
      version text PRIMARY KEY,
      sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
      applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
    )
  `);

  const appliedResult = await client.query<{ version: string; sha256: string }>(
    "SELECT version, sha256 FROM rockdb.schema_migrations ORDER BY version",
  );
  const applied = new Map(appliedResult.rows.map((row) => [row.version, row.sha256]));

  for (const migration of migrations) {
    const recordedHash = applied.get(migration.version);
    if (recordedHash !== undefined) {
      if (recordedHash !== migration.sha256) {
        throw new Error(
          `applied migration ${migration.version} has hash ${recordedHash}, expected ${migration.sha256}`,
        );
      }
      continue;
    }

    if(concurrentIndex(migration.sql)){
      await applyConcurrentIndex(client,migration.sql);
      await client.query('INSERT INTO rockdb.schema_migrations(version,sha256) VALUES($1,$2)',[migration.version,migration.sha256]);
      process.stdout.write(`applied ${migration.version}\n`);
      continue;
    }
    await client.query("BEGIN");
    try {
      await client.query(migration.runnerSql);
      await client.query(
        "INSERT INTO rockdb.schema_migrations (version, sha256) VALUES ($1, $2)",
        [migration.version, migration.sha256],
      );
      await client.query("COMMIT");
      process.stdout.write(`applied ${migration.version}\n`);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  }
} finally {
  if ((client as { _connected?: boolean })._connected === true) {
    await client.query("SELECT pg_advisory_unlock(hashtext('rockdb-migrations-v1'))");
  }
  await client.end().catch(() => undefined);
}
