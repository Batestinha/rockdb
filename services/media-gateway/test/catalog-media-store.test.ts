import { createHash, randomUUID } from "node:crypto";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CatalogMediaCopyRequestV1 } from "@topomare/rockdb-contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CatalogMediaStore, catalogMediaCopyRequestSha256 } from "../src/catalog-media-store.js";
import * as decoder from "../src/decoder.js";
import { ActivityQuerySchema } from "../src/activity-contract.js";
import { CatalogStoreError } from "../src/catalog-store-error.js";
import { decodeImageEvidence } from "../src/decoder.js";
import { KNOWN_ANSWER_PNG_BASE64 } from "./fixtures/decoder-fixtures.js";

const temporaryRoots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of temporaryRoots.splice(0)) await rm(root, { recursive: true, force: true });
});

describe("RockDB catalog media store", () => {
  it("records request-before-copy and returns an immutable exact replay", async () => {
    const fixture = await fixtureStore();
    await fixture.store.prepareRequest(fixture.request);
    const first = await fixture.store.copyPrepared(
      fixture.request,
      { bytes: fixture.bytes, ...fixture.decoded },
      "rockdb-media/test-v1",
      () => new Date("2026-08-20T12:00:00.000Z"),
    );
    const replay = await fixture.store.copyPrepared(
      fixture.request,
      { bytes: fixture.bytes, ...fixture.decoded },
      "rockdb-media/test-v1",
      () => new Date("2026-08-20T13:00:00.000Z"),
    );
    expect(replay).toEqual(first);
    expect(
      await fixture.store.replayPrepared(fixture.request, "rockdb-media/test-v1"),
    ).toEqual(first);
    await expect(
      fixture.store.replayPrepared(fixture.request, "rockdb-media/other-release"),
    ).rejects.toMatchObject<Partial<CatalogStoreError>>({ code: "corrupt" });
    expect(await fixture.store.readRequest(fixture.request.requestId)).toEqual(fixture.request);
    expect(await fixture.store.readReceipt(fixture.request.requestId)).toEqual(first);
    expect(await fixture.store.inspectObject(fixture.request.source.sha256)).toMatchObject({
      state: "PRESENT",
    });
  });

  it("reports individual copy state without inventing a running job or retaining a cleared failure", async () => {
    const {store,request,bytes,decoded} = await fixtureStore();
    await store.prepareRequest(request);
    const query = ActivityQuerySchema.parse({view:"all"});
    let page = await store.activity(query);
    expect(page.tasks[0]).toMatchObject({state:"waiting",progress:null,startedAt:null});
    const attemptedAt = new Date().toISOString();
    await store.recordFailedAttempt(request, {
      schemaVersion:"topomare.rockdb.media-copy-attempt.v1",requestId:request.requestId,
      requestSha256:catalogMediaCopyRequestSha256(request),attempt:1,attemptedAt,
      status:"retryable_failure",retryAfter:new Date(Date.now()+60000).toISOString(),errorCode:"source_unavailable",
    });
    page = await store.activity(query);
    expect(page.tasks[0]).toMatchObject({state:"retrying",attempts:1,reason:"source_unavailable"});
    await store.copyPrepared(request,{bytes,...decoded},"activity-test");
    page = await store.activity(query);
    expect(page.tasks[0]).toMatchObject({state:"succeeded",reason:null,retryAt:null});
    expect(JSON.stringify(page)).not.toContain(request.source.objectKey);
    expect(page.tasks[0]?.id).toBe(`catalog:copy:${request.requestId}`);
  });

  it("rejects request UUID reuse with changed evidence", async () => {
    const fixture = await fixtureStore();
    await fixture.store.prepareRequest(fixture.request);
    await expect(
      fixture.store.prepareRequest({
        ...fixture.request,
        topoLocalRef: "changed-ref",
      }),
    ).rejects.toMatchObject<Partial<CatalogStoreError>>({ code: "conflict" });
  });

  it("lists only prepared requests that still need an immutable receipt", async () => {
    const fixture = await fixtureStore();
    await fixture.store.prepareRequest(fixture.request);
    expect(await fixture.store.listPendingRequests()).toEqual([fixture.request]);
    await fixture.store.copyPrepared(
      fixture.request,
      { bytes: fixture.bytes, ...fixture.decoded },
      "rockdb-media/test-v1",
    );
    expect(await fixture.store.listPendingRequests()).toEqual([]);
    await expect(fixture.store.listPendingRequests(101)).rejects.toThrow(
      "pending media-copy limit must be between 1 and 100",
    );
  });

  it("replays with bounded object hashing without decoding, rejecting changed retained bytes", async () => {
    const fixture = await fixtureStore();
    await fixture.store.prepareRequest(fixture.request);
    const receipt = await fixture.store.copyPrepared(fixture.request,
      { bytes: fixture.bytes, ...fixture.decoded }, "test");
    const decode = vi.spyOn(decoder, "decodeImageEvidence");
    expect(await fixture.store.replayPrepared(fixture.request, "test")).toEqual(receipt);
    expect(decode).not.toHaveBeenCalled();
    const object = join(fixture.root, receipt.catalogObjectKey);
    await writeFile(object, Buffer.alloc(fixture.bytes.length), { mode: 0o600 });
    await expect(fixture.store.replayPrepared(fixture.request, "test")).rejects.toMatchObject({ code: "corrupt" });
  });

  it("preserves another process's in-flight temporary and observes retry/terminal boundaries", async () => {
    const fixture = await fixtureStore();
    const temporary = join(fixture.root, "catalog", "copy-requests", `.tmp-${randomUUID()}`);
    await writeFile(temporary, "still-being-written", { mode: 0o600 });
    await fixture.store.initialize();
    expect(await readFile(temporary, "utf8")).toBe("still-being-written");
    await fixture.store.prepareRequest(fixture.request);
    const attemptedAt = "2026-09-08T12:00:00.000Z";
    await fixture.store.recordFailedAttempt(fixture.request, {
      schemaVersion: "topomare.rockdb.media-copy-attempt.v1",
      requestId: fixture.request.requestId,
      requestSha256: catalogMediaCopyRequestSha256(fixture.request),
      attempt: 1, attemptedAt, status: "retryable_failure",
      retryAfter: "2026-09-08T12:00:30.000Z", errorCode: "source_unavailable",
    });
    expect(await fixture.store.listPendingRequests(100, () => new Date(attemptedAt))).toEqual([]);
    expect(await fixture.store.listPendingRequests(100, () => new Date("2026-09-08T12:00:30.000Z")))
      .toEqual([fixture.request]);
    await fixture.store.recordFailedAttempt(fixture.request, {
      schemaVersion: "topomare.rockdb.media-copy-attempt.v1",
      requestId: fixture.request.requestId,
      requestSha256: catalogMediaCopyRequestSha256(fixture.request),
      attempt: 2, attemptedAt: "2026-09-08T12:00:30.000Z", status: "terminal_failure",
      retryAfter: null, errorCode: "source_conflict",
    });
    expect(await fixture.store.listPendingRequests(100, () => new Date("2026-09-09T12:00:00.000Z"))).toEqual([]);
  });
});

