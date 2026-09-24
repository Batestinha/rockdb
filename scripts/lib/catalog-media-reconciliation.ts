import { createHash } from "node:crypto";
import { constants } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  rename,
} from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import {
  canonicalJson,
  CatalogMediaCopyReceiptV1Schema,
  CatalogMediaCopyRequestIdSchema,
  CatalogMediaCopyRequestV1Schema,
  type CatalogMediaCopyReceiptV1,
  type CatalogMediaCopyRequestV1,
} from "@topomare/rockdb-contracts";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";

const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/u);
const UuidSchema = z.string().uuid();
const CanonicalUuidSchema = UuidSchema.refine(
  (value) => value === value.toLowerCase(),
  "UUID must be lowercase",
);
const AbsolutePathSchema = z.string().min(1).refine(isAbsolute, "path must be absolute");
const ObjectNameSchema = z.string().regex(/^[a-f0-9]{64}$/u);
const PrefixSchema = z.string().regex(/^[a-f0-9]{2}$/u);
const LedgerNameSchema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}[.]json$/u);
const MaximumConfigJsonBytes = 65_536;
const MaximumPlanJsonBytes = 1_048_576;

const QuarantinedCopyLedgerSchema = z
  .object({
    requestId: CatalogMediaCopyRequestIdSchema,
    requestSha256: Sha256Schema,
    receiptSha256: Sha256Schema,
  })
  .strict();
export type QuarantinedCopyLedger = z.infer<typeof QuarantinedCopyLedgerSchema>;

export const ReconciliationConfigSchema = z
  .object({
    schemaVersion: z.literal(1),
    databaseUrlFile: AbsolutePathSchema,
    mediaRoot: AbsolutePathSchema,
    planFile: AbsolutePathSchema,
    sourceCommit: z.string().regex(/^[a-f0-9]{40}$/u),
    releaseManifestSha256: Sha256Schema,
    backupEpochId: CanonicalUuidSchema,
    databaseBackupManifestSha256: Sha256Schema,
    mediaBackupManifestSha256: Sha256Schema,
    operatorImageId: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
    quiescenceReceiptSha256: Sha256Schema,
    pixelDecoderSha256: Sha256Schema,
    maximumObjectBytes: z.number().int().positive().max(1_073_741_824),
  })
  .strict();
export type ReconciliationConfig = z.infer<typeof ReconciliationConfigSchema>;

export const QuarantineCandidateSchema = z
  .object({
    sha256: Sha256Schema,
    sourceObjectKey: z.string().min(1),
    quarantineObjectKey: z.string().min(1),
    byteSize: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    provenanceStatus: z.enum([
      "COMPLETE_UNCHECKPOINTED_COPY_LEDGER",
      "UNBOUND_DISCOVERED",
    ]),
    copyLedger: z.array(QuarantinedCopyLedgerSchema).max(10_000),
  })
  .strict()
  .superRefine((candidate, context) => {
    const requestIds = new Set(candidate.copyLedger.map((entry) => entry.requestId));
    if (requestIds.size !== candidate.copyLedger.length) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["copyLedger"],
        message: "copy ledger request IDs must be unique",
      });
    }
    if (
      (candidate.provenanceStatus === "COMPLETE_UNCHECKPOINTED_COPY_LEDGER") !==
      (candidate.copyLedger.length > 0)
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["copyLedger"],
        message: "complete copy provenance requires retained request and receipt bindings",
      });
    }
  });
export type QuarantineCandidate = z.infer<typeof QuarantineCandidateSchema>;

const QuarantineMoveEvidenceSchema = z
  .object({
    schemaVersion: z.literal(1),
    runId: CanonicalUuidSchema,
    sha256: Sha256Schema,
    sourceObjectKey: z.string().min(1),
    quarantineObjectKey: z.string().min(1),
    byteSize: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    quarantinedCopyRequestIds: z.array(CatalogMediaCopyRequestIdSchema).max(10_000),
    recoveredAfterDatabaseRollback: z.boolean(),
    movedAt: z.string().datetime({ offset: true }),
  })
  .strict();
export type QuarantineMoveEvidence = z.infer<typeof QuarantineMoveEvidenceSchema>;

