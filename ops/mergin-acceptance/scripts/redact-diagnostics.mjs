#!/usr/bin/env node

import process from "node:process";

const secretEnvironmentNames = Object.freeze([
  "MERGIN_ACCEPTANCE_DB_PASSWORD",
  "MERGIN_ACCEPTANCE_SECRET_KEY",
  "MERGIN_ACCEPTANCE_BEARER_SALT",
  "MERGIN_ACCEPTANCE_EMAIL_SALT",
  "MERGIN_ACCEPTANCE_PASSWORD_SALT",
  "MERGIN_ACCEPTANCE_SCOUT_A_PASSWORD",
  "MERGIN_ACCEPTANCE_SCOUT_B_PASSWORD",
]);

let output = "";
process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) output += chunk;

for (const name of secretEnvironmentNames) {
  const secret = process.env[name];
  if (typeof secret !== "string" || secret.length === 0) continue;
  output = output.replaceAll(secret, `[REDACTED:${name}]`);
}

output = output.replaceAll(
  /\b(authorization:\s*bearer\s+)[^\s"']+/giu,
  "$1[REDACTED:BEARER_TOKEN]",
);

process.stdout.write(output);
