import { createHash, randomUUID } from "node:crypto";
import { chmod, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalJson, type CatalogMediaCopyRequestV1 } from "@topomare/rockdb-contracts";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { HttpCatalogMediaObjectImporter } from "../../services/api/src/catalog-media-object-importer.js";
import { runCatalogCopyBatch } from "../../services/media-gateway/src/catalog-copy-worker.js";
import { CatalogMediaStore } from "../../services/media-gateway/src/catalog-media-store.js";
import * as decoder from "../../services/media-gateway/src/decoder.js";
import { HttpRockdevSourceClient } from "../../services/media-gateway/src/rockdev-source-client.js";
import { createMediaGatewayServer } from "../../services/media-gateway/src/server.js";
import { catalogCopyFixture } from "../../services/media-gateway/test/fixtures/catalog-copy.js";

const COPY_TOKEN = "synthetic-copy-token-with-at-least-thirty-two-bytes";
const SOURCE_TOKEN = "synthetic-source-token-with-at-least-thirty-two-bytes";
const VERIFIER = "rockdb-media/synthetic-queue-integration";
const START = Date.parse("2026-09-09T12:00:00.000Z");
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

// Actual POSIX private files, atomic ledger publication and directory fsync are
// part of this integration, not mocked to obtain a Windows pass. No listener,
// database, provider account, Docker or host dispatcher is started by this test.
describe.skipIf(process.platform === "win32")("Catalog queued-copy component integration", () => {
  it("keeps parallel importers pending until a separate worker publishes verified receipts", async () => {
    const fixture = await createFixture();
    const request = fixture.request;
    const second = { ...request, requestId: randomUUID() };
    const decode = vi.spyOn(decoder, "decodeImageEvidence");
    let entered = false;
    let release = () => {};
    const released = new Promise<void>((resolve) => { release = resolve; });
    fixture.providerGate = async () => { entered = true; await released; };
    const copies = Promise.all([request, request, second].map((value) => fixture.importer.copy(value)));
    void copies.catch(() => undefined); // Preserve rejection for the assertion/finally owner.
    let worker: ReturnType<typeof runCatalogCopyBatch> | undefined;
    try {
      await vi.waitFor(() => expect(fixture.statuses.filter((status) => status === 503).length).toBeGreaterThanOrEqual(3),
        { timeout: 1_500, interval: 10 });
      expect(fixture.providerFetch).not.toHaveBeenCalled();
      expect(decode).not.toHaveBeenCalled();
      expect((await fixture.store.listPendingRequests()).map((value) => value.requestId).sort())
        .toEqual([request.requestId, second.requestId].sort());
      expect(await fixture.store.readReceipt(request.requestId)).toBeUndefined();
      expect(await fixture.store.inspectObject(request.source.sha256)).toEqual({ state: "ABSENT" });

      worker = fixture.batch();
      void worker.catch(() => undefined);
      await vi.waitFor(() => expect(entered).toBe(true), { timeout: 1_500, interval: 10 });
      for (const [url, body] of [["/health/live", { status: "ok" }], ["/health/ready", { status: "ready" }]] as const) {
        const response = await fixture.server.inject({ method: "GET", url });
        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual(body);
      }
      expect(decode).not.toHaveBeenCalled();
      expect((await fixture.post(request)).statusCode).toBe(503);
      release();
      expect(await worker).toEqual({ schemaVersion: "topomare.rockdb.media-copy-result.v1",
        examined: 2, copied: 2, failed: 0, status: "completed" });
      const receipts = await copies;
      expect(receipts[0]).toEqual(receipts[1]);
      expect(fixture.providerFetch).toHaveBeenCalledTimes(2);
      expect(decode).toHaveBeenCalled();
      for (const [index, value] of [request, request, second].entries()) {
        expect(await fixture.store.readReceipt(value.requestId)).toEqual(receipts[index]);
      }
      expect(await fixture.store.inspectObject(request.source.sha256)).toEqual({ state: "PRESENT", bytes: fixture.source.bytes });

      decode.mockClear(); fixture.providerFetch.mockClear();
      const replay = await Promise.all([fixture.importer.copy(request), fixture.importer.copy(second)]);
      expect(replay).toEqual([receipts[0], receipts[2]]);
      expect(decode).not.toHaveBeenCalled();
      expect(fixture.providerFetch).not.toHaveBeenCalled();
      const restarted = new CatalogMediaStore(fixture.root, 1_048_576, 100);
      await restarted.initialize();
      expect(await restarted.listPendingRequests()).toEqual([]);
      expect(await restarted.replayPrepared(request, VERIFIER)).toEqual(receipts[0]);
    } finally {
      release();
      await worker?.catch(() => undefined);
      await copies.catch(() => undefined);
    }
  }, 10_000);

  it("persists a provider failure, completes other work and retries only at the durable backoff boundary", async () => {
    const fixture = await createFixture();
    const next = { ...fixture.request, requestId: randomUUID() };
    let fail = true;
    fixture.providerStatus = (request) => request.requestId === fixture.request.requestId && fail ? 503 : 200;
    expect((await fixture.post(fixture.request)).statusCode).toBe(503);
    expect((await fixture.post(next)).statusCode).toBe(503);
    expect(await fixture.batch()).toMatchObject({ examined: 2, copied: 1, failed: 1, status: "completed_with_failures" });
    expect(await fixture.store.readLatestAttempt(fixture.request)).toMatchObject({ attempt: 1,
      attemptedAt: new Date(START).toISOString(), status: "retryable_failure",
      retryAfter: new Date(START + 30_000).toISOString(), errorCode: "source_unavailable" });
    expect((await fixture.post(fixture.request)).statusCode).toBe(503);
    expect((await fixture.post(next)).statusCode).toBe(200);
    await fixture.store.initialize(); // Restart does not erase failure or retry timing.
    fixture.nowMs = START + 29_999;
    expect(await fixture.batch()).toMatchObject({ examined: 0, copied: 0, failed: 0 });
    expect(fixture.providerFetch).toHaveBeenCalledTimes(2);
    fixture.nowMs = START + 30_000;
    fail = false;
    expect(await fixture.batch()).toMatchObject({ examined: 1, copied: 1, failed: 0 });
    expect(fixture.providerFetch).toHaveBeenCalledTimes(3);
    await expect(fixture.importer.copy(fixture.request)).resolves.toEqual(await fixture.store.readReceipt(fixture.request.requestId));
    expect(await fixture.store.listPendingRequests()).toEqual([]);
    expect(await fixture.store.readLatestAttempt(fixture.request)).toMatchObject({ attempt: 1, status: "retryable_failure" });
  });

  it("retains terminal provider conflicts and rejects changed request replay without refetching", async () => {
    const fixture = await createFixture();
    fixture.providerStatus = () => 409;
    expect((await fixture.post(fixture.request)).statusCode).toBe(503);
    expect(await fixture.batch()).toMatchObject({ examined: 1, copied: 0, failed: 1 });
    expect(await fixture.store.readLatestAttempt(fixture.request)).toMatchObject({ attempt: 1,
      status: "terminal_failure", retryAfter: null, errorCode: "source_conflict" });
    expect(await fixture.store.readReceipt(fixture.request.requestId)).toBeUndefined();
    expect(await fixture.store.inspectObject(fixture.request.source.sha256)).toEqual({ state: "ABSENT" });
    const refused = await fixture.post(fixture.request);
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toEqual({ error: "catalog_copy_terminal_failure" });
    await expect(fixture.importer.copy(fixture.request)).rejects.toThrow("rejected the copy (409)");
    const changed = await fixture.post({ ...fixture.request, topoLocalRef: "changed" });
    expect(changed.statusCode).toBe(409);
    expect(changed.json()).toEqual({ error: "catalog_store_conflict" });
    fixture.nowMs += 86_400_000;
    expect(await fixture.batch()).toMatchObject({ examined: 0, copied: 0, failed: 0 });
    expect(fixture.providerFetch).toHaveBeenCalledTimes(1);
    expect(await fixture.store.readRequest(fixture.request.requestId)).toEqual(fixture.request);
  });
});