export const ReconciliationPlanSchema = z
  .object({
    schemaVersion: z.literal(1),
    status: z.literal("READY"),
    runId: CanonicalUuidSchema,
    capturedAt: z.string().datetime({ offset: true }),
    sourceCommit: z.string().regex(/^[a-f0-9]{40}$/u),
    releaseManifestSha256: Sha256Schema,
    backupEpochId: CanonicalUuidSchema,
    databaseBackupManifestSha256: Sha256Schema,
    mediaBackupManifestSha256: Sha256Schema,
    operatorImageId: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
    quiescenceReceiptSha256: Sha256Schema,
    pixelDecoderSha256: Sha256Schema,
    quarantineCandidates: z.array(QuarantineCandidateSchema).max(100_000),
  })
  .strict()
  .superRefine((plan, context) => {
    const digests = new Set<string>();
    const requestIds = new Set<string>();
    for (const [index, candidate] of plan.quarantineCandidates.entries()) {
      const expectedSource = catalogObjectKey(candidate.sha256);
      const expectedQuarantine = quarantineObjectKey(plan.runId, candidate.sha256);
      if (candidate.sourceObjectKey !== expectedSource) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["quarantineCandidates", index, "sourceObjectKey"],
          message: "source object key is not digest-derived",
        });
      }
      if (candidate.quarantineObjectKey !== expectedQuarantine) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["quarantineCandidates", index, "quarantineObjectKey"],
          message: "quarantine object key is not run- and digest-derived",
        });
      }
      if (digests.has(candidate.sha256)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["quarantineCandidates", index, "sha256"],
          message: "candidate digests must be unique",
        });
      }
      digests.add(candidate.sha256);
      for (const ledger of candidate.copyLedger) {
        if (requestIds.has(ledger.requestId)) {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["quarantineCandidates", index, "copyLedger"],
            message: "copy request IDs may occur in only one quarantine candidate",
          });
        }
        requestIds.add(ledger.requestId);
      }
    }
  });
export type ReconciliationPlan = z.infer<typeof ReconciliationPlanSchema>;

export interface CatalogReconciliationDatabase {
  referencedObjectDigests(): Promise<ReadonlySet<string>>;
  recordPlan(plan: ReconciliationPlan): Promise<void>;
  quarantineCandidate(
    plan: ReconciliationPlan,
    candidate: QuarantineCandidate,
    move: (retainedEvidence?: unknown) => Promise<QuarantineMoveEvidence>,
  ): Promise<boolean>;
}

export class PostgresCatalogReconciliationDatabase
  implements CatalogReconciliationDatabase
{
  constructor(private readonly pool: Pool) {}

  async referencedObjectDigests(): Promise<ReadonlySet<string>> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE READ ONLY DEFERRABLE");
      const result = await client.query<{ sha256: string }>(
        "SELECT sha256 FROM catalog.media_assets ORDER BY sha256",
      );
      await client.query("COMMIT");
      return new Set(result.rows.map((row) => Sha256Schema.parse(row.sha256)));
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async recordPlan(plan: ReconciliationPlan): Promise<void> {
    await this.pool.query("SELECT catalog.record_media_reconciliation_plan($1::jsonb)", [
      canonicalJson(ReconciliationPlanSchema.parse(plan)),
    ]);
  }

  async quarantineCandidate(
    plan: ReconciliationPlan,
    candidate: QuarantineCandidate,
    move: (retainedEvidence?: unknown) => Promise<QuarantineMoveEvidence>,
  ): Promise<boolean> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('catalog.media-assets-reconciliation.v1', 0))",
      );
      await assertObjectIsStillUnreferenced(client, candidate.sha256);
      await client.query(
        "SELECT catalog.record_media_quarantine_event($1::uuid, $2, 'REQUESTED', NULL)",
        [plan.runId, candidate.sha256],
      );
      const retained = await client.query<{ move_evidence: unknown }>(
        `SELECT move_evidence
         FROM catalog.media_quarantine_events
         WHERE run_id = $1 AND object_sha256 = $2 AND event_kind = 'MOVED'`,
        [plan.runId, candidate.sha256],
      );
      const retainedEvidence = retained.rows[0]?.move_evidence;
      const evidence = await move(retainedEvidence);
      await client.query(
        "SELECT catalog.record_media_quarantine_event($1::uuid, $2, 'MOVED', $3::jsonb)",
        [plan.runId, candidate.sha256, canonicalJson(evidence)],
      );
      await client.query("COMMIT");
      return retainedEvidence === undefined;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
}

