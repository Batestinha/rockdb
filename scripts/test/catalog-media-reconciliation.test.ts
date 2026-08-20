import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, renameSync } from "node:fs";
import { chmod, lstat, mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { canonicalJson } from "@topomare/contracts";
import { decodeImageEvidence, pixelDecoderSha256 } from "../../packages/pixel-decoder/src/index.js";
import { describe, expect, it } from "vitest";
import {
  applyReconciliationBundle,
  createAndPublishReconciliationBundle,
  createReconciliationBundle,
  scanStorageRoot,
  writeExclusiveCanonicalJson,
  type CatalogMediaReconciliationConfig,
  type DatabaseManifest,
  type FullDatabaseManifest,
  type LedgerPlan,
  type MoveEvidence,
  type QuarantineEventState,
  type ReconciliationDatabase,
  type RunnerRuntimeIdentity,
} from "../lib/catalog-media-reconciliation.js";

const requestId = "31000000-0000-4000-8000-000000000001";
const proposalId = "31000000-0000-4000-8000-000000000002";
const photoId = "31000000-0000-4000-8000-000000000003";
const blobId = "31000000-0000-4000-8000-000000000004";
const uploadId = "31000000-0000-4000-8000-000000000005";
const runId = "31000000-0000-4000-8000-000000000006";
const secondRunId = "31000000-0000-4000-8000-000000000009";
const backupEpochId = "31000000-0000-4000-8000-000000000010";
const operationTime = () => new Date("2026-08-20T09:10:00.000Z");
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVQImWMQ1Y38D8IMMAYAM+YGaW/gw7sAAAAASUVORK5CYII=",
  "base64",
);

const requiredDirectories = [
  "authorizations", "staged", "objects/sha256", "object-metadata/sha256",
  "finalized-uploads", "rejected-uploads", "cleanup-preparations", "cleanup-receipts",
  "mergin-promotion-outcomes", "tombstones/sha256",
  "source-images/requests/mergin-import", "source-images/requests/drawpile-export-write",
  "source-images/receipts/mergin-import", "source-images/receipts/drawpile-export-write",
  "source-images/objects/sha256", "source-images/object-metadata/sha256",
  "catalog/copy-requests", "catalog/copy-receipts", "catalog/sha256",
];

class FakeDatabase implements ReconciliationDatabase {
  readonly events: string[] = [];
  readonly states = new Map<string, QuarantineEventState>();
  readonly moveEvidence = new Map<string, MoveEvidence>();
  plan: LedgerPlan | null = null;
  planPublicationLockRequested = false;
  private manifestCaptureCount = 0;

  constructor(
    readonly manifest: DatabaseManifest,
    readonly fullManifest: FullDatabaseManifest = emptyFullManifest(),
    readonly beforeManifestCapture?: (captureCount: number) => void,
  ) {}
  async captureManifest(): Promise<DatabaseManifest> {
    this.manifestCaptureCount += 1;
    this.beforeManifestCapture?.(this.manifestCaptureCount);
    return this.manifest;
  }
  async captureFullManifest(): Promise<FullDatabaseManifest> { return this.fullManifest; }
  async acquireGlobalLock(lockApplicationTables = false): Promise<() => Promise<void>> {
    this.planPublicationLockRequested ||= lockApplicationTables;
    return async () => undefined;
  }
  async readRecordedPlan(): Promise<{ planSha256: string; plan: unknown } | null> {
    return this.plan ? { planSha256: sha(canonicalJson(this.plan)), plan: this.plan } : null;
  }
  async recordPlan(plan: LedgerPlan): Promise<void> { this.plan = plan; }
  async readEventState(_run: string, objectSha: string): Promise<QuarantineEventState> {
    return this.states.get(objectSha) ?? {
      requested: false, moved: false, moveEvidence: null, moveEvidenceSha256: null,
    };
  }
  async recordEvent(_run: string, objectSha: string, kind: "REQUESTED"): Promise<void> {
    this.events.push(kind);
    const state = this.states.get(objectSha) ?? {
      requested: false, moved: false, moveEvidence: null, moveEvidenceSha256: null,
    };
    this.states.set(objectSha, {
      requested: state.requested || kind === "REQUESTED",
      moved: state.moved,
      moveEvidence: state.moveEvidence,
      moveEvidenceSha256: state.moveEvidenceSha256,
    });
  }
  async finalizeMove(_run: string, objectSha: string, move: () => Promise<MoveEvidence>): Promise<void> {
    const evidence = await move();
    this.moveEvidence.set(objectSha, evidence);
    this.events.push("MOVED");
    this.states.set(objectSha, {
      requested: true,
      moved: true,
      moveEvidence: evidence,
      moveEvidenceSha256: sha(canonicalJson(evidence)),
    });
  }
}

