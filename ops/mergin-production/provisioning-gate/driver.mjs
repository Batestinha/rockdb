#!/usr/bin/env -S node --import=tsx

import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { createDatabasePool } from "../../../services/api/src/database.js";
import {
  MerginCe2025_7_3Adapter,
  MERGIN_CE_REPORTED_BUILD_HASH,
  MERGIN_CE_REPORTED_VERSION,
} from "../../../services/api/src/rockdev/mergin-ce-2025-7-3-adapter.js";
import { MerginCe2025_7_3HttpTransport } from "../../../services/api/src/rockdev/mergin-ce-2025-7-3-http-transport.js";
import { MerginPollerService } from "../../../services/api/src/rockdev/mergin-poller-service.js";
import { MerginReconciliationService } from "../../../services/api/src/rockdev/mergin-reconciliation-service.js";
import { createRockdevFieldV1GeoPackageExtractor } from "../../../services/api/src/rockdev/mergin-rockdev-field-v1-extractor.js";
import {
  MerginCe2025_7_3AuditDatabaseInventory,
  MerginCe2025_7_3ProvisioningTransport,
} from "../../../scripts/lib/mergin-provisioning.js";

const MAX_RESPONSE_BYTES = 32 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 30_000;
const PROBE_PATH = "sync-probe.txt";
const V1_BYTES = Buffer.from("topomare-writer-v1\n", "utf8");
const V2_BYTES = Buffer.from("topomare-writer-v2\n", "utf8");
const FORBIDDEN_READER_BYTES = Buffer.from("topomare-reader-forbidden\n", "utf8");
const READER_REVOCATION_REASON = "disposable gate reader membership revoked";
const READER_DISABLE_REASON = "disposable gate reader account disabled";
const PROJECT_DISABLE_REASON = "disposable gate project intake disabled";
const PROVISIONING_ACTIONS = Object.freeze([
  "rockdev.mergin.account.disabled",
  "rockdev.mergin.account.provisioned",
  "rockdev.mergin.membership.granted",
  "rockdev.mergin.membership.revoked",
  "rockdev.mergin.project.activated",
  "rockdev.mergin.project.disabled",
  "rockdev.mergin.project.registered",
]);

class GateError extends Error {
  constructor(message) {
    super(message);
    this.name = "GateError";
  }
}

function requiredEnvironment(name) {
  const value = process.env[name];
  if (typeof value !== "string" || value.length === 0 || value !== value.trim()) {
    throw new GateError(`${name} is required and must be trimmed`);
  }
  if (/[\u0000-\u001f\u007f]/u.test(value)) {
    throw new GateError(`${name} contains control characters`);
  }
  return value;
}

function canonicalUuid(value, label) {
  assert.match(
    value,
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
    `${label} must be a canonical UUIDv4`,
  );
  return value;
}

function opaqueUsername(userId) {
  return `tm-${userId.replaceAll("-", "")}`;
}

function parseOrigin(value) {
  const origin = new URL(value);
  const loopback = origin.hostname === "localhost" || /^127(?:\.\d{1,3}){3}$/u.test(origin.hostname);
  if (
    origin.protocol !== "http:" ||
    !loopback ||
    origin.username ||
    origin.password ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash
  ) {
    throw new GateError("MERGIN_GATE_ORIGIN must be a credential-free HTTP loopback origin");
  }
  return origin;
}

const operatorUserId = canonicalUuid(
  requiredEnvironment("MERGIN_GATE_OPERATOR_TOPOMARE_USER_ID"),
  "operator Topomare user ID",
);
const writerUserId = canonicalUuid(
  requiredEnvironment("MERGIN_GATE_WRITER_TOPOMARE_USER_ID"),
  "writer Topomare user ID",
);
const readerUserId = canonicalUuid(
  requiredEnvironment("MERGIN_GATE_READER_TOPOMARE_USER_ID"),
  "reader Topomare user ID",
);
const workspaceName = requiredEnvironment("MERGIN_GATE_WORKSPACE_NAME");
const projectName = requiredEnvironment("MERGIN_GATE_PROJECT_NAME");
const config = Object.freeze({
  origin: parseOrigin(requiredEnvironment("MERGIN_GATE_ORIGIN")),
  providerNamespace: requiredEnvironment("MERGIN_GATE_PROVIDER_NAMESPACE"),
  workspaceName,
  projectName,
  localProjectId: requiredEnvironment("MERGIN_GATE_LOCAL_PROJECT_ID"),
  operatorUserId,
  writerUserId,
  readerUserId,
  writerUsername: opaqueUsername(writerUserId),
  readerUsername: opaqueUsername(readerUserId),
  projectPath: `${workspaceName}/${projectName}`,
  databaseCredentialFile: requiredEnvironment("MERGIN_GATE_DATABASE_CREDENTIAL_FILE"),
  workerDatabaseCredentialFile: requiredEnvironment(
    "MERGIN_GATE_WORKER_DATABASE_CREDENTIAL_FILE",
  ),
  ceAuditDatabaseCredentialFile: requiredEnvironment(
    "MERGIN_GATE_CE_AUDIT_DATABASE_CREDENTIAL_FILE",
  ),
  operatorCredentialFile: requiredEnvironment("MERGIN_GATE_OPERATOR_CREDENTIAL_FILE"),
  writerCredentialFile: requiredEnvironment("MERGIN_GATE_WRITER_CREDENTIAL_FILE"),
  readerCredentialFile: requiredEnvironment("MERGIN_GATE_READER_CREDENTIAL_FILE"),
});