async function assertObjectIsStillUnreferenced(client: PoolClient, digest: string): Promise<void> {
  const result = await client.query<{ present: boolean }>(
    "SELECT EXISTS (SELECT 1 FROM catalog.media_assets WHERE sha256 = $1) AS present",
    [digest],
  );
  if (result.rows[0]?.present !== false) {
    throw new Error(`catalog object ${digest} became referenced; refusing quarantine`);
  }
}

export async function readReconciliationConfig(path: string): Promise<ReconciliationConfig> {
  const value = await readCanonicalJson(resolve(path), MaximumConfigJsonBytes);
  const config = ReconciliationConfigSchema.parse(value);
  if (resolve(config.mediaRoot) !== config.mediaRoot || resolve(config.planFile) !== config.planFile) {
    throw new Error("mediaRoot and planFile must be normalized absolute paths");
  }
  return config;
}

export async function readDatabaseUrl(config: ReconciliationConfig): Promise<string> {
  const handle = await open(config.databaseUrlFile, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size <= 0 || metadata.size > 4_096) {
      throw new Error("database URL secret must be a bounded regular file");
    }
    if ((metadata.mode & 0o077) !== 0) {
      throw new Error("database URL secret must not be group/world accessible");
    }
    const value = (await handle.readFile("utf8")).trim();
    const parsed = new URL(value);
    if (
      parsed.protocol !== "postgresql:" ||
      !parsed.username ||
      !parsed.password ||
      !parsed.hostname ||
      parsed.pathname === "/" ||
      parsed.search.length > 0 ||
      parsed.hash.length > 0
    ) {
      throw new Error("database URL secret is not one complete PostgreSQL credential");
    }
    return value;
  } finally {
    await handle.close();
  }
}

export function reconciliationPlanSha256(plan: ReconciliationPlan): string {
  return digest(canonicalJson(ReconciliationPlanSchema.parse(plan)));
}

export async function createReconciliationPlan(
  configInput: ReconciliationConfig,
  database: CatalogReconciliationDatabase,
  runIdInput: string,
  now: () => Date = () => new Date(),
): Promise<ReconciliationPlan> {
  const config = ReconciliationConfigSchema.parse(configInput);
  assertRunningImage(config);
  const runId = CanonicalUuidSchema.parse(runIdInput);
  await assertPrivateRealDirectory(config.mediaRoot);
  const [objects, referenced, ledger] = await Promise.all([
    inspectCatalogObjects(config.mediaRoot, config.maximumObjectBytes),
    database.referencedObjectDigests(),
    inspectCopyLedger(config.mediaRoot),
  ]);
  for (const sha256 of referenced) {
    if (!objects.has(sha256)) {
      throw new Error(`referenced catalog object ${sha256} is missing; planning is blocked`);
    }
  }
  for (const sha256 of ledger.keys()) {
    if (!objects.has(sha256)) {
      throw new Error(`complete catalog copy ledger ${sha256} has no physical object; planning is blocked`);
    }
  }
  const quarantineCandidates = [...objects.values()]
    .filter((object) => !referenced.has(object.sha256))
    .sort((left, right) => left.sha256.localeCompare(right.sha256))
    .map((object): QuarantineCandidate => {
      const copyLedger = ledger.get(object.sha256) ?? [];
      return {
        sha256: object.sha256,
        sourceObjectKey: catalogObjectKey(object.sha256),
        quarantineObjectKey: quarantineObjectKey(runId, object.sha256),
        byteSize: object.byteSize,
        provenanceStatus: copyLedger.length > 0
          ? "COMPLETE_UNCHECKPOINTED_COPY_LEDGER"
          : "UNBOUND_DISCOVERED",
        copyLedger,
      };
    });
  const plan = ReconciliationPlanSchema.parse({
    schemaVersion: 1,
    status: "READY",
    runId,
    capturedAt: now().toISOString(),
    sourceCommit: config.sourceCommit,
    releaseManifestSha256: config.releaseManifestSha256,
    backupEpochId: config.backupEpochId,
    databaseBackupManifestSha256: config.databaseBackupManifestSha256,
    mediaBackupManifestSha256: config.mediaBackupManifestSha256,
    operatorImageId: config.operatorImageId,
    quiescenceReceiptSha256: config.quiescenceReceiptSha256,
    pixelDecoderSha256: config.pixelDecoderSha256,
    quarantineCandidates,
  });
  assertPlanSize(plan);
  return plan;
}