describe("Catalog media reconciliation", () => {
  it("builds a reviewed plan and performs only the reversible zero-reference move", async () => {
    const fixture = await createFixture();
    const database = new FakeDatabase(fixture.manifest);
    const bundle = await createAndPublishReconciliationBundle(
      fixture.config, database, operationTime, runId, fixture.runtimeIdentity,
    );

    expect(bundle.status).toBe("READY");
    expect(database.planPublicationLockRequested).toBe(true);
    expect(bundle.planSha256).toBe(sha(canonicalJson(bundle.plan)));
    expect(bundle.plan?.quarantineCandidates).toEqual([{
      sha256: fixture.objectSha256,
      sourceObjectKey: `catalog/sha256/${fixture.objectSha256.slice(0, 2)}/${fixture.objectSha256}`,
      quarantineObjectKey:
        `catalog-quarantine/${runId}/sha256/${fixture.objectSha256.slice(0, 2)}/${fixture.objectSha256}`,
      byteSize: fixture.bytes.length,
      provenanceStatus: "COMPLETE_UNCHECKPOINTED_COPY_LEDGER",
    }]);

    expect((await lstat(fixture.config.planFile)).mode & 0o777).toBe(0o600);
    await expect(writeExclusiveCanonicalJson(fixture.config.planFile, bundle))
      .rejects.toMatchObject({ code: "EEXIST" });

    await fixture.writeOperationEvidence("APPLY", runId, bundle.planSha256);
    await expect(applyReconciliationBundle(
      fixture.config, database, bundle, bundle.planSha256!, operationTime, fixture.runtimeIdentity,
    )).resolves.toMatchObject({
      moved: 1,
      resumed: 0,
      alreadyMoved: 0,
      applyReceiptFile: fixture.config.applyReceiptFile,
      applyReceiptSha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
    });
    expect((await lstat(fixture.config.applyReceiptFile)).mode & 0o777).toBe(0o600);
    expect(database.events).toEqual(["REQUESTED", "MOVED"]);
    await expect(lstat(join(fixture.root, bundle.plan!.quarantineCandidates[0]!.sourceObjectKey)))
      .rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(join(fixture.root, bundle.plan!.quarantineCandidates[0]!.quarantineObjectKey)))
      .toEqual(fixture.bytes);

    await expect(applyReconciliationBundle(
      fixture.config, database, bundle, "0".repeat(64), operationTime, fixture.runtimeIdentity,
    )).rejects.toThrow(/exact reviewed plan SHA-256/u);
    await expect(applyReconciliationBundle(
      fixture.config, database, bundle, bundle.planSha256!, operationTime, fixture.runtimeIdentity,
    )).resolves.toMatchObject({
      moved: 0,
      resumed: 0,
      alreadyMoved: 1,
      applyReceiptFile: fixture.config.applyReceiptFile,
      applyReceiptSha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
    });
  });

  it("keeps an independently decoded object when catalog.media_assets exactly references it", async () => {
    const fixture = await createFixture();
    const manifest = structuredClone(fixture.manifest);
    manifest.catalogAssets.push({
      id: "31000000-0000-4000-8000-000000000007",
      objectKey: `catalog/sha256/${fixture.objectSha256.slice(0, 2)}/${fixture.objectSha256}`,
      sha256: fixture.objectSha256,
      byteSize: fixture.bytes.length,
      mimeType: fixture.evidence.mimeType,
      width: fixture.evidence.width,
      height: fixture.evidence.height,
      canonicalPixelSha256: fixture.evidence.canonicalPixelSha256,
      pixelDecoderSha256: fixture.evidence.pixelDecoderSha256,
    });
    manifest.catalogVerifications.push({
      checkpointId: "31000000-0000-4000-8000-000000000008",
      mediaRole: "ROCKDEV_PHOTO",
      assetId: "31000000-0000-4000-8000-000000000007",
      copyRequest: fixture.request,
      copyReceipt: fixture.receipt,
    });
    const bundle = await createReconciliationBundle(
      fixture.config, new FakeDatabase(manifest), operationTime, runId, fixture.runtimeIdentity,
    );
    expect(bundle.status).toBe("READY");
    expect(bundle.plan?.quarantineCandidates).toEqual([]);
  });

  it("reconciles an existing quarantine object against its exact immutable plan and events", async () => {
    const fixture = await createFixture();
    const initialDatabase = new FakeDatabase(fixture.manifest);
    const first = await createReconciliationBundle(
      fixture.config, initialDatabase, operationTime, runId, fixture.runtimeIdentity,
    );
    await fixture.writeOperationEvidence("APPLY", runId, first.planSha256);
    await applyReconciliationBundle(
      fixture.config, initialDatabase, first, first.planSha256!, operationTime, fixture.runtimeIdentity,
    );
    const manifest = structuredClone(fixture.manifest);
    manifest.reconciliationRuns.push({
      id: runId,
      planSha256: first.planSha256!,
      quarantineCandidateCount: 1,
      plan: first.plan,
      auditEventId: "100",
    });
    manifest.quarantineEvents.push(
      { runId, objectSha256: fixture.objectSha256, eventKind: "REQUESTED",
        sourceObjectKey: first.plan!.quarantineCandidates[0]!.sourceObjectKey,
        quarantineObjectKey: first.plan!.quarantineCandidates[0]!.quarantineObjectKey,
        byteSize: fixture.bytes.length,
        provenanceStatus: "COMPLETE_UNCHECKPOINTED_COPY_LEDGER",
        moveEvidence: null, moveEvidenceSha256: null, auditEventId: "101" },
      { runId, objectSha256: fixture.objectSha256, eventKind: "MOVED",
        sourceObjectKey: first.plan!.quarantineCandidates[0]!.sourceObjectKey,
        quarantineObjectKey: first.plan!.quarantineCandidates[0]!.quarantineObjectKey,
        byteSize: fixture.bytes.length,
        provenanceStatus: "COMPLETE_UNCHECKPOINTED_COPY_LEDGER",
        moveEvidence: initialDatabase.moveEvidence.get(fixture.objectSha256)!,
        moveEvidenceSha256: sha(canonicalJson(initialDatabase.moveEvidence.get(fixture.objectSha256)!)),
        auditEventId: "102" },
    );
    await fixture.writeOperationEvidence("PLAN", secondRunId, null);
    const second = await createReconciliationBundle(
      fixture.config, new FakeDatabase(manifest), operationTime, secondRunId, fixture.runtimeIdentity,
    );
    expect(second.status).toBe("READY");
    expect(second.plan?.quarantineCandidates).toEqual([]);
  });

  it("fails closed on symlinks and on a changed backup artifact", async () => {
    const fixture = await createFixture();
    await symlink("../catalog", join(fixture.root, "source-images", "bad-link"));
    await expect(scanStorageRoot(fixture.root, fixture.scanOptions))
      .rejects.toThrow(/symbolic links are forbidden/u);

    const second = await createFixture();
    await privateWrite(second.databaseBackupArtifact, "changed-backup");
    await expect(createReconciliationBundle(
      second.config, new FakeDatabase(second.manifest), operationTime, runId, second.runtimeIdentity,
    )).rejects.toThrow(/backup artifact contract failed|digest differs/u);
  });

  it("refuses publication when an identical path is inode-replaced between scans", async () => {
    const fixture = await createFixture();
    const objectPath = join(
      fixture.root,
      "catalog",
      "sha256",
      fixture.objectSha256.slice(0, 2),
      fixture.objectSha256,
    );
    const replacementPath = join(dirname(fixture.root), "replacement-object");
    copyFileSync(objectPath, replacementPath);
    chmodSync(replacementPath, 0o600);
    const database = new FakeDatabase(fixture.manifest, emptyFullManifest(), (captureCount) => {
      if (captureCount === 2) renameSync(replacementPath, objectPath);
    });

    await expect(createAndPublishReconciliationBundle(
      fixture.config, database, operationTime, runId, fixture.runtimeIdentity,
    )).rejects.toThrow(/storage path identity changed/u);
    await expect(lstat(fixture.config.planFile)).rejects.toMatchObject({ code: "ENOENT" });
  });
});

