import pg from "pg";
import {
  PostgresReconciliationDatabase,
  applyReconciliationBundle,
  assertRunnerAttestation,
  captureEmptyRestoreTarget,
  createAndPublishReconciliationBundle,
  readDatabaseUrl,
  readPlatformBuildManifest,
  readRunnerReleaseManifest,
  readReconciliationBundle,
  readReconciliationConfig,
  readBackupManifests,
  runnerMountBinding,
  verifyRestoredState,
} from "./lib/catalog-media-reconciliation.js";

const { Pool } = pg;
const args = process.argv.slice(2);
const modes = ["--plan", "--apply", "--capture-empty-restore-target", "--verify-restore"]
  .filter((mode) => args.includes(mode));
if (modes.length !== 1) usage();
const mode = modes[0]!;

if (mode === "--capture-empty-restore-target") {
  if (args.length !== 7) usage();
  const config = await readReconciliationConfig(absoluteOption("--config"));
  const bundle = await readReconciliationBundle(config.planFile);
  if (bundle.status !== "READY" || !bundle.planSha256) {
    throw new Error("empty-target capture requires a READY reviewed bundle");
  }
  const build = await readPlatformBuildManifest(config);
  const runnerRelease = await readRunnerReleaseManifest(config, "CAPTURE_EMPTY", build);
  const backups = await readBackupManifests(config, bundle.mediaBackupManifest.mediaRoot);
  if (build.manifestSha256 !== bundle.platformBuildManifestSha256 ||
      build.operatorImageId !== bundle.operatorImageId) {
    throw new Error("empty-target capture build differs from the reviewed bundle");
  }
  await assertRunnerAttestation(config.runnerAttestationFile, {
    operation: "CAPTURE_EMPTY",
    runId: bundle.runId,
    planSha256: bundle.planSha256,
    sourceCommit: bundle.sourceCommit,
    expectedRunnerReleaseManifestSha256: runnerRelease.manifestSha256,
    platformBuildManifestSha256: bundle.platformBuildManifestSha256,
    operatorImageId: build.operatorImageId,
    ...runnerMountBinding(config, backups, "CAPTURE_EMPTY"),
  });
  const target = absoluteOption("--target");
  if (target !== config.mediaRoot) throw new Error("capture target must equal the capture config mediaRoot");
  const receipt = await captureEmptyRestoreTarget(
    target,
    absoluteOption("--receipt"),
    {
      runId: bundle.runId,
      planSha256: bundle.planSha256,
      sourceCommit: bundle.sourceCommit,
      backupEpochId: bundle.backupEpochId,
      databaseBackupManifestSha256: bundle.databaseBackupManifestSha256,
      mediaBackupManifestSha256: bundle.mediaBackupManifestSha256,
      expectedUid: config.expectedMediaUid,
      expectedGid: config.expectedMediaGid,
    },
  );
  process.stdout.write(`${JSON.stringify(receipt)}\n`);
} else {
  const configPath = absoluteOption("--config");
  const expectedLength = mode === "--verify-restore" ? 7 : 5;
  if (args.length !== expectedLength) usage();
  const config = await readReconciliationConfig(configPath);

  if (mode === "--plan") {
    const pool = new Pool({ connectionString: await readDatabaseUrl(config), max: 2 });
    try {
      const bundle = await createAndPublishReconciliationBundle(
        config,
        new PostgresReconciliationDatabase(pool),
        undefined,
        scalarOption("--run-id", /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u),
      );
      process.stdout.write(`${JSON.stringify({
        status: bundle.status,
        runId: bundle.runId,
        planSha256: bundle.planSha256,
        findingCount: bundle.findings.length,
        quarantineCandidateCount: bundle.plan?.quarantineCandidates.length ?? 0,
        planFile: config.planFile,
      })}\n`);
      if (bundle.status === "BLOCKED") process.exitCode = 2;
    } finally {
      await pool.end();
    }
  } else if (mode === "--apply") {
    const bundle = await readReconciliationBundle(config.planFile);
    const pool = new Pool({ connectionString: await readDatabaseUrl(config), max: 2 });
    try {
      const result = await applyReconciliationBundle(
        config,
        new PostgresReconciliationDatabase(pool),
        bundle,
        scalarOption("--plan-sha256", /^[a-f0-9]{64}$/u),
      );
      process.stdout.write(`${JSON.stringify({ status: "APPLIED", runId: bundle.runId, ...result })}\n`);
    } finally {
      await pool.end();
    }
  } else {
    const restoredConfigPath = absoluteOption("--restored-config");
    const emptyTargetReceiptPath = absoluteOption("--empty-target-receipt");
    const bundle = await readReconciliationBundle(config.planFile);
    const restoredConfig = await readReconciliationConfig(restoredConfigPath);
    const restoredPool = new Pool({
      connectionString: await readDatabaseUrl(restoredConfig),
      max: 1,
    });
    try {
      await verifyRestoredState(
        bundle,
        restoredConfig,
        new PostgresReconciliationDatabase(restoredPool),
        emptyTargetReceiptPath,
      );
      process.stdout.write(`${JSON.stringify({
        status: "RESTORE_VERIFIED",
        runId: bundle.runId,
        restoredMediaRoot: restoredConfig.mediaRoot,
      })}\n`);
    } finally {
      await restoredPool.end();
    }
  }
}

function absoluteOption(name: string): string {
  const index = args.indexOf(name);
  const value = index < 0 ? undefined : args[index + 1];
  if (!value || !value.startsWith("/")) usage();
  return value;
}

function scalarOption(name: string, pattern: RegExp): string {
  const index = args.indexOf(name);
  const value = index < 0 ? undefined : args[index + 1];
  if (!value || !pattern.test(value)) usage();
  return value;
}

function usage(): never {
  throw new Error(
    "Usage: catalog-media-reconciliation.ts --plan --config /absolute/config.json --run-id UUID; " +
    "or --apply --config /absolute/config.json --plan-sha256 64-lowercase-hex; " +
    "or --capture-empty-restore-target --config /absolute/original-config.json " +
    "--target /absolute/empty-root --receipt /absolute/receipt.json; " +
    "or --verify-restore --config /absolute/original-config.json " +
    "--restored-config /absolute/restored-config.json --empty-target-receipt /absolute/receipt.json",
  );
}
