import { readFile, readdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const productionDirectory = dirname(fileURLToPath(import.meta.url));
const repositoryRoot = resolve(productionDirectory, "../..");

const expectedImages = new Map([
  ["api", "ROCKDB_API_IMAGE"],
  ["media", "ROCKDB_MEDIA_IMAGE"],
  ["web", "ROCKDB_WEB_IMAGE"],
  ["migration", "ROCKDB_OPERATOR_IMAGE"],
  ["reconciliation-plan", "ROCKDB_OPERATOR_IMAGE"],
  ["reconciliation-apply", "ROCKDB_OPERATOR_IMAGE"],
]);

const steadyStateServices = new Set(["api", "media", "web"]);
const oneShotProfiles = new Map([
  ["migration", "migration"],
  ["reconciliation-plan", "reconciliation-plan"],
  ["reconciliation-apply", "reconciliation-apply"],
]);

const releaseSecretFiles = [
  "ROCKDB_API_DATABASE_URL_SECRET_FILE",
  "ROCKDB_PUBLISHER_DATABASE_URL_SECRET_FILE",
  "ROCKDB_MIGRATOR_DATABASE_URL_SECRET_FILE",
  "ROCKDB_RECONCILIATION_DATABASE_URL_SECRET_FILE",
  "ROCKDB_PLATFORM_PROVIDER_OIDC_CLIENT_SECRET_FILE",
  "ROCKDB_ROCKDEV_EVIDENCE_TOKEN_SECRET_FILE",
  "ROCKDB_ROCKDEV_SOURCE_TOKEN_SECRET_FILE",
  "ROCKDB_MEDIA_COPY_TOKEN_SECRET_FILE",
  "ROCKDB_API_MEDIA_COPY_TOKEN_SECRET_FILE",
];

export function validateImageReference(value, label, allowDocumentationPlaceholder = false) {
  const match = /^([a-z0-9.-]+(?::[0-9]+)?\/[a-z0-9._/-]+)@sha256:([a-f0-9]{64})$/u.exec(value);
  assert(match !== null, `${label} must be one registry/repository@sha256:<64 lowercase hex> reference`);
  const [, repository, digest] = match;
  assert(!repository.includes("//"), `${label} contains an invalid repository path`);
  if (!allowDocumentationPlaceholder) {
    assert(!repository.endsWith(".invalid") && !repository.includes(".invalid/"),
      `${label} still uses the documentation-only registry.invalid namespace`);
    assert(!/^(.)\1{63}$/u.test(digest), `${label} still uses a repeated-character placeholder digest`);
  }
}

export function parseEnvironmentFile(text) {
  const values = new Map();
  for (const [index, rawLine] of text.split(/\r?\n/u).entries()) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;
    const separator = line.indexOf("=");
    assert(separator > 0, `invalid environment assignment on line ${index + 1}`);
    const key = line.slice(0, separator);
    const value = line.slice(separator + 1);
    assert(/^[A-Z][A-Z0-9_]*$/u.test(key), `invalid environment key on line ${index + 1}`);
    assert(!values.has(key), `duplicate environment key: ${key}`);
    values.set(key, value);
  }
  return values;
}