async function createFixture(): Promise<{
  root: string;
  config: CatalogMediaReconciliationConfig;
  bytes: Buffer;
  objectSha256: string;
  request: unknown;
  receipt: unknown;
  evidence: Awaited<ReturnType<typeof decodeImageEvidence>>;
  manifest: DatabaseManifest;
  scanOptions: {
    maximumObjectBytes: number;
    maximumPixels: number;
    expectedPixelDecoderSha256: string;
    expectedMediaUid: number;
    expectedMediaGid: number;
  };
  runtimeIdentity: () => RunnerRuntimeIdentity;
  databaseBackupArtifact: string;
  writeOperationEvidence: (
    operation: "PLAN" | "APPLY" | "CAPTURE_EMPTY" | "RESTORE_VERIFY",
    operationRunId: string,
    planSha256: string | null,
  ) => Promise<void>;
}> {
  const parent = await mkdtemp(join(tmpdir(), "topomare-catalog-reconcile-"));
  await chmod(parent, 0o700);
  const root = join(parent, "media");
  const evidenceDirectory = join(parent, "evidence");
  await mkdir(root, { mode: 0o700 });
  await mkdir(evidenceDirectory, { mode: 0o700 });
  for (const directory of requiredDirectories) {
    const path = join(root, directory);
    await mkdir(path, { recursive: true, mode: 0o700 });
    let cursor = path;
    while (cursor.startsWith(root)) {
      await chmod(cursor, 0o700);
      if (cursor === root) break;
      cursor = dirname(cursor);
    }
  }
  const bytes = png;
  const objectSha256 = sha(bytes);
  const prefix = objectSha256.slice(0, 2);
  const evidence = await decodeImageEvidence(bytes, 1_000_000);
  await mkdir(join(root, "catalog", "sha256", prefix), { mode: 0o700 });
  const request = {
    schemaVersion: 1,
    requestId,
    proposalId,
    topoLocalRef: "topo-one",
    source: {
      kind: "ROCKDEV_PHOTO",
      protectedPhotoId: photoId,
      blobId,
      sourceLocator: { kind: "DIRECT_PROTECTED_UPLOAD", uploadId },
      objectKey: `sha256/${prefix}/${objectSha256}`,
      sha256: objectSha256,
      byteSize: bytes.length,
      mimeType: evidence.mimeType,
      width: evidence.width,
      height: evidence.height,
      canonicalPixelSha256: evidence.canonicalPixelSha256,
      pixelDecoderSha256: evidence.pixelDecoderSha256,
    },
  } as const;
  const receiptBody = {
    schemaVersion: 1,
    requestId,
    requestSha256: sha(canonicalJson(request)),
    catalogObjectKey: `catalog/sha256/${prefix}/${objectSha256}`,
    sha256: objectSha256,
    byteSize: bytes.length,
    mimeType: evidence.mimeType,
    width: evidence.width,
    height: evidence.height,
    canonicalPixelSha256: evidence.canonicalPixelSha256,
    pixelDecoderSha256: evidence.pixelDecoderSha256,
    verifierId: "fixture-verifier",
    verifiedAt: "2026-08-20T09:00:00.000Z",
  } as const;
  const receipt = { ...receiptBody, receiptSha256: sha(canonicalJson(receiptBody)) };
  await privateWrite(join(root, "catalog", "copy-requests", `${requestId}.json`), `${canonicalJson(request)}\n`);
  await privateWrite(join(root, "catalog", "copy-receipts", `${requestId}.json`), `${canonicalJson(receipt)}\n`);
  await privateWrite(join(root, "catalog", "sha256", prefix, objectSha256), bytes);
  const protectedMetadata = {
    schemaVersion: 1,
    objectKey: `sha256/${prefix}/${objectSha256}`,
    sha256: objectSha256,
    byteSize: bytes.length,
    mimeType: evidence.mimeType,
    width: evidence.width,
    height: evidence.height,
    canonicalPixelSha256: evidence.canonicalPixelSha256,
    pixelDecoderSha256: evidence.pixelDecoderSha256,
    verifiedAt: "2026-08-20T08:59:00.000Z",
  } as const;
  await mkdir(join(root, "objects", "sha256", prefix), { mode: 0o700 });
  await mkdir(join(root, "object-metadata", "sha256", prefix), { mode: 0o700 });
  await privateWrite(join(root, "objects", "sha256", prefix, objectSha256), bytes);
  await privateWrite(
    join(root, "object-metadata", "sha256", prefix, `${objectSha256}.json`),
    `${canonicalJson(protectedMetadata)}\n`,
  );
  await privateWrite(join(root, "finalized-uploads", `${uploadId}.json`), `${canonicalJson({
    schemaVersion: 1,
    uploadId,
    stagedObjectKey: `staged/rockdev/${uploadId}`,
    object: protectedMetadata,
  })}\n`);

  const manifest = emptyManifest();
  manifest.protectedObjects.push({
    id: blobId,
    objectKey: protectedMetadata.objectKey,
    sha256: objectSha256,
    byteSize: bytes.length,
    mimeType: evidence.mimeType,
    width: evidence.width,
    height: evidence.height,
    verifiedAt: protectedMetadata.verifiedAt,
    purgedAt: null,
    photoEvidence: [{
      canonicalPixelSha256: evidence.canonicalPixelSha256,
      pixelDecoderSha256: evidence.pixelDecoderSha256,
    }],
  });
  manifest.uploadIntents.push({
    id: uploadId,
    stagedObjectKey: `staged/rockdev/${uploadId}`,
    expectedSha256: objectSha256,
    expectedByteSize: bytes.length,
    expectedMimeType: evidence.mimeType,
    expectedWidth: evidence.width,
    expectedHeight: evidence.height,
    expiresAt: "2026-08-20T10:00:00.000Z",
    state: "COMPLETED",
    gatewayRejectionReceipt: null,
    protectedObjectSha256: objectSha256,
  });
  manifest.protectedPhotoProvenance.push({
    protectedPhotoId: photoId,
    photoSubmissionId: "31000000-0000-4000-8000-000000000011",
    blobId,
    sourceKind: "DIRECT",
    uploadIntentId: uploadId,
    merginImportId: null,
    objectKey: protectedMetadata.objectKey,
    sha256: objectSha256,
    byteSize: bytes.length,
    mimeType: evidence.mimeType,
    width: evidence.width,
    height: evidence.height,
    canonicalPixelSha256: evidence.canonicalPixelSha256,
    pixelDecoderSha256: evidence.pixelDecoderSha256,
  });

  const databaseBackupArtifact = join(parent, "database.dump");
  const mediaBackupArtifact = join(parent, "media.tar");
  await privateWrite(databaseBackupArtifact, "database-backup");
  await privateWrite(mediaBackupArtifact, "media-backup");
  const sourceCommit = "c".repeat(40);
  const databaseBackupManifestFile = join(parent, "database-backup.json");
  const mediaBackupManifestFile = join(parent, "media-backup.json");
  const operatorImageId = `sha256:${"f".repeat(64)}`;
  const imageReference = `ghcr.io/batestinha/topomare-operator@sha256:${"9".repeat(64)}`;
  const platformBuildManifestFile = join(parent, "build-manifest.json");
  const buildManifest = {
    schemaVersion: 1,
    version: "test-release",
    source: { commit: sourceCommit, tree: "d".repeat(40) },
    buildFrontend: `docker/dockerfile:1.7@sha256:${"1".repeat(64)}`,
    baseImages: {
      node: `node@sha256:${"2".repeat(64)}`,
      nginx: `nginx@sha256:${"3".repeat(64)}`,
    },
    mediaGatewayPixelDecoderSha256: pixelDecoderSha256(),
    buildArguments: {
      drawpileExtAuthGroup: "drawpile-users",
      merginUrl: "https://rockdevmap.topomare.de",
      drawpileClientUrl: "https://rockdevdraw.topomare.de",
      catalogReviewUrlTemplate: "https://rockdb.topomare.de/review/{id}",
      mapTileUrlTemplate: "https://tiles.example/{z}/{x}/{y}",
      mapTileAttribution: "fixture",
    },
    images: [
      ["api", "10001:10001"], ["media-gateway", "10002:10002"],
      ["media-retention-worker", "10003:10003"], ["operator", "10001:10001"],
      ["hub-web", "101:101"], ["catalog-web", "101:101"], ["rockdev-web", "101:101"],
    ].map(([target, user], index) => ({
      target,
      tag: target === "operator" ? imageReference : `fixture:${target}`,
      imageId: target === "operator" ? operatorImageId : `sha256:${String(index + 1).repeat(64)}`,
      sizeBytes: 1000 + index,
      user,
    })),
  };
  const buildManifestBytes = `${JSON.stringify(buildManifest, null, 2)}\n`;
  await privateWrite(platformBuildManifestFile, buildManifestBytes);

  const configFile = join(parent, "config.json");
  const initialQuiescenceReceiptFile = join(parent, "initial-quiescence.json");
  const quiescenceReceiptFile = join(parent, "quiescence.json");
  const runnerReleaseManifestFile = join(parent, "runner-release.json");
  const runnerAttestationFile = join(evidenceDirectory, "runner-attestation.json");
  const uid = process.getuid!();
  const gid = process.getgid!();
  const config: CatalogMediaReconciliationConfig = {
    schemaVersion: 1,
    configFile,
    databaseCredentialFile: join(parent, "database-url"),
    expectedDatabaseHost: "database",
    expectedDatabasePort: 5432,
    databaseBackupManifestFile,
    mediaBackupManifestFile,
    platformBuildManifestFile,
    runnerReleaseManifestFile,
    runnerAttestationFile,
    applyReceiptFile: join(evidenceDirectory, "apply-receipt.json"),
    mediaRoot: root,
    planFile: join(evidenceDirectory, "plan.json"),
    initialQuiescenceReceiptFile,
    quiescenceReceiptFile,
    sourceCommit,
    maximumObjectBytes: 1024 * 1024,
    maximumPixels: 1_000_000,
    expectedPixelDecoderSha256: pixelDecoderSha256(),
    expectedMediaUid: uid,
    expectedMediaGid: gid,
    expectedDockerEngineId: "fixture-engine",
    expectedDatabaseNetwork: {
      name: "fixture_backend", id: "b".repeat(64), driver: "bridge", internal: true, attachable: false,
    },
    expectedDatabaseNetworkMembers: [{
      containerId: "0".repeat(64),
      containerName: "fixture-database",
      imageId: `sha256:${"8".repeat(64)}`,
    }],
    expectedWriterRuntimes: ([
      "CENTRAL_API", "DRAWPILE_COMMAND_AGENT", "DRAWPILE_EXPORT_WRITER", "MEDIA_GATEWAY",
      "MEDIA_RETENTION_WORKER", "MERGIN_ATTACHMENT_WORKER", "MERGIN_INTAKE_WORKER",
    ] as const).map((service) => ({
      service,
      deploymentId: "fixture-deployment",
      composeProject: "fixture",
      composeService: service.toLowerCase().replaceAll("_", "-"),
      containerName: null,
    })),
    expectedRunnerMounts: [],
    additionalReadOnlyRunnerFiles: [],
    expectedRunnerEntrypoint: ["npm", "run", "catalog-media:reconcile", "--"],
    expectedRunnerCommand: ["placeholder"],
  };
  await privateWrite(
    config.databaseCredentialFile,
    "postgresql://topomare_media_reconciler:password@database:5432/topomare\n",
  );
  const containerId = "a".repeat(64);
  const containerHostname = containerId.slice(0, 12);
  const runtimeIdentity = () => ({ hostname: containerHostname, uid, gid });
  const serviceByOperation = {
    PLAN: "catalog-media-reconciliation-plan",
    APPLY: "catalog-media-reconciliation-apply",
    CAPTURE_EMPTY: "catalog-media-reconciliation-capture-empty",
    RESTORE_VERIFY: "catalog-media-reconciliation-verify-restore",
  } as const;
  const writeOperationEvidence = async (
    operation: keyof typeof serviceByOperation,
    operationRunId: string,
    planSha256: string | null,
  ): Promise<void> => {
    const evidenceReadOnly = !["PLAN", "CAPTURE_EMPTY"].includes(operation);
    const bindMounts = [
      { source: root, destination: root, readOnly: operation !== "APPLY" },
      { source: evidenceDirectory, destination: evidenceDirectory, readOnly: evidenceReadOnly },
      ...[
        configFile, config.databaseCredentialFile, databaseBackupManifestFile,
        mediaBackupManifestFile, platformBuildManifestFile, quiescenceReceiptFile,
        initialQuiescenceReceiptFile, runnerReleaseManifestFile,
        databaseBackupArtifact, mediaBackupArtifact,
      ].map((path) => ({ source: path, destination: path, readOnly: true })),
    ].map((mount) => ({ type: "bind" as const, propagation: "rprivate" as const, ...mount }));
    const mounts = [
      ...bindMounts,
      { type: "tmpfs" as const, source: "" as const, destination: "/tmp" as const,
        readOnly: false as const, propagation: "" as const },
    ];
    config.expectedRunnerMounts = mounts;
    config.expectedRunnerCommand = operation === "PLAN"
      ? ["--plan", "--config", config.configFile, "--run-id", operationRunId]
      : operation === "APPLY"
        ? ["--apply", "--config", config.configFile, "--plan-sha256", planSha256!]
        : operation === "CAPTURE_EMPTY"
          ? ["--capture-empty-restore-target", "--config", config.configFile,
            "--target", config.mediaRoot, "--receipt", join(evidenceDirectory, "empty-target.json")]
          : ["--verify-restore", "--config", config.additionalReadOnlyRunnerFiles[0]!,
            "--restored-config", config.configFile,
            "--empty-target-receipt", join(evidenceDirectory, "empty-target.json")];
    await canonicalPrivateWrite(configFile, config);
    const operationConfigSha256 = sha(canonicalJson(config));
    const [reconciliationLibrary, reconciliationCli, packageLock] = await Promise.all([
      readFile(join(process.cwd(), "scripts/lib/catalog-media-reconciliation.ts")),
      readFile(join(process.cwd(), "scripts/catalog-media-reconciliation.ts")),
      readFile(join(process.cwd(), "package-lock.json")),
    ]);
    const runnerReleaseManifest = {
      schemaVersion: 1,
      operation,
      sourceCommit,
      sourceTree: buildManifest.source.tree,
      operationConfigSha256,
      platformBuildManifestSha256: sha(buildManifestBytes),
      composeFileSha256: "1".repeat(64),
      launcherFileSha256: "2".repeat(64),
      engineClosureHelperSha256: "5".repeat(64),
      configSchemaSha256: "3".repeat(64),
      reconciliationLibrarySha256: sha(reconciliationLibrary),
      reconciliationCliSha256: sha(reconciliationCli),
      packageLockSha256: sha(packageLock),
      renderedComposeSha256: "4".repeat(64),
      operatorImageReference: imageReference,
      operatorImageId,
      createdAt: "2026-08-20T09:00:00.000Z",
    } as const;
    await canonicalPrivateWrite(runnerReleaseManifestFile, runnerReleaseManifest);
    const runtime = ([
      "CENTRAL_API", "DRAWPILE_COMMAND_AGENT", "DRAWPILE_EXPORT_WRITER", "MEDIA_GATEWAY",
      "MEDIA_RETENTION_WORKER", "MERGIN_ATTACHMENT_WORKER", "MERGIN_INTAKE_WORKER",
    ] as const).map((service) => ({
      service, deploymentId: "fixture-deployment", runtimeId: null,
      state: "ABSENT" as const, observedAt: "2026-08-20T09:00:00.000Z",
    }));
    const initialReceipt = {
      schemaVersion: 1, status: "INITIAL_RUNTIME_STOPPED", runId: operationRunId,
      mediaRoot: root, sourceCommit, operationConfigSha256, dockerEngineId: "fixture-engine",
      engineClosureSha256: "6".repeat(64),
      runtime, issuedAt: "2026-08-20T09:00:00.000Z", expiresAt: "2026-08-20T10:00:00.000Z",
      acknowledgedBy: "fixture-operator",
    } as const;
    await canonicalPrivateWrite(initialQuiescenceReceiptFile, initialReceipt);
    const initialReceiptSha256 = sha(canonicalJson(initialReceipt));
    if (operation === "PLAN") {
      await canonicalPrivateWrite(databaseBackupManifestFile, {
        schemaVersion: 1,
        kind: "FULL_CENTRAL_DATABASE_BACKUP",
        backupEpochId,
        backupId: "database-fixture",
        databaseName: "topomare",
        sourceCommit,
        operationConfigSha256,
        initialQuiescenceReceiptSha256: initialReceiptSha256,
        capturedAt: "2026-08-20T09:05:00.000Z",
        artifactPath: databaseBackupArtifact,
        artifactSha256: sha("database-backup"),
        artifactByteSize: Buffer.byteLength("database-backup"),
      });
      await canonicalPrivateWrite(mediaBackupManifestFile, {
        schemaVersion: 1,
        kind: "FULL_MEDIA_ROOT_BACKUP",
        backupEpochId,
        backupId: "media-fixture",
        mediaRoot: root,
        sourceCommit,
        operationConfigSha256,
        initialQuiescenceReceiptSha256: initialReceiptSha256,
        capturedAt: "2026-08-20T09:05:00.000Z",
        artifactPath: mediaBackupArtifact,
        artifactSha256: sha("media-backup"),
        artifactByteSize: Buffer.byteLength("media-backup"),
      });
    }
    const databaseBackupManifest = JSON.parse(await readFile(databaseBackupManifestFile, "utf8"));
    const mediaBackupManifest = JSON.parse(await readFile(mediaBackupManifestFile, "utf8"));
    await canonicalPrivateWrite(quiescenceReceiptFile, {
      schemaVersion: 1, status: "QUIESCED", operation, runId: operationRunId,
      planSha256, mediaRoot: root, sourceCommit, operationConfigSha256,
      dockerEngineId: "fixture-engine", initialQuiescenceReceiptSha256: initialReceiptSha256,
      engineClosureSha256: "6".repeat(64),
      backupEpochId,
      databaseBackupManifestSha256: sha(canonicalJson(databaseBackupManifest)),
      mediaBackupManifestSha256: sha(canonicalJson(mediaBackupManifest)),
      runtime, issuedAt: "2026-08-20T09:06:00.000Z", expiresAt: "2026-08-20T09:30:00.000Z",
      acknowledgedBy: "fixture-operator",
    });
    await canonicalPrivateWrite(runnerAttestationFile, {
      schemaVersion: 1, status: "ATTESTED", operation,
      service: serviceByOperation[operation], runId: operationRunId, planSha256, sourceCommit,
      operationConfigSha256,
      runnerReleaseManifestSha256: sha(canonicalJson(runnerReleaseManifest)),
      platformBuildManifestSha256: sha(buildManifestBytes), operatorImageId,
      imageReference, repositoryDigest: imageReference, dockerEngineId: "fixture-engine",
      containerId, containerName: `fixture-${operation.toLowerCase()}`,
      containerHostname, containerCreatedAt: "2026-08-20T08:59:59.000Z",
      effectiveUser: `${uid}:${gid}`, readOnlyRootfs: true, capDrop: ["ALL"],
      privileged: false, pidMode: "", ipcMode: "private", usernsMode: "", cgroupnsMode: "private",
      deviceCount: 0, deviceRequestCount: 0, portBindingCount: 0, exposedPortCount: 0,
      extraHostCount: 0, dnsCount: 0, restartPolicy: "no", workingDirectory: "/app",
      environmentSha256: sha(canonicalJson([])), pidsLimit: 256, memoryBytes: 1_073_741_824,
      tmpfs: [{ destination: "/tmp", options: ["nodev", "noexec", "nosuid", "rw", "size=67108864"] }],
      noNewPrivileges: true,
      networks: [config.expectedDatabaseNetwork], mounts,
      entrypoint: config.expectedRunnerEntrypoint,
      command: config.expectedRunnerCommand,
      composeConfigSha256: "e".repeat(64),
      engineClosureSha256: "6".repeat(64),
      observedAt: "2026-08-20T09:00:00.000Z", expiresAt: "2026-08-20T09:30:00.000Z",
    });
  };
  await writeOperationEvidence("PLAN", runId, null);
  return {
    root, config, bytes, objectSha256, request, receipt, evidence, manifest,
    scanOptions: {
      maximumObjectBytes: config.maximumObjectBytes,
      maximumPixels: config.maximumPixels,
      expectedPixelDecoderSha256: config.expectedPixelDecoderSha256,
      expectedMediaUid: uid,
      expectedMediaGid: gid,
    },
    runtimeIdentity,
    databaseBackupArtifact,
    writeOperationEvidence,
  };
}

