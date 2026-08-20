import { createHash, randomUUID } from "node:crypto";
import { chmod, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CatalogMediaCopyRequestV1 } from "@topomare/rockdb-contracts";
import { describe, expect, it } from "vitest";
import { CatalogMediaStore } from "../src/catalog-media-store.js";
import { CatalogStoreError } from "../src/catalog-store-error.js";
import { decodeImageEvidence } from "../src/decoder.js";
import { KNOWN_ANSWER_PNG_BASE64 } from "./fixtures/decoder-fixtures.js";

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
});

async function fixtureStore() {
  const root = await mkdtemp(join(tmpdir(), "rockdb-media-store-"));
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
  return { store, bytes, decoded, request };
}
