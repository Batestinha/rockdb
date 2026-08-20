#!/usr/bin/env node

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  copyFile,
  mkdir,
  readFile,
  readdir,
  writeFile,
} from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const EXPECTED_REPORTED_SERVER_VERSION = "2025.6.2";
const EXPECTED_REPORTED_BUILD_HASH = "8e650d6ba51695ba3071b0a7ed34e864e1773aa8";
const DECLARED_CONTAINER_TAG = "2025.7.3";
const PROJECT_NAME = "rockdev-native-version-acceptance";
const FIELD_SCHEMA_VERSION = "rockdev-qgis-v1";
const SITE_ID = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2d";
const PHOTO_ID = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d3e";
const PHOTO_PATH = `photos/${PHOTO_ID}.png`;
const COMPANION_PATH = "topomare/rockdev-version-companion-v1.json";
const PROJECT_FILE = "rockdev.qgs";
const GEOPACKAGE_FILE = "rockdev.gpkg";
const MAX_HTTP_BYTES = 32 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 30_000;

const CHUNKS = Object.freeze({
  initialProject: "018fd3dd-7f55-7c33-b2c7-66c6f7f15001",
  initialGeopackage: "018fd3dd-7f55-7c33-b2c7-66c6f7f15002",
  scoutingGeopackage: "018fd3dd-7f55-7c33-b2c7-66c6f7f15003",
  scoutingPhoto: "018fd3dd-7f55-7c33-b2c7-66c6f7f15004",
  staleProject: "018fd3dd-7f55-7c33-b2c7-66c6f7f15005",
  deletedGeopackage: "018fd3dd-7f55-7c33-b2c7-66c6f7f15006",
});

const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

class AcceptanceError extends Error {
  constructor(message, options = undefined) {
    super(message, options);
    this.name = "AcceptanceError";
  }
}

function requiredEnvironment(name) {
  const value = process.env[name];
  if (typeof value !== "string" || value.length === 0) {
    throw new AcceptanceError(`${name} is required`);
  }
  if (value !== value.trim() || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new AcceptanceError(`${name} contains invalid whitespace or control characters`);
  }
  return value;
}

function requiredLowerHexEnvironment(name, length) {
  const value = requiredEnvironment(name);
  const pattern = new RegExp(`^[a-f0-9]{${length}}$`, "u");
  if (!pattern.test(value)) {
    throw new AcceptanceError(`${name} must be ${length} lowercase hexadecimal characters`);
  }
  return value;
}

function parseOrigin(value) {
  let url;
  try {
    url = new URL(value);
  } catch (error) {
    throw new AcceptanceError("MERGIN_ACCEPTANCE_URL must be an absolute URL", {
      cause: error,
    });
  }
  const loopback =
    url.hostname === "localhost" ||
    url.hostname.endsWith(".localhost") ||
    url.hostname === "[::1]" ||
    /^127(?:\.\d{1,3}){3}$/u.test(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    throw new AcceptanceError(
      "MERGIN_ACCEPTANCE_URL must use HTTPS except for an explicit loopback origin",
    );
  }
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/") {
    throw new AcceptanceError(
      "MERGIN_ACCEPTANCE_URL must be an origin without credentials, path, query, or fragment",
    );
  }
  return url;
}

function encodedPath(...segments) {
  return segments.map((segment) => encodeURIComponent(segment)).join("/");
}

