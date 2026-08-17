import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { canonicalJson, type MediaCleanupPurgeRequest } from "@topomare/contracts";
import { MediaStore } from "../src/store.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true })));
});

describe("protected media store", () => {
  it("requires a private canonical non-symlink root", async () => {
    const parent = await mkdtemp(join(tmpdir(), "topomare-media-root-"));
    const root = await mkdtemp(join(parent, "root-"));
    temporaryDirectories.push(parent);
    const alias = join(parent, "alias");
    await symlink(root, alias);
    await expect(new MediaStore(alias, 1_000_000).initialize()).rejects.toThrow(/real directory/u);
  });

  it("serializes same-upload work without a crash-stale filesystem lock", async () => {
    const root = await mkdtemp(join(tmpdir(), "topomare-media-root-"));
    temporaryDirectories.push(root);
    const store = new MediaStore(root, 1_000_000);
    await store.initialize();
    const order: number[] = [];
    let releaseFirst = (): void => undefined;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const uploadId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a";
    const first = store.withUploadLock(uploadId, async () => {
      order.push(1);
      await firstGate;
      order.push(2);
    });
    const second = store.withUploadLock(uploadId, async () => {
      order.push(3);
    });
    await Promise.resolve();
    expect(order).toEqual([1]);
    releaseFirst();
    await Promise.all([first, second]);
    expect(order).toEqual([1, 2, 3]);
  });

  it("reuses one stable object receipt for concurrent uploads of identical bytes", async () => {
    const root = await mkdtemp(join(tmpdir(), "topomare-media-root-"));
    temporaryDirectories.push(root);
    const store = new MediaStore(root, 1_000_000);
    await store.initialize();
    const bytes = Buffer.from("same immutable protected object", "utf8");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const uploadIds = [
      "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a",
      "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2b",
    ] as const;
    const authorizations = uploadIds.map((uploadId) => ({
      schemaVersion: 1 as const,
      uploadId,
      stagedObjectKey: `staged/rockdev/${uploadId}`,
      expectedSha256: sha256,
      expectedByteSize: bytes.length,
      expectedMimeType: "image/png" as const,
      expectedWidth: 2,
      expectedHeight: 2,
      expiresAt: "2026-08-17T19:00:00.000Z",
    }));
    await Promise.all(authorizations.map(async (authorization) => {
      await store.saveAuthorization(authorization);
      await store.putStaged(authorization.uploadId, bytes);
    }));
    const records = await Promise.all(authorizations.map((authorization, index) =>
      store.promote(authorization, {
        schemaVersion: 1,
        objectKey: `sha256/${sha256.slice(0, 2)}/${sha256}`,
        sha256,
        byteSize: bytes.length,
        mimeType: "image/png",
        width: 2,
        height: 2,
        canonicalPixelSha256: "a".repeat(64),
        pixelDecoderSha256: (index === 0 ? "b" : "c").repeat(64),
        verifiedAt: `2026-08-17T18:00:0${index}.000Z`,
      }),
    ));
    expect(records[0]?.object).toEqual(records[1]?.object);
    expect([
      "2026-08-17T18:00:00.000Z",
      "2026-08-17T18:00:01.000Z",
    ]).toContain(records[0]?.object.verifiedAt);
    await expect(store.readAuthorization(uploadIds[0])).rejects.toMatchObject({ code: "not_found" });
    await expect(store.readAuthorization(uploadIds[1])).rejects.toMatchObject({ code: "not_found" });
    await expect(store.readVerifiedFinalized(uploadIds[0])).resolves.toEqual(records[0]);
    await expect(store.readVerifiedFinalized(uploadIds[1])).resolves.toEqual(records[1]);

    await store.saveAuthorization(authorizations[0]!);
    await store.putStaged(uploadIds[0], bytes);
    await expect(store.readVerifiedFinalized(uploadIds[0])).resolves.toEqual(records[0]);
    await expect(store.readAuthorization(uploadIds[0])).rejects.toMatchObject({ code: "not_found" });
    await expect(store.readStaged(uploadIds[0])).rejects.toMatchObject({ code: "not_found" });
  });

  it("removes owned crash-temporary files and rejects a temporary symlink", async () => {
    const root = await mkdtemp(join(tmpdir(), "topomare-media-root-"));
    temporaryDirectories.push(root);
    const store = new MediaStore(root, 1_000_000);
    await store.initialize();
    const prefix = join(root, "objects", "sha256", "aa");
    await mkdir(prefix, { mode: 0o700 });
    const orphan = join(
      prefix,
      ".tmp-018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a",
    );
    await writeFile(orphan, "incomplete", { mode: 0o600 });
    await new MediaStore(root, 1_000_000).initialize();
    await expect(access(orphan)).rejects.toMatchObject({ code: "ENOENT" });

    const target = join(root, "target");
    await writeFile(target, "private", { mode: 0o600 });
    const hostile = join(
      root,
      "authorizations",
      ".tmp-018fd3dd-7f55-7c33-b2c7-66c6f7f14d2b",
    );
    await symlink(target, hostile);
    await expect(new MediaStore(root, 1_000_000).initialize()).rejects.toMatchObject({
      code: "corrupt",
    });
    await unlink(hostile);
  });

  it("deletes one exact protected object concurrently and replays a retained receipt", async () => {
    const root = await mkdtemp(join(tmpdir(), "topomare-media-root-"));
    temporaryDirectories.push(root);
    const store = new MediaStore(root, 1_000_000);
    await store.initialize();
    const bytes = Buffer.from("reviewed protected object", "utf8");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const uploadId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a";
    const authorization = {
      schemaVersion: 1 as const,
      uploadId,
      stagedObjectKey: `staged/rockdev/${uploadId}`,
      expectedSha256: sha256,
      expectedByteSize: bytes.length,
      expectedMimeType: "image/png" as const,
      expectedWidth: 2,
      expectedHeight: 2,
      expiresAt: "2026-08-17T19:00:00.000Z",
    };
    await store.saveAuthorization(authorization);
    await store.putStaged(uploadId, bytes);
    const metadata = {
      schemaVersion: 1 as const,
      objectKey: `sha256/${sha256.slice(0, 2)}/${sha256}`,
      sha256,
      byteSize: bytes.length,
      mimeType: "image/png" as const,
      width: 2,
      height: 2,
      canonicalPixelSha256: "a".repeat(64),
      pixelDecoderSha256: "b".repeat(64),
      verifiedAt: "2026-08-17T18:00:00.000Z",
    };
    await store.promote(authorization, metadata);
    const request: MediaCleanupPurgeRequest = {
      schemaVersion: 1,
      cleanupRequestId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2b",
      leaseToken: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2e",
      workerInstanceId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2f",
      leaseExpiresAt: "2026-08-17T20:05:00.000Z",
      targetBindingSha256: "c".repeat(64),
      target: {
        kind: "PROTECTED_OBJECT",
        blobId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2c",
        storageKey: metadata.objectKey,
        sha256,
        byteSize: bytes.length,
        mimeType: "image/png",
        width: 2,
        height: 2,
        verifiedAt: metadata.verifiedAt,
      },
    };
    const receipts = await Promise.all([
      store.purgeCleanupTarget(request, () => new Date("2026-08-17T20:00:00.000Z")),
      store.purgeCleanupTarget(request, () => new Date("2026-08-17T20:00:00.000Z")),
    ]);
    expect(receipts[0]).toEqual(receipts[1]);
    expect(receipts[0]).toMatchObject({ outcome: "DELETED", sha256 });
    await expect(store.readVerifiedObject(sha256)).rejects.toMatchObject({ code: "not_found" });
    await expect(access(join(root, "cleanup-preparations", `${request.cleanupRequestId}.json`)))
      .resolves.toBeUndefined();
    await expect(access(join(root, "cleanup-receipts", `${request.cleanupRequestId}.json`)))
      .resolves.toBeUndefined();
    const restarted = new MediaStore(root, 1_000_000);
    await restarted.initialize();
    await expect(
      restarted.purgeCleanupTarget(request, () => new Date("2026-08-17T21:00:00.000Z")),
    ).resolves.toEqual(receipts[0]);
  });

  it("records completion after resuming a crash that deleted bytes before its receipt", async () => {
    const root = await mkdtemp(join(tmpdir(), "topomare-media-root-"));
    temporaryDirectories.push(root);
    const store = new MediaStore(root, 1_000_000);
    await store.initialize();
    const bytes = Buffer.from("crash-bound protected object", "utf8");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const uploadId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d3a";
    const authorization = {
      schemaVersion: 1 as const,
      uploadId,
      stagedObjectKey: `staged/rockdev/${uploadId}`,
      expectedSha256: sha256,
      expectedByteSize: bytes.length,
      expectedMimeType: "image/png" as const,
      expectedWidth: 2,
      expectedHeight: 2,
      expiresAt: "2026-08-17T19:00:00.000Z",
    };
    const metadata = {
      schemaVersion: 1 as const,
      objectKey: `sha256/${sha256.slice(0, 2)}/${sha256}`,
      sha256,
      byteSize: bytes.length,
      mimeType: "image/png" as const,
      width: 2,
      height: 2,
      canonicalPixelSha256: "d".repeat(64),
      pixelDecoderSha256: "e".repeat(64),
      verifiedAt: "2026-08-17T18:00:00.000Z",
    };
    await store.saveAuthorization(authorization);
    await store.putStaged(uploadId, bytes);
    await store.promote(authorization, metadata);
    const request: MediaCleanupPurgeRequest = {
      schemaVersion: 1,
      cleanupRequestId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d3b",
      leaseToken: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d3d",
      workerInstanceId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d3e",
      leaseExpiresAt: "2026-08-17T20:05:00.000Z",
      targetBindingSha256: "f".repeat(64),
      target: {
        kind: "PROTECTED_OBJECT",
        blobId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d3c",
        storageKey: metadata.objectKey,
        sha256,
        byteSize: bytes.length,
        mimeType: "image/png",
        width: 2,
        height: 2,
        verifiedAt: metadata.verifiedAt,
      },
    };
    const preparation = {
      schemaVersion: 1,
      request,
      disposition: "PRESENT",
      objectMetadata: metadata,
      preparedAt: "2026-08-17T20:00:00.000Z",
    };
    await writeFile(
      join(root, "cleanup-preparations", `${request.cleanupRequestId}.json`),
      `${canonicalJson(preparation)}\n`,
      { mode: 0o600 },
    );
    await unlink(join(root, "objects", "sha256", sha256.slice(0, 2), sha256));
    await unlink(join(root, "object-metadata", "sha256", sha256.slice(0, 2), `${sha256}.json`));
    const restarted = new MediaStore(root, 1_000_000);
    await restarted.initialize();
    await expect(
      restarted.purgeCleanupTarget(request, () => new Date("2026-08-17T20:00:01.000Z")),
    ).resolves.toMatchObject({
      outcome: "DELETED",
      preparedAt: "2026-08-17T20:00:00.000Z",
      completedAt: "2026-08-17T20:00:01.000Z",
    });
  });

  it("retains rejected bytes until an exact reviewed staged cleanup arrives", async () => {
    const root = await mkdtemp(join(tmpdir(), "topomare-media-root-"));
    temporaryDirectories.push(root);
    const store = new MediaStore(root, 1_000_000);
    await store.initialize();
    const bytes = Buffer.from("rejected staged bytes", "utf8");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const uploadId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d4a";
    await store.saveAuthorization({
      schemaVersion: 1,
      uploadId,
      stagedObjectKey: `staged/rockdev/${uploadId}`,
      expectedSha256: sha256,
      expectedByteSize: bytes.length,
      expectedMimeType: "image/png",
      expectedWidth: 2,
      expectedHeight: 2,
      expiresAt: "2026-08-17T19:00:00.000Z",
    });
    await store.putStaged(uploadId, bytes);
    await store.rejectUpload({
      schemaVersion: 1,
      uploadId,
      stagedObjectKey: `staged/rockdev/${uploadId}`,
      expectedSha256: sha256,
      expectedByteSize: bytes.length,
      expectedMimeType: "image/png",
      expectedWidth: 2,
      expectedHeight: 2,
      observedSha256: sha256,
      observedByteSize: bytes.length,
      pixelDecoderSha256: "a".repeat(64),
      observedImageEvidence: null,
      reason: "image_decode_rejected",
      rejectedAt: "2026-08-17T18:00:00.000Z",
    });
    await expect(store.readStaged(uploadId)).resolves.toEqual(bytes);
    const request: MediaCleanupPurgeRequest = {
      schemaVersion: 1,
      cleanupRequestId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d4b",
      leaseToken: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d4c",
      workerInstanceId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d4d",
      leaseExpiresAt: "2026-08-25T20:05:00.000Z",
      targetBindingSha256: "b".repeat(64),
      target: {
        kind: "STAGED_UPLOAD",
        uploadId,
        storageKey: `staged/rockdev/${uploadId}`,
        sha256,
        byteSize: bytes.length,
        mimeType: "image/png",
        width: 2,
        height: 2,
        expiresAt: "2026-08-17T19:00:00.000Z",
        terminalState: "CANCELLED",
        gatewayRejectionCode: "image_decode_rejected",
        gatewayRejectionReceipt: await store.readRejected(uploadId) ?? null,
        gatewayRejectionReceiptSha256: createHash("sha256")
          .update(canonicalJson(await store.readRejected(uploadId)), "utf8")
          .digest("hex"),
      },
    };
    await expect(
      store.purgeCleanupTarget(request, () => new Date("2026-08-25T20:00:00.000Z")),
    ).resolves.toMatchObject({ outcome: "DELETED" });
    await expect(store.readStaged(uploadId)).rejects.toMatchObject({ code: "not_found" });
  });
});