async function createFixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "rockdb-copy-queue-test-")));
  // Register exact owned temporary cleanup before any setup that can fail.
  let closeServer = async () => {};
  onTestFinished(async () => {
    try { await closeServer(); }
    finally { await rm(root, { recursive: true, force: true }); }
  });
  await chmod(root, 0o700);
  const { request, source } = await catalogCopyFixture();
  const server = await createMediaGatewayServer({ httpHost: "127.0.0.1", httpPort: 3201,
    dataRoot: root, rockdevSourceOrigin: "http://synthetic-provider:3300", rockdevSourceToken: SOURCE_TOKEN,
    catalogCopyToken: COPY_TOKEN, catalogCopyVerifierId: VERIFIER, pixelDecoderSha256: source.pixelDecoderSha256,
    maxObjectBytes: 1_048_576, maxPixels: 100, maxConcurrentCatalogCopies: 1, providerTimeoutMs: 1_000,
  }, { logger: false });
  closeServer = async () => { await server.close(); };
  const store = new CatalogMediaStore(root, 1_048_576, 100); // A distinct worker store, not the route's instance.
  await store.initialize();
  const statuses: number[] = [];
  const fixture = { root, request, source, server, store, statuses, nowMs: START,
    providerGate: async () => {}, providerStatus: (_request: CatalogMediaCopyRequestV1) => 200,
    post: (value: CatalogMediaCopyRequestV1) => server.inject({ method: "POST",
      url: `/v1/catalog-media/copies/${value.requestId}`, payload: value,
      headers: { authorization: `Bearer ${COPY_TOKEN}` } }),
  };
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("unexpected external transport"); }));
  const providerFetch = vi.fn<typeof fetch>(async (url, init) => {
    const envelope = JSON.parse(String(init?.body));
    const value = envelope.copyRequest as CatalogMediaCopyRequestV1;
    expect(envelope).toEqual({ schemaVersion: 1, contract: "topomare.rockdev.catalog-source.v1", copyRequest: value });
    expect(url).toBe(`http://synthetic-provider:3300/internal/v1/catalog-source/${value.requestId}`);
    expect(init?.redirect).toBe("error");
    expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${SOURCE_TOKEN}`);
    await fixture.providerGate();
    const status = fixture.providerStatus(value);
    if (status !== 200) return new Response("synthetic refusal", { status });
    const body = { schemaVersion: 1, contract: "topomare.rockdev.catalog-source.v1",
      requestId: value.requestId, copyRequestSha256: hash(canonicalJson(value)),
      sourceObjectKey: value.source.objectKey, sha256: value.source.sha256, byteSize: source.bytes.length,
      mimeType: source.mimeType, width: source.width, height: source.height,
      canonicalPixelSha256: source.canonicalPixelSha256, pixelDecoderSha256: source.pixelDecoderSha256,
      servedAt: new Date(fixture.nowMs).toISOString() };
    return new Response(source.bytes, { headers: { "content-type": source.mimeType,
      "content-length": String(source.bytes.length), "x-topomare-rockdev-source-receipt":
        Buffer.from(JSON.stringify({ ...body, receiptSha256: hash(canonicalJson(body)) })).toString("base64url") } });
  });
  const sourceClient = new HttpRockdevSourceClient("http://synthetic-provider:3300", SOURCE_TOKEN,
    1_000, 1_048_576, providerFetch, () => new Date(fixture.nowMs));
  const transport: typeof fetch = async (url, init) => {
    init?.signal?.throwIfAborted();
    const parsed = new URL(String(url));
    expect(parsed.origin).toBe("http://synthetic-media:3201");
    expect(init?.method).toBe("POST");
    expect(init?.redirect).toBe("error");
    const response = await server.inject({ method: "POST", url: parsed.pathname,
      payload: String(init?.body), headers: Object.fromEntries(new Headers(init?.headers)) });
    statuses.push(response.statusCode);
    const headers = new Headers();
    for (const [name, value] of Object.entries(response.headers)) if (value !== undefined) headers.set(name, String(value));
    return new Response(response.body, { status: response.statusCode, headers });
  };
  return Object.assign(fixture, { providerFetch,
    importer: new HttpCatalogMediaObjectImporter("http://synthetic-media:3201", COPY_TOKEN, 3_000, transport),
    batch: () => runCatalogCopyBatch({ store, sourceClient, verifierId: VERIFIER, maxPixels: 100,
      now: () => new Date(fixture.nowMs) }),
  });
}