export function validateReleaseEnvironment(environment, composeText, allowDocumentationPlaceholder) {
  const requiredVariables = new Set(
    [...composeText.matchAll(/\$\{([A-Z][A-Z0-9_]*):\?[^}]+\}/gu)].map((match) => match[1]),
  );
  for (const key of requiredVariables) {
    assert(environment.get(key) !== undefined && environment.get(key) !== "",
      `release environment is missing required value: ${key}`);
  }

  const finalImageValues = [];
  for (const imageVariable of new Set(expectedImages.values())) {
    const value = environment.get(imageVariable);
    assert(value !== undefined && value !== "", `missing image value: ${imageVariable}`);
    validateImageReference(value, imageVariable, allowDocumentationPlaceholder);
    finalImageValues.push(value);
  }
  assert(new Set(finalImageValues).size === finalImageValues.length,
    "API, media, web, and operator must be separate least-privilege images");

  const secretPaths = releaseSecretFiles.map((key) => {
    const value = environment.get(key);
    assert(value !== undefined && value.startsWith("/"), `${key} must be an absolute path`);
    assert(!value.includes("/../") && !value.endsWith("/.."), `${key} must not traverse parent paths`);
    return value;
  });
  assert(new Set(secretPaths).size === secretPaths.length,
    "every database/provider/media credential must use a distinct secret file");

  const resourceNames = [
    "ROCKDB_APP_NETWORK",
    "ROCKDB_DATABASE_NETWORK",
    "ROCKDB_PROVIDER_NETWORK",
    "ROCKDB_EDGE_NETWORK",
    "ROCKDB_CATALOG_MEDIA_VOLUME",
    "ROCKDB_RECONCILIATION_EVIDENCE_VOLUME",
  ].map((key) => {
    const value = environment.get(key);
    assert(value !== undefined && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/u.test(value),
      `${key} must be one exact Docker resource name`);
    return value;
  });
  assert(new Set(resourceNames).size === resourceNames.length,
    "production networks and volumes must have distinct exact names");

  for (const key of [
    "ROCKDB_PLATFORM_PROVIDER_ORIGIN",
    "ROCKDB_ROCKDEV_EVIDENCE_ORIGIN",
    "ROCKDB_MEDIA_ROCKDEV_SOURCE_ORIGIN",
  ]) {
    const value = environment.get(key);
    let origin;
    try {
      origin = new URL(value ?? "");
    } catch {
      throw new Error(`${key} must be one valid HTTPS origin`);
    }
    assert(origin.protocol === "https:" && origin.origin === value && !origin.username && !origin.password,
      `${key} must be one credential-free exact HTTPS origin`);
  }

  const oidcIssuerValue = environment.get("ROCKDB_PLATFORM_OIDC_ISSUER");
  let oidcIssuer;
  try {
    oidcIssuer = new URL(oidcIssuerValue ?? "");
  } catch {
    throw new Error("ROCKDB_PLATFORM_OIDC_ISSUER must be one canonical HTTPS issuer");
  }
  assert(
    oidcIssuer.protocol === "https:" &&
      oidcIssuer.href.replace(/\/$/u, "") === oidcIssuerValue &&
      oidcIssuer.pathname === "/realms/topomare" &&
      !oidcIssuer.username &&
      !oidcIssuer.password &&
      !oidcIssuer.search &&
      !oidcIssuer.hash,
    "ROCKDB_PLATFORM_OIDC_ISSUER must be the canonical Topomare realm HTTPS issuer",
  );
  assert(
    environment.get("ROCKDB_PLATFORM_OIDC_AUDIENCE") === "topomare-api",
    "ROCKDB_PLATFORM_OIDC_AUDIENCE must be topomare-api",
  );
  assert(
    /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,254}$/u.test(
      environment.get("ROCKDB_PLATFORM_PROVIDER_OIDC_CLIENT_ID") ?? "",
    ) && environment.get("ROCKDB_PLATFORM_PROVIDER_OIDC_CLIENT_ID") !== "topomare-api",
    "ROCKDB_PLATFORM_PROVIDER_OIDC_CLIENT_ID must be one stable identifier",
  );

  const decoderDigest = environment.get("ROCKDB_MEDIA_EXPECTED_PIXEL_DECODER_SHA256");
  assert(decoderDigest !== undefined && /^[a-f0-9]{64}$/u.test(decoderDigest),
    "ROCKDB_MEDIA_EXPECTED_PIXEL_DECODER_SHA256 must be 64 lowercase hex");
  if (!allowDocumentationPlaceholder) {
    assert(!/^(.)\1{63}$/u.test(decoderDigest),
      "ROCKDB_MEDIA_EXPECTED_PIXEL_DECODER_SHA256 is still a placeholder");
  }
  const mediaImageDigest = /@sha256:([a-f0-9]{64})$/u.exec(
    environment.get("ROCKDB_MEDIA_IMAGE") ?? "",
  )?.[1];
  const mediaVerifierId = environment.get("ROCKDB_MEDIA_COPY_VERIFIER_ID") ?? "";
  assert(
    mediaImageDigest !== undefined && mediaVerifierId === `rockdb-media/sha256:${mediaImageDigest}`,
    "ROCKDB_MEDIA_COPY_VERIFIER_ID must identify the exact ROCKDB_MEDIA_IMAGE digest",
  );
  const mediaObjectBytes = Number(environment.get("ROCKDB_MEDIA_MAX_OBJECT_BYTES"));
  const mediaPixels = Number(environment.get("ROCKDB_MEDIA_MAX_PIXELS"));
  const mediaConcurrency = Number(environment.get("ROCKDB_MEDIA_MAX_CONCURRENT_COPIES"));
  const mediaCopyTimeout = Number(environment.get("ROCKDB_MEDIA_COPY_TIMEOUT_MS"));
  assert(Number.isInteger(mediaObjectBytes) && mediaObjectBytes >= 1_024 && mediaObjectBytes <= 67_108_864,
    "ROCKDB_MEDIA_MAX_OBJECT_BYTES exceeds the reviewed 64 MiB memory budget");
  assert(Number.isInteger(mediaPixels) && mediaPixels >= 1 && mediaPixels <= 25_000_000,
    "ROCKDB_MEDIA_MAX_PIXELS exceeds the reviewed 25 million pixel memory budget");
  assert(Number.isInteger(mediaConcurrency) && mediaConcurrency >= 1 && mediaConcurrency <= 2,
    "ROCKDB_MEDIA_MAX_CONCURRENT_COPIES exceeds the reviewed concurrency budget");
  assert(Number.isInteger(mediaCopyTimeout) && mediaCopyTimeout >= 1_000 && mediaCopyTimeout <= 300_000,
    "ROCKDB_MEDIA_COPY_TIMEOUT_MS must be from 1000 to 300000 milliseconds");
  assert(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
    environment.get("ROCKDB_RECONCILIATION_RUN_ID") ?? "",
  ), "ROCKDB_RECONCILIATION_RUN_ID must be a canonical UUID");
  assert(/^[a-f0-9]{64}$/u.test(environment.get("ROCKDB_RECONCILIATION_PLAN_SHA256") ?? ""),
    "ROCKDB_RECONCILIATION_PLAN_SHA256 must be 64 lowercase hex");
  const operatorImageId = environment.get("ROCKDB_OPERATOR_IMAGE_ID") ?? "";
  assert(/^sha256:[a-f0-9]{64}$/u.test(operatorImageId),
    "ROCKDB_OPERATOR_IMAGE_ID must be the inspected local image ID");
  if (!allowDocumentationPlaceholder) {
    assert(!/^rockdb-media\/sha256:(.)\1{63}$/u.test(mediaVerifierId),
      "ROCKDB_MEDIA_COPY_VERIFIER_ID is still a placeholder");
    assert(!/^sha256:(.)\1{63}$/u.test(operatorImageId),
      "ROCKDB_OPERATOR_IMAGE_ID is still a placeholder");
  }
}

