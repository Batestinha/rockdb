import { createHash, randomUUID } from "node:crypto";
import { chmod, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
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
