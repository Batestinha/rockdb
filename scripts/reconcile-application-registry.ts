#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { ApplicationRegistryService } from "../services/api/src/application-registry-service.js";
import { createDatabasePool } from "../services/api/src/database.js";

const MAX_REGISTRY_BYTES = 1024 * 1024;
const { values } = parseArgs({
  allowPositionals: false,
  strict: true,
  options: {
    registry: { type: "string" },
  },
});

if (!values.registry) {
  throw new Error("usage: npm run iam:reconcile-applications -- --registry FILE");
}
const databaseUrl = process.env.TOPOMARE_DATABASE_URL;
if (!databaseUrl) {
  throw new Error("TOPOMARE_DATABASE_URL is required");
}

const bytes = await readFile(values.registry);
if (bytes.byteLength === 0 || bytes.byteLength > MAX_REGISTRY_BYTES) {
  throw new Error(`application registry must contain 1-${MAX_REGISTRY_BYTES} bytes`);
}

let input: unknown;
try {
  const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  input = JSON.parse(source) as unknown;
} catch {
  throw new Error("application registry must be valid UTF-8 JSON");
}

const pool = createDatabasePool(databaseUrl);
try {
  const result = await new ApplicationRegistryService(pool).reconcile(input);
  process.stdout.write(`${JSON.stringify(result)}\n`);
} finally {
  await pool.end();
}