async function fixtureStore() {
  const root = await mkdtemp(join(tmpdir(), "rockdb-media-store-"));
  temporaryRoots.push(root);
  await chmod(root, 0o700);
  const store = new CatalogMediaStore(root, 1_048_576, 100);
  await store.initialize();
  const bytes = Buffer.from(KNOWN_ANSWER_PNG_BASE64, "base64");
  const decoded = await decodeImageEvidence(bytes, 100);
  const digest = createHash("sha256").update(bytes).digest("hex");
  const request: CatalogMediaCopyRequestV1 = {
    schemaVersion: 1,
    requestId: randomUUID(),
    proposalId: randomUUID(),
    topoLocalRef: "store-test",
    source: {
      kind: "ROCKDEV_PHOTO",
      protectedPhotoId: randomUUID(),
      blobId: randomUUID(),
      sourceLocator: { kind: "DIRECT_PROTECTED_UPLOAD", uploadId: randomUUID() },
      objectKey: `protected/sha256/${digest.slice(0, 2)}/${digest}`,
      sha256: digest,
      byteSize: bytes.length,
      mimeType: decoded.mimeType,
      width: decoded.width,
      height: decoded.height,
      canonicalPixelSha256: decoded.canonicalPixelSha256,
      pixelDecoderSha256: decoded.pixelDecoderSha256,
    },
  };
  return { root, store, bytes, decoded, request };
}
