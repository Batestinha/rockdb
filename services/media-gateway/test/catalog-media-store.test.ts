import { createHash, randomUUID } from "node:crypto";
import { chmod, mkdtemp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CatalogMediaCopyRequestV1 } from "@topomare/contracts";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import { CatalogMediaStore } from "../src/catalog-media-store.js";
import { decodeImageEvidence } from "../src/decoder.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true })));
});

describe("Catalog media filesystem ledger", () => {
  it("rejects noncanonical request UUIDs without leaving restart-poisoning files", async () => {
    const root = await mkdtemp(join(tmpdir(), "topomare-catalog-store-uuid-"));
    temporaryDirectories.push(root);
    await chmod(root, 0o700);
    const store = new CatalogMediaStore(root, 1_000_000, 100);
    await store.initialize();
    const request: CatalogMediaCopyRequestV1 = {
      schemaVersion: 1,
      requestId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d30",
      proposalId: randomUUID(),
      topoLocalRef: "canonical-request-id",
      source: {
        kind: "ROCKDEV_PHOTO",
        protectedPhotoId: randomUUID(),
        blobId: randomUUID(),
        sourceLocator: { kind: "DIRECT_PROTECTED_UPLOAD", uploadId: randomUUID() },
        objectKey: `sha256/aa/${"a".repeat(64)}`,
        sha256: "a".repeat(64),
        byteSize: 100,
        mimeType: "image/png",
        width: 3,
        height: 2,
        canonicalPixelSha256: "b".repeat(64),
        pixelDecoderSha256: "c".repeat(64),
      },
    };
    for (const requestId of [
      "018FD3DD-7F55-7C33-B2C7-66C6F7F14D30",
      "00000000-0000-0000-0000-000000000000",
      "018fd3dd-7f55-9c33-b2c7-66c6f7f14d30",
    ]) {
      await expect(store.prepareRequest({ ...request, requestId })).rejects.toThrow();
    }
    const requestsPath = join(root, "catalog", "copy-requests");
    await expect(readdir(requestsPath)).resolves.toEqual([]);

    const restarted = new CatalogMediaStore(root, 1_000_000, 100);
    await expect(restarted.initialize()).resolves.toBeUndefined();
    await expect(readdir(requestsPath)).resolves.toEqual([]);
  });

  it("recovers request-plus-object crash state and publishes one stable receipt", async () => {
    const root = await mkdtemp(join(tmpdir(), "topomare-catalog-store-"));
    temporaryDirectories.push(root);
    await chmod(root, 0o700);
    const bytes = await sharp({
      create: { width: 3, height: 2, channels: 3, background: { r: 4, g: 5, b: 6 } },
    }).png().toBuffer();
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const evidence = await decodeImageEvidence(bytes, 100);
    const request: CatalogMediaCopyRequestV1 = {
      schemaVersion: 1,
      requestId: randomUUID(),
      proposalId: randomUUID(),
      topoLocalRef: "crash-recovery",
      source: {
        kind: "ROCKDEV_PHOTO",
        protectedPhotoId: randomUUID(),
        blobId: randomUUID(),
        sourceLocator: { kind: "DIRECT_PROTECTED_UPLOAD", uploadId: randomUUID() },
        objectKey: `sha256/${sha256.slice(0, 2)}/${sha256}`,
        sha256,
        byteSize: bytes.length,
        mimeType: evidence.mimeType,
        width: evidence.width,
        height: evidence.height,
        canonicalPixelSha256: evidence.canonicalPixelSha256,
        pixelDecoderSha256: evidence.pixelDecoderSha256,
      },
    };
    const firstProcess = new CatalogMediaStore(root, 1_000_000, 100);
    await firstProcess.initialize();
    await firstProcess.prepareRequest(request);

    // Simulate process death after durable object publication and before the
    // copy receipt link. No file is overwritten during recovery.
    const objectDirectory = join(root, "catalog", "sha256", sha256.slice(0, 2));
    await mkdir(objectDirectory, { mode: 0o700 });
    await writeFile(join(objectDirectory, sha256), bytes, { mode: 0o600, flag: "wx" });

    const restarted = new CatalogMediaStore(root, 1_000_000, 100);
    await restarted.initialize();
    const source = { bytes, ...evidence };
    const receipt = await restarted.copyPrepared(
      request,
      source,
      "catalog-copy-crash-test-v1",
      () => new Date("2026-08-18T15:00:00.000Z"),
    );
    expect(receipt.verifiedAt).toBe("2026-08-18T15:00:00.000Z");
    await expect(restarted.copyPrepared(
      request,
      source,
      "catalog-copy-new-release-v2",
      () => new Date("2026-08-18T16:00:00.000Z"),
    )).resolves.toEqual(receipt);
  });
});