async function privateWrite(path: string, value: string | Buffer): Promise<void> {
  await writeFile(path, value, { mode: 0o600 });
  await chmod(path, 0o600);
}

async function canonicalPrivateWrite(path: string, value: unknown): Promise<void> {
  await privateWrite(path, `${canonicalJson(value)}\n`);
}

function emptyManifest(): DatabaseManifest {
  return {
    schemaVersion: 1,
    protectedObjects: [], uploadIntents: [], cleanupRequests: [], merginImports: [],
    protectedPhotoProvenance: [], sourceArtifacts: [], catalogAssets: [], catalogVerifications: [],
    reconciliationRuns: [], quarantineEvents: [],
  };
}

function emptyFullManifest(): FullDatabaseManifest {
  return {
    schemaVersion: 1,
    databaseName: "topomare",
    currentUser: "topomare_media_reconciler",
    sessionUser: "topomare_media_reconciler",
    excludedOperationalRows: [
      "audit.events:catalog-media-reconciliation",
      "catalog.media_quarantine_events",
      "catalog.media_reconciliation_runs",
    ],
    reconciliationAuditEvents: [],
    tables: [],
    sequences: [],
    structureFingerprintVersion: 1,
    structureObjectCount: 0,
    structureSha256: sha(canonicalJson([])),
    runtimeRoleCount: 0,
    runtimeRolesSha256: sha(canonicalJson([])),
  };
}

function sha(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}
