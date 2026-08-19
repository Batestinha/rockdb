import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";

const driverPath = new URL("../driver.mjs", import.meta.url);
const wrapperPath = new URL("../run.sh", import.meta.url);
const composePath = new URL("../compose.yaml", import.meta.url);
const libraryPath = new URL("../../../../scripts/lib/mergin-provisioning.ts", import.meta.url);

test("the provisioning gate keeps CE audit and worker authorities separate", async () => {
  const source = await readFile(driverPath, "utf8");
  const library = await readFile(libraryPath, "utf8");
  assert.match(source, /MERGIN_GATE_CE_AUDIT_DATABASE_CREDENTIAL_FILE/u);
  assert.match(source, /MerginCe2025_7_3AuditDatabaseInventory/u);
  assert.match(library, /BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY/u);
  assert.match(library, /SELECT id AS upstream_user_id, username, email, active, is_admin[\s\S]*FROM public\."user"[\s\S]*ORDER BY lower\(username\), id/u);
  assert.match(library, /relation\.relkind IN \('r', 'p', 'v', 'm', 'f'\)/u);
  assert.match(library, /selected\.size !== allowed\.size/u);
  assert.match(source, /auditSnapshot\.allAccounts\.length, 1/u);
  assert.match(source, /allAccounts\.size, 3/u);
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

test("the provisioning gate driver resolves TypeScript source through TSX", async () => {
  const source = await readFile(driverPath, "utf8");
  assert.match(source, /^#!\/usr\/bin\/env -S node --import=tsx$/mu);
  const result = spawnSync(fileURLToPath(driverPath), ["preflight"], {
    cwd: fileURLToPath(new URL("../../../../", import.meta.url)),
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "" },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /MERGIN_GATE_OPERATOR_TOPOMARE_USER_ID is required/u);
  assert.doesNotMatch(result.stderr, /ERR_MODULE_NOT_FOUND/u);
});

test("the disposable wrapper wires the exact static policy and isolated lifecycle", async () => {
  const [wrapper, compose] = await Promise.all([
    readFile(wrapperPath, "utf8"),
    readFile(composePath, "utf8"),
  ]);
  const policyIndex = wrapper.indexOf('node --test "${policy_test}"');
  const firstMutationIndex = wrapper.indexOf("gate_compose run --rm --no-deps data-init");
  assert.ok(policyIndex >= 0 && firstMutationIndex > policyIndex);
  assert.match(wrapper, /"\$\{tsx\}" "\$\{driver_file\}" "\$\{mode\}"/u);
  assert.match(wrapper, /\^postgis\/postgis:[^\n]+@sha256:/u);
  assert.match(wrapper, /MERGIN_GATE_WORKER_DATABASE_CREDENTIAL_FILE/u);
  assert.match(wrapper, /MERGIN_GATE_CE_AUDIT_DATABASE_CREDENTIAL_FILE/u);
  assert.match(wrapper, /write_manifest "\$\{active_manifest\}" active active active/u);
  assert.match(wrapper, /write_manifest "\$\{revoked_manifest\}" active revoked active/u);
  assert.match(wrapper, /write_manifest "\$\{disabled_account_manifest\}" disabled revoked active/u);
  assert.match(wrapper, /write_manifest "\$\{disabled_project_manifest\}" disabled revoked disabled/u);
  assert.match(wrapper, /install -m 0600 "\$\{report_file\}" "\$\{report_path\}"/u);
  assert.match(wrapper, /topomare\.gate\.run/u);
  assert.doesNotMatch(wrapper, /down\s+--volumes|--remove-orphans/u);
  assert.match(compose, /internal: true/u);
  assert.match(compose, /pull_policy: never/u);
  assert.match(compose, /topomare\.gate\.run/u);
  assert.match(
    compose,
    /redis:\n[\s\S]*?user: "999:999"[\s\S]*?cap_drop: \[ALL\][\s\S]*?security_opt: \["no-new-privileges:true"\]/u,
  );
  assert.doesNotMatch(compose, /^\s*ports:/mu);
});
