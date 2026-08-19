import { createHash } from "node:crypto";
import {
  access,
  chmod,
  mkdtemp,
  rm,
  stat,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { canonicalJson, type SourceImageWriteRequestV1 } from "@topomare/contracts";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import { decodeImageEvidence } from "../src/decoder.js";
import { SourceImageStore } from "../src/source-image-store.js";

const temporaryDirectories: string[] = [];
const requestId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a";

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true })));
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "topomare-source-store-"));
  temporaryDirectories.push(root);
  const bytes = await sharp({
    create: { width: 5, height: 3, channels: 3, background: { r: 12, g: 34, b: 56 } },
  }).png().toBuffer();
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const request: SourceImageWriteRequestV1 = {
    schemaVersion: 1,
    authority: "MERGIN_IMPORT",
    requestId,
    sourceBinding: {
      schemaVersion: 1,
      kind: "MERGIN_ATTACHMENT",
      providerNamespace: "mergin-primary",
      upstreamProjectId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2b",
      projectPath: "field/rockdev",
      projectVersion: 7,
      versionManifestSha256: "a".repeat(64),
      relativePath: "photos/north-face.png",
      manifestFileChangeKind: "UPDATED",
      previousManifestFileSha1: "0".repeat(40),
      manifestFileSha1: createHash("sha1").update(bytes).digest("hex"),
      manifestFileByteSize: bytes.length,
    },
    expectedSha256: sha256,
    expectedByteSize: bytes.length,
  };
  const evidence = await decodeImageEvidence(bytes, 1_000);
  return { root, bytes, sha256, request, evidence };
}

