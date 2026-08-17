import { mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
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
});