export async function writeNewPlan(path: string, plan: ReconciliationPlan): Promise<void> {
  const normalized = resolve(path);
  if (normalized !== path || !isAbsolute(path)) throw new Error("plan path must be normalized");
  const parsed = ReconciliationPlanSchema.parse(plan);
  assertRunBoundPlanPath(path, parsed.runId);
  assertPlanSize(parsed);
  const handle = await open(
    path,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    await handle.writeFile(`${canonicalJson(parsed)}\n`, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  await syncDirectory(dirname(path));
}

export async function readReconciliationPlan(path: string): Promise<ReconciliationPlan> {
  const plan = ReconciliationPlanSchema.parse(
    await readCanonicalJson(path, MaximumPlanJsonBytes),
  );
  assertRunBoundPlanPath(path, plan.runId);
  assertPlanSize(plan);
  return plan;
}

function assertPlanSize(plan: ReconciliationPlan): void {
  if (Buffer.byteLength(`${canonicalJson(plan)}\n`, "utf8") > MaximumPlanJsonBytes) {
    throw new Error(`reconciliation plan exceeds ${MaximumPlanJsonBytes} bytes`);
  }
}

export async function applyReconciliationPlan(
  configInput: ReconciliationConfig,
  database: CatalogReconciliationDatabase,
  planInput: ReconciliationPlan,
  expectedPlanSha256: string,
  now: () => Date = () => new Date(),
): Promise<{ moved: number; planSha256: string }> {
  const config = ReconciliationConfigSchema.parse(configInput);
  const plan = ReconciliationPlanSchema.parse(planInput);
  assertRunBoundPlanPath(config.planFile, plan.runId);
  assertRunningImage(config);
  assertPlanMatchesConfig(plan, config);
  const actualPlanSha256 = reconciliationPlanSha256(plan);
  if (Sha256Schema.parse(expectedPlanSha256) !== actualPlanSha256) {
    throw new Error("reviewed plan digest does not match the retained plan");
  }
  await assertPrivateRealDirectory(config.mediaRoot);
  await database.recordPlan(plan);
  let moved = 0;
  for (const candidate of plan.quarantineCandidates) {
    const movedNow = await database.quarantineCandidate(plan, candidate, async (retainedEvidence) =>
      moveCandidate(config, plan, candidate, retainedEvidence, now),
    );
    if (movedNow) moved += 1;
  }
  return { moved, planSha256: actualPlanSha256 };
}

function assertPlanMatchesConfig(plan: ReconciliationPlan, config: ReconciliationConfig): void {
  const pairs: ReadonlyArray<[unknown, unknown, string]> = [
    [plan.sourceCommit, config.sourceCommit, "source commit"],
    [plan.releaseManifestSha256, config.releaseManifestSha256, "release manifest"],
    [plan.backupEpochId, config.backupEpochId, "backup epoch"],
    [
      plan.databaseBackupManifestSha256,
      config.databaseBackupManifestSha256,
      "database backup manifest",
    ],
    [plan.mediaBackupManifestSha256, config.mediaBackupManifestSha256, "media backup manifest"],
    [plan.operatorImageId, config.operatorImageId, "operator image"],
    [plan.quiescenceReceiptSha256, config.quiescenceReceiptSha256, "quiescence receipt"],
    [plan.pixelDecoderSha256, config.pixelDecoderSha256, "pixel decoder"],
  ];
  for (const [actual, expected, label] of pairs) {
    if (actual !== expected) throw new Error(`plan ${label} differs from the reviewed config`);
  }
}

function assertRunningImage(config: ReconciliationConfig): void {
  const runningImageId = process.env.ROCKDB_RECONCILIATION_IMAGE_ID;
  if (runningImageId !== config.operatorImageId) {
    throw new Error("running reconciliation image ID is absent or differs from reviewed config");
  }
}

async function moveCandidate(
  config: ReconciliationConfig,
  plan: ReconciliationPlan,
  candidate: QuarantineCandidate,
  retainedEvidence: unknown,
  now: () => Date,
): Promise<QuarantineMoveEvidence> {
  const source = join(config.mediaRoot, candidate.sourceObjectKey);
  const target = join(config.mediaRoot, candidate.quarantineObjectKey);
  const sourceState = await inspectOptionalObject(source, candidate, config.maximumObjectBytes);
  const targetState = await inspectOptionalObject(target, candidate, config.maximumObjectBytes);
  if (sourceState && targetState) {
    throw new Error(`catalog object ${candidate.sha256} exists in source and quarantine`);
  }
  if (!sourceState && !targetState) {
    throw new Error(`catalog object ${candidate.sha256} disappeared before quarantine`);
  }

  const ledgerMoves: Array<{ source: string; target: string }> = [];
  let recovered = targetState !== undefined;
  const plannedLedgerByRequestId = new Map(
    candidate.copyLedger.map((binding) => [binding.requestId, binding]),
  );
  for (const binding of candidate.copyLedger) {
    const requestSource = join(config.mediaRoot, copyRequestObjectKey(binding.requestId));
    const requestTarget = join(
      config.mediaRoot,
      quarantineCopyRequestObjectKey(plan.runId, binding.requestId),
    );
    const receiptSource = join(config.mediaRoot, copyReceiptObjectKey(binding.requestId));
    const receiptTarget = join(
      config.mediaRoot,
      quarantineCopyReceiptObjectKey(plan.runId, binding.requestId),
    );
    const requestStates = await inspectLedgerFilePair(
      requestSource,
      requestTarget,
      CatalogMediaCopyRequestV1Schema,
      `catalog copy request ${binding.requestId}`,
    );
    const receiptStates = await inspectLedgerFilePair(
      receiptSource,
      receiptTarget,
      CatalogMediaCopyReceiptV1Schema,
      `catalog copy receipt ${binding.requestId}`,
    );
    const request = CatalogMediaCopyRequestV1Schema.parse(requestStates.value);
    const receipt = CatalogMediaCopyReceiptV1Schema.parse(receiptStates.value);
    assertCompleteCopyLedger(request, receipt);
    if (
      request.requestId !== binding.requestId ||
      digest(canonicalJson(request)) !== binding.requestSha256 ||
      receipt.receiptSha256 !== binding.receiptSha256
    ) {
      throw new Error(`sealed catalog copy ledger ${binding.requestId} changed before quarantine`);
    }
    recovered ||= requestStates.inTarget || receiptStates.inTarget;
    if (!requestStates.inTarget) ledgerMoves.push({ source: requestSource, target: requestTarget });
    if (!receiptStates.inTarget) ledgerMoves.push({ source: receiptSource, target: receiptTarget });
  }
  await assertNoUnplannedCompleteCopyLedger(
    config.mediaRoot,
    candidate.sha256,
    plannedLedgerByRequestId,
  );

  if (retainedEvidence !== undefined) {
    if (sourceState || ledgerMoves.length > 0) {
      throw new Error(`retained quarantine event for ${candidate.sha256} disagrees with physical state`);
    }
    return validateRetainedMoveEvidence(retainedEvidence, plan, candidate);
  }

  if (sourceState) {
    await ensurePrivateDirectory(dirname(target), config.mediaRoot);
    await renameAndSync(source, target);
  }
  for (const ledgerMove of ledgerMoves) {
    await ensurePrivateDirectory(dirname(ledgerMove.target), config.mediaRoot);
    await renameAndSync(ledgerMove.source, ledgerMove.target);
  }
  return QuarantineMoveEvidenceSchema.parse({
    schemaVersion: 1,
    runId: plan.runId,
    sha256: candidate.sha256,
    sourceObjectKey: candidate.sourceObjectKey,
    quarantineObjectKey: candidate.quarantineObjectKey,
    byteSize: candidate.byteSize,
    quarantinedCopyRequestIds: candidate.copyLedger.map((entry) => entry.requestId).sort(),
    recoveredAfterDatabaseRollback: recovered,
    movedAt: now().toISOString(),
  });
}

function validateRetainedMoveEvidence(
  input: unknown,
  plan: ReconciliationPlan,
  candidate: QuarantineCandidate,
): QuarantineMoveEvidence {
  const evidence = QuarantineMoveEvidenceSchema.parse(input);
  const expectedRequestIds = candidate.copyLedger.map((entry) => entry.requestId).sort();
  if (
    evidence.runId !== plan.runId ||
    evidence.sha256 !== candidate.sha256 ||
    evidence.sourceObjectKey !== candidate.sourceObjectKey ||
    evidence.quarantineObjectKey !== candidate.quarantineObjectKey ||
    evidence.byteSize !== candidate.byteSize ||
    canonicalJson(evidence.quarantinedCopyRequestIds) !== canonicalJson(expectedRequestIds)
  ) {
    throw new Error(`retained quarantine evidence for ${candidate.sha256} is not plan-bound`);
  }
  return evidence;
}

async function renameAndSync(source: string, target: string): Promise<void> {
  await rename(source, target);
  await syncDirectory(dirname(source));
  await syncDirectory(dirname(target));
}

interface InspectedObject {
  sha256: string;
  byteSize: number;
}

async function inspectCatalogObjects(
  mediaRoot: string,
  maximumObjectBytes: number,
): Promise<Map<string, InspectedObject>> {
  const objectRoot = join(mediaRoot, "catalog", "sha256");
  await assertPrivateRealDirectory(objectRoot);
  const result = new Map<string, InspectedObject>();
  for (const prefix of await strictDirectoryEntries(objectRoot)) {
    if (!PrefixSchema.safeParse(prefix.name).success || !prefix.isDirectory() || prefix.isSymbolicLink()) {
      throw new Error(`unexpected catalog object prefix entry ${prefix.name}`);
    }
    const prefixPath = join(objectRoot, prefix.name);
    await assertPrivateRealDirectory(prefixPath);
    for (const entry of await strictDirectoryEntries(prefixPath)) {
      if (
        !ObjectNameSchema.safeParse(entry.name).success ||
        !entry.name.startsWith(prefix.name) ||
        !entry.isFile() ||
        entry.isSymbolicLink()
      ) {
        throw new Error(`unexpected catalog object entry ${prefix.name}/${entry.name}`);
      }
      const inspected = await inspectObject(join(prefixPath, entry.name), entry.name, maximumObjectBytes);
      if (result.has(entry.name)) throw new Error(`duplicate catalog object ${entry.name}`);
      result.set(entry.name, inspected);
    }
  }
  return result;
}

async function inspectCopyLedger(
  mediaRoot: string,
): Promise<Map<string, QuarantinedCopyLedger[]>> {
  const receiptRoot = join(mediaRoot, "catalog", "copy-receipts");
  const requestRoot = join(mediaRoot, "catalog", "copy-requests");
  await assertPrivateRealDirectory(receiptRoot);
  await assertPrivateRealDirectory(requestRoot);
  const result = new Map<string, QuarantinedCopyLedger[]>();
  for (const entry of await strictDirectoryEntries(receiptRoot)) {
    if (!LedgerNameSchema.safeParse(entry.name).success || !entry.isFile() || entry.isSymbolicLink()) {
      throw new Error(`unexpected catalog copy receipt entry ${entry.name}`);
    }
    const receipt = CatalogMediaCopyReceiptV1Schema.parse(
      await readCanonicalJson(join(receiptRoot, entry.name), 65_536),
    );
    const requestName = `${receipt.requestId}.json`;
    if (requestName !== entry.name) throw new Error("copy receipt filename is not request-bound");
    const request = CatalogMediaCopyRequestV1Schema.parse(
      await readCanonicalJson(join(requestRoot, requestName), 65_536),
    );
    assertCompleteCopyLedger(request, receipt);
    const records = result.get(receipt.sha256) ?? [];
    records.push({
      requestId: request.requestId,
      requestSha256: digest(canonicalJson(request)),
      receiptSha256: receipt.receiptSha256,
    });
    result.set(receipt.sha256, records);
  }
  for (const entry of await strictDirectoryEntries(requestRoot)) {
    if (!LedgerNameSchema.safeParse(entry.name).success || !entry.isFile() || entry.isSymbolicLink()) {
      throw new Error(`unexpected catalog copy request entry ${entry.name}`);
    }
    const request = CatalogMediaCopyRequestV1Schema.parse(
      await readCanonicalJson(join(requestRoot, entry.name), 65_536),
    );
    if (`${request.requestId}.json` !== entry.name) {
      throw new Error("copy request filename is not request-bound");
    }
  }
  for (const records of result.values()) {
    records.sort((left, right) => left.requestId.localeCompare(right.requestId));
  }
  return result;
}

async function assertNoUnplannedCompleteCopyLedger(
  mediaRoot: string,
  objectSha256: string,
  plannedLedgerByRequestId: ReadonlyMap<string, QuarantinedCopyLedger>,
): Promise<void> {
  const receiptRoot = join(mediaRoot, "catalog", "copy-receipts");
  const requestRoot = join(mediaRoot, "catalog", "copy-requests");
  for (const entry of await strictDirectoryEntries(receiptRoot)) {
    if (!LedgerNameSchema.safeParse(entry.name).success || !entry.isFile() || entry.isSymbolicLink()) {
      throw new Error(`unexpected catalog copy receipt entry ${entry.name}`);
    }
    const receipt = CatalogMediaCopyReceiptV1Schema.parse(
      await readCanonicalJson(join(receiptRoot, entry.name), 65_536),
    );
    if (receipt.sha256 !== objectSha256) continue;
    const planned = plannedLedgerByRequestId.get(receipt.requestId);
    if (planned) {
      if (receipt.receiptSha256 !== planned.receiptSha256) {
        throw new Error(`sealed catalog copy ledger ${receipt.requestId} changed after PLAN`);
      }
      continue;
    }
    const request = CatalogMediaCopyRequestV1Schema.parse(
      await readCanonicalJson(join(requestRoot, `${receipt.requestId}.json`), 65_536),
    );
    assertCompleteCopyLedger(request, receipt);
    throw new Error(
      `catalog object ${objectSha256} acquired unplanned copy ledger evidence after PLAN`,
    );
  }
}

function assertCompleteCopyLedger(
  request: CatalogMediaCopyRequestV1,
  receipt: CatalogMediaCopyReceiptV1,
): void {
  const { receiptSha256, ...receiptBody } = receipt;
  if (
    request.requestId !== receipt.requestId ||
    receipt.requestSha256 !== digest(canonicalJson(request)) ||
    receipt.receiptSha256 !== digest(canonicalJson(receiptBody)) ||
    receipt.sha256 !== request.source.sha256 ||
    receipt.byteSize !== request.source.byteSize ||
    receipt.mimeType !== request.source.mimeType ||
    receipt.catalogObjectKey !== catalogObjectKey(receipt.sha256) ||
    (request.source.kind !== "DRAWPILE_TOPO_PNG" &&
      request.source.kind !== "DRAWPILE_REVISION_PNG" && (
      receipt.width !== request.source.width ||
      receipt.height !== request.source.height ||
      receipt.canonicalPixelSha256 !== request.source.canonicalPixelSha256 ||
      receipt.pixelDecoderSha256 !== request.source.pixelDecoderSha256
    ))
  ) {
    throw new Error(`catalog copy ledger ${request.requestId} is not cryptographically bound`);
  }
}

async function inspectObject(
  path: string,
  expectedDigest: string,
  maximumObjectBytes: number,
): Promise<InspectedObject> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await handle.stat();
    if (
      !before.isFile() ||
      before.size <= 0 ||
      before.size > maximumObjectBytes ||
      (before.mode & 0o077) !== 0
    ) {
      throw new Error(`catalog object ${expectedDigest} is not a bounded private regular file`);
    }
    const hash = createHash("sha256");
    let bytes = 0;
    for await (const chunk of handle.createReadStream({ autoClose: false })) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      hash.update(buffer);
      bytes += buffer.length;
      if (bytes > maximumObjectBytes) throw new Error("catalog object grew during inspection");
    }
    const after = await handle.stat();
    if (
      bytes !== before.size ||
      after.size !== before.size ||
      after.mtimeMs !== before.mtimeMs ||
      after.ino !== before.ino ||
      hash.digest("hex") !== expectedDigest
    ) {
      throw new Error(`catalog object ${expectedDigest} changed or failed its digest`);
    }
    return { sha256: expectedDigest, byteSize: bytes };
  } finally {
    await handle.close();
  }
}

