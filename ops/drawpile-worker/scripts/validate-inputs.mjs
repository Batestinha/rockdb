#!/usr/bin/env node

import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute } from "node:path";

const expectedNodeImage =
  "node:22-bookworm-slim@sha256:6c74791e557ce11fc957704f6d4fe134a7bc8d6f5ca4403205b2966bd488f6b3";
if (process.env.TOPOMARE_NODE_BUILD_IMAGE !== expectedNodeImage) {
  throw new Error("Node build image differs from the reviewed immutable digest");
}

const workerImage = required("TOPOMARE_DRAWPILE_WORKER_IMAGE");
if (
  !/^[^\s@]+@sha256:[a-f0-9]{64}$/u.test(workerImage) ||
  workerImage.endsWith(`@sha256:${"0".repeat(64)}`) ||
  workerImage.includes("example.invalid")
) {
  throw new Error("worker image must be one non-reserved immutable digest reference");
}
if (!/^[^\s@]+:[^\s@]+$/u.test(required("TOPOMARE_DRAWPILE_WORKER_BUILD_TAG"))) {
  throw new Error("worker build tag must be one explicit local tag");
}

const uid = integer("TOPOMARE_DRAWPILE_WORKER_UID", 1, 2_147_483_647);
const gid = integer("TOPOMARE_DRAWPILE_WORKER_GID", 1, 2_147_483_647);
const disposable = process.env.TOPOMARE_DRAWPILE_WORKER_TEST_DISPOSABLE === "1";
if (!disposable) {
  if (uid !== 10_001 || gid !== 10_001) {
    throw new Error("production Drawpile worker identity must remain 10001:10001");
  }
}
if (typeof process.getuid !== "function") {
  throw new Error("Drawpile worker validation requires a POSIX runtime identity");
}
const operatorUid = disposable ? process.getuid() : 0;
integer("TOPOMARE_DRAWPILE_POLL_INTERVAL_MS", 1_000, 300_000);
const recoverySeconds = integer(
  "TOPOMARE_DRAWPILE_RECOVERY_AFTER_SECONDS",
  30,
  86_400,
);
integer("TOPOMARE_DRAWPILE_MAX_ATTEMPTS", 1, 20);
const retryBase = integer("TOPOMARE_DRAWPILE_RETRY_BASE_SECONDS", 1, 86_400);
const retryMaximum = integer("TOPOMARE_DRAWPILE_RETRY_MAX_SECONDS", 1, 604_800);
if (retryBase > retryMaximum) throw new Error("retry base exceeds retry maximum");
const requestTimeout = integer("TOPOMARE_DRAWPILE_REQUEST_TIMEOUT_MS", 250, 60_000);
const minimumAuthorizationLifetime = integer(
  "TOPOMARE_DRAWPILE_MINIMUM_READ_AUTHORIZATION_LIFETIME_MS",
  5_000,
  300_000,
);
if (recoverySeconds * 1_000 < requestTimeout + 15_000) {
  throw new Error("recovery lease does not exceed the request timeout margin");
}
if (minimumAuthorizationLifetime < requestTimeout + 5_000) {
  throw new Error("read authorization lifetime does not exceed the request timeout");
}

if (!/^[a-z0-9][a-z0-9._-]{0,127}$/u.test(required("TOPOMARE_DRAWPILE_WORKER_INSTANCE_ID"))) {
  throw new Error("worker instance identifier is invalid");
}
const origins = [
  productionOrigin("TOPOMARE_DRAWPILE_COMMAND_AGENT_ORIGIN"),
  productionOrigin("TOPOMARE_DRAWPILE_MEDIA_GATEWAY_ORIGIN"),
  productionOrigin("TOPOMARE_DRAWPILE_MEDIA_READ_ORIGIN"),
];
if (new Set(origins).size !== origins.length) {
  throw new Error("command-agent, media-gateway, and media-read origins must be distinct");
}

const networks = [
  required("TOPOMARE_PLATFORM_NETWORK"),
  required("TOPOMARE_DRAWPILE_COMMAND_AGENT_NETWORK"),
  required("TOPOMARE_DRAWPILE_MEDIA_GATEWAY_NETWORK"),
];
for (const network of networks) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/u.test(network)) {
    throw new Error("external network name is invalid");
  }
}
if (new Set(networks).size !== networks.length) {
  throw new Error("worker boundaries require three distinct external networks");
}

const credentialPathKeys = [
  "TOPOMARE_DRAWPILE_WORKER_ADMIN_DATABASE_URL_FILE",
  "TOPOMARE_DRAWPILE_WORKER_DATABASE_PASSWORD_FILE",
  "TOPOMARE_DRAWPILE_WORKER_DATABASE_URL_FILE",
  "TOPOMARE_DRAWPILE_COMMAND_AGENT_TOKEN_FILE",
  "TOPOMARE_DRAWPILE_MEDIA_GATEWAY_TOKEN_FILE",
];
const credentialPaths = credentialPathKeys.map(required);
if (credentialPaths.some((path) => !isAbsolute(path))) {
  throw new Error("Drawpile worker credential paths must be absolute");
}
if (new Set(credentialPaths).size !== credentialPaths.length) {
  throw new Error("Drawpile worker credential files must be distinct");
}

