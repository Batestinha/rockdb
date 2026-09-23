export const releaseSchemaVersion = "rockdb.oci-release-inventory.v1";

export const releaseTargets = Object.freeze([
  Object.freeze({ role: "database", runtimeKey: "ROCKDB_DATABASE_IMAGE",
    repository: "ghcr.io/batestinha/rockdb-database", dockerfile: "ops/images/Dockerfile.database",
    buildArguments: ["ROCKDB_POSTGIS_IMAGE"] }),
  Object.freeze({ role: "api", runtimeKey: "ROCKDB_API_IMAGE",
    repository: "ghcr.io/batestinha/rockdb-api", dockerfile: "ops/images/Dockerfile.api",
    buildArguments: ["ROCKDB_NODE_BUILD_IMAGE", "ROCKDB_NODE_RUNTIME_IMAGE"] }),
  Object.freeze({ role: "media", runtimeKey: "ROCKDB_MEDIA_IMAGE",
    repository: "ghcr.io/batestinha/rockdb-media", dockerfile: "ops/images/Dockerfile.media",
    buildArguments: ["ROCKDB_NODE_BUILD_IMAGE", "ROCKDB_NODE_RUNTIME_IMAGE"] }),
  Object.freeze({ role: "web", runtimeKey: "ROCKDB_WEB_IMAGE",
    repository: "ghcr.io/batestinha/rockdb-web", dockerfile: "ops/images/Dockerfile.web",
    buildArguments: ["ROCKDB_NODE_BUILD_IMAGE", "ROCKDB_NGINX_RUNTIME_IMAGE"] }),
  Object.freeze({ role: "operator", runtimeKey: "ROCKDB_OPERATOR_IMAGE",
    repository: "ghcr.io/batestinha/rockdb-operator", dockerfile: "ops/images/Dockerfile.operator",
    buildArguments: ["ROCKDB_NODE_BUILD_IMAGE", "ROCKDB_NODE_RUNTIME_IMAGE"] }),
]);

export const baseImageKeys = Object.freeze([...new Set(
  releaseTargets.flatMap((target) => target.buildArguments),
)]);

function invariant(condition, code) {
  if (!condition) throw new Error(code);
}

export function parseReleaseEnvironment(text) {
  const environment = new Map();
  for (const [index, line] of text.split(/\r?\n/u).entries()) {
    if (line === "" || line.startsWith("#")) continue;
    const separator = line.indexOf("=");
    invariant(separator > 0, `environment_line_invalid:${index + 1}`);
    const key = line.slice(0, separator);
    const value = line.slice(separator + 1);
    invariant(/^[A-Z][A-Z0-9_]*$/u.test(key), `environment_key_invalid:${index + 1}`);
    invariant(!environment.has(key), `environment_key_duplicate:${key}`);
    invariant(value.length > 0 && value === value.trim(), `environment_value_invalid:${key}`);
    environment.set(key, value);
  }
  return environment;
}

export function validateDigestImage(value, key, { allowExample = false } = {}) {
  invariant(typeof value === "string" && /^[^\s@:]+(?:\/[^\s@:]+)+@sha256:[a-f0-9]{64}$/u.test(value),
    `image_not_digest_pinned:${key}`);
  invariant(allowExample || !value.includes("registry.invalid/"), `image_documentation_only:${key}`);
  return value;
}

export function validateBuildEnvironment(environment, options = {}) {
  invariant(environment.size === baseImageKeys.length, "environment_keys_invalid");
  for (const key of baseImageKeys) {
    validateDigestImage(environment.get(key), key, options);
  }
  return environment;
}

export function validateInventoryShape(inventory) {
  invariant(inventory?.schemaVersion === releaseSchemaVersion, "inventory_schema_invalid");
  invariant(/^[a-f0-9]{40}$/u.test(inventory.source?.commit ?? "") &&
    /^[a-f0-9]{40}$/u.test(inventory.source?.tree ?? ""), "inventory_source_invalid");
  invariant(Array.isArray(inventory.artifacts) &&
    inventory.artifacts.length === releaseTargets.length, "inventory_artifacts_invalid");
  for (let index = 0; index < releaseTargets.length; index += 1) {
    const expected = releaseTargets[index];
    const artifact = inventory.artifacts[index];
    invariant(artifact?.role === expected.role && artifact.runtimeKey === expected.runtimeKey &&
      artifact.reference?.startsWith(`${expected.repository}@sha256:`) &&
      artifact.digest === artifact.reference.slice(artifact.reference.indexOf("@") + 1) &&
      /^sha256:[a-f0-9]{64}$/u.test(artifact.digest ?? "") &&
      artifact.archive === `${expected.role}.oci.tar` &&
      artifact.metadata === `${expected.role}.metadata.json` &&
      Number.isSafeInteger(artifact.archiveBytes) && artifact.archiveBytes > 0 &&
      /^[a-f0-9]{64}$/u.test(artifact.archiveSha256 ?? "") &&
      /^[a-f0-9]{64}$/u.test(artifact.metadataSha256 ?? ""),
    `inventory_artifact_invalid:${expected.role}`);
  }
  return inventory;
}