async function inspectOptionalObject(
  path: string,
  candidate: QuarantineCandidate,
  maximumObjectBytes: number,
): Promise<InspectedObject | undefined> {
  try {
    return await inspectObject(path, candidate.sha256, maximumObjectBytes);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return undefined;
    throw error;
  }
}

async function inspectLedgerFilePair<T>(
  source: string,
  target: string,
  schema: z.ZodType<T>,
  label: string,
): Promise<{ value: T; inTarget: boolean }> {
  const [sourceValue, targetValue] = await Promise.all([
    readOptionalCanonicalJson(source, 65_536),
    readOptionalCanonicalJson(target, 65_536),
  ]);
  if (sourceValue !== undefined && targetValue !== undefined) {
    throw new Error(`${label} exists in both source and quarantine`);
  }
  if (sourceValue === undefined && targetValue === undefined) {
    throw new Error(`${label} disappeared before quarantine`);
  }
  return {
    value: schema.parse(targetValue ?? sourceValue),
    inTarget: targetValue !== undefined,
  };
}

async function readOptionalCanonicalJson(path: string, maximumBytes: number): Promise<unknown> {
  try {
    return await readCanonicalJson(path, maximumBytes);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return undefined;
    throw error;
  }
}

async function readCanonicalJson(path: string, maximumBytes: number): Promise<unknown> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size <= 0 || metadata.size > maximumBytes) {
      throw new Error(`JSON evidence ${path} is not a bounded regular file`);
    }
    const bytes = await handle.readFile();
    const parsed = JSON.parse(bytes.toString("utf8")) as unknown;
    if (!bytes.equals(Buffer.from(`${canonicalJson(parsed)}\n`, "utf8"))) {
      throw new Error(`JSON evidence ${path} is not canonical`);
    }
    return parsed;
  } finally {
    await handle.close();
  }
}

