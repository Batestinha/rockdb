import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  parseEnvironmentFile,
  validateComposeText,
  validateDockerfileText,
  validateImageReference,
  validateProductionContract,
  validateReleaseEnvironment,
} from "./validate.mjs";

const productionDirectory = dirname(fileURLToPath(import.meta.url));
const root = resolve(productionDirectory, "../..");

test("repository production contract passes static validation", async () => {
  await validateProductionContract({ root, allowDocumentationPlaceholder: true });
});

test("mutable, tagged, and placeholder release references fail closed", () => {
  assert.throws(() => validateImageReference("ghcr.io/example/rockdb-api:latest", "API"), /sha256/u);
  assert.throws(
    () => validateImageReference(
      `ghcr.io/example/rockdb-api@sha256:${"a".repeat(64)}`,
      "API",
    ),
    /placeholder/u,
  );
  assert.doesNotThrow(() => validateImageReference(
    "ghcr.io/example/rockdb-api@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    "API",
  ));
});

test("production Compose rejects build and host escape hatches", async () => {
  const source = await readFile(resolve(productionDirectory, "compose.yaml"), "utf8");
  assert.throws(() => validateComposeText(source.replace(
    /    image:.*\n/u,
    "    build: ../..\n",
  )), /build is forbidden/u);
  assert.throws(() => validateComposeText(source.replace(
    "    read_only: true",
    "    read_only: false",
  )), /read_only/u);
  assert.throws(() => validateComposeText(`${source}\n# docker.sock\n`), /Docker socket/u);
});

test("production Compose binds the Platform issuer and service client to reviewed environment values", async () => {
  const source = await readFile(resolve(productionDirectory, "compose.yaml"), "utf8");
  assert.throws(
    () => validateComposeText(source.replace(
      'ROCKDB_PLATFORM_OIDC_ISSUER: "${ROCKDB_PLATFORM_OIDC_ISSUER:?set canonical Platform OIDC issuer}"',
      "ROCKDB_PLATFORM_OIDC_ISSUER: https://attacker.example/realms/topomare",
    )),
    /missing OIDC boundary/u,
  );
  assert.throws(
    () => validateComposeText(source.replace(
      'ROCKDB_PLATFORM_PROVIDER_OIDC_CLIENT_ID: "${ROCKDB_PLATFORM_PROVIDER_OIDC_CLIENT_ID:?set dedicated RockDB service client ID}"',
      "ROCKDB_PLATFORM_PROVIDER_OIDC_CLIENT_ID: unexpected-service-client",
    )),
    /missing OIDC boundary/u,
  );
});

test("runtime Dockerfiles require a focused production dependency closure", async () => {
  const source = await readFile(resolve(root, "ops/images/Dockerfile.api"), "utf8");
  assert.throws(
    () => validateDockerfileText(
      source.replace(" --workspace @topomare/rockdb-api --include-workspace-root=false", ""),
      "Dockerfile.api",
    ),
    /dependency closure/u,
  );
});

test("environment parser rejects duplicate keys", () => {
  assert.throws(() => parseEnvironmentFile("A=one\nA=two\n"), /duplicate/u);
});

test("release validation rejects credential path reuse", async () => {
  const compose = await readFile(resolve(productionDirectory, "compose.yaml"), "utf8");
  const environment = parseEnvironmentFile(
    await readFile(resolve(productionDirectory, ".env.example"), "utf8"),
  );
  environment.set(
    "ROCKDB_MEDIA_COPY_TOKEN_SECRET_FILE",
    environment.get("ROCKDB_ROCKDEV_SOURCE_TOKEN_SECRET_FILE"),
  );
  assert.throws(
    () => validateReleaseEnvironment(environment, compose, true),
    /distinct secret file/u,
  );
});

test("release validation rejects a noncanonical Platform service identity", async () => {
  const compose = await readFile(resolve(productionDirectory, "compose.yaml"), "utf8");
  const environment = parseEnvironmentFile(
    await readFile(resolve(productionDirectory, ".env.example"), "utf8"),
  );
  environment.set("ROCKDB_PLATFORM_OIDC_AUDIENCE", "account");
  assert.throws(
    () => validateReleaseEnvironment(environment, compose, true),
    /must be topomare-api/u,
  );
  environment.set("ROCKDB_PLATFORM_OIDC_AUDIENCE", "topomare-api");
  environment.set("ROCKDB_PLATFORM_OIDC_ISSUER", "https://identity.example.invalid/realms/other");
  assert.throws(
    () => validateReleaseEnvironment(environment, compose, true),
    /canonical Topomare realm/u,
  );
});

test("release validation binds media verifier provenance to the exact image digest", async () => {
  const compose = await readFile(resolve(productionDirectory, "compose.yaml"), "utf8");
  const environment = parseEnvironmentFile(
    await readFile(resolve(productionDirectory, ".env.example"), "utf8"),
  );
  environment.set(
    "ROCKDB_MEDIA_COPY_VERIFIER_ID",
    `rockdb-media/sha256:${"c".repeat(64)}`,
  );
  assert.throws(
    () => validateReleaseEnvironment(environment, compose, true),
    /exact ROCKDB_MEDIA_IMAGE digest/u,
  );
});
