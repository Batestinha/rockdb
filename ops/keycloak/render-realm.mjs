#!/usr/bin/env node

import path from "node:path";
import { fileURLToPath } from "node:url";
import { renderRealmConfiguration, writeRealmConfiguration } from "./config.mjs";

const directory = path.dirname(fileURLToPath(import.meta.url));

function parseOutput(arguments_) {
  if (arguments_.length !== 2 || arguments_[0] !== "--output" || arguments_[1].length === 0) {
    throw new Error("usage: node ops/keycloak/render-realm.mjs --output <generated-realm.json>");
  }
  return arguments_[1];
}

export async function main(arguments_ = process.argv.slice(2), environment = process.env) {
  const outputPath = path.resolve(parseOutput(arguments_));
  const templatePath = path.join(directory, "realm.template.json");
  if (outputPath === templatePath) {
    throw new Error("refusing to overwrite the tracked realm template");
  }
  const { realm } = await renderRealmConfiguration({ environment, templatePath });
  const writtenPath = await writeRealmConfiguration(outputPath, realm);
  process.stdout.write(`Rendered secret-bearing Keycloak import to ${writtenPath}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
