import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const redactor = path.resolve(testDir, "../scripts/redact-diagnostics.mjs");
const dbPassword = "test-db-password-not-for-runtime";
const scoutPassword = "test-scout-password-not-for-runtime";
const bearerToken = "test-bearer-token-not-for-runtime";

const output = execFileSync(process.execPath, [redactor], {
  encoding: "utf8",
  env: {
    ...process.env,
    MERGIN_ACCEPTANCE_DB_PASSWORD: dbPassword,
    MERGIN_ACCEPTANCE_SCOUT_A_PASSWORD: scoutPassword,
  },
  input: [
    `database=${dbPassword}`,
    `argv=${scoutPassword}`,
    `Authorization: Bearer ${bearerToken}`,
  ].join("\n"),
});

assert.doesNotMatch(output, new RegExp(dbPassword, "u"));
assert.doesNotMatch(output, new RegExp(scoutPassword, "u"));
assert.doesNotMatch(output, new RegExp(bearerToken, "u"));
assert.match(output, /\[REDACTED:MERGIN_ACCEPTANCE_DB_PASSWORD\]/u);
assert.match(output, /\[REDACTED:MERGIN_ACCEPTANCE_SCOUT_A_PASSWORD\]/u);
assert.match(output, /Authorization: Bearer \[REDACTED:BEARER_TOKEN\]/u);

console.log("Mergin acceptance diagnostic redaction test passed.");