function sha1(bytes) {
  return createHash("sha1").update(bytes).digest("hex");
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function sortedPaths(files) {
  return files.map((file) => file.path).sort((left, right) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
}

function compareUnicodeScalars(left, right) {
  const leftIterator = left[Symbol.iterator]();
  const rightIterator = right[Symbol.iterator]();
  for (;;) {
    const leftPart = leftIterator.next();
    const rightPart = rightIterator.next();
    if (leftPart.done || rightPart.done) {
      if (leftPart.done && rightPart.done) return 0;
      return leftPart.done ? -1 : 1;
    }
    const leftPoint = leftPart.value.codePointAt(0);
    const rightPoint = rightPart.value.codePointAt(0);
    if (leftPoint < rightPoint) return -1;
    if (leftPoint > rightPoint) return 1;
  }
}

function canonicalJson(value) {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  ) {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  if (typeof value === "object") {
    const entries = Object.keys(value)
      .sort(compareUnicodeScalars)
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`);
    return `{${entries.join(",")}}`;
  }
  throw new AcceptanceError("manifest contains a non-canonical JSON value");
}

function assertUuid(value, label) {
  assert.match(
    value,
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
    `${label} must be a UUID`,
  );
}

function assertNoCompanion(snapshot, label) {
  assert.ok(Array.isArray(snapshot.files), `${label} must expose a file manifest`);
  assert.equal(
    snapshot.files.some((file) => file.path === COMPANION_PATH),
    false,
    `${label} unexpectedly contains the synthetic Topomare companion`,
  );
}

function assertExactChangedPaths(version, kind, expected) {
  const actual = sortedPaths(version.changes[kind]);
  const wanted = [...expected].sort();
  assert.deepEqual(actual, wanted, `${version.name} ${kind} paths differ`);
}

function manifestDigest(snapshot, version) {
  const files = snapshot.files
    .map(({ path, size, checksum }) => ({ path, size, checksum }))
    .sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
  return sha256(
    Buffer.from(
      canonicalJson({
        schemaVersion: 1,
        projectId: snapshot.id,
        namespace: snapshot.namespace,
        projectName: snapshot.name,
        version: snapshot.version,
        author: version.author,
        created: version.created,
        files,
      }),
      "utf8",
    ),
  );
}

function sqlLiteral(value) {
  return `'${value.replaceAll("'", "''")}'`;
}

function runSqlite(databasePath, sql) {
  const result = spawnSync("sqlite3", ["-batch", databasePath], {
    input: sql,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) {
    throw new AcceptanceError("sqlite3 could not be executed", { cause: result.error });
  }
  if (result.status !== 0) {
    throw new AcceptanceError(
      `sqlite3 failed with status ${String(result.status)}: ${result.stderr.trim()}`,
    );
  }
  return result.stdout.trim();
}

function querySqlite(databasePath, sql) {
  const result = spawnSync(
    "sqlite3",
    ["-batch", "-noheader", "-separator", "\t", databasePath, sql],
    { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  );
  if (result.error) {
    throw new AcceptanceError("sqlite3 could not be executed", { cause: result.error });
  }
  if (result.status !== 0) {
    throw new AcceptanceError(
      `sqlite3 query failed with status ${String(result.status)}: ${result.stderr.trim()}`,
    );
  }
  return result.stdout.trim();
}

async function boundedResponseBytes(response, label) {
  const declared = response.headers.get("content-length");
  if (declared !== null) {
    const length = Number(declared);
    if (!Number.isSafeInteger(length) || length < 0 || length > MAX_HTTP_BYTES) {
      await response.body?.cancel();
      throw new AcceptanceError(`${label} returned an invalid or oversized content length`);
    }
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.byteLength > MAX_HTTP_BYTES) {
    throw new AcceptanceError(`${label} exceeded the ${String(MAX_HTTP_BYTES)} byte limit`);
  }
  return bytes;
}

function createHttpClient(origin) {
  async function request(path, options = {}) {
    const {
      method = "GET",
      token,
      body,
      expectedStatus = 200,
      label = path,
      sensitive = false,
      userAgent = "Topomare-Mergin-Acceptance/1",
    } = options;
    const headers = new Headers({
      accept: "application/json",
      "user-agent": userAgent,
    });
    if (token) headers.set("authorization", `Bearer ${token}`);

    let requestBody;
    if (body !== undefined && Buffer.isBuffer(body)) {
      headers.set("content-type", "application/octet-stream");
      requestBody = body;
    } else if (body !== undefined) {
      headers.set("content-type", "application/json");
      requestBody = JSON.stringify(body);
    }

    let response;
    try {
      response = await fetch(new URL(path, origin), {
        method,
        headers,
        body: requestBody,
        redirect: "error",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
      const detail = cause instanceof Error ? `: ${cause.message}` : "";
      throw new AcceptanceError(`${label} request failed${detail}`, { cause: error });
    }
    const bytes = await boundedResponseBytes(response, label);
    if (response.status !== expectedStatus) {
      const detail = sensitive
        ? "response body suppressed"
        : new TextDecoder().decode(bytes).slice(0, 500).replaceAll(/[\r\n]+/gu, " ");
      throw new AcceptanceError(
        `${label} returned HTTP ${String(response.status)} (${detail})`,
      );
    }
    return { bytes, headers: response.headers, status: response.status };
  }

  async function json(path, options = {}) {
    const result = await request(path, options);
    const contentType = result.headers.get("content-type")?.split(";", 1)[0]?.trim();
    if (contentType !== "application/json") {
      throw new AcceptanceError(`${options.label ?? path} did not return JSON`);
    }
    try {
      return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(result.bytes));
    } catch (error) {
      throw new AcceptanceError(`${options.label ?? path} returned invalid JSON`, {
        cause: error,
      });
    }
  }

  return { json, request };
}

async function login(http, loginName, password, actorLabel) {
  const payload = await http.json("v1/auth/login", {
    method: "POST",
    body: { login: loginName, password },
    label: `${actorLabel} login`,
    sensitive: true,
  });
  assert.equal(typeof payload.username, "string", `${actorLabel} login omitted username`);
  assert.ok(payload.username.length > 0, `${actorLabel} login returned an empty username`);
  assert.equal(typeof payload.session?.token, "string", `${actorLabel} login omitted token`);
  assert.ok(payload.session.token.length > 0, `${actorLabel} login returned an empty token`);
  return { token: payload.session.token, username: payload.username };
}

async function projectSnapshot(http, token, namespace, projectName, version = undefined) {
  const suffix = version === undefined ? "" : `?version=${encodeURIComponent(version)}`;
  return http.json(`v1/project/${encodedPath(namespace, projectName)}${suffix}`, {
    token,
    label: version === undefined ? "current project" : `${version} project snapshot`,
  });
}

async function projectVersion(http, token, projectId, version) {
  return http.json(`v1/project/version/${encodedPath(projectId, version)}`, {
    token,
    label: `${version} version detail`,
  });
}

async function rawProjectFile(http, token, namespace, projectName, version, path) {
  const query = new URLSearchParams({ file: path, version });
  const result = await http.request(
    `v1/project/raw/${encodedPath(namespace, projectName)}?${query.toString()}`,
    { token, label: `${version} raw ${path}` },
  );
  return result.bytes;
}

async function nativeChangeset(http, token, namespace, projectName, version) {
  const query = new URLSearchParams({ path: GEOPACKAGE_FILE });
  const value = await http.json(
    `v1/resource/changesets/${encodedPath(namespace, projectName, version)}?${query.toString()}`,
    { token, label: `${version} native GeoPackage changeset` },
  );
  assert.ok(Array.isArray(value), `${version} native changeset must be an array`);
  return value;
}

async function uploadMetadata(path, absolutePath, chunkId) {
  const bytes = await readFile(absolutePath);
  return {
    absolutePath,
    bytes,
    descriptor: {
      path,
      checksum: sha1(bytes),
      size: bytes.byteLength,
      chunks: [chunkId],
    },
    chunkId,
  };
}

async function pushProject(http, input) {
  const { token, namespace, projectName, baseVersion, added, updated, userAgent } = input;
  const payload = {
    version: baseVersion,
    changes: {
      added: added.map(({ descriptor }) => descriptor),
      updated: updated.map(({ descriptor }) => descriptor),
      removed: [],
    },
  };
  const started = await http.json(`v1/project/push/${encodedPath(namespace, projectName)}`, {
    method: "POST",
    token,
    body: payload,
    label: `start push from ${baseVersion}`,
    userAgent,
  });
  assert.equal(typeof started.transaction, "string", "Mergin did not create an upload transaction");
  assertUuid(started.transaction, "Mergin upload transaction");

  for (const upload of [...added, ...updated]) {
    const chunk = await http.json(
      `v1/project/push/chunk/${encodedPath(started.transaction, upload.chunkId)}`,
      {
        method: "POST",
        token,
        body: upload.bytes,
        label: `upload ${upload.descriptor.path}`,
        userAgent,
      },
    );
    assert.equal(chunk.size, upload.bytes.byteLength, `${upload.descriptor.path} chunk size differs`);
    assert.equal(chunk.checksum, sha1(upload.bytes), `${upload.descriptor.path} chunk checksum differs`);
  }

  return http.json(`v1/project/push/finish/${encodeURIComponent(started.transaction)}`, {
    method: "POST",
    token,
    label: `finish push from ${baseVersion}`,
    userAgent,
  });
}

function manifestFile(snapshot, path) {
  const matches = snapshot.files.filter((file) => file.path === path);
  assert.equal(matches.length, 1, `${snapshot.version} must contain exactly one ${path}`);
  return matches[0];
}

function assertRawMatchesManifest(snapshot, path, bytes) {
  const metadata = manifestFile(snapshot, path);
  assert.equal(metadata.size, bytes.byteLength, `${snapshot.version} ${path} size differs`);
  assert.equal(metadata.checksum, sha1(bytes), `${snapshot.version} ${path} SHA-1 differs`);
}

function tableChange(changeset, table, type) {
  const matches = changeset.filter((entry) => entry.table === table && entry.type === type);
  assert.equal(matches.length, 1, `expected one ${type} change for ${table}`);
  assert.ok(Array.isArray(matches[0].changes), `${table} ${type} must expose changed columns`);
  return matches[0];
}

function assertColumnChange(change, name, member, expected) {
  const matching = change.changes.filter(
    (column) => column.name === name && column[member] === expected,
  );
  assert.ok(
    matching.length >= 1,
    `expected ${change.table}.${name} ${member}=${JSON.stringify(expected)}`,
  );
}

function assertSha(value, label) {
  assert.match(value, /^[a-f0-9]{64}$/u, `${label} must be a lowercase SHA-256`);
}

async function verifyRestoredEvidence(
  http,
  namespace,
  scoutA,
  scoutB,
  reportPath,
  source,
) {
  let evidence;
  try {
    evidence = JSON.parse(await readFile(reportPath, "utf8"));
  } catch (error) {
    throw new AcceptanceError("restore evidence report is unavailable or invalid", {
      cause: error,
    });
  }
  assert.equal(evidence.schemaVersion, 1, "restore evidence schema differs");
  assert.equal(evidence.source?.commit, source.commit, "restore evidence commit differs");
  assert.equal(evidence.source?.tree, source.tree, "restore evidence tree differs");
  assert.equal(
    evidence.source?.packageLockSha256,
    source.packageLockSha256,
    "restore evidence dependency graph differs",
  );
  assert.equal(
    evidence.source?.immutablePrivateSnapshot,
    true,
    "restore evidence was not produced from an immutable private snapshot",
  );
  assertUuid(evidence.project?.id, "restored Mergin project ID");
  assert.equal(evidence.project?.path, `${namespace}/${PROJECT_NAME}`);
  assert.equal(evidence.project?.finalVersion, "v3");
  assert.equal(evidence.attribution?.v1, scoutA.username);
  assert.equal(evidence.attribution?.v2, scoutB.username);
  assert.equal(evidence.attribution?.v3, scoutB.username);

  for (const [member, label] of [
    ["v1ManifestSha256", "v1 manifest"],
    ["v2ManifestSha256", "v2 manifest"],
    ["v3ManifestSha256", "v3 manifest"],
    ["v2PhotoSha256", "v2 attachment"],
  ]) {
    assertSha(evidence.exactVersionProofs?.[member], label);
  }
  for (const [member, label] of [
    ["v2GeopackageSha1", "v2 GeoPackage"],
    ["v2PhotoSha1", "v2 attachment"],
    ["v3GeopackageSha1", "v3 GeoPackage"],
  ]) {
    assert.match(
      evidence.exactVersionProofs?.[member],
      /^[a-f0-9]{40}$/u,
      `${label} must be a lowercase SHA-1`,
    );
  }
  assert.equal(
    evidence.exactVersionProofs?.v2PhotoChangeKind,
    "ADDED",
    "restored attachment proof must retain the ADDED classification",
  );
  assert.equal(
    evidence.exactVersionProofs?.v2PhotoPreviousSha1,
    null,
    "an ADDED attachment must retain a null preceding SHA-1",
  );

  const current = await projectSnapshot(http, scoutA.token, namespace, PROJECT_NAME);
  assert.equal(current.id, evidence.project.id, "restored project UUID changed");
  assert.equal(current.version, "v3", "restored project cursor changed");

  const restoredSnapshots = new Map();
  const restoredDetails = new Map();
  for (const version of ["v1", "v2", "v3"]) {
    const snapshot = await projectSnapshot(
      http,
      scoutA.token,
      namespace,
      PROJECT_NAME,
      version,
    );
    const detail = await projectVersion(http, scoutA.token, evidence.project.id, version);
    restoredSnapshots.set(version, snapshot);
    restoredDetails.set(version, detail);
    assert.equal(snapshot.id, evidence.project.id, `${version} project UUID changed`);
    assertNoCompanion(snapshot, `restored ${version}`);
    assert.equal(
      manifestDigest(snapshot, detail),
      evidence.exactVersionProofs[`${version}ManifestSha256`],
      `${version} immutable manifest changed after restore`,
    );
  }
  const restoredV1 = restoredSnapshots.get("v1");
  const restoredV2 = restoredSnapshots.get("v2");
  const restoredV2Detail = restoredDetails.get("v2");
  assert.ok(restoredV1 && restoredV2 && restoredV2Detail, "restored version proof is incomplete");
  assert.equal(
    restoredV1.files.some((file) => file.path === PHOTO_PATH),
    false,
    "the restored ADDED attachment path must be absent from v1",
  );
  assertExactChangedPaths(restoredV2Detail, "added", [PHOTO_PATH]);
  assertExactChangedPaths(restoredV2Detail, "updated", [GEOPACKAGE_FILE]);
  assertExactChangedPaths(restoredV2Detail, "removed", []);
  const restoredV2PhotoManifest = manifestFile(restoredV2, PHOTO_PATH);
  const restoredV2PhotoChanges = restoredV2Detail.changes.added.filter(
    (file) => file.path === PHOTO_PATH,
  );
  assert.equal(
    restoredV2PhotoChanges.length,
    1,
    "restored v2 must retain one ADDED attachment descriptor",
  );
  assert.equal(
    restoredV2PhotoChanges[0].size,
    restoredV2PhotoManifest.size,
    "the restored attachment change descriptor no longer matches manifest size",
  );
  assert.equal(
    restoredV2PhotoChanges[0].checksum,
    restoredV2PhotoManifest.checksum,
    "the restored attachment change descriptor no longer matches manifest SHA-1",
  );
  assert.equal(
    restoredV2PhotoManifest.checksum,
    evidence.exactVersionProofs.v2PhotoSha1,
    "the restored v2 attachment change no longer matches its manifest SHA-1",
  );

  const [v2Gpkg, v2Photo, v3Gpkg] = await Promise.all([
    rawProjectFile(http, scoutA.token, namespace, PROJECT_NAME, "v2", GEOPACKAGE_FILE),
    rawProjectFile(http, scoutA.token, namespace, PROJECT_NAME, "v2", PHOTO_PATH),
    rawProjectFile(http, scoutA.token, namespace, PROJECT_NAME, "v3", GEOPACKAGE_FILE),
  ]);
  assertRawMatchesManifest(restoredV2, PHOTO_PATH, v2Photo);
  assert.equal(sha1(v2Gpkg), evidence.exactVersionProofs.v2GeopackageSha1);
  assert.equal(sha1(v2Photo), evidence.exactVersionProofs.v2PhotoSha1);
  assert.equal(sha256(v2Photo), evidence.exactVersionProofs.v2PhotoSha256);
  assert.equal(sha1(v3Gpkg), evidence.exactVersionProofs.v3GeopackageSha1);

  const [v2Changes, v3Changes] = await Promise.all([
    nativeChangeset(http, scoutA.token, namespace, PROJECT_NAME, "v2"),
    nativeChangeset(http, scoutA.token, namespace, PROJECT_NAME, "v3"),
  ]);
  assert.deepEqual(
    v2Changes,
    evidence.nativeChangesets?.scouting,
    "restored v2 native GeoDiff changed",
  );
  assert.deepEqual(
    v3Changes,
    evidence.nativeChangesets?.deletion,
    "restored v3 native GeoDiff changed",
  );
  process.stdout.write(
    `${JSON.stringify({
      ok: true,
      restored: true,
      projectId: evidence.project.id,
      finalVersion: current.version,
    })}\n`,
  );
}

async function prepareFixture(workRoot, fixtureRoot) {
  const scoutA = join(workRoot, "scout-a");
  const scoutB = join(workRoot, "scout-b");
  const evidence = join(workRoot, "evidence");
  await Promise.all([mkdir(scoutA), mkdir(scoutB), mkdir(evidence)]);

  const qgsPath = join(scoutA, PROJECT_FILE);
  const gpkgPath = join(scoutA, GEOPACKAGE_FILE);
  await copyFile(join(fixtureRoot, PROJECT_FILE), qgsPath);
  const schema = await readFile(join(fixtureRoot, "rockdev.sql"), "utf8");
  runSqlite(gpkgPath, schema);

  assert.equal(querySqlite(gpkgPath, "PRAGMA integrity_check;"), "ok");
  assert.equal(querySqlite(gpkgPath, "PRAGMA application_id;"), "1196444487");
  assert.equal(
    querySqlite(
      gpkgPath,
      "SELECT id || '|' || site_state || '|' || coalesce(potential, 'NULL') FROM development_sites;",
    ),
    `${SITE_ID}|POTENTIAL_UNVISITED|NULL`,
  );
  return { evidence, gpkgPath, qgsPath, scoutA, scoutB };
}

async function main() {
  const origin = parseOrigin(requiredEnvironment("MERGIN_ACCEPTANCE_URL"));
  const namespace = requiredEnvironment("MERGIN_ACCEPTANCE_NAMESPACE");
  const scoutALogin = requiredEnvironment("MERGIN_ACCEPTANCE_SCOUT_A_LOGIN");
  const scoutAPassword = requiredEnvironment("MERGIN_ACCEPTANCE_SCOUT_A_PASSWORD");
  const scoutBLogin = requiredEnvironment("MERGIN_ACCEPTANCE_SCOUT_B_LOGIN");
  const scoutBPassword = requiredEnvironment("MERGIN_ACCEPTANCE_SCOUT_B_PASSWORD");
  const controlledWorkDirectory = requiredEnvironment("MERGIN_ACCEPTANCE_WORK_DIR");
  const reportPath = requiredEnvironment("MERGIN_ACCEPTANCE_REPORT_PATH");
  const source = Object.freeze({
    commit: requiredLowerHexEnvironment("MERGIN_ACCEPTANCE_SOURCE_COMMIT", 40),
    tree: requiredLowerHexEnvironment("MERGIN_ACCEPTANCE_SOURCE_TREE", 40),
    packageLockSha256: requiredLowerHexEnvironment(
      "MERGIN_ACCEPTANCE_SOURCE_PACKAGE_LOCK_SHA256",
      64,
    ),
    immutablePrivateSnapshot: true,
    checkoutReverifiedClean: false,
  });
  const restoreReportPath = process.env.MERGIN_ACCEPTANCE_RESTORE_REPORT_PATH;
  if (!isAbsolute(controlledWorkDirectory)) {
    throw new AcceptanceError("MERGIN_ACCEPTANCE_WORK_DIR must be absolute");
  }
  if (!isAbsolute(reportPath)) {
    throw new AcceptanceError("MERGIN_ACCEPTANCE_REPORT_PATH must be absolute");
  }
  if (
    restoreReportPath !== undefined &&
    (restoreReportPath.length === 0 ||
      restoreReportPath !== restoreReportPath.trim() ||
      !isAbsolute(restoreReportPath) ||
      /[\u0000-\u001f\u007f]/u.test(restoreReportPath))
  ) {
    throw new AcceptanceError(
      "MERGIN_ACCEPTANCE_RESTORE_REPORT_PATH must be an absolute controlled path",
    );
  }
  await mkdir(controlledWorkDirectory, { recursive: true });
  const workRoot = join(controlledWorkDirectory, "client");
  await mkdir(workRoot);
  assert.deepEqual(await readdir(workRoot), [], "acceptance client work directory is not empty");

  const sqliteVersion = spawnSync("sqlite3", ["-version"], { encoding: "utf8" });
  if (sqliteVersion.error || sqliteVersion.status !== 0) {
    throw new AcceptanceError("the sqlite3 CLI is required for the Mergin acceptance fixture");
  }

  const fixtureRoot = fileURLToPath(new URL("../project/", import.meta.url));
  const fixture = await prepareFixture(workRoot, fixtureRoot);
  const http = createHttpClient(origin);

  const config = await http.json("config", { label: "Mergin compatibility document" });
  assert.equal(config.server_type, "ce", "acceptance target is not Mergin CE");
  assert.equal(
    config.version,
    EXPECTED_REPORTED_SERVER_VERSION,
    "the pinned container's runtime-reported Mergin version changed",
  );
  assert.equal(typeof config.build_hash, "string", "Mergin /config omitted build_hash");
  assert.equal(
    config.build_hash,
    EXPECTED_REPORTED_BUILD_HASH,
    "the pinned container's runtime-reported Mergin build hash changed",
  );
  assert.notEqual(
    config.version,
    DECLARED_CONTAINER_TAG,
    "the acceptance is expected to record the selected-tag/runtime-version mismatch",
  );

  const [scoutA, scoutB] = await Promise.all([
    login(http, scoutALogin, scoutAPassword, "scout A"),
    login(http, scoutBLogin, scoutBPassword, "scout B"),
  ]);
  assert.notEqual(scoutA.username, scoutB.username, "acceptance scouts resolved to one account");

  if (restoreReportPath !== undefined) {
    await verifyRestoredEvidence(
      http,
      namespace,
      scoutA,
      scoutB,
      restoreReportPath,
      source,
    );
    return;
  }

  await http.request(`v1/project/${encodeURIComponent(namespace)}`, {
    method: "POST",
    token: scoutA.token,
    body: { name: PROJECT_NAME, public: false },
    label: "create empty acceptance project",
    userAgent: "Topomare-Mergin-Acceptance/1 scout-a",
  });

  const currentV0 = await projectSnapshot(http, scoutA.token, namespace, PROJECT_NAME);
  assertUuid(currentV0.id, "Mergin project ID");
  assert.equal(currentV0.version, "v0");
  assert.deepEqual(currentV0.files, []);
  assertNoCompanion(currentV0, "native v0");
  const snapshotV0 = await projectSnapshot(
    http,
    scoutA.token,
    namespace,
    PROJECT_NAME,
    "v0",
  );
  const detailV0 = await projectVersion(http, scoutA.token, currentV0.id, "v0");
  assert.equal(detailV0.author, scoutA.username);
  assertExactChangedPaths(detailV0, "added", []);
  assertExactChangedPaths(detailV0, "updated", []);
  assertExactChangedPaths(detailV0, "removed", []);
  assertNoCompanion(snapshotV0, "exact v0");

  const initialAdded = await Promise.all([
    uploadMetadata(PROJECT_FILE, fixture.qgsPath, CHUNKS.initialProject),
    uploadMetadata(GEOPACKAGE_FILE, fixture.gpkgPath, CHUNKS.initialGeopackage),
  ]);
  const pushedV1 = await pushProject(http, {
    token: scoutA.token,
    namespace,
    projectName: PROJECT_NAME,
    baseVersion: "v0",
    added: initialAdded,
    updated: [],
    userAgent: "Topomare-Mergin-Acceptance/1 scout-a",
  });
  assert.equal(pushedV1.version, "v1");

  const snapshotV1 = await projectSnapshot(
    http,
    scoutA.token,
    namespace,
    PROJECT_NAME,
    "v1",
  );
  const detailV1 = await projectVersion(http, scoutA.token, currentV0.id, "v1");
  assert.equal(detailV1.author, scoutA.username);
  assert.match(detailV1.user_agent ?? "", /scout-a/u);
  assertExactChangedPaths(detailV1, "added", [PROJECT_FILE, GEOPACKAGE_FILE]);
  assertExactChangedPaths(detailV1, "updated", []);
  assertExactChangedPaths(detailV1, "removed", []);
  assert.deepEqual(sortedPaths(snapshotV1.files), [GEOPACKAGE_FILE, PROJECT_FILE]);
  assertNoCompanion(snapshotV1, "exact v1");
  const rawV1Qgs = await rawProjectFile(
    http,
    scoutA.token,
    namespace,
    PROJECT_NAME,
    "v1",
    PROJECT_FILE,
  );
  const rawV1Gpkg = await rawProjectFile(
    http,
    scoutA.token,
    namespace,
    PROJECT_NAME,
    "v1",
    GEOPACKAGE_FILE,
  );
  assertRawMatchesManifest(snapshotV1, PROJECT_FILE, rawV1Qgs);
  assertRawMatchesManifest(snapshotV1, GEOPACKAGE_FILE, rawV1Gpkg);
  assert.deepEqual(rawV1Qgs, await readFile(fixture.qgsPath));
  assert.equal(
    snapshotV1.files.some((file) => file.path === PHOTO_PATH),
    false,
    "the attachment path must be absent before its ADDED version",
  );
  const v1ManifestDigest = manifestDigest(snapshotV1, detailV1);

  const scoutBGpkg = join(fixture.scoutB, GEOPACKAGE_FILE);
  const scoutBPhoto = join(fixture.scoutB, PHOTO_PATH);
  await mkdir(join(fixture.scoutB, "photos"));
  await writeFile(scoutBGpkg, rawV1Gpkg, { flag: "wx" });
  await writeFile(scoutBPhoto, ONE_PIXEL_PNG, { flag: "wx" });
  const photoSha256 = sha256(ONE_PIXEL_PNG);
  runSqlite(
    scoutBGpkg,
    `BEGIN IMMEDIATE;
UPDATE development_sites
SET site_state = 'SCOUTED', potential = 2
WHERE id = ${sqlLiteral(SITE_ID)};
INSERT INTO photo_submissions (id, site_id, relative_path, sha256)
VALUES (
  ${sqlLiteral(PHOTO_ID)},
  ${sqlLiteral(SITE_ID)},
  ${sqlLiteral(PHOTO_PATH)},
  ${sqlLiteral(photoSha256)}
);
UPDATE gpkg_contents
SET last_change = '2026-08-16T00:01:00.000Z'
WHERE table_name IN ('development_sites', 'photo_submissions');
COMMIT;`,
  );
  assert.equal(querySqlite(scoutBGpkg, "PRAGMA integrity_check;"), "ok");
  assert.equal(
    querySqlite(
      scoutBGpkg,
      "SELECT id || '|' || site_state || '|' || potential FROM development_sites;",
    ),
    `${SITE_ID}|SCOUTED|2`,
  );
  assert.equal(
    querySqlite(
      scoutBGpkg,
      "SELECT id || '|' || site_id || '|' || relative_path || '|' || sha256 FROM photo_submissions;",
    ),
    `${PHOTO_ID}|${SITE_ID}|${PHOTO_PATH}|${photoSha256}`,
  );

  const v2Updated = [
    await uploadMetadata(GEOPACKAGE_FILE, scoutBGpkg, CHUNKS.scoutingGeopackage),
  ];
  const v2Added = [await uploadMetadata(PHOTO_PATH, scoutBPhoto, CHUNKS.scoutingPhoto)];
  const pushedV2 = await pushProject(http, {
    token: scoutB.token,
    namespace,
    projectName: PROJECT_NAME,
    baseVersion: "v1",
    added: v2Added,
    updated: v2Updated,
    userAgent: "Topomare-Mergin-Acceptance/1 scout-b",
  });
  assert.equal(pushedV2.version, "v2");

  const snapshotV2 = await projectSnapshot(
    http,
    scoutA.token,
    namespace,
    PROJECT_NAME,
    "v2",
  );
  const detailV2 = await projectVersion(http, scoutA.token, currentV0.id, "v2");
  assert.equal(detailV2.author, scoutB.username);
  assert.match(detailV2.user_agent ?? "", /scout-b/u);
  assertExactChangedPaths(detailV2, "added", [PHOTO_PATH]);
  assertExactChangedPaths(detailV2, "updated", [GEOPACKAGE_FILE]);
  assertExactChangedPaths(detailV2, "removed", []);
  assertNoCompanion(snapshotV2, "exact v2");
  const rawV2Gpkg = await rawProjectFile(
    http,
    scoutA.token,
    namespace,
    PROJECT_NAME,
    "v2",
    GEOPACKAGE_FILE,
  );
  const rawV2Photo = await rawProjectFile(
    http,
    scoutA.token,
    namespace,
    PROJECT_NAME,
    "v2",
    PHOTO_PATH,
  );
  assertRawMatchesManifest(snapshotV2, GEOPACKAGE_FILE, rawV2Gpkg);
  assertRawMatchesManifest(snapshotV2, PHOTO_PATH, rawV2Photo);
  assert.deepEqual(rawV2Photo, ONE_PIXEL_PNG);
  const v2PhotoManifest = manifestFile(snapshotV2, PHOTO_PATH);
  const v2PhotoChanges = detailV2.changes.added.filter(
    (file) => file.path === PHOTO_PATH,
  );
  assert.equal(v2PhotoChanges.length, 1, "v2 must contain one ADDED attachment descriptor");
  assert.equal(
    v2PhotoChanges[0].size,
    v2PhotoManifest.size,
    "the v2 attachment change descriptor must match its manifest size",
  );
  assert.equal(
    v2PhotoChanges[0].checksum,
    v2PhotoManifest.checksum,
    "the v2 attachment change descriptor must match its manifest SHA-1",
  );

  const exactV2Gpkg = join(fixture.evidence, "rockdev-v2.gpkg");
  await writeFile(exactV2Gpkg, rawV2Gpkg, { flag: "wx" });
  assert.equal(querySqlite(exactV2Gpkg, "PRAGMA integrity_check;"), "ok");
  assert.equal(
    querySqlite(
      exactV2Gpkg,
      "SELECT id || '|' || site_state || '|' || potential FROM development_sites;",
    ),
    `${SITE_ID}|SCOUTED|2`,
  );

  const changesetV2 = await nativeChangeset(
    http,
    scoutA.token,
    namespace,
    PROJECT_NAME,
    "v2",
  );
  const siteUpdate = tableChange(changesetV2, "development_sites", "update");
  assertColumnChange(siteUpdate, "site_state", "new", "SCOUTED");
  assertColumnChange(siteUpdate, "potential", "new", 2);
  const photoInsert = tableChange(changesetV2, "photo_submissions", "insert");
  assertColumnChange(photoInsert, "id", "new", PHOTO_ID);
  assertColumnChange(photoInsert, "relative_path", "new", PHOTO_PATH);

  const staleQgs = await uploadMetadata(PROJECT_FILE, fixture.qgsPath, CHUNKS.staleProject);
  const staleAttempt = await http.request(
    `v1/project/push/${encodedPath(namespace, PROJECT_NAME)}`,
    {
      method: "POST",
      token: scoutA.token,
      expectedStatus: 400,
      body: {
        version: "v1",
        changes: { added: [], updated: [staleQgs.descriptor], removed: [] },
      },
      label: "stale v1 push after v2",
      userAgent: "Topomare-Mergin-Acceptance/1 scout-a-stale",
    },
  );
  assert.match(new TextDecoder().decode(staleAttempt.bytes), /Version mismatch/u);
  const currentAfterStale = await projectSnapshot(
    http,
    scoutA.token,
    namespace,
    PROJECT_NAME,
  );
  assert.equal(currentAfterStale.version, "v2");
  assert.deepEqual(currentAfterStale.uploads, []);

  const deleteGpkg = join(fixture.scoutB, "rockdev-delete.gpkg");
  await writeFile(deleteGpkg, rawV2Gpkg, { flag: "wx" });
  runSqlite(
    deleteGpkg,
    `BEGIN IMMEDIATE;
DELETE FROM development_sites WHERE id = ${sqlLiteral(SITE_ID)};
UPDATE gpkg_contents
SET last_change = '2026-08-16T00:02:00.000Z'
WHERE table_name = 'development_sites';
COMMIT;`,
  );
  assert.equal(querySqlite(deleteGpkg, "SELECT count(*) FROM development_sites;"), "0");
  const deleteUpdated = [
    await uploadMetadata(GEOPACKAGE_FILE, deleteGpkg, CHUNKS.deletedGeopackage),
  ];
  const pushedV3 = await pushProject(http, {
    token: scoutB.token,
    namespace,
    projectName: PROJECT_NAME,
    baseVersion: "v2",
    added: [],
    updated: deleteUpdated,
    userAgent: "Topomare-Mergin-Acceptance/1 scout-b-delete",
  });
  assert.equal(pushedV3.version, "v3");

  const snapshotV3 = await projectSnapshot(
    http,
    scoutA.token,
    namespace,
    PROJECT_NAME,
    "v3",
  );
  const detailV3 = await projectVersion(http, scoutA.token, currentV0.id, "v3");
  assert.equal(detailV3.author, scoutB.username);
  assert.match(detailV3.user_agent ?? "", /scout-b-delete/u);
  assertExactChangedPaths(detailV3, "added", []);
  assertExactChangedPaths(detailV3, "updated", [GEOPACKAGE_FILE]);
  assertExactChangedPaths(detailV3, "removed", []);
  assertNoCompanion(snapshotV3, "exact v3");
  const rawV3Gpkg = await rawProjectFile(
    http,
    scoutA.token,
    namespace,
    PROJECT_NAME,
    "v3",
    GEOPACKAGE_FILE,
  );
  assertRawMatchesManifest(snapshotV3, GEOPACKAGE_FILE, rawV3Gpkg);
  const exactV3Gpkg = join(fixture.evidence, "rockdev-v3.gpkg");
  await writeFile(exactV3Gpkg, rawV3Gpkg, { flag: "wx" });
  assert.equal(querySqlite(exactV3Gpkg, "SELECT count(*) FROM development_sites;"), "0");
  const changesetV3 = await nativeChangeset(
    http,
    scoutA.token,
    namespace,
    PROJECT_NAME,
    "v3",
  );
  const siteDelete = tableChange(changesetV3, "development_sites", "delete");
  assertColumnChange(siteDelete, "id", "old", SITE_ID);

  const snapshotV1Again = await projectSnapshot(
    http,
    scoutA.token,
    namespace,
    PROJECT_NAME,
    "v1",
  );
  const detailV1Again = await projectVersion(http, scoutA.token, currentV0.id, "v1");
  assert.equal(manifestDigest(snapshotV1Again, detailV1Again), v1ManifestDigest);
  for (const [label, snapshot] of [
    ["v0", snapshotV0],
    ["v1", snapshotV1Again],
    ["v2", snapshotV2],
    ["v3", snapshotV3],
  ]) {
    assertNoCompanion(snapshot, `rechecked ${label}`);
  }

  const evidence = {
    schemaVersion: 1,
    source,
    compatibility: {
      declaredContainerTag: DECLARED_CONTAINER_TAG,
      reportedServerVersion: config.version,
      buildHash: config.build_hash,
      tagVersionMismatchObserved: config.version !== DECLARED_CONTAINER_TAG,
    },
    project: {
      id: currentV0.id,
      path: `${namespace}/${PROJECT_NAME}`,
      fieldSchemaVersion: FIELD_SCHEMA_VERSION,
      finalVersion: "v3",
    },
    attribution: {
      v1: scoutA.username,
      v2: scoutB.username,
      v3: scoutB.username,
    },
    exactVersionProofs: {
      v1ManifestSha256: v1ManifestDigest,
      v2ManifestSha256: manifestDigest(snapshotV2, detailV2),
      v3ManifestSha256: manifestDigest(snapshotV3, detailV3),
      v2GeopackageSha1: sha1(rawV2Gpkg),
      v2PhotoChangeKind: "ADDED",
      v2PhotoPreviousSha1: null,
      v2PhotoSha1: sha1(rawV2Photo),
      v2PhotoSha256: sha256(rawV2Photo),
      v3GeopackageSha1: sha1(rawV3Gpkg),
    },
    nativeChangesets: {
      scoutingVersion: "v2",
      scouting: changesetV2,
      deleteVersion: "v3",
      deletion: changesetV3,
    },
    stalePush: {
      submittedBaseVersion: "v1",
      currentVersion: "v2",
      rejectedWithVersionMismatch: true,
    },
    sourceDelete: {
      featureId: SITE_ID,
      sourceOperation: "DELETE",
      rockdevDispositionRequired: "QUARANTINE",
      authoritativeDeletionPerformedByHarness: false,
    },
    syntheticCompanion: {
      path: COMPANION_PATH,
      presentInAnyVersion: false,
      nativeGeoPackageExtractionProved: true,
    },
  };
  await writeFile(reportPath, `${JSON.stringify(evidence, null, 2)}\n`, {
    encoding: "utf8",
    flag: "wx",
  });

  process.stdout.write(`${JSON.stringify({ ok: true, reportPath, ...evidence })}\n`);
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : "unknown acceptance failure";
  process.stderr.write(`[mergin-acceptance] ${message}\n`);
  process.exitCode = 1;
});
