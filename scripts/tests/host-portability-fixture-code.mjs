// Synthetic-only code executed inside the reviewed RockDB test images. Never
// install this module as an application or use these credentials outside CI.
export const TOKENS = Object.freeze({
  source: "SyntheticRockdevSourceToken_0123456789abcdef",
  copy: "SyntheticCatalogCopyToken_0123456789abcdef",
  oidc: "SyntheticPlatformClientSecret_0123456789abcdef",
  evidence: "SyntheticRockdevEvidenceToken_0123456789abcdef",
});
export const PASSWORDS = Object.freeze(Object.fromEntries(
  ["bootstrap", "migrator", "api", "publisher", "reconciliation"].map((name) =>
    [name, `SyntheticRockDB_${name}_0123456789abcdef`]),
));

export const initializeCode = `
import { writeFile, chmod, chown } from 'node:fs/promises';
const passwords = ${JSON.stringify(PASSWORDS)};
const tokens = ${JSON.stringify(TOKENS)};
await chmod('/fixture-secrets', 0o755);
await chmod('/fixture-media', 0o700);
await chown('/fixture-media', 62011, 62011);
await chmod('/fixture-database', 0o700);
await chown('/fixture-database', 999, 999);
for (const [name, value] of Object.entries(passwords)) {
  await writeFile('/fixture-secrets/db-' + name, value, { mode: 0o444, flag: 'wx' });
}
for (const [name, uid, value] of [
  ['migrator-url', 62012, 'postgresql://rockdb_migrator:' + passwords.migrator + '@db:5432/rockdb'],
  ['api-url', 62006, 'postgresql://rockdb_api:' + passwords.api + '@db:5432/rockdb'],
  ['publisher-url', 62006, 'postgresql://rockdb_publisher:' + passwords.publisher + '@db:5432/rockdb'],
  ['api-oidc', 62006, tokens.oidc], ['api-evidence', 62006, tokens.evidence],
  ['api-copy', 62006, tokens.copy], ['media-copy', 62011, tokens.copy],
  ['media-source', 62011, tokens.source],
]) {
  const path = '/fixture-secrets/' + name;
  await writeFile(path, value, { mode: 0o600, flag: 'wx' });
  await chown(path, uid, uid);
}
`;

export const providerCode = `
import { createServer } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { canonicalJson, CatalogMediaCopyRequestV1Schema,
  RockdevCatalogSourceRequestV1Schema, RockdevCatalogSourceReceiptV1Schema }
  from '/app/packages/contracts/dist/index.js';
import { decodeImageEvidence } from '/app/packages/pixel-decoder/dist/index.js';
const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVQImWMQ1Y38D8IMMAYAM+YGaW/gw7sAAAAASUVORK5CYII=', 'base64');
const hash = (value) => createHash('sha256').update(value).digest('hex');
const decoded = await decodeImageEvidence(bytes, 100);
const digest = hash(bytes);
const copyRequest = CatalogMediaCopyRequestV1Schema.parse({
  schemaVersion: 1, requestId: randomUUID(), proposalId: randomUUID(), topoLocalRef: 'native-fixture',
  source: { kind: 'ROCKDEV_PHOTO', protectedPhotoId: randomUUID(), blobId: randomUUID(),
    sourceLocator: { kind: 'DIRECT_PROTECTED_UPLOAD', uploadId: randomUUID() },
    objectKey: 'protected/sha256/' + digest.slice(0, 2) + '/' + digest,
    sha256: digest, byteSize: bytes.length, ...decoded },
});
let received = 0, active = false, completed = 0, releaseSource;
createServer(async (request, response) => {
  const json = (status, value) => {
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(value));
  };
  try {
    if (request.method === 'GET' && request.url === '/fixture') return json(200, copyRequest);
    if (request.method === 'GET' && request.url === '/state') return json(200, { received, active, completed });
    if (request.method === 'POST' && request.url === '/release') {
      if (request.headers.authorization !== 'Bearer ${TOKENS.copy}') return json(401, { error: 'fixture_auth' });
      if (!active || !releaseSource) return json(409, { error: 'fixture_no_active_copy' });
      releaseSource(); return json(200, { released: true });
    }
    if (request.method !== 'POST' || request.url !== '/internal/v1/catalog-source/' + copyRequest.requestId)
      return json(404, { error: 'fixture_route_only' });
    if (request.headers.authorization !== 'Bearer ${TOKENS.source}') return json(401, { error: 'fixture_auth' });
    let body = '';
    for await (const chunk of request) {
      body += chunk.toString('utf8');
      if (body.length > 16384) throw new Error('fixture request too large');
    }
    const input = RockdevCatalogSourceRequestV1Schema.parse(JSON.parse(body));
    if (canonicalJson(input.copyRequest) !== canonicalJson(copyRequest)) return json(409, { error: 'fixture_conflict' });
    received++; active = true;
    // A bounded barrier proves both health probes occur during this source
    // fetch, independently of guest scheduling speed. Only the fixture control
    // token may release it after the controller has observed both responses.
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { releaseSource = undefined; reject(new Error('fixture_release_timeout')); }, 15000);
      releaseSource = () => { releaseSource = undefined; clearTimeout(timer); resolve(); };
    });
    const { sha256, byteSize, mimeType, width, height, canonicalPixelSha256, pixelDecoderSha256 } = copyRequest.source;
    const receiptBody = { schemaVersion: 1, contract: 'topomare.rockdev.catalog-source.v1',
      requestId: copyRequest.requestId, copyRequestSha256: hash(canonicalJson(copyRequest)),
      sourceObjectKey: copyRequest.source.objectKey, sha256, byteSize, mimeType,
      width, height, canonicalPixelSha256, pixelDecoderSha256, servedAt: new Date().toISOString() };
    const receipt = RockdevCatalogSourceReceiptV1Schema.parse({ ...receiptBody, receiptSha256: hash(canonicalJson(receiptBody)) });
    response.writeHead(200, { 'content-type': mimeType, 'content-length': bytes.length,
      'x-topomare-rockdev-source-receipt': Buffer.from(JSON.stringify(receipt)).toString('base64url') });
    response.end(bytes); active = false; completed++;
  } catch { active = false; json(500, { error: 'fixture_invalid' }); }
}).listen(3300, '0.0.0.0');
`;