describe("source image filesystem ledger", () => {
  it("persists an exact request, immutable CAS object, and stable replay receipt", async () => {
    const { root, bytes, sha256, request, evidence } = await fixture();
    const store = new SourceImageStore(root, 1_000_000);
    await store.initialize();
    const receipt = await store.put(
      request,
      bytes,
      evidence,
      () => new Date("2026-08-18T12:00:00.000Z"),
    );
    expect(receipt).toMatchObject({
      authority: "MERGIN_IMPORT",
      requestId,
      object: {
        objectKey: `sha256/${sha256.slice(0, 2)}/${sha256}`,
        sha256,
        byteSize: bytes.length,
        mimeType: "image/png",
        width: 5,
        height: 3,
      },
    });
    expect((await stat(join(root, "source-images", "objects", "sha256", sha256.slice(0, 2), sha256))).mode & 0o777)
      .toBe(0o600);
    expect((await stat(join(root, "source-images", "requests", "mergin-import", `${requestId}.json`))).mode & 0o777)
      .toBe(0o600);

    const restarted = new SourceImageStore(root, 1_000_000);
    await restarted.initialize();
    await expect(restarted.put(
      request,
      bytes,
      evidence,
      () => new Date("2026-08-18T13:00:00.000Z"),
    )).resolves.toEqual(receipt);
  });

  it("resumes request-only, bytes-only, and object-without-receipt crash states", async () => {
    const { root, bytes, sha256, request, evidence } = await fixture();
    let store = new SourceImageStore(root, 1_000_000);
    await store.initialize();
    const requestPath = join(
      root,
      "source-images",
      "requests",
      "mergin-import",
      `${requestId}.json`,
    );
    await writeFile(requestPath, `${canonicalJson(request)}\n`, { mode: 0o600 });
    store = new SourceImageStore(root, 1_000_000);
    await store.initialize();
    const initial = await store.put(
      request,
      bytes,
      evidence,
      () => new Date("2026-08-18T12:00:00.000Z"),
    );

    const receiptPath = join(
      root,
      "source-images",
      "receipts",
      "mergin-import",
      `${requestId}.json`,
    );
    const metadataPath = join(
      root,
      "source-images",
      "object-metadata",
      "sha256",
      sha256.slice(0, 2),
      `${sha256}.json`,
    );
    await Promise.all([unlink(receiptPath), unlink(metadataPath)]);
    store = new SourceImageStore(root, 1_000_000);
    await store.initialize();
    const bytesOnly = await store.inspectObject(sha256);
    expect(bytesOnly).toMatchObject({ state: "BYTES_ONLY" });
    expect(bytesOnly.state === "BYTES_ONLY" && bytesOnly.bytes.equals(bytes)).toBe(true);
    const recovered = await store.put(
      request,
      bytes,
      evidence,
      () => new Date("2026-08-18T12:30:00.000Z"),
    );
    expect(recovered.object.verifiedAt).toBe("2026-08-18T12:30:00.000Z");

    await unlink(receiptPath);
    store = new SourceImageStore(root, 1_000_000);
    await store.initialize();
    await expect(store.put(
      request,
      bytes,
      evidence,
      () => new Date("2026-08-18T13:00:00.000Z"),
    )).resolves.toEqual(recovered);
    expect(initial.object.sha256).toBe(recovered.object.sha256);
  });

  it("observes concurrent first publication without a false corrupt inventory state", async () => {
    const { root, bytes, sha256, request, evidence } = await fixture();
    let metadataReadStartedResolve = (): void => undefined;
    const metadataReadStarted = new Promise<void>((resolve) => {
      metadataReadStartedResolve = resolve;
    });
    let continueMetadataReadResolve = (): void => undefined;
    const continueMetadataRead = new Promise<void>((resolve) => {
      continueMetadataReadResolve = resolve;
    });

    class DelayedInventoryStore extends SourceImageStore {
      #delayFirstMetadataRead = true;

      protected override async readOptionalFile(
        path: string,
        maximumBytes: number,
      ): Promise<Buffer | undefined> {
        if (
          this.#delayFirstMetadataRead &&
          path.includes(`${sep}object-metadata${sep}`)
        ) {
          this.#delayFirstMetadataRead = false;
          metadataReadStartedResolve();
          await continueMetadataRead;
        }
        return super.readOptionalFile(path, maximumBytes);
      }
    }

    const store = new DelayedInventoryStore(root, 1_000_000);
    await store.initialize();
    const inventory = store.inspectObject(sha256);
    await metadataReadStarted;
    const receipt = await store.put(request, bytes, evidence);
    const inventoryExpectation = expect(inventory).resolves.toMatchObject({
      state: "VERIFIED",
      object: receipt.object,
      bytes,
    });
    continueMetadataReadResolve();
    await inventoryExpectation;
  });

  it("conflicts on a retained request with changed binding or bytes", async () => {
    const { root, bytes, request, evidence } = await fixture();
    const store = new SourceImageStore(root, 1_000_000);
    await store.initialize();
    await store.put(request, bytes, evidence);
    await expect(store.put({
      ...request,
      sourceBinding: {
        ...request.sourceBinding,
        relativePath: "photos/another.png",
      },
    }, bytes, evidence)).rejects.toMatchObject({ code: "conflict" });
    for (const provenanceChange of [
      { manifestFileChangeKind: "ADDED" as const, previousManifestFileSha1: null },
      {
        manifestFileChangeKind: "UPDATED" as const,
        previousManifestFileSha1: "1".repeat(40),
      },
    ]) {
      await expect(store.put({
        ...request,
        sourceBinding: { ...request.sourceBinding, ...provenanceChange },
      }, bytes, evidence)).rejects.toMatchObject({ code: "conflict" });
    }
    await expect(store.put(request, Buffer.from(bytes.subarray(0, bytes.length - 1)), evidence))
      .rejects.toMatchObject({ code: "conflict" });
  });

  it("scopes one request ID separately to Mergin and Drawpile writers", async () => {
    const { root, bytes, request, evidence } = await fixture();
    const store = new SourceImageStore(root, 1_000_000);
    await store.initialize();
    const mergin = await store.put(request, bytes, evidence);
    const drawpileRequest: SourceImageWriteRequestV1 = {
      ...request,
      authority: "DRAWPILE_EXPORT_WRITE",
      sourceBinding: {
        schemaVersion: 1,
        kind: "DRAWPILE_EXPORT",
        drawingDocumentId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2c",
        drawingExportBundleId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2d",
        exportArtifactId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2e",
        artifactRole: "TOPO_PNG",
        sessionUlid: "01hzy3n8w4x6m2j7q9v5t0k1bc",
        resetStartId: 4,
        historyPosition: 88,
        exportBundleSha256: "b".repeat(64),
        exportManifestSha256: "c".repeat(64),
        lineMappingSha256: "d".repeat(64),
      },
    };
    const drawpile = await store.put(drawpileRequest, bytes, evidence);
    expect(drawpile.requestId).toBe(mergin.requestId);
    expect(drawpile.authority).not.toBe(mergin.authority);
    expect(drawpile.object).toEqual(mergin.object);
  });

  it("rejects symlink ledger entries and non-private files on restart", async () => {
    const { root } = await fixture();
    let store = new SourceImageStore(root, 1_000_000);
    await store.initialize();
    const target = join(root, "outside");
    await writeFile(target, "hostile", { mode: 0o600 });
    const ledgerPath = join(
      root,
      "source-images",
      "requests",
      "mergin-import",
      `${requestId}.json`,
    );
    await symlink(target, ledgerPath);
    store = new SourceImageStore(root, 1_000_000);
    await expect(store.initialize()).rejects.toMatchObject({ code: "corrupt" });
    await unlink(ledgerPath);
    await writeFile(ledgerPath, "{}\n", { mode: 0o600 });
    await chmod(ledgerPath, 0o644);
    await expect(new SourceImageStore(root, 1_000_000).initialize())
      .rejects.toMatchObject({ code: "corrupt" });
    await chmod(ledgerPath, 0o600);
    store = new SourceImageStore(root, 1_000_000);
    await store.initialize();
    await expect(store.readRequest("MERGIN_IMPORT", requestId))
      .rejects.toMatchObject({ code: "corrupt" });
    await expect(access(target)).resolves.toBeUndefined();
  });
});
