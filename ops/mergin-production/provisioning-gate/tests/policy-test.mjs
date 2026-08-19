import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const driverPath = new URL("../driver.mjs", import.meta.url);
const libraryPath = new URL("../../../../scripts/lib/mergin-provisioning.ts", import.meta.url);

test("the provisioning gate keeps CE audit and worker authorities separate", async () => {
  const source = await readFile(driverPath, "utf8");
  const library = await readFile(libraryPath, "utf8");
  assert.match(source, /MERGIN_GATE_CE_AUDIT_DATABASE_CREDENTIAL_FILE/u);
  assert.match(source, /MerginCe2025_7_3AuditDatabaseInventory/u);
  assert.match(library, /BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY/u);
  assert.match(source, /MERGIN_GATE_WORKER_DATABASE_CREDENTIAL_FILE/u);
  assert.match(source, /current_user: "topomare_mergin_worker"/u);
  assert.doesNotMatch(source, /SELECT 3::text AS expected_ce_user_count/u);
});

test("the provisioning gate proves reader least privilege", async () => {
  const source = await readFile(driverPath, "utf8");
  assert.match(source, /expectedStatus: 403,[\s\S]*label: "reader push denial"/u);
  assert.match(source, /immutableAuthors: \{ v1: v1\.author, v2: v2\.author \}/u);
  assert.doesNotMatch(source, /reader[^\n]*role:\s*"writer"/u);
});
