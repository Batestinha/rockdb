#!/usr/bin/env node

import path from "node:path";
import { fileURLToPath } from "node:url";
import { readRealmTemplate, validateRealmConfiguration } from "./config.mjs";

const directory = path.dirname(fileURLToPath(import.meta.url));

export async function main() {
  const templatePath = path.join(directory, "realm.template.json");
  validateRealmConfiguration(await readRealmTemplate(templatePath));
  process.stdout.write("Keycloak realm template is structurally valid and preserves the IAM authorization boundary.\n");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