async function strictDirectoryEntries(path: string) {
  return readdir(path, { withFileTypes: true });
}

async function assertPrivateRealDirectory(path: string): Promise<void> {
  const metadata = await lstat(path);
  if (
    !metadata.isDirectory() ||
    metadata.isSymbolicLink() ||
    (metadata.mode & 0o077) !== 0 ||
    (await realpath(path)) !== path
  ) {
    throw new Error(`directory ${path} must be real, normalized, and private`);
  }
}

async function ensurePrivateDirectory(path: string, mediaRoot: string): Promise<void> {
  const relative = path.slice(mediaRoot.length + 1);
  if (!path.startsWith(`${mediaRoot}/`) || relative.split("/").some((part) => !part || part === "." || part === "..")) {
    throw new Error("quarantine directory escaped the media root");
  }
  let current = mediaRoot;
  for (const segment of relative.split("/")) {
    const parent = current;
    current = join(current, segment);
    let created = false;
    try {
      await mkdir(current, { mode: 0o700 });
      created = true;
    } catch (error) {
      if (errorCode(error) !== "EEXIST") throw error;
    }
    await assertPrivateRealDirectory(current);
    if (created) await syncDirectory(parent);
  }
}

async function syncDirectory(path: string): Promise<void> {
  const handle = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

function catalogObjectKey(sha256: string): string {
  return `catalog/sha256/${sha256.slice(0, 2)}/${sha256}`;
}

function quarantineObjectKey(runId: string, sha256: string): string {
  return `catalog-quarantine/${runId}/sha256/${sha256.slice(0, 2)}/${sha256}`;
}

function assertRunBoundPlanPath(path: string, runId: string): void {
  if (path !== join(dirname(path), `plan-${runId}.json`)) {
    throw new Error("reconciliation plan path must be unique and bound to its run ID");
  }
}

function copyRequestObjectKey(requestId: string): string {
  return `catalog/copy-requests/${requestId}.json`;
}

function copyReceiptObjectKey(requestId: string): string {
  return `catalog/copy-receipts/${requestId}.json`;
}

function quarantineCopyRequestObjectKey(runId: string, requestId: string): string {
  return `catalog-quarantine/${runId}/copy-requests/${requestId}.json`;
}

function quarantineCopyReceiptObjectKey(runId: string, requestId: string): string {
  return `catalog-quarantine/${runId}/copy-receipts/${requestId}.json`;
}

function digest(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code?: unknown }).code)
    : undefined;
}
