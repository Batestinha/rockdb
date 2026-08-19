import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  canonicalJson,
  type MediaCleanupGatewayReceipt,
  type MediaCleanupPurgeRequest,
} from "@topomare/contracts";
import {
  MediaStore,
  type ObjectMetadata,
  type UploadAuthorizationRecord,
} from "../src/store.js";

const temporaryDirectories: string[] = [];

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = (): void => undefined;
  const promise = new Promise<void>((settled) => {
    resolve = settled;
  });
  return { promise, resolve };
}

class ObservableMediaStore extends MediaStore {
  readonly #objectLockWaiters: Array<() => void> = [];
  readonly #uploadLockWaiters: Array<() => void> = [];

  waitForNextObjectLockRequest(): Promise<void> {
    return new Promise((resolve) => this.#objectLockWaiters.push(resolve));
  }

  waitForNextUploadLockRequest(): Promise<void> {
    return new Promise((resolve) => this.#uploadLockWaiters.push(resolve));
  }

  override async withObjectLock<T>(
    sha256: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    this.#objectLockWaiters.shift()?.();
    return super.withObjectLock(sha256, operation);
  }

  override async withUploadLock<T>(
    uploadId: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    this.#uploadLockWaiters.shift()?.();
    return super.withUploadLock(uploadId, operation);
  }
}

async function finalizedFixture(
  store: MediaStore,
  uploadId: string,
  bytes: Buffer,
  verifiedAt = "2026-08-17T18:00:00.000Z",
): Promise<{
  authorization: UploadAuthorizationRecord;
  metadata: ObjectMetadata;
  sha256: string;
}> {
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const authorization: UploadAuthorizationRecord = {
    schemaVersion: 1,
    uploadId,
    stagedObjectKey: `staged/rockdev/${uploadId}`,
    expectedSha256: sha256,
    expectedByteSize: bytes.length,
    expectedMimeType: "image/png",
    expectedWidth: 2,
    expectedHeight: 2,
    expiresAt: "2026-08-17T19:00:00.000Z",
  };
  const metadata: ObjectMetadata = {
    schemaVersion: 1,
    objectKey: `sha256/${sha256.slice(0, 2)}/${sha256}`,
    sha256,
    byteSize: bytes.length,
    mimeType: "image/png",
    width: 2,
    height: 2,
    canonicalPixelSha256: "a".repeat(64),
    pixelDecoderSha256: "b".repeat(64),
    verifiedAt,
  };
  await store.saveAuthorization(authorization);
  await store.putStaged(uploadId, bytes);
  await store.promote(authorization, metadata);
  return { authorization, metadata, sha256 };
}

function protectedCleanupRequest(
  metadata: ObjectMetadata,
  cleanupRequestId: string,
  blobId: string,
): MediaCleanupPurgeRequest {
  return {
    schemaVersion: 1,
    cleanupRequestId,
    leaseToken: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d7e",
    workerInstanceId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d7f",
    leaseExpiresAt: "2026-08-17T20:05:00.000Z",
    targetBindingSha256: "c".repeat(64),
    target: {
      kind: "PROTECTED_OBJECT",
      blobId,
      storageKey: metadata.objectKey,
      sha256: metadata.sha256,
      byteSize: metadata.byteSize,
      mimeType: metadata.mimeType,
      width: metadata.width,
      height: metadata.height,
      verifiedAt: metadata.verifiedAt,
    },
  };
}

function protectedPreparation(
  request: MediaCleanupPurgeRequest,
  metadata: ObjectMetadata,
  preparedAt = "2026-08-17T20:00:00.000Z",
) {
  return {
    schemaVersion: 1 as const,
    request,
    disposition: "PRESENT" as const,
    objectMetadata: metadata,
    preparedAt,
  };
}

function protectedTombstone(
  request: MediaCleanupPurgeRequest,
  metadata: ObjectMetadata,
  preparedAt = "2026-08-17T20:00:00.000Z",
) {
  if (request.target.kind !== "PROTECTED_OBJECT") throw new Error("protected target required");
  return {
    schemaVersion: 1 as const,
    sha256: request.target.sha256,
    cleanupRequestId: request.cleanupRequestId,
    targetBindingSha256: request.targetBindingSha256,
    cleanupRequest: request,
    object: metadata,
    preparedAt,
  };
}

function completedProtectedReceipt(
  request: MediaCleanupPurgeRequest,
  preparedAt = "2026-08-17T20:00:00.000Z",
): MediaCleanupGatewayReceipt {
  return {
    schemaVersion: 1,
    cleanupRequestId: request.cleanupRequestId,
    leaseToken: request.leaseToken,
    workerInstanceId: request.workerInstanceId,
    targetBindingSha256: request.targetBindingSha256,
    targetKind: "PROTECTED_OBJECT",
    storageKey: request.target.storageKey,
    sha256: request.target.sha256,
    byteSize: request.target.byteSize,
    outcome: "DELETED",
    preparedAt,
    completedAt: "2026-08-17T20:00:01.000Z",
  };
}

function expiredStagedCleanupRequest(
  authorization: UploadAuthorizationRecord,
  cleanupRequestId: string,
): MediaCleanupPurgeRequest {
  return {
    schemaVersion: 1,
    cleanupRequestId,
    leaseToken: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d8e",
    workerInstanceId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d8f",
    leaseExpiresAt: "2026-08-17T20:05:00.000Z",
    targetBindingSha256: "d".repeat(64),
    target: {
      kind: "STAGED_UPLOAD",
      uploadId: authorization.uploadId,
      storageKey: authorization.stagedObjectKey,
      sha256: authorization.expectedSha256,
      byteSize: authorization.expectedByteSize,
      mimeType: authorization.expectedMimeType,
      width: authorization.expectedWidth,
      height: authorization.expectedHeight,
      expiresAt: authorization.expiresAt,
      terminalState: "EXPIRED",
      gatewayRejectionCode: null,
      gatewayRejectionReceipt: null,
      gatewayRejectionReceiptSha256: null,
    },
  };
}

async function writeCanonical(path: string, value: unknown): Promise<void> {
  await writeFile(path, `${canonicalJson(value)}\n`, { mode: 0o600 });
}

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

  it("serializes protected cleanup and same-digest promotion in both lock orders", async () => {
    for (const cleanupFirst of [true, false]) {
      const root = await mkdtemp(join(tmpdir(), "topomare-media-root-"));
      temporaryDirectories.push(root);
      const store = new ObservableMediaStore(root, 1_000_000);
      await store.initialize();
      const bytes = Buffer.from(`protected lock order ${cleanupFirst}`, "utf8");
      const firstUploadId = cleanupFirst
        ? "018fd3dd-7f55-7c33-b2c7-66c6f7f14e1a"
        : "018fd3dd-7f55-7c33-b2c7-66c6f7f14e2a";
      const secondUploadId = cleanupFirst
        ? "018fd3dd-7f55-7c33-b2c7-66c6f7f14e1b"
        : "018fd3dd-7f55-7c33-b2c7-66c6f7f14e2b";
      const fixture = await finalizedFixture(store, firstUploadId, bytes);
      const request = protectedCleanupRequest(
        fixture.metadata,
        cleanupFirst
          ? "018fd3dd-7f55-7c33-b2c7-66c6f7f14e1c"
          : "018fd3dd-7f55-7c33-b2c7-66c6f7f14e2c",
        cleanupFirst
          ? "018fd3dd-7f55-7c33-b2c7-66c6f7f14e1d"
          : "018fd3dd-7f55-7c33-b2c7-66c6f7f14e2d",
      );
      const secondAuthorization: UploadAuthorizationRecord = {
        ...fixture.authorization,
        uploadId: secondUploadId,
        stagedObjectKey: `staged/rockdev/${secondUploadId}`,
      };
      const acquired = deferred();
      const release = deferred();
      const blocker = store.withObjectLock(fixture.sha256, async () => {
        acquired.resolve();
        await release.promise;
      });
      await acquired.promise;

      const firstLockRequest = store.waitForNextObjectLockRequest();
      const first = cleanupFirst
        ? store.purgeCleanupTarget(request, () => new Date("2026-08-17T20:00:00.000Z"))
        : store.ensureSourceObjectFinalized(
            secondAuthorization,
            { ...fixture.metadata, pixelDecoderSha256: "e".repeat(64) },
            bytes,
          );
      await firstLockRequest;
      const secondLockRequest = store.waitForNextObjectLockRequest();
      const second = cleanupFirst
        ? store.ensureSourceObjectFinalized(
            secondAuthorization,
            { ...fixture.metadata, pixelDecoderSha256: "e".repeat(64) },
            bytes,
          )
        : store.purgeCleanupTarget(request, () => new Date("2026-08-17T20:00:00.000Z"));
      await secondLockRequest;
      release.resolve();
      await blocker;
      const [firstResult, secondResult] = await Promise.allSettled([first, second]);

      if (cleanupFirst) {
        expect(firstResult).toMatchObject({ status: "fulfilled", value: { outcome: "DELETED" } });
        expect(secondResult).toMatchObject({
          status: "rejected",
          reason: { code: "tombstoned" },
        });
        await expect(store.readFinalized(secondUploadId)).resolves.toBeUndefined();
      } else {
        expect(firstResult).toMatchObject({
          status: "fulfilled",
          value: { uploadId: secondUploadId },
        });
        expect(secondResult).toMatchObject({ status: "fulfilled", value: { outcome: "DELETED" } });
        await expect(store.readFinalized(secondUploadId)).resolves.toMatchObject({
          uploadId: secondUploadId,
        });
      }
      await expect(store.readVerifiedObject(fixture.sha256))
        .rejects.toMatchObject({ code: "not_found" });
      await expect(store.readProtectedObjectTombstoneEvidence(fixture.sha256)).resolves.toEqual({
        cleanupRequestId: request.cleanupRequestId,
        targetBindingSha256: request.targetBindingSha256,
        object: fixture.metadata,
      });
    }
  });

  it("serializes staged cleanup and direct finalization in both upload-lock orders", async () => {
    for (const cleanupFirst of [true, false]) {
      const root = await mkdtemp(join(tmpdir(), "topomare-media-root-"));
      temporaryDirectories.push(root);
      const store = new ObservableMediaStore(root, 1_000_000);
      await store.initialize();
      const bytes = Buffer.from(`staged lock order ${cleanupFirst}`, "utf8");
      const uploadId = cleanupFirst
        ? "018fd3dd-7f55-7c33-b2c7-66c6f7f14e3a"
        : "018fd3dd-7f55-7c33-b2c7-66c6f7f14e4a";
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const authorization: UploadAuthorizationRecord = {
        schemaVersion: 1,
        uploadId,
        stagedObjectKey: `staged/rockdev/${uploadId}`,
        expectedSha256: sha256,
        expectedByteSize: bytes.length,
        expectedMimeType: "image/png",
        expectedWidth: 2,
        expectedHeight: 2,
        expiresAt: "2026-08-17T19:00:00.000Z",
      };
      const metadata: ObjectMetadata = {
        schemaVersion: 1,
        objectKey: `sha256/${sha256.slice(0, 2)}/${sha256}`,
        sha256,
        byteSize: bytes.length,
        mimeType: "image/png",
        width: 2,
        height: 2,
        canonicalPixelSha256: "a".repeat(64),
        pixelDecoderSha256: "b".repeat(64),
        verifiedAt: "2026-08-17T18:00:00.000Z",
      };
      await store.saveAuthorization(authorization);
      await store.putStaged(uploadId, bytes);
      const cleanupRequest = expiredStagedCleanupRequest(
        authorization,
        cleanupFirst
          ? "018fd3dd-7f55-7c33-b2c7-66c6f7f14e3b"
          : "018fd3dd-7f55-7c33-b2c7-66c6f7f14e4b",
      );
      const acquired = deferred();
      const release = deferred();
      const blocker = store.withUploadLock(uploadId, async () => {
        acquired.resolve();
        await release.promise;
      });
      await acquired.promise;

      const firstLockRequest = store.waitForNextUploadLockRequest();
      const first = cleanupFirst
        ? store.purgeCleanupTarget(
            cleanupRequest,
            () => new Date("2026-08-17T20:00:00.000Z"),
          )
        : store.withUploadLock(uploadId, () => store.promote(authorization, metadata));
      await firstLockRequest;
      const secondLockRequest = store.waitForNextUploadLockRequest();
      const second = cleanupFirst
        ? store.withUploadLock(uploadId, () => store.promote(authorization, metadata))
        : store.purgeCleanupTarget(
            cleanupRequest,
            () => new Date("2026-08-17T20:00:00.000Z"),
          );
      await secondLockRequest;
      release.resolve();
      await blocker;
      const [firstResult, secondResult] = await Promise.allSettled([first, second]);

      if (cleanupFirst) {
        expect(firstResult).toMatchObject({ status: "fulfilled", value: { outcome: "DELETED" } });
        expect(secondResult.status).toBe("rejected");
        await expect(store.readFinalized(uploadId)).resolves.toBeUndefined();
        await expect(store.readStaged(uploadId)).rejects.toMatchObject({ code: "not_found" });
      } else {
        expect(firstResult).toMatchObject({
          status: "fulfilled",
          value: { uploadId },
        });
        expect(secondResult).toMatchObject({
          status: "rejected",
          reason: { code: "conflict" },
        });
        await expect(store.readVerifiedFinalized(uploadId)).resolves.toMatchObject({ uploadId });
      }
    }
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

  it("recovers a tombstone written before its cleanup preparation and replays the purge", async () => {
    const root = await mkdtemp(join(tmpdir(), "topomare-media-root-"));
    temporaryDirectories.push(root);
    const store = new MediaStore(root, 1_000_000);
    await store.initialize();
    const fixture = await finalizedFixture(
      store,
      "018fd3dd-7f55-7c33-b2c7-66c6f7f14e5a",
      Buffer.from("tombstone first protected object", "utf8"),
    );
    const request = protectedCleanupRequest(
      fixture.metadata,
      "018fd3dd-7f55-7c33-b2c7-66c6f7f14e5b",
      "018fd3dd-7f55-7c33-b2c7-66c6f7f14e5c",
    );
    const tombstoneDirectory = join(root, "tombstones", "sha256", fixture.sha256.slice(0, 2));
    await mkdir(tombstoneDirectory, { mode: 0o700 });
    await writeCanonical(
      join(tombstoneDirectory, `${fixture.sha256}.json`),
      protectedTombstone(request, fixture.metadata),
    );

    const restarted = new MediaStore(root, 1_000_000);
    await restarted.initialize();
    const receipt = await restarted.purgeCleanupTarget(
      request,
      () => new Date("2026-08-17T20:00:01.000Z"),
    );
    expect(receipt).toMatchObject({
      cleanupRequestId: request.cleanupRequestId,
      outcome: "DELETED",
      preparedAt: "2026-08-17T20:00:00.000Z",
    });
    await expect(access(join(
      root,
      "cleanup-preparations",
      `${request.cleanupRequestId}.json`,
    ))).resolves.toBeUndefined();
    await expect(
      restarted.purgeCleanupTarget(request, () => new Date("2026-08-17T20:00:02.000Z")),
    ).resolves.toEqual(receipt);
    await expect(restarted.readVerifiedObject(fixture.sha256))
      .rejects.toMatchObject({ code: "not_found" });
  });

  it("adopts a legacy preparation after compatible same-digest recreation", async () => {
    const root = await mkdtemp(join(tmpdir(), "topomare-media-root-"));
    temporaryDirectories.push(root);
    const store = new MediaStore(root, 1_000_000);
    await store.initialize();
    const bytes = Buffer.from("legacy prepared protected object", "utf8");
    const original = await finalizedFixture(
      store,
      "018fd3dd-7f55-7c33-b2c7-66c6f7f14e6a",
      bytes,
    );
    const request = protectedCleanupRequest(
      original.metadata,
      "018fd3dd-7f55-7c33-b2c7-66c6f7f14e6b",
      "018fd3dd-7f55-7c33-b2c7-66c6f7f14e6c",
    );
    await writeCanonical(
      join(root, "cleanup-preparations", `${request.cleanupRequestId}.json`),
      protectedPreparation(request, original.metadata),
    );
    const objectPath = join(root, "objects", "sha256", original.sha256.slice(0, 2), original.sha256);
    const metadataPath = join(
      root,
      "object-metadata",
      "sha256",
      original.sha256.slice(0, 2),
      `${original.sha256}.json`,
    );
    await unlink(objectPath);
    await unlink(metadataPath);
    const replacementUploadId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14e6d";
    const replacementAuthorization: UploadAuthorizationRecord = {
      ...original.authorization,
      uploadId: replacementUploadId,
      stagedObjectKey: `staged/rockdev/${replacementUploadId}`,
    };
    const replacementMetadata: ObjectMetadata = {
      ...original.metadata,
      pixelDecoderSha256: "e".repeat(64),
      verifiedAt: "2026-08-17T18:30:00.000Z",
    };
    await store.saveAuthorization(replacementAuthorization);
    await store.putStaged(replacementUploadId, bytes);
    await store.promote(replacementAuthorization, replacementMetadata);

    const restarted = new MediaStore(root, 1_000_000);
    await restarted.initialize();
    await expect(restarted.readProtectedObjectTombstoneEvidence(original.sha256)).resolves.toEqual({
      cleanupRequestId: request.cleanupRequestId,
      targetBindingSha256: request.targetBindingSha256,
      object: original.metadata,
    });
    await expect(access(objectPath)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(access(metadataPath)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(
      restarted.purgeCleanupTarget(request, () => new Date("2026-08-17T20:00:01.000Z")),
    ).resolves.toMatchObject({
      outcome: "DELETED",
      preparedAt: "2026-08-17T20:00:00.000Z",
      completedAt: "2026-08-17T20:00:01.000Z",
    });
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
    await expect(restarted.readProtectedObjectTombstoneEvidence(sha256)).resolves.toEqual({
      cleanupRequestId: request.cleanupRequestId,
      targetBindingSha256: request.targetBindingSha256,
      object: metadata,
    });
  });

  it.each([
    {
      retainedState: "both",
      uploadId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14f1a",
      cleanupRequestId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14f1b",
      blobId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14f1c",
    },
    {
      retainedState: "bytes-only",
      uploadId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14f2a",
      cleanupRequestId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14f2b",
      blobId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14f2c",
    },
    {
      retainedState: "metadata-only",
      uploadId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14f3a",
      cleanupRequestId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14f3b",
      blobId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14f3c",
    },
    {
      retainedState: "absent",
      uploadId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14f4a",
      cleanupRequestId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14f4b",
      blobId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14f4c",
    },
  ])("adopts a completed protected cleanup with $retainedState retained", async ({
    retainedState,
    uploadId,
    cleanupRequestId,
    blobId,
  }) => {
    const root = await mkdtemp(join(tmpdir(), "topomare-media-root-"));
    temporaryDirectories.push(root);
    const store = new MediaStore(root, 1_000_000);
    await store.initialize();
    const fixture = await finalizedFixture(
      store,
      uploadId,
      Buffer.from(`completed cleanup ${retainedState}`, "utf8"),
    );
    const request = protectedCleanupRequest(fixture.metadata, cleanupRequestId, blobId);
    const preparation = protectedPreparation(request, fixture.metadata);
    const receipt = completedProtectedReceipt(request);
    await writeCanonical(
      join(root, "cleanup-preparations", `${request.cleanupRequestId}.json`),
      preparation,
    );
    await writeCanonical(
      join(root, "cleanup-receipts", `${request.cleanupRequestId}.json`),
      receipt,
    );
    const objectPath = join(
      root,
      "objects",
      "sha256",
      fixture.sha256.slice(0, 2),
      fixture.sha256,
    );
    const metadataPath = join(
      root,
      "object-metadata",
      "sha256",
      fixture.sha256.slice(0, 2),
      `${fixture.sha256}.json`,
    );
    if (retainedState === "metadata-only" || retainedState === "absent") {
      await unlink(objectPath);
    }
    if (retainedState === "bytes-only" || retainedState === "absent") {
      await unlink(metadataPath);
    }

    const restarted = new MediaStore(root, 1_000_000);
    await restarted.initialize();
    await expect(access(objectPath)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(access(metadataPath)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(restarted.readProtectedObjectTombstoneEvidence(fixture.sha256)).resolves.toEqual({
      cleanupRequestId: request.cleanupRequestId,
      targetBindingSha256: request.targetBindingSha256,
      object: fixture.metadata,
    });
    await expect(
      restarted.purgeCleanupTarget(request, () => new Date("2026-08-17T21:00:00.000Z")),
    ).resolves.toEqual(receipt);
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
