import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import {
  canonicalJson,
  CatalogMediaCopyRequestV1Schema,
  type CatalogMediaCopyReceiptV1,
  type CatalogMediaCopyRequestV1,
} from "@topomare/rockdb-contracts";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyReconciliationPlan,
  createReconciliationPlan,
  readReconciliationPlan,
  reconciliationPlanSha256,
  type CatalogReconciliationDatabase,
  type QuarantineMoveEvidence,
  type QuarantineCandidate,
  type ReconciliationConfig,
  type ReconciliationPlan,
  writeNewPlan,
} from "../lib/catalog-media-reconciliation.js";

const RUN_ID = "00000000-0000-4000-8000-000000000001";
const BACKUP_ID = "00000000-0000-4000-8000-000000000002";
const IMAGE_ID = `sha256:${"a".repeat(64)}`;

class FakeDatabase implements CatalogReconciliationDatabase {
  recorded?: ReconciliationPlan;
  readonly moved: string[] = [];
  readonly retainedEvidence = new Map<string, QuarantineMoveEvidence>();

  constructor(readonly referenced: ReadonlySet<string> = new Set()) {}

  async referencedObjectDigests(): Promise<ReadonlySet<string>> {
    return this.referenced;
  }

  async recordPlan(plan: ReconciliationPlan): Promise<void> {
    this.recorded = plan;
  }

  async quarantineCandidate(
    _plan: ReconciliationPlan,
    candidate: QuarantineCandidate,
    move: (retainedEvidence?: unknown) => Promise<QuarantineMoveEvidence>,
  ): Promise<boolean> {
    const retained = this.retainedEvidence.get(candidate.sha256);
    const evidence = await move(retained);
    if (retained) return false;
    this.retainedEvidence.set(candidate.sha256, evidence);
    this.moved.push(candidate.sha256);
    return true;
  }
}

afterEach(() => {
  delete process.env.ROCKDB_RECONCILIATION_IMAGE_ID;
});

