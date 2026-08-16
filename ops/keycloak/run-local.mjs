#!/usr/bin/env node

import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { renderRealmConfiguration, writeRealmConfiguration } from "./config.mjs";

const directory = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(directory, "../..");
const templatePath = path.join(directory, "realm.template.json");
const composePath = path.join(directory, "compose.yaml");
const importPath = path.join(repositoryRoot, "tmp/keycloak-import/topomare-realm.json");

function localBind(issuer) {
  if (issuer.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(issuer.hostname)) {
    throw new Error("the development launcher requires a loopback HTTP TOPOMARE_OIDC_ISSUER");
  }
  return {
    address: "127.0.0.1",
    port: issuer.port || "80"
  };
}

function runCompose(arguments_, environment) {
  return new Promise((resolve, reject) => {
    const child = spawn("docker", ["compose", "-f", composePath, ...arguments_], {
      cwd: repositoryRoot,
      env: environment,
      stdio: "inherit"
    });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (signal) {
        reject(new Error(`docker compose terminated by ${signal}`));
      } else if (code !== 0) {
        reject(new Error(`docker compose exited with status ${code}`));
      } else {
        resolve();
      }
    });
  });
}

export async function main(arguments_ = process.argv.slice(2), environment = process.env) {
  if (arguments_.length === 0) {
    throw new Error("usage: node --env-file=.env ops/keycloak/run-local.mjs <up|down|config> [compose options]");
  }

  const { realm, issuer } = await renderRealmConfiguration({ environment, templatePath, workingDirectory: repositoryRoot });
  const bind = localBind(issuer);
  await writeRealmConfiguration(importPath, realm);

  await runCompose(arguments_, {
    ...environment,
    TOPOMARE_KEYCLOAK_BIND_ADDRESS: bind.address,
    TOPOMARE_KEYCLOAK_PORT: bind.port,
    TOPOMARE_KEYCLOAK_IMPORT_FILE: importPath
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