async function readCredential(path, expectedKeys, numericKeys = []) {
  if (!path.startsWith("/")) throw new GateError("gate credential paths must be absolute");
  const metadata = await lstat(path);
  if (!metadata.isFile() || metadata.isSymbolicLink() || (metadata.mode & 0o777) !== 0o600) {
    throw new GateError("gate credential files must be regular non-symlinks with mode 0600");
  }
  let value;
  try {
    value = JSON.parse(await readFile(path, "utf8"));
  } catch {
    throw new GateError("gate credential JSON is invalid");
  }
  if (value === null || Array.isArray(value) || typeof value !== "object") {
    throw new GateError("gate credential JSON must be an object");
  }
  assert.deepEqual(Object.keys(value).sort(), [...expectedKeys].sort());
  for (const key of expectedKeys) {
    if (numericKeys.includes(key)) {
      if (!Number.isInteger(value[key]) || value[key] <= 0) {
        throw new GateError("gate credential JSON contains an invalid numeric value");
      }
    } else if (typeof value[key] !== "string" || value[key].length === 0) {
      throw new GateError("gate credential JSON contains an invalid value");
    }
  }
  return value;
}

async function credentials() {
  const [database, workerDatabase, ceAuditDatabase, operator, writer, reader] = await Promise.all([
    readCredential(config.databaseCredentialFile, ["databaseUrl"]),
    readCredential(config.workerDatabaseCredentialFile, ["databaseUrl"]),
    readCredential(
      config.ceAuditDatabaseCredentialFile,
      [
        "databaseUrl",
        "expectedDatabase",
        "expectedUser",
        "expectedServerAddress",
        "expectedServerPort",
      ],
      ["expectedServerPort"],
    ),
    readCredential(config.operatorCredentialFile, ["login", "password"]),
    readCredential(config.writerCredentialFile, ["password"]),
    readCredential(config.readerCredentialFile, ["password"]),
  ]);
  return {
    databaseUrl: database.databaseUrl,
    workerDatabaseUrl: workerDatabase.databaseUrl,
    ceAuditDatabase,
    operator,
    writer: { login: config.writerUsername, password: writer.password },
    reader: { login: config.readerUsername, password: reader.password },
  };
}

async function readCeAuditSnapshot(credential) {
  const pool = createDatabasePool(credential.databaseUrl);
  try {
    return await new MerginCe2025_7_3AuditDatabaseInventory(pool, credential).readSnapshot();
  } finally {
    await pool.end();
  }
}

function encodedPath(...segments) {
  return segments.map((segment) => encodeURIComponent(segment)).join("/");
}

function sha1(bytes) {
  return createHash("sha1").update(bytes).digest("hex");
}

async function responseBytes(response, label) {
  const declared = response.headers.get("content-length");
  if (declared !== null) {
    const length = Number(declared);
    if (!Number.isSafeInteger(length) || length < 0 || length > MAX_RESPONSE_BYTES) {
      await response.body?.cancel();
      throw new GateError(`${label} returned an invalid content length`);
    }
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.byteLength > MAX_RESPONSE_BYTES) {
    throw new GateError(`${label} exceeded the response limit`);
  }
  return bytes;
}