describe("RockDB catalog media reconciliation", () => {
  it("plans only unreferenced RockDB CAS objects and quarantines the reviewed plan", async () => {
    const fixture = await createFixture();
    process.env.ROCKDB_RECONCILIATION_IMAGE_ID = IMAGE_ID;
    const database = new FakeDatabase(new Set([fixture.referencedSha256]));
    const plan = await createReconciliationPlan(
      fixture.config,
      database,
      RUN_ID,
      () => new Date("2026-08-20T12:00:00.000Z"),
    );

    expect(plan.quarantineCandidates).toEqual([
      expect.objectContaining({
        sha256: fixture.orphanSha256,
        provenanceStatus: "UNBOUND_DISCOVERED",
      }),
    ]);
    const firstApply = await applyReconciliationPlan(
      fixture.config,
      database,
      plan,
      reconciliationPlanSha256(plan),
      () => new Date("2026-08-20T12:01:00.000Z"),
    );

    const target = join(
      fixture.root,
      "catalog-quarantine",
      RUN_ID,
      "sha256",
      fixture.orphanSha256.slice(0, 2),
      fixture.orphanSha256,
    );
    expect(await readFile(target, "utf8")).toBe("orphan");
    expect((await stat(fixture.orphanPath).catch(() => undefined))).toBeUndefined();
    expect(database.recorded).toEqual(plan);
    expect(database.moved).toEqual([fixture.orphanSha256]);
    expect(firstApply.moved).toBe(1);

    const secondApply = await applyReconciliationPlan(
      fixture.config,
      database,
      plan,
      reconciliationPlanSha256(plan),
      () => new Date("2026-08-20T12:02:00.000Z"),
    );
    expect(secondApply.moved).toBe(0);
    expect(database.moved).toEqual([fixture.orphanSha256]);
  });

  it("fails closed when a referenced Catalog object is missing", async () => {
    const fixture = await createFixture();
    process.env.ROCKDB_RECONCILIATION_IMAGE_ID = IMAGE_ID;
    const missing = "f".repeat(64);
    await expect(
      createReconciliationPlan(fixture.config, new FakeDatabase(new Set([missing])), RUN_ID),
    ).rejects.toThrow(`referenced catalog object ${missing} is missing`);
  });

  it("requires the reviewed operator image identity", async () => {
    const fixture = await createFixture();
    await expect(
      createReconciliationPlan(fixture.config, new FakeDatabase(), RUN_ID),
    ).rejects.toThrow("running reconciliation image ID");
  });

  it("moves complete copy-ledger evidence with its object and rejects post-PLAN evidence", async () => {
    const fixture = await createFixture();
    process.env.ROCKDB_RECONCILIATION_IMAGE_ID = IMAGE_ID;
    const ledger = await writeCompleteCopyLedger(fixture.root, fixture.orphanSha256, 6);
    const database = new FakeDatabase(new Set([fixture.referencedSha256]));
    const plan = await createReconciliationPlan(fixture.config, database, RUN_ID);
    expect(plan.quarantineCandidates[0]).toMatchObject({
      provenanceStatus: "COMPLETE_UNCHECKPOINTED_COPY_LEDGER",
      copyLedger: [{ requestId: ledger.request.requestId }],
    });
    await applyReconciliationPlan(
      fixture.config,
      database,
      plan,
      reconciliationPlanSha256(plan),
    );
    expect(await stat(ledger.requestPath).catch(() => undefined)).toBeUndefined();
    expect(await stat(ledger.receiptPath).catch(() => undefined)).toBeUndefined();
    expect(await readFile(join(
      fixture.root,
      "catalog-quarantine",
      RUN_ID,
      "copy-requests",
      `${ledger.request.requestId}.json`,
    ), "utf8")).toBe(`${canonicalJson(ledger.request)}\n`);

    const racedFixture = await createFixture();
    const racedPlan = await createReconciliationPlan(
      racedFixture.config,
      new FakeDatabase(new Set([racedFixture.referencedSha256])),
      RUN_ID,
    );
    await writeCompleteCopyLedger(racedFixture.root, racedFixture.orphanSha256, 6);
    await expect(applyReconciliationPlan(
      racedFixture.config,
      new FakeDatabase(new Set([racedFixture.referencedSha256])),
      racedPlan,
      reconciliationPlanSha256(racedPlan),
    )).rejects.toThrow("unplanned copy ledger evidence after PLAN");
  });

  it("recognizes verified managed Drawpile revision ledgers without raster source fields", async () => {
    const fixture = await createFixture();
    process.env.ROCKDB_RECONCILIATION_IMAGE_ID = IMAGE_ID;
    const ledger = await writeCompleteCopyLedger(
      fixture.root,
      fixture.orphanSha256,
      6,
      "DRAWPILE_REVISION_PNG",
    );
    const plan = await createReconciliationPlan(
      fixture.config,
      new FakeDatabase(new Set([fixture.referencedSha256])),
      RUN_ID,
    );
    expect(plan.quarantineCandidates[0]).toMatchObject({
      provenanceStatus: "COMPLETE_UNCHECKPOINTED_COPY_LEDGER",
      copyLedger: [{ requestId: ledger.request.requestId }],
    });
  });

  it("resumes a physical move after database rollback without changing sealed evidence", async () => {
    const fixture = await createFixture();
    process.env.ROCKDB_RECONCILIATION_IMAGE_ID = IMAGE_ID;
    const ledger = await writeCompleteCopyLedger(fixture.root, fixture.orphanSha256, 6);
    const database = new FakeDatabase(new Set([fixture.referencedSha256]));
    const plan = await createReconciliationPlan(fixture.config, database, RUN_ID);
    const target = join(
      fixture.root,
      "catalog-quarantine",
      RUN_ID,
      "sha256",
      fixture.orphanSha256.slice(0, 2),
      fixture.orphanSha256,
    );
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    for (const directory of [
      join(fixture.root, "catalog-quarantine"),
      join(fixture.root, "catalog-quarantine", RUN_ID),
      join(fixture.root, "catalog-quarantine", RUN_ID, "sha256"),
      dirname(target),
    ]) await chmod(directory, 0o700);
    await rename(fixture.orphanPath, target);
    const requestTarget = join(
      fixture.root,
      "catalog-quarantine",
      RUN_ID,
      "copy-requests",
      `${ledger.request.requestId}.json`,
    );
    await mkdir(dirname(requestTarget), { recursive: true, mode: 0o700 });
    await chmod(dirname(requestTarget), 0o700);
    await rename(ledger.requestPath, requestTarget);

    const result = await applyReconciliationPlan(
      fixture.config,
      database,
      plan,
      reconciliationPlanSha256(plan),
      () => new Date("2026-08-20T12:03:00.000Z"),
    );
    expect(result.moved).toBe(1);
    expect(database.retainedEvidence.get(fixture.orphanSha256)).toMatchObject({
      recoveredAfterDatabaseRollback: true,
      quarantinedCopyRequestIds: [ledger.request.requestId],
    });
    expect(await stat(ledger.requestPath).catch(() => undefined)).toBeUndefined();
  });

  it("blocks a complete ledger whose object is absent", async () => {
    const fixture = await createFixture();
    process.env.ROCKDB_RECONCILIATION_IMAGE_ID = IMAGE_ID;
    const missing = "e".repeat(64);
    await writeCompleteCopyLedger(fixture.root, missing, 6);
    await expect(
      createReconciliationPlan(
        fixture.config,
        new FakeDatabase(new Set([fixture.referencedSha256])),
        RUN_ID,
      ),
    ).rejects.toThrow(`complete catalog copy ledger ${missing} has no physical object`);
  });

  it("writes one canonical run-bound plan without replacing retained evidence", async () => {
    const fixture = await createFixture();
    process.env.ROCKDB_RECONCILIATION_IMAGE_ID = IMAGE_ID;
    const plan = await createReconciliationPlan(
      fixture.config,
      new FakeDatabase(new Set([fixture.referencedSha256])),
      RUN_ID,
    );
    await writeNewPlan(fixture.config.planFile, plan);
    expect(await readReconciliationPlan(fixture.config.planFile)).toEqual(plan);
    await expect(writeNewPlan(fixture.config.planFile, plan)).rejects.toMatchObject({ code: "EEXIST" });
    await expect(writeNewPlan(join(fixture.root, "plan.json"), plan)).rejects.toThrow(
      "unique and bound to its run ID",
    );
  });
});