const workerPassword = await oneLineSecret(
  required("TOPOMARE_DRAWPILE_WORKER_DATABASE_PASSWORD_FILE"),
  4_096,
  operatorUid,
  "worker database password",
);
if (!/^[A-Za-z0-9._~-]{32,255}$/u.test(workerPassword)) {
  throw new Error("Drawpile worker database password is invalid");
}
const databaseUrl = await oneLineSecret(
  required("TOPOMARE_DRAWPILE_WORKER_DATABASE_URL_FILE"),
  16_384,
  uid,
  "worker database URL",
);
const database = parseUrl(databaseUrl, "worker database URL");
const workerUrlPassword = decodedPassword(database, "worker database URL");
if (
  !["postgres:", "postgresql:"].includes(database.protocol) ||
  database.username !== "topomare_drawpile_worker" ||
  !/^[A-Za-z0-9._~-]{32,255}$/u.test(database.password) ||
  workerUrlPassword !== database.password ||
  workerUrlPassword !== workerPassword ||
  !database.hostname ||
  database.pathname !== "/topomare" ||
  database.search ||
  database.hash ||
  database.toString() !== databaseUrl
) {
  throw new Error("worker database URL is not the exact dedicated credential shape");
}

const adminUrlValue = await oneLineSecret(
  required("TOPOMARE_DRAWPILE_WORKER_ADMIN_DATABASE_URL_FILE"),
  16_384,
  operatorUid,
  "operator database URL",
);
const adminDatabase = parseUrl(adminUrlValue, "operator database URL");
const adminPassword = decodedPassword(adminDatabase, "operator database URL");
if (
  !["postgres:", "postgresql:"].includes(adminDatabase.protocol) ||
  adminDatabase.username !== "topomare_owner" ||
  !/^[A-Za-z0-9._~-]{32,255}$/u.test(adminDatabase.password) ||
  adminPassword !== adminDatabase.password ||
  !adminDatabase.hostname ||
  adminDatabase.pathname !== "/topomare" ||
  adminDatabase.search ||
  adminDatabase.hash ||
  adminDatabase.toString() !== adminUrlValue ||
  adminPassword === workerPassword
) {
  throw new Error("operator database URL is not the exact independent owner credential shape");
}

const commandToken = await serviceToken(
  "TOPOMARE_DRAWPILE_COMMAND_AGENT_TOKEN_FILE",
  uid,
);
const mediaToken = await serviceToken(
  "TOPOMARE_DRAWPILE_MEDIA_GATEWAY_TOKEN_FILE",
  uid,
);
if (
  commandToken === mediaToken ||
  commandToken === workerPassword ||
  mediaToken === workerPassword
) {
  throw new Error("Drawpile worker service and database credentials must be independent");
}

process.stdout.write(`${uid}\n`);

function required(key) {
  const value = process.env[key];
  if (!value) throw new Error(`${key} is required`);
  return value;
}

function integer(key, minimum, maximum) {
  const value = Number(required(key));
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${key} is outside its exact integer bound`);
  }
  return value;
}

function productionOrigin(key) {
  const value = required(key);
  const url = parseUrl(value, key);
  const reserved =
    url.hostname.endsWith(".invalid") ||
    url.hostname.endsWith(".test") ||
    url.hostname.endsWith(".example") ||
    url.hostname === "example.com" ||
    url.hostname.endsWith(".example.com");
  if (
    url.protocol !== "https:" ||
    url.origin !== value ||
    url.pathname !== "/" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    reserved
  ) {
    throw new Error(`${key} must be one canonical non-reserved HTTPS origin`);
  }
  return value;
}

function parseUrl(value, label) {
  try {
    return new URL(value);
  } catch {
    throw new Error(`${label} is invalid`);
  }
}

function decodedPassword(url, label) {
  try {
    return decodeURIComponent(url.password);
  } catch {
    throw new Error(`${label} has invalid password encoding`);
  }
}

async function serviceToken(key, expectedUid) {
  const token = await oneLineSecret(required(key), 4_096, expectedUid, key);
  if (token.length < 32) throw new Error(`${key} is too short`);
  return token;
}

async function oneLineSecret(path, maximumBytes, expectedUid, label) {
  let file;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    throw new Error(`${label} file is unavailable`);
  }
  let bytes;
  try {
    const before = await file.stat({ bigint: true });
    if (
      !before.isFile() ||
      before.uid !== BigInt(expectedUid) ||
      Number(before.mode & 0o7777n) !== 0o600 ||
      before.size < 1n ||
      before.size > BigInt(maximumBytes)
    ) {
      throw new Error(`${label} file ownership, mode, type, or size is invalid`);
    }
    bytes = Buffer.alloc(Number(before.size) + 1);
    let bytesRead = 0;
    while (bytesRead < bytes.byteLength) {
      const result = await file.read(bytes, bytesRead, bytes.byteLength - bytesRead, bytesRead);
      if (result.bytesRead === 0) break;
      bytesRead += result.bytesRead;
    }
    const after = await file.stat({ bigint: true });
    if (
      bytesRead !== Number(before.size) ||
      before.dev !== after.dev ||
      before.ino !== after.ino ||
      before.size !== after.size ||
      before.mode !== after.mode ||
      before.uid !== after.uid ||
      before.mtimeNs !== after.mtimeNs ||
      before.ctimeNs !== after.ctimeNs
    ) {
      throw new Error(`${label} file changed while it was read`);
    }
    bytes = bytes.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
  let decoded;
  try {
    decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error(`${label} file is not valid UTF-8`);
  }
  const value = decoded.endsWith("\n") ? decoded.slice(0, -1) : decoded;
  if (!value || value !== value.trim() || /[\r\n\0]/u.test(value)) {
    throw new Error(`${label} file must contain one canonical non-empty line`);
  }
  return value;
}