function serviceBlocks(composeText) {
  const lines = composeText.split(/\r?\n/u);
  const servicesIndex = lines.findIndex((line) => line === "services:");
  assert(servicesIndex >= 0, "production Compose must contain services");
  const blocks = new Map();
  let current;
  for (let index = servicesIndex + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (/^[a-z]/u.test(line)) break;
    const heading = /^  ([a-z][a-z0-9-]*):$/u.exec(line);
    if (heading) {
      current = heading[1];
      blocks.set(current, []);
    } else if (current !== undefined) {
      blocks.get(current).push(line);
    }
  }
  return new Map([...blocks].map(([name, linesForService]) => [name, linesForService.join("\n")]));
}

export function validateComposeText(composeText) {
  const forbidden = [
    [/^\s*build:/mu, "build is forbidden in production Compose"],
    [/^\s*ports:/mu, "published host ports are forbidden; use the reviewed ingress network"],
    [/^\s*(?:network_mode|pid|ipc):\s*host\s*$/mu, "host namespaces are forbidden"],
    [/^\s*privileged:\s*true\s*$/mu, "privileged containers are forbidden"],
    [/docker\.sock/u, "the Docker socket must never enter a RockDB container"],
    [/\b(?:npm|npx|tsx)\b/u, "production commands must execute built artifacts directly"],
    [/^\s*type:\s*bind\s*$/mu, "production data mounts must use exact external volumes/configs/secrets"],
    [/^\s{6}ROCKDB_[A-Z0-9_]*(?:TOKEN|DATABASE_URL):/mu,
      "tokens and database URLs must be mounted files, not Compose environment values"],
  ];
  for (const [pattern, message] of forbidden) assert(!pattern.test(composeText), message);

  const blocks = serviceBlocks(composeText);
  assert(blocks.size === expectedImages.size,
    `expected exactly ${expectedImages.size} production services, found ${blocks.size}`);

  for (const [service, expectedImageVariable] of expectedImages) {
    const block = blocks.get(service);
    assert(block !== undefined, `missing production service: ${service}`);
    const image = /^    image:\s+"\$\{([A-Z][A-Z0-9_]*):\?[^}]+\}"$/mu.exec(block);
    assert(image?.[1] === expectedImageVariable,
      `${service} must require ${expectedImageVariable} through image:, never build:`);
    for (const token of [
      "pull_policy: never",
      "read_only: true",
      "cap_drop: [ALL]",
      'security_opt: ["no-new-privileges:true"]',
      "pids_limit:",
      "mem_limit:",
      "cpus:",
    ]) {
      assert(block.includes(token), `${service} is missing hardening control: ${token}`);
    }
    assert(/^    user:\s+"[0-9]+:[0-9]+"$/mu.test(block), `${service} must set a numeric non-root user`);
    assert(!/^    user:\s+"?0:/mu.test(block), `${service} must not run as root`);

    if (steadyStateServices.has(service)) {
      assert(block.includes("restart: unless-stopped"), `${service} must be a steady-state runtime`);
      assert(!block.includes("profiles:"), `${service} must not depend on an operator profile`);
      assert(block.includes("healthcheck:"), `${service} must define a container health check`);
    } else {
      const profile = oneShotProfiles.get(service);
      assert(block.includes(`profiles: [${profile}]`), `${service} must use only its exact one-shot profile`);
      assert(block.includes('restart: "no"'), `${service} must never restart automatically`);
    }
  }

  const apiBlock = blocks.get("api") ?? "";
  for (const boundary of [
    'ROCKDB_PLATFORM_PROVIDER_ORIGIN: "${ROCKDB_PLATFORM_PROVIDER_ORIGIN:?set exact provider origin}"',
    'ROCKDB_PLATFORM_OIDC_ISSUER: "${ROCKDB_PLATFORM_OIDC_ISSUER:?set canonical Platform OIDC issuer}"',
    'ROCKDB_PLATFORM_OIDC_AUDIENCE: topomare-api',
    'ROCKDB_PLATFORM_PROVIDER_OIDC_CLIENT_ID: "${ROCKDB_PLATFORM_PROVIDER_OIDC_CLIENT_ID:?set dedicated RockDB service client ID}"',
    'ROCKDB_PLATFORM_PROVIDER_OIDC_CLIENT_SECRET_FILE: /run/secrets/platform-provider-client-secret',
    'source: platform_provider_oidc_client_secret',
    'target: platform-provider-client-secret',
  ]) {
    assert(apiBlock.includes(boundary), `API is missing OIDC boundary: ${boundary}`);
  }
  assert(
    !apiBlock.includes("ROCKDB_PLATFORM_PROVIDER_TOKEN"),
    "API must not retain a static Platform provider token fallback",
  );

  for (const requiredBoundary of [
    "internal: true",
    "ROCKDB_DATABASE_NETWORK",
    "ROCKDB_PROVIDER_NETWORK",
    "ROCKDB_EDGE_NETWORK",
    "ROCKDB_CATALOG_MEDIA_VOLUME",
    "ROCKDB_RECONCILIATION_EVIDENCE_VOLUME",
  ]) {
    assert(composeText.includes(requiredBoundary), `missing production boundary: ${requiredBoundary}`);
  }
}

export function validateDockerfileText(text, name) {
  const fromLines = text.split(/\r?\n/u).filter((line) => line.startsWith("FROM "));
  assert(fromLines.length >= 2, `${name} must use separate build and runtime stages`);
  for (const line of fromLines) {
    assert(/^FROM \$\{ROCKDB_[A-Z_]+_IMAGE\} AS [a-z]+$/u.test(line),
      `${name} FROM images must be supplied as release-reviewed build arguments`);
  }
  assert(/^USER [1-9][0-9]*:[1-9][0-9]*$/mu.test(text), `${name} must select a numeric non-root runtime user`);
  assert(!/\b(?:latest|edge|stable)\b/u.test(text), `${name} must not encode mutable base-image tags`);
  assert(!/^HEALTHCHECK\s+.*CMD-SHELL/mu.test(text), `${name} must not add a shell-form health check`);
  if (name !== "Dockerfile.web") {
    assert(
      /npm prune --omit=dev --workspace @topomare\/rockdb-[a-z]+ --include-workspace-root=false/u
        .test(text),
      `${name} must prune to one explicit runtime workspace dependency closure`,
    );
    assert(
      text.includes("require.resolve(name); process.exit(1)"),
      `${name} must fail its build if forbidden cross-service dependencies remain`,
    );
  }
}

export async function validateProductionContract(options = {}) {
  const root = options.root ?? repositoryRoot;
  const environmentPath = options.environmentPath ?? resolve(root, "ops/production/.env.example");
  const allowDocumentationPlaceholder = options.allowDocumentationPlaceholder ??
    environmentPath.endsWith("/.env.example");
  const composePath = resolve(root, "ops/production/compose.yaml");
  const composeText = await readFile(composePath, "utf8");
  validateComposeText(composeText);

  const environment = parseEnvironmentFile(await readFile(environmentPath, "utf8"));
  validateReleaseEnvironment(environment, composeText, allowDocumentationPlaceholder);

  const imageDirectory = resolve(root, "ops/images");
  const dockerfiles = (await readdir(imageDirectory)).filter((name) => name.startsWith("Dockerfile."));
  assert(dockerfiles.length === 4, `expected four RockDB Dockerfiles, found ${dockerfiles.length}`);
  for (const name of dockerfiles) {
    validateDockerfileText(await readFile(resolve(imageDirectory, name), "utf8"), name);
  }
  const baseImages = parseEnvironmentFile(
    await readFile(resolve(imageDirectory, "base-images.env.example"), "utf8"),
  );
  for (const variable of [
    "ROCKDB_NODE_BUILD_IMAGE",
    "ROCKDB_NODE_RUNTIME_IMAGE",
    "ROCKDB_NGINX_RUNTIME_IMAGE",
  ]) {
    const value = baseImages.get(variable);
    assert(value !== undefined, `missing documented base image: ${variable}`);
    validateImageReference(value, variable, true);
  }

  for (const ignoreFile of [".gitignore", ".dockerignore"]) {
    const ignoreText = await readFile(resolve(root, ignoreFile), "utf8");
    for (const protectedPath of ["**/secrets", "**/backups", "**/evidence", "ops/production/release.env"]) {
      assert(ignoreText.includes(protectedPath), `${ignoreFile} must exclude ${protectedPath}`);
    }
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const invokedPath = process.argv[1] === undefined ? undefined : resolve(process.argv[1]);
if (invokedPath === fileURLToPath(import.meta.url)) {
  const releaseEnvironment = process.argv[2];
  await validateProductionContract({
    environmentPath: releaseEnvironment === undefined ? undefined : resolve(releaseEnvironment),
    allowDocumentationPlaceholder: releaseEnvironment === undefined,
  });
  process.stdout.write(
    releaseEnvironment === undefined
      ? "validated RockDB production source contract (documentation image placeholders allowed)\n"
      : `validated digest-pinned RockDB production release environment: ${resolve(releaseEnvironment)}\n`,
  );
}