async function createFixture(): Promise<{
  root: string;
  config: ReconciliationConfig;
  referencedSha256: string;
  orphanSha256: string;
  orphanPath: string;
}> {
  const root = await mkdtemp(join(tmpdir(), "rockdb-reconcile-"));
  await chmod(root, 0o700);
  for (const directory of [
    "catalog",
    "catalog/sha256",
    "catalog/copy-requests",
    "catalog/copy-receipts",
  ]) {
    const path = join(root, directory);
    await mkdir(path, { mode: 0o700 });
    await chmod(path, 0o700);
  }
  const referencedSha256 = sha256("referenced");
  const orphanSha256 = sha256("orphan");
  const referencedPath = await writeObject(root, referencedSha256, "referenced");
  const orphanPath = await writeObject(root, orphanSha256, "orphan");
  expect(await readFile(referencedPath, "utf8")).toBe("referenced");
  const config: ReconciliationConfig = {
    schemaVersion: 1,
    databaseUrlFile: join(root, "database-url"),
    mediaRoot: root,
    planFile: join(root, `plan-${RUN_ID}.json`),
    sourceCommit: "1".repeat(40),
    releaseManifestSha256: "2".repeat(64),
    backupEpochId: BACKUP_ID,
    databaseBackupManifestSha256: "3".repeat(64),
    mediaBackupManifestSha256: "4".repeat(64),
    operatorImageId: IMAGE_ID,
    quiescenceReceiptSha256: "5".repeat(64),
    pixelDecoderSha256: "6".repeat(64),
    maximumObjectBytes: 1_048_576,
  };
  return { root, config, referencedSha256, orphanSha256, orphanPath };
}

