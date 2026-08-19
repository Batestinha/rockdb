#!/usr/bin/env node

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

const [
  registryPath,
  ownerUrlPath,
  runtimeUrlPath,
  catalogUrlPath,
  ownerPasswordPath,
  runtimePasswordPath,
  catalogPasswordPath,
  merginPasswordPath,
  retentionUrlPath,
  retentionPasswordPath,
] = process.argv.slice(2);
if (
  !registryPath ||
  !ownerUrlPath ||
  !runtimeUrlPath ||
  !catalogUrlPath ||
  !ownerPasswordPath ||
  !runtimePasswordPath ||
  !catalogPasswordPath ||
  !merginPasswordPath ||
  !retentionUrlPath ||
  !retentionPasswordPath ||
  process.argv.length !== 12
) {
  throw new Error(
    "usage: validate-release-inputs.mjs <registry> <owner-url> <runtime-url> <catalog-url> <owner-password> <runtime-password> <catalog-password> <mergin-password> <retention-url> <retention-password>",
  );
}

const ownerPassword = (await readFile(ownerPasswordPath, "utf8")).trimEnd();
const runtimePassword = (await readFile(runtimePasswordPath, "utf8")).trimEnd();
const catalogPassword = (await readFile(catalogPasswordPath, "utf8")).trimEnd();
const merginPassword = (await readFile(merginPasswordPath, "utf8")).trimEnd();
const retentionPassword = await readExactPrivateScalar(retentionPasswordPath, 256);
await assertDatabaseUrl(ownerUrlPath, "topomare_owner", ownerPassword);
await assertDatabaseUrl(runtimeUrlPath, "topomare_runtime", runtimePassword);
await assertDatabaseUrl(
  catalogUrlPath,
  "topomare_catalog_publisher",
  catalogPassword,
);
await assertDatabaseUrl(
  retentionUrlPath,
  "topomare_media_retention_worker",
  retentionPassword,
  "",
  true,
);
if (!/^[A-Za-z0-9._~-]{32,255}$/u.test(retentionPassword)) {
  throw new Error("media retention database password is invalid");
}
if (
  new Set([
    ownerPassword,
    runtimePassword,
    catalogPassword,
    merginPassword,
    retentionPassword,
  ]).size !== 5
) {
  throw new Error("database roles require independent credentials");
}

const bytes = await readFile(registryPath);
if (bytes.length === 0 || bytes.length > 1024 * 1024) {
  throw new Error("application registry size is invalid");
}

const parsed = JSON.parse(bytes.toString("utf8"));
if (
  !parsed ||
  typeof parsed !== "object" ||
  Array.isArray(parsed) ||
  parsed.schemaVersion !== 1 ||
  !Array.isArray(parsed.applications)
) {
  throw new Error("application registry envelope is invalid");
}

const expectedLaunchUrls = new Map([
  ["hub", null],
  ["gallery", process.env.TOPOMARE_GALLERY_ORIGIN],
  ["rockdev", process.env.TOPOMARE_ROCKDEV_ORIGIN],
  ["catalog", process.env.TOPOMARE_CATALOG_ORIGIN],
  ["operator-console", "https://wabpconsole.topomare.de"],
]);
const expectedKeys = new Set([...expectedLaunchUrls.keys(), "climbing-ingest"]);
if (parsed.applications.length !== expectedKeys.size) {
  throw new Error("application registry must declare every application exactly once");
}

const seen = new Set();
for (const application of parsed.applications) {
  if (!application || typeof application !== "object" || Array.isArray(application)) {
    throw new Error("application registry row is invalid");
  }
  const keys = Object.keys(application).sort().join(",");
  if (keys !== "autoRedirectEligible,enabled,key,label,launchUrl,sortOrder") {
    throw new Error("application registry row has an unexpected shape");
  }
  if (
    typeof application.key !== "string" ||
    !expectedKeys.has(application.key) ||
    seen.has(application.key) ||
    typeof application.label !== "string" ||
    application.label.trim().length === 0 ||
    typeof application.enabled !== "boolean" ||
    typeof application.autoRedirectEligible !== "boolean" ||
    !Number.isSafeInteger(application.sortOrder)
  ) {
    throw new Error("application registry row has invalid fields");
  }
  seen.add(application.key);

  if (expectedLaunchUrls.has(application.key)) {
    if (application.launchUrl !== expectedLaunchUrls.get(application.key)) {
      throw new Error(`application launch URL is stale: ${application.key}`);
    }
  } else {
    assertProductionHttpsUrl(application.launchUrl, "climbing-ingest launch URL");
  }
}

if (parsed.applications.find((application) => application.key === "hub")?.enabled !== true) {
  throw new Error("hub must remain enabled");
}

process.stdout.write(`${createHash("sha256").update(bytes).digest("hex")}\n`);

function assertProductionHttpsUrl(value, label) {
  if (typeof value !== "string") {
    throw new Error(`${label} must be an HTTPS URL`);
  }
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.port ||
    url.hostname.endsWith(".invalid") ||
    url.hostname.endsWith(".test") ||
    url.hostname === "example.com" ||
    url.hostname.endsWith(".example.com")
  ) {
    throw new Error(`${label} is reserved or non-canonical`);
  }
}

async function assertDatabaseUrl(
  filePath,
  expectedUser,
  expectedPassword,
  expectedSearch = "",
  exactPrivateScalar = false,
) {
  const value = exactPrivateScalar
    ? await readExactPrivateScalar(filePath, 4_096)
    : (await readFile(filePath, "utf8")).trimEnd();
  const expected = `postgresql://${expectedUser}:${expectedPassword}@database:5432/topomare${expectedSearch}`;
  if (value !== expected) throw new Error(`${expectedUser} database URL is stale or non-canonical`);
  const parsedUrl = new URL(value);
  if (
    parsedUrl.protocol !== "postgresql:" ||
    parsedUrl.username !== expectedUser ||
    parsedUrl.password !== expectedPassword ||
    parsedUrl.hostname !== "database" ||
    parsedUrl.port !== "5432" ||
    parsedUrl.pathname !== "/topomare" ||
    parsedUrl.search !== expectedSearch ||
    parsedUrl.hash
  ) {
    throw new Error(`${expectedUser} database URL fields are invalid`);
  }
}

async function readExactPrivateScalar(filePath, maximumBytes) {
  const bytes = await readFile(filePath);
  if (bytes.length === 0 || bytes.length > maximumBytes) {
    throw new Error("private scalar file size is invalid");
  }
  const raw = bytes.toString("utf8");
  const value = raw.endsWith("\n") ? raw.slice(0, -1) : raw;
  if (!value || /[\0\r\n]/u.test(value)) {
    throw new Error("private scalar file content is invalid");
  }
  return value;
}
