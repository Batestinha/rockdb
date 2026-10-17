import pg from "pg";
import { readMigrationFiles } from "./migration-files.js";
const { Client } = pg;
const databaseUrl = process.env.ROCKDB_MIGRATOR_DATABASE_URL;
if (!databaseUrl) {
    throw new Error("ROCKDB_MIGRATOR_DATABASE_URL is required");
}
const client = new Client({ connectionString: databaseUrl });
try {
    await client.connect();
    const expected = await readMigrationFiles();
    const result = await client.query("SELECT version, sha256 FROM rockdb.schema_migrations ORDER BY version");
    const actual = new Map(result.rows.map((row) => [row.version, row.sha256]));
    for (const migration of expected) {
        const hash = actual.get(migration.version);
        if (hash === undefined) {
            throw new Error(`migration not applied: ${migration.version}`);
        }
        if (hash !== migration.sha256) {
            throw new Error(`migration hash mismatch: ${migration.version}`);
        }
        actual.delete(migration.version);
    }
    if (actual.size > 0) {
        throw new Error(`database contains unknown migrations: ${[...actual.keys()].join(", ")}`);
    }
    process.stdout.write(`verified ${expected.length} immutable migrations\n`);
}
finally {
    await client.end().catch(() => undefined);
}