function httpClient() {
  async function request(path, options = {}) {
    const {
      method = "GET",
      token,
      body,
      expectedStatus = 200,
      label = path,
      userAgent = "Topomare-Mergin-Provisioning-Gate/1",
    } = options;
    const headers = new Headers({ accept: "application/json", "user-agent": userAgent });
    if (token) headers.set("authorization", `Bearer ${token}`);
    let requestBody;
    if (Buffer.isBuffer(body)) {
      headers.set("content-type", "application/octet-stream");
      requestBody = body;
    } else if (body !== undefined) {
      headers.set("content-type", "application/json");
      requestBody = JSON.stringify(body);
    }
    let response;
    try {
      response = await fetch(new URL(path, config.origin), {
        method,
        headers,
        body: requestBody,
        redirect: "error",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new GateError(`${label} request failed`);
    }
    const bytes = await responseBytes(response, label);
    const expected = Array.isArray(expectedStatus) ? expectedStatus : [expectedStatus];
    if (!expected.includes(response.status)) {
      throw new GateError(`${label} returned unexpected HTTP ${String(response.status)}`);
    }
    return { bytes, headers: response.headers, status: response.status };
  }

  async function json(path, options = {}) {
    const result = await request(path, options);
    const contentType = result.headers.get("content-type")?.split(";", 1)[0]?.trim();
    if (contentType !== "application/json") {
      throw new GateError(`${options.label ?? path} did not return JSON`);
    }
    try {
      return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(result.bytes));
    } catch {
      throw new GateError(`${options.label ?? path} returned invalid JSON`);
    }
  }
  return { json, request };
}

async function login(http, credential, label, expectedUsername = credential.login) {
  const value = await http.json("v1/auth/login", {
    method: "POST",
    body: credential,
    label: `${label} login`,
  });
  assert.equal(value.username, expectedUsername, `${label} username`);
  assert.ok(Number.isSafeInteger(value.id) && value.id > 0, `${label} numeric ID`);
  assert.equal(typeof value.email, "string", `${label} email`);
  assert.equal(typeof value.session?.token, "string", `${label} bearer token`);
  assert.ok(value.session.token.length > 0, `${label} bearer token must be nonempty`);
  return { id: value.id, username: value.username, email: value.email, token: value.session.token };
}

async function expectLoginDenied(http, credential, label) {
  await http.request("v1/auth/login", {
    method: "POST",
    body: credential,
    expectedStatus: 401,
    label: `${label} rejected login`,
  });
}

async function projectSnapshot(http, token, version) {
  const suffix = version === undefined ? "" : `?version=${encodeURIComponent(version)}`;
  return http.json(
    `v1/project/${encodedPath(config.workspaceName, config.projectName)}${suffix}`,
    { token, label: version === undefined ? "current project" : `${version} project` },
  );
}

async function versionDetail(http, token, projectId, version) {
  return http.json(`v1/project/version/${encodedPath(projectId, version)}`, {
    token,
    label: `${version} history`,
  });
}

async function rawProbe(http, token, version) {
  const query = new URLSearchParams({ file: PROBE_PATH, version });
  return (
    await http.request(
      `v1/project/raw/${encodedPath(config.workspaceName, config.projectName)}?${query.toString()}`,
      { token, label: `${version} raw probe` },
    )
  ).bytes;
}

function descriptor(bytes, chunkId) {
  return { path: PROBE_PATH, checksum: sha1(bytes), size: bytes.byteLength, chunks: [chunkId] };
}

async function pushProbe(http, token, baseVersion, bytes, kind, actorLabel) {
  const chunkId = randomUUID();
  const file = descriptor(bytes, chunkId);
  const changes = { added: [], updated: [], removed: [] };
  changes[kind].push(file);
  const started = await http.json(
    `v1/project/push/${encodedPath(config.workspaceName, config.projectName)}`,
    {
      method: "POST",
      token,
      body: { version: baseVersion, changes },
      label: `${actorLabel} start push from ${baseVersion}`,
      userAgent: `Topomare-Mergin-Provisioning-Gate/1 ${actorLabel}`,
    },
  );
  assert.match(started.transaction, /^[0-9a-f-]{36}$/u, "push transaction UUID");
  const uploaded = await http.json(
    `v1/project/push/chunk/${encodedPath(started.transaction, chunkId)}`,
    {
      method: "POST",
      token,
      body: bytes,
      label: `${actorLabel} upload probe`,
      userAgent: `Topomare-Mergin-Provisioning-Gate/1 ${actorLabel}`,
    },
  );
  assert.equal(uploaded.size, bytes.byteLength);
  assert.equal(uploaded.checksum, sha1(bytes));
  return http.json(`v1/project/push/finish/${encodeURIComponent(started.transaction)}`, {
    method: "POST",
    token,
    label: `${actorLabel} finish push from ${baseVersion}`,
    userAgent: `Topomare-Mergin-Provisioning-Gate/1 ${actorLabel}`,
  });
}

async function denyReaderPush(http, token) {
  const chunkId = randomUUID();
  await http.request(`v1/project/push/${encodedPath(config.workspaceName, config.projectName)}`, {
    method: "POST",
    token,
    expectedStatus: 403,
    label: "reader push denial",
    body: {
      version: "v1",
      changes: {
        added: [],
        updated: [descriptor(FORBIDDEN_READER_BYTES, chunkId)],
        removed: [],
      },
    },
    userAgent: "Topomare-Mergin-Provisioning-Gate/1 reader-denied",
  });
}

async function adminUser(http, operatorToken, username) {
  return http.json(`app/admin/user/${encodeURIComponent(username)}`, {
    token: operatorToken,
    label: `admin identity ${username}`,
  });
}

async function collaborators(http, operatorToken, projectId) {
  const value = await http.json(
    `v2/projects/${encodeURIComponent(projectId)}/collaborators`,
    { token: operatorToken, label: "project collaborators" },
  );
  assert.ok(Array.isArray(value), "collaborators response must be an array");
  return value;
}

function assertProject(project, expectedVersion, operatorId) {
  assert.match(project.id, /^[0-9a-f-]{36}$/u);
  assert.equal(project.name, config.projectName);
  assert.equal(project.namespace, config.workspaceName);
  assert.equal(project.version, expectedVersion);
  assert.equal(project.creator, operatorId);
  assert.equal(project.access?.public, false);
}

function assertMembers(members, expected) {
  assert.equal(members.length, expected.length, "exact collaborator count");
  for (const wanted of expected) {
    const matches = members.filter((member) => member.username === wanted.username);
    assert.equal(matches.length, 1, `exact collaborator ${wanted.username}`);
    const member = matches[0];
    assert.equal(member.id, wanted.id);
    assert.equal(member.workspace_role, wanted.workspaceRole);
    assert.equal(member.project_role, wanted.projectRole);
    assert.equal(member.role, wanted.effectiveRole);
  }
}

async function readPollState(pool) {
  const result = await pool.query(
    `SELECT project.last_reconciled_version::text AS cursor,
            (SELECT count(*)::text FROM rockdev.intake_batches WHERE project_id = $1) AS batches,
            (SELECT count(*)::text FROM rockdev.mergin_poll_attempts WHERE project_id = $1) AS attempts
     FROM rockdev.mergin_projects AS project
     WHERE project.id = $1`,
    [config.localProjectId],
  );
  assert.equal(result.rows.length, 1, "registered project poll state");
  return result.rows[0];
}

async function readPollAttemptEvidence(pool) {
  const result = await pool.query(
    `SELECT requested_version::text, outcome::text, error_kind, error_code
     FROM rockdev.mergin_poll_attempts
     WHERE project_id = $1
     ORDER BY started_at, id`,
    [config.localProjectId],
  );
  return result.rows;
}

async function runRealPoller(databaseUrl, writerCredential) {
  const pool = createDatabasePool(databaseUrl);
  try {
    const authority = await pool.query(
      `SELECT current_user, current_database() AS current_database`,
    );
    assert.deepEqual(authority.rows, [{
      current_user: "topomare_mergin_worker",
      current_database: "topomare",
    }], "poller must use only the dedicated Mergin worker database role");
    const transport = new MerginCe2025_7_3HttpTransport({
      baseUrl: config.origin,
      providerNamespace: config.providerNamespace,
      readCredential: async () => writerCredential,
      extractGeoPackage: createRockdevFieldV1GeoPackageExtractor(),
    });
    const reconciler = new MerginReconciliationService(
      pool,
      new MerginCe2025_7_3Adapter(transport),
    );
    const poller = new MerginPollerService(pool, reconciler, {
      providerNamespace: config.providerNamespace,
      workerInstanceId: "mergin-provisioning-gate",
      maxProjectsPerCycle: 10,
      maxVersionsPerProject: 10,
    });
    const before = await readPollState(pool);
    const cycle = await poller.runCycle(randomUUID());
    const after = await readPollState(pool);
    const attempts = await readPollAttemptEvidence(pool);
    return { pool, before, cycle, after, attempts };
  } catch (error) {
    await pool.end();
    throw error;
  }
}

async function preflight(input) {
  const transport = new MerginCe2025_7_3ProvisioningTransport({
    merginOrigin: config.origin.toString(),
  });
  const operator = await transport.prepareOperator({
    credential: input.operator,
    workspaceName: config.workspaceName,
  });
  const http = httpClient();
  const compatibility = await http.json("config", { label: "CE compatibility" });
  assert.equal(compatibility.server_type, "ce");
  assert.equal(compatibility.version, MERGIN_CE_REPORTED_VERSION);
  assert.equal(compatibility.build_hash, MERGIN_CE_REPORTED_BUILD_HASH);
  assert.equal(compatibility.server_configured, true);
  assert.equal(compatibility.user_self_registration, false);
  const auditSnapshot = await readCeAuditSnapshot(input.ceAuditDatabase);
  assert.equal(auditSnapshot.allAccounts.length, 1, "fresh CE all-account inventory");
  assert.deepEqual(
    auditSnapshot.allAccounts,
    auditSnapshot.activeAdmins,
    "fresh CE must contain only the exact active operator account",
  );
  assert.deepEqual(auditSnapshot.managedAccounts, [], "fresh CE managed-account inventory");
  assert.deepEqual(auditSnapshot.projects, [], "fresh CE project inventory");
  assert.deepEqual(auditSnapshot.directAcls, [], "fresh CE direct-ACL inventory");
  assert.equal(auditSnapshot.activeAdmins.length, 1, "fresh CE active-admin inventory");
  assert.equal(auditSnapshot.activeAdmins[0]?.upstream_user_id, operator.upstreamUserId);
  assert.equal(auditSnapshot.activeAdmins[0]?.username, operator.username);
  assert.equal(auditSnapshot.activeAdmins[0]?.active, true);
  assert.equal(auditSnapshot.activeAdmins[0]?.is_admin, true);
  return {
    mode: "preflight",
    compatibility: {
      edition: compatibility.server_type,
      reportedVersion: compatibility.version,
      buildHash: compatibility.build_hash,
    },
    operator: { upstreamUserId: operator.upstreamUserId, username: operator.username },
    workspace: { id: operator.workspaceId, name: config.workspaceName },
    ceAudit: {
      allAccounts: auditSnapshot.allAccounts.length,
      managedAccounts: auditSnapshot.managedAccounts.length,
      activeAdmins: auditSnapshot.activeAdmins.length,
      projects: auditSnapshot.projects.length,
      directAcls: auditSnapshot.directAcls.length,
    },
  };
}

async function baselinePoll(input) {
  const result = await runRealPoller(input.workerDatabaseUrl, input.writer);
  try {
    assert.equal(result.before.cursor, "-1");
    assert.equal(result.cycle.selectedProjects, 1);
    assert.equal(result.cycle.projectResults.length, 1);
    assert.equal(result.cycle.projectResults[0]?.projectId, config.localProjectId);
    assert.equal(
      result.cycle.projectResults[0]?.status,
      "UP_TO_DATE",
      `baseline poll attempts: ${JSON.stringify(result.attempts)}`,
    );
    assert.equal(result.after.cursor, "0");
    assert.equal(Number(result.after.batches), Number(result.before.batches) + 1);
    assert.equal(Number(result.after.attempts), Number(result.before.attempts) + 2);
    const baseline = await result.pool.query(
      `SELECT provenance_kind::text, project_version::text, actor_user_id::text, outcome::text
       FROM rockdev.intake_batches
       WHERE project_id = $1 AND project_version = 0`,
      [config.localProjectId],
    );
    assert.deepEqual(baseline.rows, [
      {
        provenance_kind: "MERGIN_NATIVE_EMPTY_V0",
        project_version: "0",
        actor_user_id: config.operatorUserId,
        outcome: "APPLIED",
      },
    ]);
    return {
      mode: "baseline-poll",
      before: result.before,
      cycle: result.cycle,
      after: result.after,
      attempts: result.attempts,
      nativeV0: baseline.rows[0],
    };
  } finally {
    await result.pool.end();
  }
}

async function access(input) {
  const http = httpClient();
  const [operator, writer, reader] = await Promise.all([
    login(http, input.operator, "operator"),
    login(http, input.writer, "writer", config.writerUsername),
    login(http, input.reader, "reader", config.readerUsername),
  ]);
  const [writerAdmin, readerAdmin] = await Promise.all([
    adminUser(http, operator.token, config.writerUsername),
    adminUser(http, operator.token, config.readerUsername),
  ]);
  assert.equal(writerAdmin.id, writer.id);
  assert.equal(writerAdmin.active, true);
  assert.equal(writerAdmin.is_admin, false);
  assert.equal(readerAdmin.id, reader.id);
  assert.equal(readerAdmin.active, true);
  assert.equal(readerAdmin.is_admin, false);

  const v0 = await projectSnapshot(http, operator.token);
  assertProject(v0, "v0", operator.id);
  assert.deepEqual(v0.files, []);
  const members = await collaborators(http, operator.token, v0.id);
  assertMembers(members, [
    { id: operator.id, username: operator.username, workspaceRole: "owner", projectRole: null, effectiveRole: "owner" },
    { id: writer.id, username: writer.username, workspaceRole: "guest", projectRole: "writer", effectiveRole: "writer" },
    { id: reader.id, username: reader.username, workspaceRole: "guest", projectRole: "reader", effectiveRole: "reader" },
  ]);

  const pushed = await pushProbe(http, writer.token, "v0", V1_BYTES, "added", "writer-v1");
  assert.equal(pushed.version, "v1");
  const history = await versionDetail(http, writer.token, v0.id, "v1");
  assert.equal(history.author, config.writerUsername);
  const readerV1 = await projectSnapshot(http, reader.token, "v1");
  assertProject(readerV1, "v1", operator.id);
  assert.deepEqual(await rawProbe(http, reader.token, "v1"), V1_BYTES);
  await denyReaderPush(http, reader.token);
  const unchanged = await projectSnapshot(http, operator.token);
  assertProject(unchanged, "v1", operator.id);
  assert.deepEqual(unchanged.uploads ?? [], []);

  return {
    mode: "access",
    accounts: {
      writer: { upstreamUserId: writer.id, username: writer.username, role: "writer" },
      reader: { upstreamUserId: reader.id, username: reader.username, role: "reader" },
    },
    project: { upstreamProjectId: v0.id, path: config.projectPath, version: "v1", public: false },
    immutableAuthor: history.author,
    reader: { login: "accepted", downloadSha1: sha1(V1_BYTES), pushStatus: 403 },
  };
}

async function revoked(input) {
  const http = httpClient();
  const [operator, writer, reader] = await Promise.all([
    login(http, input.operator, "operator"),
    login(http, input.writer, "writer", config.writerUsername),
    login(http, input.reader, "revoked reader", config.readerUsername),
  ]);
  const project = await projectSnapshot(http, operator.token);
  assertProject(project, "v1", operator.id);
  await http.request(`v1/project/${encodedPath(config.workspaceName, config.projectName)}`, {
    token: reader.token,
    expectedStatus: 403,
    label: "revoked reader project access",
  });
  const writerProject = await projectSnapshot(http, writer.token);
  assertProject(writerProject, "v1", operator.id);
  assertMembers(await collaborators(http, operator.token, project.id), [
    { id: operator.id, username: operator.username, workspaceRole: "owner", projectRole: null, effectiveRole: "owner" },
    { id: writer.id, username: writer.username, workspaceRole: "guest", projectRole: "writer", effectiveRole: "writer" },
  ]);
  return {
    mode: "revoked",
    reader: { login: "accepted", projectAccessStatus: 403 },
    writer: { projectAccess: "accepted" },
    collaboratorCount: 2,
  };
}

async function disabledAccount(input) {
  const http = httpClient();
  await expectLoginDenied(http, input.reader, "disabled reader");
  const [operator, writer] = await Promise.all([
    login(http, input.operator, "operator"),
    login(http, input.writer, "writer", config.writerUsername),
  ]);
  const readerAdmin = await adminUser(http, operator.token, config.readerUsername);
  assert.equal(readerAdmin.active, false);
  assert.equal(readerAdmin.is_admin, false);
  const before = await projectSnapshot(http, writer.token);
  assertProject(before, "v1", operator.id);
  const pushed = await pushProbe(http, writer.token, "v1", V2_BYTES, "updated", "writer-v2");
  assert.equal(pushed.version, "v2");
  const history = await versionDetail(http, writer.token, before.id, "v2");
  assert.equal(history.author, config.writerUsername);
  assert.deepEqual(await rawProbe(http, writer.token, "v2"), V2_BYTES);
  return {
    mode: "disabled-account",
    reader: { active: false, loginStatus: 401 },
    writer: { syncVersion: "v2", immutableAuthor: history.author, probeSha1: sha1(V2_BYTES) },
  };
}

async function disabledProject(input) {
  const http = httpClient();
  const writer = await login(http, input.writer, "writer", config.writerUsername);
  const upstream = await projectSnapshot(http, writer.token);
  assert.equal(upstream.version, "v2");
  const result = await runRealPoller(input.workerDatabaseUrl, input.writer);
  try {
    assert.equal(result.before.cursor, "0");
    assert.equal(result.cycle.selectedProjects, 0);
    assert.deepEqual(result.cycle.projectResults, []);
    assert.deepEqual(result.after, result.before);
    return {
      mode: "disabled-project",
      upstreamVersion: upstream.version,
      cursor: result.after.cursor,
      cycle: result.cycle,
      unchangedEvidence: {
        intakeBatches: result.after.batches,
        pollAttempts: result.after.attempts,
      },
    };
  } finally {
    await result.pool.end();
  }
}

function actionCounts(events) {
  const counts = Object.fromEntries(PROVISIONING_ACTIONS.map((action) => [action, 0]));
  for (const event of events) {
    assert.ok(Object.hasOwn(counts, event.action), `unexpected provisioning audit ${event.action}`);
    counts[event.action] += 1;
  }
  return counts;
}

async function finalEvidence(input) {
  const http = httpClient();
  const operator = await login(http, input.operator, "operator");
  const writer = await login(http, input.writer, "writer", config.writerUsername);
  await expectLoginDenied(http, input.reader, "disabled reader");
  const [writerAdmin, readerAdmin, project] = await Promise.all([
    adminUser(http, operator.token, config.writerUsername),
    adminUser(http, operator.token, config.readerUsername),
    projectSnapshot(http, operator.token),
  ]);
  assertProject(project, "v2", operator.id);
  const members = await collaborators(http, operator.token, project.id);
  assertMembers(members, [
    { id: operator.id, username: operator.username, workspaceRole: "owner", projectRole: null, effectiveRole: "owner" },
    { id: writer.id, username: writer.username, workspaceRole: "guest", projectRole: "writer", effectiveRole: "writer" },
  ]);
  const [v1, v2] = await Promise.all([
    versionDetail(http, operator.token, project.id, "v1"),
    versionDetail(http, operator.token, project.id, "v2"),
  ]);
  assert.equal(v1.author, config.writerUsername);
  assert.equal(v2.author, config.writerUsername);
  const ceSnapshot = await readCeAuditSnapshot(input.ceAuditDatabase);

  const pool = createDatabasePool(input.databaseUrl);
  try {
    const [accountsResult, projectResult, membershipsResult, auditsResult] =
      await Promise.all([
        pool.query(
          `SELECT user_id::text, upstream_user_id::text, mergin_username,
                  active, revocation_reason,
                  provisioning_audit_event_id::text,
                  revocation_audit_event_id::text
           FROM rockdev.mergin_account_projections
           WHERE provider_namespace = $1
           ORDER BY user_id::text`,
          [config.providerNamespace],
        ),
        pool.query(
          `SELECT id, upstream_project_id::text, project_path, enabled,
                  disable_reason, last_reconciled_version::text,
                  registration_audit_event_id::text,
                  activation_audit_event_id::text,
                  disable_audit_event_id::text
           FROM rockdev.mergin_projects WHERE id = $1`,
          [config.localProjectId],
        ),
        pool.query(
          `SELECT user_id::text, upstream_user_id::text, mergin_username,
                  role, active, revocation_reason,
                  grant_audit_event_id::text,
                  revocation_audit_event_id::text
           FROM rockdev.mergin_project_memberships
           WHERE project_id = $1 ORDER BY user_id::text`,
          [config.localProjectId],
        ),
        pool.query(
          `SELECT id::text, actor_user_id::text, action, target_type, target_id, detail
           FROM audit.events
           WHERE action = ANY($1::text[])
             AND (
               target_id = $2 OR target_id = $3 OR target_id = $4
               OR target_id LIKE $2 || ':%'
             )
           ORDER BY id`,
          [PROVISIONING_ACTIONS, config.localProjectId, config.writerUserId, config.readerUserId],
        ),
      ]);
    assert.equal(accountsResult.rows.length, 2);
    assert.equal(projectResult.rows.length, 1);
    assert.equal(membershipsResult.rows.length, 2);
    assert.equal(auditsResult.rows.length, 9);
    const accounts = new Map(accountsResult.rows.map((row) => [row.user_id, row]));
    const memberships = new Map(membershipsResult.rows.map((row) => [row.user_id, row]));
    const writerAccount = accounts.get(config.writerUserId);
    const readerAccount = accounts.get(config.readerUserId);
    const writerMembership = memberships.get(config.writerUserId);
    const readerMembership = memberships.get(config.readerUserId);
    const databaseProject = projectResult.rows[0];
    assert.ok(writerAccount && readerAccount && writerMembership && readerMembership);
    assert.equal(writerAccount.upstream_user_id, String(writerAdmin.id));
    assert.equal(writerAccount.mergin_username, config.writerUsername);
    assert.equal(writerAccount.active, true);
    assert.equal(writerAccount.revocation_reason, null);
    assert.equal(readerAccount.upstream_user_id, String(readerAdmin.id));
    assert.equal(readerAccount.mergin_username, config.readerUsername);
    assert.equal(readerAccount.active, false);
    assert.equal(readerAccount.revocation_reason, READER_DISABLE_REASON);
    assert.equal(writerMembership.upstream_user_id, String(writerAdmin.id));
    assert.equal(writerMembership.mergin_username, config.writerUsername);
    assert.equal(writerMembership.role, "writer");
    assert.equal(writerMembership.active, true);
    assert.equal(readerMembership.upstream_user_id, String(readerAdmin.id));
    assert.equal(readerMembership.mergin_username, config.readerUsername);
    assert.equal(readerMembership.role, "reader");
    assert.equal(readerMembership.active, false);
    assert.equal(readerMembership.revocation_reason, READER_REVOCATION_REASON);
    assert.equal(databaseProject.upstream_project_id, project.id);
    assert.equal(databaseProject.project_path, config.projectPath);
    assert.equal(databaseProject.enabled, false);
    assert.equal(databaseProject.disable_reason, PROJECT_DISABLE_REASON);
    assert.equal(databaseProject.last_reconciled_version, "0");

    assert.deepEqual(
      ceSnapshot.activeAdmins.map((account) => ({
        id: account.upstream_user_id,
        username: account.username,
        active: account.active,
        isAdmin: account.is_admin,
      })),
      [{ id: operator.id, username: operator.username, active: true, isAdmin: true }],
      "exact active CE administrator inventory",
    );
    const allAccounts = new Map(
      ceSnapshot.allAccounts.map((account) => [account.username, account]),
    );
    assert.equal(allAccounts.size, 3, "exact complete CE account inventory");
    assert.deepEqual(allAccounts.get(operator.username), {
      upstream_user_id: operator.id,
      username: operator.username,
      email: operator.email,
      active: true,
      is_admin: true,
    });
    assert.deepEqual(allAccounts.get(config.writerUsername), {
      upstream_user_id: writerAdmin.id,
      username: config.writerUsername,
      email: writerAdmin.email,
      active: true,
      is_admin: false,
    });
    assert.deepEqual(allAccounts.get(config.readerUsername), {
      upstream_user_id: readerAdmin.id,
      username: config.readerUsername,
      email: readerAdmin.email,
      active: false,
      is_admin: false,
    });
    const managedAccounts = new Map(
      ceSnapshot.managedAccounts.map((account) => [account.username, account]),
    );
    assert.equal(managedAccounts.size, 2, "exact managed CE account inventory");
    assert.deepEqual(managedAccounts.get(config.writerUsername), {
      upstream_user_id: writerAdmin.id,
      username: config.writerUsername,
      email: writerAdmin.email,
      active: true,
      is_admin: false,
    });
    assert.deepEqual(managedAccounts.get(config.readerUsername), {
      upstream_user_id: readerAdmin.id,
      username: config.readerUsername,
      email: readerAdmin.email,
      active: false,
      is_admin: false,
    });
    assert.deepEqual(ceSnapshot.projects, [{
      upstream_project_id: project.id,
      name: config.projectName,
      workspace_id: 1,
      creator_id: operator.id,
      creator_username: operator.username,
      latest_version: 2,
      public: false,
      removed: false,
      storage_present: true,
    }], "exact CE project inventory");
    const directAcls = [...ceSnapshot.directAcls].sort(
      (left, right) => left.upstream_user_id - right.upstream_user_id,
    );
    const expectedAcls = [
      {
        upstream_project_id: project.id,
        upstream_user_id: writerAdmin.id,
        username: config.writerUsername,
        email: writerAdmin.email,
        user_active: true,
        user_is_admin: false,
        direct_project_role: "writer",
      },
    ].sort((left, right) => left.upstream_user_id - right.upstream_user_id);
    assert.deepEqual(directAcls, expectedAcls, "exact CE direct ACL inventory including inactive users");

    const evidenceIds = [
      writerAccount.provisioning_audit_event_id,
      readerAccount.provisioning_audit_event_id,
      readerAccount.revocation_audit_event_id,
      databaseProject.registration_audit_event_id,
      databaseProject.activation_audit_event_id,
      databaseProject.disable_audit_event_id,
      writerMembership.grant_audit_event_id,
      readerMembership.grant_audit_event_id,
      readerMembership.revocation_audit_event_id,
    ];
    assert.equal(new Set(evidenceIds).size, 9);
    assert.deepEqual(
      [...evidenceIds].sort((left, right) => Number(left) - Number(right)),
      auditsResult.rows.map((row) => row.id),
    );
    for (const event of auditsResult.rows) {
      assert.equal(event.actor_user_id, config.operatorUserId);
    }
    const counts = actionCounts(auditsResult.rows);
    assert.deepEqual(counts, {
      "rockdev.mergin.account.disabled": 1,
      "rockdev.mergin.account.provisioned": 2,
      "rockdev.mergin.membership.granted": 2,
      "rockdev.mergin.membership.revoked": 1,
      "rockdev.mergin.project.activated": 1,
      "rockdev.mergin.project.disabled": 1,
      "rockdev.mergin.project.registered": 1,
    });
    return {
      mode: "final",
      accounts: accountsResult.rows,
      project: databaseProject,
      memberships: membershipsResult.rows,
      upstream: {
        accountIds: {
          writer: String(writerAdmin.id),
          reader: String(readerAdmin.id),
        },
        projectId: project.id,
        projectVersion: project.version,
        collaborators: members.map((member) => ({
          id: member.id,
          username: member.username,
          workspaceRole: member.workspace_role,
          projectRole: member.project_role,
        })),
        immutableAuthors: { v1: v1.author, v2: v2.author },
        auditInventory: {
          allAccountCount: ceSnapshot.allAccounts.length,
          managedAccountCount: ceSnapshot.managedAccounts.length,
          activeAdminCount: ceSnapshot.activeAdmins.length,
          projectCount: ceSnapshot.projects.length,
          directAclCount: ceSnapshot.directAcls.length,
        },
      },
      provisioningAudits: auditsResult.rows,
      provisioningAuditCounts: counts,
    };
  } finally {
    await pool.end();
  }
}

async function main() {
  const mode = process.argv[2];
  if (![
    "preflight",
    "baseline-poll",
    "access",
    "revoked",
    "disabled-account",
    "disabled-project",
    "final",
  ].includes(mode)) {
    throw new GateError(
      "usage: driver.mjs preflight|baseline-poll|access|revoked|disabled-account|disabled-project|final",
    );
  }
  const input = await credentials();
  const handlers = {
    preflight,
    "baseline-poll": baselinePoll,
    access,
    revoked,
    "disabled-account": disabledAccount,
    "disabled-project": disabledProject,
    final: finalEvidence,
  };
  const result = await handlers[mode](input);
  process.stdout.write(`${JSON.stringify({ schemaVersion: 1, ...result })}\n`);
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : "unknown gate failure";
  process.stderr.write(`[mergin-provisioning-gate] ${message}\n`);
  process.exitCode = 1;
});