export const databaseAssertions = `
SELECT 1 / CASE WHEN count(*) = 4 THEN 1 ELSE 0 END
 FROM pg_extension WHERE extname IN ('postgis', 'pgcrypto', 'pg_trgm', 'unaccent');
SELECT 1 / CASE WHEN count(*) = 3 THEN 1 ELSE 0 END FROM pg_roles
 WHERE rolname IN ('rockdb_api_read', 'rockdb_api_write', 'rockdb_reconciliation')
 AND NOT rolcanlogin AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole
 AND NOT rolreplication AND NOT rolbypassrls;
SELECT 1 / CASE WHEN count(*) = 4 THEN 1 ELSE 0 END FROM pg_roles
 WHERE rolname IN ('rockdb_migrator', 'rockdb_api', 'rockdb_publisher', 'rockdb_reconciliation_worker')
 AND rolcanlogin AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole
 AND NOT rolreplication AND NOT rolbypassrls;
SELECT 1 / CASE WHEN count(*) > 0 THEN 1 ELSE 0 END FROM rockdb.schema_migrations;
SELECT 1 / CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM pg_namespace WHERE nspname IN ('iam', 'rockdev');
SELECT 1 / CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM catalog.entities;
`;

// Run inside the real media image as its unprivileged runtime UID, against only
// the just-created synthetic volume. Checks both schema/hash contracts and the
// retained bytes; an HTTP 200 with a fabricated/partial receipt is insufficient.
export function ledgerAssertionsCode(request, receipt, verifierId) {
  return `
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { canonicalJson, CatalogMediaCopyRequestV1Schema, CatalogMediaCopyReceiptV1Schema }
  from '/app/packages/contracts/dist/index.js';
import { CatalogMediaStore } from '/app/services/media-gateway/dist/catalog-media-store.js';
import { decodeImageEvidence } from '/app/packages/pixel-decoder/dist/index.js';
const request = CatalogMediaCopyRequestV1Schema.parse(${JSON.stringify(request)});
const receivedReceipt = ${JSON.stringify(receipt)};
const verifierId = ${JSON.stringify(verifierId)};
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const store = new CatalogMediaStore('/var/lib/rockdb/catalog-media', 67108864, 25000000);
await store.initialize();
assert.equal(canonicalJson(await store.readRequest(request.requestId)), canonicalJson(request));
const retainedReceipt = await store.readReceipt(request.requestId);
const object = await store.inspectObject(request.source.sha256);
const pending = await store.listPendingRequests();
if (receivedReceipt === null) {
  assert.equal(retainedReceipt, undefined);
  assert.equal(object.state, 'ABSENT');
  assert.equal(pending.length, 1);
  assert.equal(canonicalJson(pending[0]), canonicalJson(request));
  process.stdout.write(JSON.stringify({ prepared: true, receiptAbsent: true, objectAbsent: true }));
} else {
  const receipt = CatalogMediaCopyReceiptV1Schema.parse(receivedReceipt);
  assert.equal(canonicalJson(retainedReceipt), canonicalJson(receipt));
  store.assertReceiptMatchesRequest(receipt, request, verifierId);
  const { receiptSha256, ...body } = receipt;
  assert.equal(receiptSha256, hash(canonicalJson(body)));
  assert.equal(receipt.requestSha256, hash(canonicalJson(request)));
  assert.equal(receipt.verifierId, verifierId);
  assert.ok(Math.abs(Date.now() - Date.parse(receipt.verifiedAt)) < 300000);
  assert.equal(object.state, 'PRESENT');
  assert.equal(hash(object.bytes), request.source.sha256);
  assert.equal(object.bytes.length, request.source.byteSize);
  const decoded = await decodeImageEvidence(object.bytes, 100);
  for (const field of ['mimeType', 'width', 'height', 'canonicalPixelSha256', 'pixelDecoderSha256']) {
    assert.equal(decoded[field], request.source[field]);
    assert.equal(receipt[field], decoded[field]);
  }
  assert.equal(pending.length, 0);
  assert.equal(await store.readLatestAttempt(request), undefined);
  process.stdout.write(JSON.stringify({ receiptSha256, requestSha256: receipt.requestSha256,
    physicalObjectSha256: hash(object.bytes), physicalObjectBytes: object.bytes.length,
    exactRetainedRequest: true, exactRetainedReceipt: true, pendingRequests: 0 }));
}
`;
}