async function writeObject(root: string, digest: string, contents: string): Promise<string> {
  const prefix = join(root, "catalog", "sha256", digest.slice(0, 2));
  await mkdir(prefix, { mode: 0o700 });
  await chmod(prefix, 0o700);
  const path = join(prefix, digest);
  await writeFile(path, contents, { mode: 0o600 });
  await chmod(path, 0o600);
  return path;
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

async function writeCompleteCopyLedger(
  root: string,
  digest: string,
  byteSize: number,
  kind: "ROCKDEV_PHOTO" | "DRAWPILE_REVISION_PNG" = "ROCKDEV_PHOTO",
) {
  const source = kind === "ROCKDEV_PHOTO" ? {
      kind,
      protectedPhotoId: "00000000-0000-4000-8000-000000000103",
      blobId: "00000000-0000-4000-8000-000000000104",
      sourceLocator: {
        kind: "DIRECT_PROTECTED_UPLOAD" as const,
        uploadId: "00000000-0000-4000-8000-000000000105",
      },
      objectKey: `protected/sha256/${digest.slice(0, 2)}/${digest}`,
      sha256: digest,
      byteSize,
      mimeType: "image/png" as const,
      width: 1,
      height: 1,
      canonicalPixelSha256: "b".repeat(64),
      pixelDecoderSha256: "c".repeat(64),
    } : {
      kind,
      drawingDocumentId: "00000000-0000-4000-8000-000000000103",
      drawingRevisionId: "00000000-0000-4000-8000-000000000104",
      revisionNumber: 1,
      objectKey: `sha256/${digest.slice(0, 2)}/${digest}`,
      sha256: digest,
      byteSize,
      mimeType: "image/png" as const,
      recordingPrefixSha256: "d".repeat(64),
      snapshotSha256: "e".repeat(64),
      lineMappingSha256: "f".repeat(64),
    };
  const request: CatalogMediaCopyRequestV1 = CatalogMediaCopyRequestV1Schema.parse({
    schemaVersion: 1,
    requestId: "00000000-0000-4000-8000-000000000101",
    proposalId: "00000000-0000-4000-8000-000000000102",
    topoLocalRef: "topo-ledger-test",
    source,
  });
  const receiptBody = {
    schemaVersion: 1 as const,
    requestId: request.requestId,
    requestSha256: sha256(canonicalJson(request)),
    catalogObjectKey: `catalog/sha256/${digest.slice(0, 2)}/${digest}`,
    sha256: digest,
    byteSize,
    mimeType: "image/png" as const,
    width: 1,
    height: 1,
    canonicalPixelSha256: "b".repeat(64),
    pixelDecoderSha256: "c".repeat(64),
    verifierId: "rockdb-media/test-ledger",
    verifiedAt: "2026-08-20T12:00:00.000Z",
  };
  const receipt: CatalogMediaCopyReceiptV1 = {
    ...receiptBody,
    receiptSha256: sha256(canonicalJson(receiptBody)),
  };
  const requestPath = join(root, "catalog", "copy-requests", `${request.requestId}.json`);
  const receiptPath = join(root, "catalog", "copy-receipts", `${request.requestId}.json`);
  await writeFile(requestPath, `${canonicalJson(request)}\n`, { mode: 0o600, flag: "wx" });
  await writeFile(receiptPath, `${canonicalJson(receipt)}\n`, { mode: 0o600, flag: "wx" });
  return { request, receipt, requestPath, receiptPath };
}
