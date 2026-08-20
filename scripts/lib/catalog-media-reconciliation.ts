import { createHash, randomUUID } from "node:crypto";
import { constants as fsConstants, type BigIntStats } from "node:fs";
import {
  link,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  unlink,
} from "node:fs/promises";
import { dirname, isAbsolute, join, normalize, relative, resolve, sep } from "node:path";
import { hostname } from "node:os";
import {
  canonicalJson,
  CatalogMediaCopyReceiptV1Schema,
  CatalogMediaCopyRequestV1Schema,
  MediaCleanupGatewayReceiptSchema,
  MediaCleanupPurgeRequestSchema,
  MerginProtectedPromotionIntentV1Schema,
  MerginProtectedPromotionOutcomeV1Schema,
  SourceImageObjectEvidenceV1Schema,
  SourceImageReceiptV1Schema,
  SourceImageWriteRequestV1Schema,
  UploadGatewayRejectionReceiptSchema,
  type CatalogMediaCopyReceiptV1,
  type CatalogMediaCopyRequestV1,
  type SourceImageObjectEvidenceV1,
  type SourceImageReceiptV1,
  type SourceImageWriteRequestV1,
} from "@topomare/contracts";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import {
  FinalizedUploadRecordSchema,
  ObjectMetadataSchema,
  UploadAuthorizationRecordSchema,
  type FinalizedUploadRecord,
  type ObjectMetadata,
  type UploadAuthorizationRecord,
} from "../../services/media-gateway/src/store.js";
import {
  decodeImageEvidence,
  pixelDecoderSha256,
  verifyPixelDecoderKnownAnswer,
  type DecodedImageEvidence,
} from "../../packages/pixel-decoder/src/index.js";

const SHA256 = /^[a-f0-9]{64}$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const UUID_JSON = new RegExp(`^${UUID.source.slice(1, -1)}[.]json$`, "u");
const MAX_JSON_BYTES = 65_536;
const MAX_PLAN_BYTES = 256 * 1024 * 1024;
const LOCK_NAME = "catalog.media-reconciliation.v1";

const AbsolutePathSchema = z.string().min(1).max(4096).refine(isAbsolute).refine(
  (value) => normalize(value) === value && value !== sep,
  "path must be normalized, absolute, and non-root",
);
const Sha256Schema = z.string().regex(SHA256);
const UuidSchema = z.string().regex(UUID);
const IsoMillisecondsSchema = z.string().regex(
  /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$/u,
);
const RunnerBindMountSchema = z.object({
  type: z.literal("bind"),
  source: AbsolutePathSchema,
  destination: AbsolutePathSchema,
  readOnly: z.boolean(),
  propagation: z.literal("rprivate"),
}).strict();
const RunnerTmpfsMountSchema = z.object({
  type: z.literal("tmpfs"),
  source: z.literal(""),
  destination: z.literal("/tmp"),
  readOnly: z.literal(false),
  propagation: z.literal(""),
}).strict();
const RunnerMountSchema = z.union([RunnerBindMountSchema, RunnerTmpfsMountSchema]);
const RunnerNetworkSchema = z.object({
  name: z.string().min(1).max(255),
  id: z.string().regex(/^[a-f0-9]{64}$/u),
  driver: z.literal("bridge"),
  internal: z.literal(true),
  attachable: z.boolean(),
}).strict();
const RunnerNetworkMemberSchema = z.object({
  containerId: z.string().regex(/^[a-f0-9]{64}$/u),
  containerName: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/u),
  imageId: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
}).strict();
const WriterRuntimeExpectationSchema = z.object({
  service: z.enum([
    "CENTRAL_API", "MEDIA_GATEWAY", "MERGIN_INTAKE_WORKER", "MERGIN_ATTACHMENT_WORKER",
    "DRAWPILE_COMMAND_AGENT", "DRAWPILE_EXPORT_WRITER", "MEDIA_RETENTION_WORKER",
  ]),
  deploymentId: z.string().min(1).max(255),
  composeProject: z.string().min(1).max(63).regex(/^[a-z0-9][a-z0-9_-]*$/u),
  composeService: z.string().min(1).max(63).regex(/^[a-z0-9][a-z0-9_-]*$/u),
  containerName: z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9_.-]*$/u).nullable(),
}).strict();

export const CatalogMediaReconciliationConfigSchema = z.object({
  schemaVersion: z.literal(1),
  configFile: AbsolutePathSchema,
  databaseCredentialFile: AbsolutePathSchema,
  expectedDatabaseHost: z.string().min(1).max(253).regex(/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/u),
  expectedDatabasePort: z.number().int().min(1).max(65_535),
  databaseBackupManifestFile: AbsolutePathSchema,
  mediaBackupManifestFile: AbsolutePathSchema,
  platformBuildManifestFile: AbsolutePathSchema,
  runnerReleaseManifestFile: AbsolutePathSchema,
  runnerAttestationFile: AbsolutePathSchema,
  applyReceiptFile: AbsolutePathSchema,
  mediaRoot: AbsolutePathSchema,
  planFile: AbsolutePathSchema,
  initialQuiescenceReceiptFile: AbsolutePathSchema,
  quiescenceReceiptFile: AbsolutePathSchema,
  sourceCommit: z.string().regex(/^[a-f0-9]{40}$/u),
  maximumObjectBytes: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  maximumPixels: z.number().int().positive().max(2_147_483_647),
  expectedPixelDecoderSha256: Sha256Schema,
  expectedMediaUid: z.number().int().nonnegative().max(2_147_483_647),
  expectedMediaGid: z.number().int().nonnegative().max(2_147_483_647),
  expectedDockerEngineId: z.string().min(1).max(255),
  expectedDatabaseNetwork: RunnerNetworkSchema,
  expectedDatabaseNetworkMembers: z.array(RunnerNetworkMemberSchema).min(1).max(16),
  expectedWriterRuntimes: z.array(WriterRuntimeExpectationSchema).length(7),
  expectedRunnerMounts: z.array(RunnerMountSchema).min(1).max(32),
  additionalReadOnlyRunnerFiles: z.array(AbsolutePathSchema).max(4),
  expectedRunnerEntrypoint: z.array(z.string().min(1)).min(1).max(16),
  expectedRunnerCommand: z.array(z.string().min(1)).min(1).max(32),
}).strict().superRefine((value, context) => {
  const services = value.expectedWriterRuntimes.map((entry) => entry.service).sort(compareUtf8);
  const expected = [
    "CENTRAL_API", "DRAWPILE_COMMAND_AGENT", "DRAWPILE_EXPORT_WRITER", "MEDIA_GATEWAY",
    "MEDIA_RETENTION_WORKER", "MERGIN_ATTACHMENT_WORKER", "MERGIN_INTAKE_WORKER",
  ];
  if (canonicalJson(services) !== canonicalJson(expected)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["expectedWriterRuntimes"],
      message: "writer runtime expectations must be the exact closed mutation-authority set",
    });
  }
  const networkMembers = value.expectedDatabaseNetworkMembers.map((entry) => entry.containerId);
  if (new Set(networkMembers).size !== networkMembers.length ||
      canonicalJson(networkMembers) !== canonicalJson([...networkMembers].sort(compareUtf8))) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["expectedDatabaseNetworkMembers"],
      message: "database network members must be unique and byte-sorted",
    });
  }
});
export type CatalogMediaReconciliationConfig = z.infer<
  typeof CatalogMediaReconciliationConfigSchema
>;

const BackupEpochIdSchema = UuidSchema;
const BackupIdSchema = z.string().min(1).max(255).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/u);
const DatabaseBackupManifestSchema = z.object({
  schemaVersion: z.literal(1),
  kind: z.literal("FULL_CENTRAL_DATABASE_BACKUP"),
  backupEpochId: BackupEpochIdSchema,
  backupId: BackupIdSchema,
  databaseName: z.string().min(1).max(63),
  sourceCommit: z.string().regex(/^[a-f0-9]{40}$/u),
  operationConfigSha256: Sha256Schema,
  initialQuiescenceReceiptSha256: Sha256Schema,
  capturedAt: IsoMillisecondsSchema,
  artifactPath: AbsolutePathSchema,
  artifactSha256: Sha256Schema,
  artifactByteSize: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
}).strict();
export type DatabaseBackupManifest = z.infer<typeof DatabaseBackupManifestSchema>;

const MediaBackupManifestSchema = z.object({
  schemaVersion: z.literal(1),
  kind: z.literal("FULL_MEDIA_ROOT_BACKUP"),
  backupEpochId: BackupEpochIdSchema,
  backupId: BackupIdSchema,
  mediaRoot: AbsolutePathSchema,
  sourceCommit: z.string().regex(/^[a-f0-9]{40}$/u),
  operationConfigSha256: Sha256Schema,
  initialQuiescenceReceiptSha256: Sha256Schema,
  capturedAt: IsoMillisecondsSchema,
  artifactPath: AbsolutePathSchema,
  artifactSha256: Sha256Schema,
  artifactByteSize: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
}).strict();
export type MediaBackupManifest = z.infer<typeof MediaBackupManifestSchema>;

const PlatformBuildImageSchema = z.object({
  target: z.enum([
    "api", "media-gateway", "media-retention-worker", "operator",
    "hub-web", "catalog-web", "rockdev-web",
  ]),
  tag: z.string().min(1).max(512),
  imageId: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
  sizeBytes: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  user: z.string().min(1).max(64),
}).strict();

const PlatformBuildManifestSchema = z.object({
  schemaVersion: z.literal(1),
  version: z.string().min(1).max(255),
  source: z.object({
    commit: z.string().regex(/^[a-f0-9]{40}$/u),
    tree: z.string().regex(/^[a-f0-9]{40}$/u),
  }).strict(),
  buildFrontend: z.string().min(1).max(512),
  baseImages: z.object({
    node: z.string().regex(/@sha256:[a-f0-9]{64}$/u),
    nginx: z.string().regex(/@sha256:[a-f0-9]{64}$/u),
  }).strict(),
  mediaGatewayPixelDecoderSha256: Sha256Schema,
  buildArguments: z.object({
    drawpileExtAuthGroup: z.string().min(1),
    merginUrl: z.string().min(1),
    drawpileClientUrl: z.string().min(1),
    catalogReviewUrlTemplate: z.string().min(1),
    mapTileUrlTemplate: z.string().min(1),
    mapTileAttribution: z.string().min(1),
  }).strict(),
  images: z.array(PlatformBuildImageSchema).length(7),
}).strict().superRefine((value, context) => {
  const expected = [
    "api", "catalog-web", "hub-web", "media-gateway", "media-retention-worker",
    "operator", "rockdev-web",
  ];
  const actual = value.images.map((entry) => entry.target).sort(compareUtf8);
  if (canonicalJson(actual) !== canonicalJson(expected)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["images"], message: "build image targets differ from the complete release" });
  }
  const operator = value.images.find((entry) => entry.target === "operator");
  if (operator?.user !== "10001:10001") {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["images"], message: "operator build image user is unexpected" });
  }
});
export type PlatformBuildManifest = z.infer<typeof PlatformBuildManifestSchema>;

const RunnerReleaseManifestSchema = z.object({
  schemaVersion: z.literal(1),
  operation: z.enum(["PLAN", "APPLY", "CAPTURE_EMPTY", "RESTORE_VERIFY"]),
  sourceCommit: z.string().regex(/^[a-f0-9]{40}$/u),
  sourceTree: z.string().regex(/^[a-f0-9]{40}$/u),
  operationConfigSha256: Sha256Schema,
  platformBuildManifestSha256: Sha256Schema,
  composeFileSha256: Sha256Schema,
  launcherFileSha256: Sha256Schema,
  mountinfoPolicyFileSha256: Sha256Schema,
  engineClosureHelperSha256: Sha256Schema,
  configSchemaSha256: Sha256Schema,
  reconciliationLibrarySha256: Sha256Schema,
  reconciliationCliSha256: Sha256Schema,
  packageLockSha256: Sha256Schema,
  renderedComposeSha256: Sha256Schema,
  operatorImageReference: z.string().regex(
    /^ghcr[.]io\/batestinha\/topomare-operator@sha256:[a-f0-9]{64}$/u,
  ),
  operatorImageId: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
  createdAt: IsoMillisecondsSchema,
}).strict();
export type RunnerReleaseManifest = z.infer<typeof RunnerReleaseManifestSchema>;

const RunnerAttestationSchema = z.object({
  schemaVersion: z.literal(1),
  status: z.literal("ATTESTED"),
  operation: z.enum(["PLAN", "APPLY", "CAPTURE_EMPTY", "RESTORE_VERIFY"]),
  service: z.enum([
    "catalog-media-reconciliation-plan",
    "catalog-media-reconciliation-apply",
    "catalog-media-reconciliation-capture-empty",
    "catalog-media-reconciliation-verify-restore",
  ]),
  runId: UuidSchema,
  planSha256: Sha256Schema.nullable(),
  sourceCommit: z.string().regex(/^[a-f0-9]{40}$/u),
  operationConfigSha256: Sha256Schema,
  runnerReleaseManifestSha256: Sha256Schema,
  platformBuildManifestSha256: Sha256Schema,
  operatorImageId: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
  imageReference: z.string().regex(/^ghcr[.]io\/batestinha\/topomare-operator@sha256:[a-f0-9]{64}$/u),
  repositoryDigest: z.string().regex(/^ghcr[.]io\/batestinha\/topomare-operator@sha256:[a-f0-9]{64}$/u),
  dockerEngineId: z.string().min(1).max(255),
  containerId: z.string().regex(/^[a-f0-9]{64}$/u),
  containerName: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/u),
  containerHostname: z.string().regex(/^[a-f0-9]{12,64}$/u),
  containerCreatedAt: z.string().datetime({ offset: true }),
  effectiveUser: z.string().regex(/^(?:0|[1-9][0-9]*):(?:0|[1-9][0-9]*)$/u),
  readOnlyRootfs: z.literal(true),
  privileged: z.literal(false),
  pidMode: z.literal(""),
  ipcMode: z.literal("private"),
  usernsMode: z.literal(""),
  cgroupnsMode: z.literal("private"),
  deviceCount: z.literal(0),
  deviceRequestCount: z.literal(0),
  portBindingCount: z.literal(0),
  exposedPortCount: z.literal(0),
  extraHostCount: z.literal(0),
  dnsCount: z.literal(0),
  restartPolicy: z.literal("no"),
  workingDirectory: z.literal("/app"),
  environmentSha256: Sha256Schema,
  pidsLimit: z.literal(256),
  memoryBytes: z.literal(1_073_741_824),
  tmpfs: z.tuple([z.object({
    destination: z.literal("/tmp"),
    options: z.tuple([
      z.literal("nodev"), z.literal("noexec"), z.literal("nosuid"),
      z.literal("rw"), z.literal("size=67108864"),
    ]),
  }).strict()]),
  capDrop: z.tuple([z.literal("ALL")]),
  noNewPrivileges: z.literal(true),
  networks: z.array(RunnerNetworkSchema).length(1),
  mounts: z.array(RunnerMountSchema).min(1).max(32),
  entrypoint: z.array(z.string().min(1)).min(1).max(16),
  command: z.array(z.string().min(1)).min(1).max(32),
  composeConfigSha256: Sha256Schema,
  engineClosureSha256: Sha256Schema,
  observedAt: IsoMillisecondsSchema,
  expiresAt: IsoMillisecondsSchema,
}).strict().superRefine((value, context) => {
  const expectedService = {
    PLAN: "catalog-media-reconciliation-plan",
    APPLY: "catalog-media-reconciliation-apply",
    CAPTURE_EMPTY: "catalog-media-reconciliation-capture-empty",
    RESTORE_VERIFY: "catalog-media-reconciliation-verify-restore",
  }[value.operation];
  if (value.service !== expectedService) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["service"], message: "operation uses an unexpected one-shot service" });
  }
  if (value.imageReference !== value.repositoryDigest) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["repositoryDigest"], message: "launched image reference must be its inspected RepoDigest" });
  }
  if (value.containerHostname !== value.containerId.slice(0, value.containerHostname.length)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["containerHostname"], message: "container hostname must derive from the inspected container ID" });
  }
  if (new Set(value.mounts.map((entry) => entry.destination)).size !== value.mounts.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["mounts"], message: "container mount destinations must be unique" });
  }
  if ((value.operation === "PLAN") !== (value.planSha256 === null)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["planSha256"], message: "only PLAN attestation omits plan hash" });
  }
  const observed = Date.parse(value.observedAt);
  const expires = Date.parse(value.expiresAt);
  if (Date.parse(value.containerCreatedAt) > observed ||
      expires <= observed || expires - observed > 30 * 60 * 1000) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["expiresAt"], message: "runner attestation lifetime must be at most 30 minutes" });
  }
});
export type RunnerAttestation = z.infer<typeof RunnerAttestationSchema>;

const RuntimeServiceSchema = z.enum([
  "CENTRAL_API",
  "MEDIA_GATEWAY",
  "MERGIN_INTAKE_WORKER",
  "MERGIN_ATTACHMENT_WORKER",
  "DRAWPILE_COMMAND_AGENT",
  "DRAWPILE_EXPORT_WRITER",
  "MEDIA_RETENTION_WORKER",
]);
const RuntimeObservationSchema = z.discriminatedUnion("state", [
  z.object({
    service: RuntimeServiceSchema,
    deploymentId: z.string().min(1).max(255),
    runtimeId: z.string().regex(/^[a-f0-9]{64}$/u),
    imageId: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
    restartCount: z.number().int().nonnegative().max(2_147_483_647),
    containerStatus: z.enum(["created", "exited"]),
    startedAt: z.string().min(20).max(64),
    finishedAt: z.string().min(20).max(64),
    exitCode: z.number().int(),
    oomKilled: z.literal(false),
    dead: z.literal(false),
    state: z.literal("STOPPED"),
    observedAt: IsoMillisecondsSchema,
  }).strict(),
  z.object({
    service: RuntimeServiceSchema,
    deploymentId: z.string().min(1).max(255),
    runtimeId: z.null(),
    state: z.literal("ABSENT"),
    observedAt: IsoMillisecondsSchema,
  }).strict(),
]);

const InitialQuiescenceReceiptSchema = z.object({
  schemaVersion: z.literal(1),
  status: z.literal("INITIAL_RUNTIME_STOPPED"),
  runId: UuidSchema,
  mediaRoot: AbsolutePathSchema,
  sourceCommit: z.string().regex(/^[a-f0-9]{40}$/u),
  operationConfigSha256: Sha256Schema,
  dockerEngineId: z.string().min(1).max(255),
  engineClosureSha256: Sha256Schema,
  runtime: z.array(RuntimeObservationSchema).length(7),
  issuedAt: IsoMillisecondsSchema,
  expiresAt: IsoMillisecondsSchema,
  acknowledgedBy: z.string().min(1).max(255).refine((value) => value === value.trim()),
}).strict().superRefine((value, context) => {
  if (new Set(value.runtime.map((entry) => entry.service)).size !== 7) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["runtime"], message: "runtime services must be unique" });
  }
  const issued = Date.parse(value.issuedAt);
  const expires = Date.parse(value.expiresAt);
  if (expires <= issued || expires - issued > 60 * 60 * 1000) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["expiresAt"], message: "initial stop receipt lifetime must be at most 60 minutes" });
  }
});
export type InitialQuiescenceReceipt = z.infer<typeof InitialQuiescenceReceiptSchema>;

const QuiescenceReceiptSchema = z.object({
  schemaVersion: z.literal(1),
  status: z.literal("QUIESCED"),
  operation: z.enum(["PLAN", "APPLY", "RESTORE_VERIFY"]),
  runId: UuidSchema,
  planSha256: Sha256Schema.nullable(),
  mediaRoot: AbsolutePathSchema,
  sourceCommit: z.string().regex(/^[a-f0-9]{40}$/u),
  operationConfigSha256: Sha256Schema,
  dockerEngineId: z.string().min(1).max(255),
  engineClosureSha256: Sha256Schema,
  initialQuiescenceReceiptSha256: Sha256Schema,
  backupEpochId: BackupEpochIdSchema,
  databaseBackupManifestSha256: Sha256Schema,
  mediaBackupManifestSha256: Sha256Schema,
  runtime: z.array(RuntimeObservationSchema).length(7),
  issuedAt: IsoMillisecondsSchema,
  expiresAt: IsoMillisecondsSchema,
  acknowledgedBy: z.string().min(1).max(255).refine((value) => value === value.trim()),
}).strict().superRefine((value, context) => {
  const services = value.runtime.map((entry) => entry.service);
  if (new Set(services).size !== 7) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["runtime"], message: "runtime services must be unique" });
  }
  const issued = Date.parse(value.issuedAt);
  const expires = Date.parse(value.expiresAt);
  if (expires <= issued || expires - issued > 30 * 60 * 1000) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["expiresAt"], message: "receipt lifetime must be at most 30 minutes" });
  }
  if ((value.operation === "PLAN") !== (value.planSha256 === null)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["planSha256"], message: "only PLAN receipts omit the reviewed plan hash" });
  }
});
export type QuiescenceReceipt = z.infer<typeof QuiescenceReceiptSchema>;

const CleanupPreparationSchema = z.object({
  schemaVersion: z.literal(1),
  request: MediaCleanupPurgeRequestSchema,
  disposition: z.enum(["PRESENT", "ABSENT"]),
  objectMetadata: ObjectMetadataSchema.nullable(),
  preparedAt: z.string().datetime({ offset: true }),
}).strict().superRefine((value, context) => {
  if (
    (value.request.target.kind === "PROTECTED_OBJECT" &&
      (value.disposition !== "PRESENT" || value.objectMetadata === null)) ||
    (value.request.target.kind === "STAGED_UPLOAD" && value.objectMetadata !== null)
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["objectMetadata"],
      message: "cleanup preparation does not match its target kind",
    });
  }
});

const ProtectedObjectTombstoneSchema = z.object({
  schemaVersion: z.literal(1),
  sha256: Sha256Schema,
  cleanupRequestId: UuidSchema,
  targetBindingSha256: Sha256Schema,
  cleanupRequest: MediaCleanupPurgeRequestSchema,
  object: ObjectMetadataSchema,
  preparedAt: z.string().datetime({ offset: true }),
}).strict();

export interface ReconciliationFinding {
  code: string;
  path: string;
  message: string;
}

export interface StorageDirectoryEntry {
  path: string;
  mode: "0700";
}

export interface StorageFileEntry {
  path: string;
  mode: "0600";
  byteSize: number;
  sha256: string;
}

interface PhysicalStorageFileEntry extends StorageFileEntry {
  device: string;
  inode: string;
  uid: number;
  gid: number;
  linkCount: number;
  mtimeNanoseconds: string;
  ctimeNanoseconds: string;
}

export interface StorageManifest {
  schemaVersion: 1;
  directories: StorageDirectoryEntry[];
  files: StorageFileEntry[];
}

const StorageManifestSchema = z.object({
  schemaVersion: z.literal(1),
  directories: z.array(z.object({
    path: z.string(),
    mode: z.literal("0700"),
  }).strict()),
  files: z.array(z.object({
    path: z.string(),
    mode: z.literal("0600"),
    byteSize: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    sha256: Sha256Schema,
  }).strict()),
}).strict();

interface ProtectedObjectRow {
  id: string;
  objectKey: string;
  sha256: string;
  byteSize: number;
  mimeType: string;
  width: number;
  height: number;
  verifiedAt: string;
  purgedAt: string | null;
  photoEvidence: Array<{
    canonicalPixelSha256: string;
    pixelDecoderSha256: string;
  }>;
}

interface UploadIntentRow {
  id: string;
  stagedObjectKey: string;
  expectedSha256: string;
  expectedByteSize: number;
  expectedMimeType: string;
  expectedWidth: number;
  expectedHeight: number;
  expiresAt: string;
  state: "PENDING" | "COMPLETED" | "EXPIRED" | "CANCELLED";
  gatewayRejectionReceipt: unknown | null;
  protectedObjectSha256: string | null;
}

interface CleanupRow {
  id: string;
  state: string;
  targetKind: string;
  storageKey: string;
  expectedSha256: string;
  expectedByteSize: number;
  targetBindingSha256: string;
  completionReceipt: unknown | null;
}

interface MerginImportRow {
  id: string;
  photoSubmissionId: string;
  state: string;
  gatewayRequest: unknown | null;
  sourceGatewayReceipt: unknown | null;
  promotionIntent: unknown | null;
  protectedOutcome: unknown | null;
}

interface ProtectedPhotoProvenanceRow {
  protectedPhotoId: string;
  photoSubmissionId: string;
  blobId: string;
  sourceKind: "DIRECT" | "MERGIN";
  uploadIntentId: string | null;
  merginImportId: string | null;
  objectKey: string;
  sha256: string;
  byteSize: number;
  mimeType: string;
  width: number;
  height: number;
  canonicalPixelSha256: string;
  pixelDecoderSha256: string;
}

interface SourceArtifactRow {
  id: string;
  bundleId: string;
  drawingDocumentId: string;
  objectKey: string;
  sha256: string;
  byteSize: number;
  mimeType: string;
  exportBundleSha256: string;
  exportManifestSha256: string;
  sessionUlid: string;
  resetStartId: number;
  historyPosition: number;
  lineMappingSha256: string[];
}

interface CatalogAssetRow {
  id: string;
  objectKey: string;
  sha256: string;
  byteSize: number;
  mimeType: string;
  width: number;
  height: number;
  canonicalPixelSha256: string;
  pixelDecoderSha256: string;
}

interface CatalogVerificationRow {
  checkpointId: string;
  mediaRole: string;
  assetId: string;
  copyRequest: unknown;
  copyReceipt: unknown;
}

interface ReconciliationRunRow {
  id: string;
  planSha256: string;
  quarantineCandidateCount: number;
  plan: unknown;
  auditEventId: string;
}

const MoveEvidenceSchema = z.object({
  schemaVersion: z.literal(1),
  status: z.literal("MOVED_VERIFIED"),
  runId: UuidSchema,
  planSha256: Sha256Schema,
  objectSha256: Sha256Schema,
  sourceObjectKey: z.string(),
  quarantineObjectKey: z.string(),
  sourceAbsent: z.literal(true),
  mediaRootDevice: z.string().regex(/^[0-9]+$/u),
  destinationDevice: z.string().regex(/^[0-9]+$/u),
  destinationInode: z.string().regex(/^[1-9][0-9]*$/u),
  destinationMode: z.literal("0600"),
  destinationUid: z.number().int().nonnegative().max(2_147_483_647),
  destinationGid: z.number().int().nonnegative().max(2_147_483_647),
  destinationLinkCount: z.literal(1),
  destinationByteSize: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  destinationSha256: Sha256Schema,
  finalApplyQuiescenceReceiptSha256: Sha256Schema,
  applyRunnerAttestationSha256: Sha256Schema,
  applyRunnerReleaseManifestSha256: Sha256Schema,
  verifiedAt: IsoMillisecondsSchema,
}).strict();
export type MoveEvidence = z.infer<typeof MoveEvidenceSchema>;

const DatabaseSequenceStateSchema = z.object({
  schema: z.string().min(1).max(63),
  sequence: z.string().min(1).max(63),
  ownedBy: z.string().min(1).max(255).nullable(),
  startValue: z.string().regex(/^-?(?:0|[1-9][0-9]*)$/u),
  minimumValue: z.string().regex(/^-?(?:0|[1-9][0-9]*)$/u),
  maximumValue: z.string().regex(/^-?(?:0|[1-9][0-9]*)$/u),
  incrementBy: z.string().regex(/^-?[1-9][0-9]*$/u),
  cacheSize: z.string().regex(/^[1-9][0-9]*$/u),
  cycles: z.boolean(),
  lastValue: z.string().regex(/^-?(?:0|[1-9][0-9]*)$/u),
  isCalled: z.boolean(),
}).strict();
export type DatabaseSequenceState = z.infer<typeof DatabaseSequenceStateSchema>;

const ApplyExecutionReceiptSchema = z.object({
  schemaVersion: z.literal(1),
  status: z.literal("APPLIED_VERIFIED"),
  releaseAuthorizationStatus: z.literal("BLOCKED_RESTORE_EXECUTOR_REQUIRED"),
  runId: UuidSchema,
  planSha256: Sha256Schema,
  sourceCommit: z.string().regex(/^[a-f0-9]{40}$/u),
  operationConfigSha256: Sha256Schema,
  planningRunnerReleaseManifestSha256: Sha256Schema,
  finalizationRunnerReleaseManifestSha256: Sha256Schema,
  finalizationRunnerAttestationSha256: Sha256Schema,
  finalizationQuiescenceReceiptSha256: Sha256Schema,
  preApplyDatabaseManifestSha256: Sha256Schema,
  preApplyFullDatabaseManifestSha256: Sha256Schema,
  preApplyStorageManifestSha256: Sha256Schema,
  preApplyAuditEventsSequenceState: DatabaseSequenceStateSchema,
  postApplyDatabaseManifestSha256: Sha256Schema,
  postApplyFullDatabaseManifestSha256: Sha256Schema,
  postApplyStorageManifestSha256: Sha256Schema,
  postApplyAuditEventsSequenceState: DatabaseSequenceStateSchema,
  movedObjects: z.array(z.object({
    objectSha256: Sha256Schema,
    moveEvidence: MoveEvidenceSchema,
    moveEvidenceSha256: Sha256Schema,
  }).strict()).max(100_000),
  completedAt: IsoMillisecondsSchema,
}).strict();
export type ApplyExecutionReceipt = z.infer<typeof ApplyExecutionReceiptSchema>;

interface QuarantineEventRow {
  runId: string;
  objectSha256: string;
  eventKind: "REQUESTED" | "MOVED";
  sourceObjectKey: string;
  quarantineObjectKey: string;
  byteSize: number;
  provenanceStatus: QuarantineCandidate["provenanceStatus"];
  moveEvidence: MoveEvidence | null;
  moveEvidenceSha256: string | null;
  auditEventId: string;
}

export interface DatabaseManifest {
  schemaVersion: 1;
  protectedObjects: ProtectedObjectRow[];
  uploadIntents: UploadIntentRow[];
  cleanupRequests: CleanupRow[];
  merginImports: MerginImportRow[];
  protectedPhotoProvenance: ProtectedPhotoProvenanceRow[];
  sourceArtifacts: SourceArtifactRow[];
  catalogAssets: CatalogAssetRow[];
  catalogVerifications: CatalogVerificationRow[];
  reconciliationRuns: ReconciliationRunRow[];
  quarantineEvents: QuarantineEventRow[];
}

const DatabaseManifestSchema = z.object({
  schemaVersion: z.literal(1),
  protectedObjects: z.array(z.object({
    id: UuidSchema,
    objectKey: z.string(),
    sha256: Sha256Schema,
    byteSize: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    mimeType: z.string(),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    verifiedAt: IsoMillisecondsSchema,
    purgedAt: IsoMillisecondsSchema.nullable(),
    photoEvidence: z.array(z.object({
      canonicalPixelSha256: Sha256Schema,
      pixelDecoderSha256: Sha256Schema,
    }).strict()),
  }).strict()),
  uploadIntents: z.array(z.object({
    id: UuidSchema,
    stagedObjectKey: z.string(),
    expectedSha256: Sha256Schema,
    expectedByteSize: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    expectedMimeType: z.string(),
    expectedWidth: z.number().int().positive(),
    expectedHeight: z.number().int().positive(),
    expiresAt: IsoMillisecondsSchema,
    state: z.enum(["PENDING", "COMPLETED", "EXPIRED", "CANCELLED"]),
    gatewayRejectionReceipt: z.unknown().nullable(),
    protectedObjectSha256: Sha256Schema.nullable(),
  }).strict()),
  cleanupRequests: z.array(z.object({
    id: UuidSchema,
    state: z.string(),
    targetKind: z.string(),
    storageKey: z.string(),
    expectedSha256: Sha256Schema,
    expectedByteSize: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    targetBindingSha256: Sha256Schema,
    completionReceipt: z.unknown().nullable(),
  }).strict()),
  merginImports: z.array(z.object({
    id: UuidSchema,
    photoSubmissionId: UuidSchema,
    state: z.string(),
    gatewayRequest: z.unknown().nullable(),
    sourceGatewayReceipt: z.unknown().nullable(),
    promotionIntent: z.unknown().nullable(),
    protectedOutcome: z.unknown().nullable(),
  }).strict()),
  protectedPhotoProvenance: z.array(z.object({
    protectedPhotoId: UuidSchema,
    photoSubmissionId: UuidSchema,
    blobId: UuidSchema,
    sourceKind: z.enum(["DIRECT", "MERGIN"]),
    uploadIntentId: UuidSchema.nullable(),
    merginImportId: UuidSchema.nullable(),
    objectKey: z.string(),
    sha256: Sha256Schema,
    byteSize: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    mimeType: z.string(),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    canonicalPixelSha256: Sha256Schema,
    pixelDecoderSha256: Sha256Schema,
  }).strict()),
  sourceArtifacts: z.array(z.object({
    id: UuidSchema,
    bundleId: UuidSchema,
    drawingDocumentId: UuidSchema,
    objectKey: z.string(),
    sha256: Sha256Schema,
    byteSize: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    mimeType: z.string(),
    exportBundleSha256: Sha256Schema,
    exportManifestSha256: Sha256Schema,
    sessionUlid: z.string().regex(/^[0-7][0-9a-hjkmnp-tv-z]{25}$/u),
    resetStartId: z.number().int().nonnegative().max(4_294_967_295),
    historyPosition: z.number().int().nonnegative().max(4_294_967_295),
    lineMappingSha256: z.array(Sha256Schema),
  }).strict()),
  catalogAssets: z.array(z.object({
    id: UuidSchema,
    objectKey: z.string(),
    sha256: Sha256Schema,
    byteSize: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    mimeType: z.string(),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    canonicalPixelSha256: Sha256Schema,
    pixelDecoderSha256: Sha256Schema,
  }).strict()),
  catalogVerifications: z.array(z.object({
    checkpointId: UuidSchema,
    mediaRole: z.string(),
    assetId: UuidSchema,
    copyRequest: z.unknown(),
    copyReceipt: z.unknown(),
  }).strict()),
  reconciliationRuns: z.array(z.object({
    id: UuidSchema,
    planSha256: Sha256Schema,
    quarantineCandidateCount: z.number().int().nonnegative().max(100_000),
    plan: z.unknown(),
    auditEventId: z.string().regex(/^[1-9][0-9]*$/u),
  }).strict()),
  quarantineEvents: z.array(z.object({
    runId: UuidSchema,
    objectSha256: Sha256Schema,
    eventKind: z.enum(["REQUESTED", "MOVED"]),
    sourceObjectKey: z.string(),
    quarantineObjectKey: z.string(),
    byteSize: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    provenanceStatus: z.enum(["COMPLETE_UNCHECKPOINTED_COPY_LEDGER", "UNBOUND_DISCOVERED"]),
    moveEvidence: MoveEvidenceSchema.nullable(),
    moveEvidenceSha256: Sha256Schema.nullable(),
    auditEventId: z.string().regex(/^[1-9][0-9]*$/u),
  }).strict().superRefine((value, context) => {
    if ((value.eventKind === "MOVED") !== (value.moveEvidence !== null) ||
        (value.eventKind === "MOVED") !== (value.moveEvidenceSha256 !== null) ||
        (value.moveEvidence && value.moveEvidenceSha256 !== canonicalSha256(value.moveEvidence))) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["moveEvidence"],
        message: "only MOVED events must bind one exact canonical filesystem receipt",
      });
    }
  })),
}).strict();

export interface FullDatabaseManifest {
  schemaVersion: 1;
  databaseName: string;
  currentUser: "topomare_media_reconciler";
  sessionUser: "topomare_media_reconciler";
  excludedOperationalRows: ["audit.events:catalog-media-reconciliation", "catalog.media_quarantine_events", "catalog.media_reconciliation_runs"];
  reconciliationAuditEvents: Array<{
    id: string;
    action: string;
    targetType: string;
    targetId: string;
    requestId: string | null;
    detail: unknown;
    occurredAt: string;
  }>;
  tables: Array<{
    schema: string;
    table: string;
    rowCount: string;
    rowsSha256: string;
  }>;
  sequences: DatabaseSequenceState[];
  structureFingerprintVersion: 1;
  structureObjectCount: number;
  structureSha256: string;
  runtimeRoleCount: number;
  runtimeRolesSha256: string;
}

const FullDatabaseManifestSchema = z.object({
  schemaVersion: z.literal(1),
  databaseName: z.string().min(1).max(63),
  currentUser: z.literal("topomare_media_reconciler"),
  sessionUser: z.literal("topomare_media_reconciler"),
  excludedOperationalRows: z.tuple([
    z.literal("audit.events:catalog-media-reconciliation"),
    z.literal("catalog.media_quarantine_events"),
    z.literal("catalog.media_reconciliation_runs"),
  ]),
  reconciliationAuditEvents: z.array(z.object({
    id: z.string().regex(/^[1-9][0-9]*$/u),
    action: z.string().min(1),
    targetType: z.string().min(1),
    targetId: z.string().min(1),
    requestId: UuidSchema.nullable(),
    detail: z.unknown(),
    occurredAt: IsoMillisecondsSchema,
  }).strict()),
  tables: z.array(z.object({
    schema: z.string().min(1).max(63),
    table: z.string().min(1).max(63),
    rowCount: z.string().regex(/^(?:0|[1-9][0-9]*)$/u),
    rowsSha256: Sha256Schema,
  }).strict()),
  sequences: z.array(DatabaseSequenceStateSchema),
  structureFingerprintVersion: z.literal(1),
  structureObjectCount: z.number().int().nonnegative().max(1_000_000),
  structureSha256: Sha256Schema,
  runtimeRoleCount: z.number().int().nonnegative().max(10_000),
  runtimeRolesSha256: Sha256Schema,
}).strict();

export interface QuarantineCandidate {
  sha256: string;
  sourceObjectKey: string;
  quarantineObjectKey: string;
  byteSize: number;
  provenanceStatus: "COMPLETE_UNCHECKPOINTED_COPY_LEDGER" | "UNBOUND_DISCOVERED";
}

export interface LedgerPlan {
  schemaVersion: 1;
  status: "READY";
  runId: string;
  capturedAt: string;
  sourceCommit: string;
  planConfigSha256: string;
  runnerReleaseManifestSha256: string;
  databaseManifestSha256: string;
  fullDatabaseManifestSha256: string;
  storageManifestSha256: string;
  backupEpochId: string;
  databaseBackupManifestSha256: string;
  mediaBackupManifestSha256: string;
  platformBuildManifestSha256: string;
  operatorImageId: string;
  runnerAttestationSha256: string;
  quiescenceReceiptSha256: string;
  runtimeStateSha256: string;
  pixelDecoderSha256: string;
  quarantineCandidates: QuarantineCandidate[];
}

export interface ReconciliationBundle {
  schemaVersion: 1;
  status: "READY" | "BLOCKED";
  releaseAuthorizationStatus: "BLOCKED_RESTORE_EXECUTOR_REQUIRED";
  runId: string;
  capturedAt: string;
  sourceCommit: string;
  planConfigSha256: string;
  runnerReleaseManifest: RunnerReleaseManifest;
  runnerReleaseManifestSha256: string;
  databaseManifest: DatabaseManifest;
  databaseManifestSha256: string;
  fullDatabaseManifest: FullDatabaseManifest;
  fullDatabaseManifestSha256: string;
  storageManifest: StorageManifest;
  storageManifestSha256: string;
  databaseBackupManifest: DatabaseBackupManifest;
  databaseBackupManifestSha256: string;
  mediaBackupManifest: MediaBackupManifest;
  mediaBackupManifestSha256: string;
  platformBuildManifest: PlatformBuildManifest;
  platformBuildManifestSha256: string;
  operatorImageId: string;
  runnerAttestation: RunnerAttestation;
  runnerAttestationSha256: string;
  backupEpochId: string;
  initialQuiescenceReceipt: InitialQuiescenceReceipt;
  initialQuiescenceReceiptSha256: string;
  quiescenceReceipt: QuiescenceReceipt;
  quiescenceReceiptSha256: string;
  runtimeStateSha256: string;
  pixelDecoderSha256: string;
  findings: ReconciliationFinding[];
  plan: LedgerPlan | null;
  planSha256: string | null;
}

const QuarantineCandidateSchema = z.object({
  sha256: Sha256Schema,
  sourceObjectKey: z.string(),
  quarantineObjectKey: z.string(),
  byteSize: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  provenanceStatus: z.enum(["COMPLETE_UNCHECKPOINTED_COPY_LEDGER", "UNBOUND_DISCOVERED"]),
}).strict();

const LedgerPlanSchema = z.object({
  schemaVersion: z.literal(1),
  status: z.literal("READY"),
  runId: UuidSchema,
  capturedAt: IsoMillisecondsSchema,
  sourceCommit: z.string().regex(/^[a-f0-9]{40}$/u),
  planConfigSha256: Sha256Schema,
  runnerReleaseManifestSha256: Sha256Schema,
  databaseManifestSha256: Sha256Schema,
  fullDatabaseManifestSha256: Sha256Schema,
  storageManifestSha256: Sha256Schema,
  backupEpochId: BackupEpochIdSchema,
  databaseBackupManifestSha256: Sha256Schema,
  mediaBackupManifestSha256: Sha256Schema,
  platformBuildManifestSha256: Sha256Schema,
  operatorImageId: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
  runnerAttestationSha256: Sha256Schema,
  quiescenceReceiptSha256: Sha256Schema,
  runtimeStateSha256: Sha256Schema,
  pixelDecoderSha256: Sha256Schema,
  quarantineCandidates: z.array(QuarantineCandidateSchema).max(100_000),
}).strict();

const FindingSchema = z.object({
  code: z.string().min(1),
  path: z.string(),
  message: z.string().min(1),
}).strict();

const ReconciliationBundleSchema = z.object({
  schemaVersion: z.literal(1),
  status: z.enum(["READY", "BLOCKED"]),
  releaseAuthorizationStatus: z.literal("BLOCKED_RESTORE_EXECUTOR_REQUIRED"),
  runId: UuidSchema,
  capturedAt: IsoMillisecondsSchema,
  sourceCommit: z.string().regex(/^[a-f0-9]{40}$/u),
  planConfigSha256: Sha256Schema,
  runnerReleaseManifest: RunnerReleaseManifestSchema,
  runnerReleaseManifestSha256: Sha256Schema,
  databaseManifest: DatabaseManifestSchema,
  databaseManifestSha256: Sha256Schema,
  fullDatabaseManifest: FullDatabaseManifestSchema,
  fullDatabaseManifestSha256: Sha256Schema,
  storageManifest: StorageManifestSchema,
  storageManifestSha256: Sha256Schema,
  databaseBackupManifest: DatabaseBackupManifestSchema,
  databaseBackupManifestSha256: Sha256Schema,
  mediaBackupManifest: MediaBackupManifestSchema,
  mediaBackupManifestSha256: Sha256Schema,
  platformBuildManifest: PlatformBuildManifestSchema,
  platformBuildManifestSha256: Sha256Schema,
  operatorImageId: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
  runnerAttestation: RunnerAttestationSchema,
  runnerAttestationSha256: Sha256Schema,
  backupEpochId: BackupEpochIdSchema,
  initialQuiescenceReceipt: InitialQuiescenceReceiptSchema,
  initialQuiescenceReceiptSha256: Sha256Schema,
  quiescenceReceipt: QuiescenceReceiptSchema,
  quiescenceReceiptSha256: Sha256Schema,
  runtimeStateSha256: Sha256Schema,
  pixelDecoderSha256: Sha256Schema,
  findings: z.array(FindingSchema),
  plan: LedgerPlanSchema.nullable(),
  planSha256: Sha256Schema.nullable(),
}).strict();

interface ParsedStorage {
  protectedAuthorizations: Map<string, UploadAuthorizationRecord>;
  staged: Map<string, PhysicalStorageFileEntry>;
  protectedObjects: Map<string, PhysicalStorageFileEntry>;
  protectedDecoded: Map<string, DecodedImageEvidence>;
  protectedMetadata: Map<string, ObjectMetadata>;
  finalized: Map<string, FinalizedUploadRecord>;
  rejected: Map<string, z.infer<typeof UploadGatewayRejectionReceiptSchema>>;
  cleanupPreparations: Map<string, z.infer<typeof CleanupPreparationSchema>>;
  cleanupReceipts: Map<string, z.infer<typeof MediaCleanupGatewayReceiptSchema>>;
  promotionOutcomes: Map<string, z.infer<typeof MerginProtectedPromotionOutcomeV1Schema>>;
  tombstones: Map<string, z.infer<typeof ProtectedObjectTombstoneSchema>>;
  sourceRequests: Map<string, SourceImageWriteRequestV1>;
  sourceReceipts: Map<string, SourceImageReceiptV1>;
  sourceObjects: Map<string, PhysicalStorageFileEntry>;
  sourceDecoded: Map<string, DecodedImageEvidence>;
  sourceMetadata: Map<string, SourceImageObjectEvidenceV1>;
  catalogRequests: Map<string, CatalogMediaCopyRequestV1>;
  catalogReceipts: Map<string, CatalogMediaCopyReceiptV1>;
  catalogObjects: Map<string, PhysicalStorageFileEntry>;
  catalogDecoded: Map<string, DecodedImageEvidence>;
  quarantineObjects: Map<string, PhysicalStorageFileEntry>;
  quarantineDecoded: Map<string, DecodedImageEvidence>;
}

export interface StorageScan {
  manifest: StorageManifest;
  findings: ReconciliationFinding[];
  parsed: ParsedStorage;
  rootDevice: bigint;
  pathIdentitySha256: string;
}

export interface QuarantineEventState {
  requested: boolean;
  moved: boolean;
  moveEvidence: MoveEvidence | null;
  moveEvidenceSha256: string | null;
}

export interface ReconciliationDatabase {
  captureManifest(): Promise<DatabaseManifest>;
  captureFullManifest(): Promise<FullDatabaseManifest>;
  acquireGlobalLock(lockApplicationTables?: boolean): Promise<() => Promise<void>>;
  readRecordedPlan(runId: string): Promise<{ planSha256: string; plan: unknown } | null>;
  recordPlan(plan: LedgerPlan): Promise<void>;
  readEventState(runId: string, sha256: string): Promise<QuarantineEventState>;
  recordEvent(runId: string, sha256: string, kind: "REQUESTED"): Promise<void>;
  finalizeMove(
    runId: string,
    sha256: string,
    move: () => Promise<MoveEvidence>,
  ): Promise<void>;
}

function digest(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function canonicalSha256(value: unknown): string {
  return digest(canonicalJson(value));
}

function recordKey(authority: string, requestId: string): string {
  return `${authority}:${requestId}`;
}

function finding(code: string, path: string, message: string): ReconciliationFinding {
  return { code, path, message };
}

function sortFindings(findings: ReconciliationFinding[]): ReconciliationFinding[] {
  return findings.sort((left, right) => compareUtf8(
    `${left.code}\0${left.path}\0${left.message}`,
    `${right.code}\0${right.path}\0${right.message}`,
  ));
}

function compareUtf8(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
}

function pathsOverlap(left: string, right: string): boolean {
  return pathContains(left, right) || pathContains(right, left);
}

function pathContains(ancestor: string, path: string): boolean {
  return ancestor === sep ? path.startsWith(sep) :
    path === ancestor || path.startsWith(`${ancestor}${sep}`);
}

interface LinuxMountInfoEntry {
  mountId: string;
  device: string;
  root: string;
  mountPoint: string;
}

function decodeMountInfoPath(value: string, requireAbsolute: boolean): string {
  const decoded = value.replace(/\\(040|011|012|134)/gu, (_match, octal: string) =>
    String.fromCodePoint(Number.parseInt(octal, 8)));
  if (decoded.includes("\\") || (requireAbsolute && !isAbsolute(decoded)) ||
      normalize(decoded) !== decoded) {
    throw new Error("mountinfo contains a non-canonical path");
  }
  return decoded;
}

function parseLinuxMountInfo(value: string): LinuxMountInfoEntry[] {
  if (Buffer.byteLength(value, "utf8") > 4 * 1024 * 1024) {
    throw new Error("mountinfo exceeds its bounded size");
  }
  const entries = value.trimEnd().split("\n").filter(Boolean).map((line) => {
    const fields = line.split(" ");
    const separator = fields.indexOf("-");
    if (separator < 6 || fields.length < separator + 4 || !/^[1-9][0-9]*$/u.test(fields[0]!) ||
        !/^[0-9]+:[0-9]+$/u.test(fields[2]!)) {
      throw new Error("mountinfo contains a malformed entry");
    }
    return {
      mountId: fields[0]!,
      device: fields[2]!,
      root: decodeMountInfoPath(fields[3]!, false),
      mountPoint: decodeMountInfoPath(fields[4]!, true),
    };
  });
  if (entries.length === 0 || new Set(entries.map((entry) => entry.mountId)).size !== entries.length) {
    throw new Error("mountinfo is empty or has duplicate mount IDs");
  }
  return entries;
}

function backingIdentityForPath(path: string, entries: LinuxMountInfoEntry[]): {
  device: string;
  backingPath: string;
  namespaceAliases: string[];
} {
  const candidates = entries.filter((entry) => pathContains(entry.mountPoint, path));
  const maximum = Math.max(...candidates.map((entry) => entry.mountPoint.length), -1);
  const deepest = candidates.filter((entry) => entry.mountPoint.length === maximum);
  if (deepest.length !== 1) throw new Error(`path has no unique deepest mountinfo entry: ${path}`);
  const mount = deepest[0]!;
  const suffix = relative(mount.mountPoint, path);
  if (suffix.startsWith(`..${sep}`) || suffix === "..") {
    throw new Error(`path escapes its mountinfo entry: ${path}`);
  }
  const backingPath = suffix === "" ? mount.root : normalize(join(mount.root, suffix));
  if (!isAbsolute(backingPath) || !pathContains(mount.root, backingPath)) {
    throw new Error(`path has an invalid mountinfo backing identity: ${path}`);
  }
  const namespaceAliases = entries.filter((entry) =>
    entry.device === mount.device && pathContains(entry.root, backingPath)).map((entry) => {
    const alias = normalize(join(entry.mountPoint, relative(entry.root, backingPath)));
    if (!isAbsolute(alias) || !pathContains(entry.mountPoint, alias)) {
      throw new Error(`mountinfo produces an invalid namespace alias for: ${path}`);
    }
    return alias;
  });
  if (namespaceAliases.length === 0) {
    throw new Error(`path has no mountinfo namespace alias: ${path}`);
  }
  return {
    device: mount.device,
    backingPath,
    namespaceAliases: [...new Set(namespaceAliases)].sort(),
  };
}

async function assertMountAwarePathsDisjoint(
  paths: string[],
  suppliedMountInfo?: string,
): Promise<void> {
  const entries = parseLinuxMountInfo(
    suppliedMountInfo ?? await readFile("/proc/self/mountinfo", "utf8"),
  );
  const identities = await Promise.all(paths.map(async (path) => {
    if (await realpath(path) !== path) throw new Error(`bind path is not canonical: ${path}`);
    const before = await lstat(path, { bigint: true });
    if (before.isSymbolicLink() || (!before.isFile() && !before.isDirectory())) {
      throw new Error(`bind path is not a regular file or directory: ${path}`);
    }
    const handle = await open(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW |
      (before.isDirectory() ? fsConstants.O_DIRECTORY : 0));
    try {
      const after = await handle.stat({ bigint: true });
      if (before.dev !== after.dev || before.ino !== after.ino ||
          before.isDirectory() !== after.isDirectory() || before.isFile() !== after.isFile()) {
        throw new Error(`bind path changed while its mount identity was inspected: ${path}`);
      }
      return {
        path,
        descriptorDevice: after.dev.toString(),
        descriptorInode: after.ino.toString(),
        ...backingIdentityForPath(path, entries),
      };
    } finally {
      await handle.close();
    }
  }));
  for (let index = 0; index < identities.length; index += 1) {
    for (let other = index + 1; other < identities.length; other += 1) {
      const left = identities[index]!;
      const right = identities[other]!;
      if ((left.descriptorDevice === right.descriptorDevice &&
           left.descriptorInode === right.descriptorInode) ||
          left.namespaceAliases.some((leftAlias) =>
            right.namespaceAliases.some((rightAlias) => pathsOverlap(leftAlias, rightAlias)))) {
        throw new Error(`bind paths alias the same backing tree: ${left.path} and ${right.path}`);
      }
    }
  }
}

async function readPrivateFile(
  path: string,
  maximumBytes: number,
  allowedLinkCounts: readonly bigint[] = [1n],
): Promise<Buffer> {
  let handle;
  try {
    handle = await open(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
    const stat = await handle.stat({ bigint: true });
    const currentUid = process.getuid?.();
    const currentGid = process.getgid?.();
    if (
      !stat.isFile() ||
      stat.size <= 0n ||
      stat.size > BigInt(maximumBytes) ||
      (stat.mode & 0o777n) !== 0o600n ||
      !allowedLinkCounts.includes(stat.nlink) ||
      (currentUid !== undefined && stat.uid !== BigInt(currentUid)) ||
      (currentGid !== undefined && stat.gid !== BigInt(currentGid))
    ) {
      throw new Error(`private file contract failed: ${path}`);
    }
    const bytes = await handle.readFile();
    const after = await handle.stat({ bigint: true });
    if (stat.dev !== after.dev || stat.ino !== after.ino || stat.size !== after.size ||
        stat.mode !== after.mode || stat.uid !== after.uid || stat.gid !== after.gid ||
        stat.nlink !== after.nlink || stat.mtimeNs !== after.mtimeNs ||
        stat.ctimeNs !== after.ctimeNs) {
      throw new Error(`private file changed while read: ${path}`);
    }
    return bytes;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

async function readCanonicalJsonFile<T>(
  path: string,
  schema: z.ZodType<T>,
  maximumBytes = MAX_JSON_BYTES,
  allowedLinkCounts: readonly bigint[] = [1n],
): Promise<T> {
  const bytes = await readPrivateFile(path, maximumBytes, allowedLinkCounts);
  const parsed = schema.parse(JSON.parse(bytes.toString("utf8")) as unknown);
  if (!bytes.equals(Buffer.from(`${canonicalJson(parsed)}\n`, "utf8"))) {
    throw new Error(`JSON file is not canonical: ${path}`);
  }
  return parsed;
}

export async function readReconciliationConfig(
  path: string,
  mountInfo?: string,
): Promise<CatalogMediaReconciliationConfig> {
  if (!isAbsolute(path) || normalize(path) !== path) {
    throw new Error("reconciliation config path must be normalized and absolute");
  }
  await assertPrivateDirectoryForCurrentUser(dirname(path));
  const config = await readCanonicalJsonFile(path, CatalogMediaReconciliationConfigSchema);
  if (config.configFile !== path) throw new Error("reconciliation config does not bind its own mounted path");
  if (new Set(config.expectedRunnerMounts.map((entry) => entry.destination)).size !==
      config.expectedRunnerMounts.length) {
    throw new Error("configured runner mount destinations must be unique");
  }
  const sensitivePaths = [
    config.databaseCredentialFile,
    config.databaseBackupManifestFile,
    config.mediaBackupManifestFile,
    config.platformBuildManifestFile,
    config.runnerReleaseManifestFile,
    config.runnerAttestationFile,
    config.applyReceiptFile,
    config.planFile,
    config.initialQuiescenceReceiptFile,
    config.quiescenceReceiptFile,
    ...config.additionalReadOnlyRunnerFiles,
  ];
  if (new Set(sensitivePaths).size !== sensitivePaths.length) {
    throw new Error("reconciliation inputs and evidence paths must be distinct");
  }
  const evidenceDirectory = dirname(config.planFile);
  const applyReceiptDirectory = dirname(config.applyReceiptFile);
  const protectedDirectories = [config.mediaRoot, evidenceDirectory, applyReceiptDirectory];
  if (protectedDirectories.some((left, index) =>
    protectedDirectories.some((right, otherIndex) => index !== otherIndex && pathsOverlap(left, right)))) {
    throw new Error("media, plan evidence, and apply-receipt directories must be ancestry-disjoint");
  }
  const bindMounts = config.expectedRunnerMounts.filter(
    (mount): mount is z.infer<typeof RunnerBindMountSchema> => mount.type === "bind",
  );
  await assertMountAwarePathsDisjoint(bindMounts.map((mount) => mount.destination), mountInfo);
  const protectedDirectoryMounts = protectedDirectories.map((destination) =>
    bindMounts.find((mount) => mount.destination === destination));
  if (protectedDirectoryMounts.some((mount) => mount === undefined)) {
    throw new Error("runner mounts must include exact media, evidence, and apply-receipt directories");
  }
  const applyReceiptMount = protectedDirectoryMounts[2]!;
  if (bindMounts.some((mount) => mount !== applyReceiptMount &&
      (pathsOverlap(mount.destination, applyReceiptMount.destination) ||
       pathsOverlap(mount.source, applyReceiptMount.source)))) {
    throw new Error("apply-receipt bind source and destination must be disjoint from every other bind");
  }
  const protectedSources = protectedDirectoryMounts.map((mount) => mount!.source);
  if (protectedSources.some((left, index) =>
    protectedSources.some((right, otherIndex) => index !== otherIndex && pathsOverlap(left, right)))) {
    throw new Error("media, plan evidence, and apply-receipt bind sources must be ancestry-disjoint");
  }
  const directoryIdentities = await Promise.all(protectedDirectories.map(async (directory) => {
    await assertPrivateDirectoryForCurrentUser(directory);
    const stat = await lstat(directory, { bigint: true });
    return `${stat.dev}:${stat.ino}`;
  }));
  if (new Set(directoryIdentities).size !== directoryIdentities.length) {
    throw new Error("media, plan evidence, and apply-receipt directories must have distinct inodes");
  }
  return config;
}

interface QuiescenceBinding {
  operation: QuiescenceReceipt["operation"];
  runId: string;
  planSha256: string | null;
  mediaRoot: string;
  sourceCommit: string;
  backupEpochId: string;
  databaseBackupManifestSha256: string;
  mediaBackupManifestSha256: string;
  initialReceiptPath: string;
  expectedConfigSha256: string;
  expectedDockerEngineId: string;
}

async function readInitialQuiescenceReceipt(
  path: string,
  binding: Pick<QuiescenceBinding,
    "runId" | "mediaRoot" | "sourceCommit" | "expectedConfigSha256" |
    "expectedDockerEngineId">,
  now: () => Date,
): Promise<{ receipt: InitialQuiescenceReceipt; receiptSha256: string }> {
  await assertPrivateDirectoryForCurrentUser(dirname(path));
  const receipt = await readCanonicalJsonFile(path, InitialQuiescenceReceiptSchema);
  const currentTime = now().getTime();
  if (receipt.runId !== binding.runId || receipt.mediaRoot !== binding.mediaRoot ||
      receipt.sourceCommit !== binding.sourceCommit ||
      receipt.operationConfigSha256 !== binding.expectedConfigSha256 ||
      receipt.dockerEngineId !== binding.expectedDockerEngineId ||
      currentTime < Date.parse(receipt.issuedAt) ||
      currentTime > Date.parse(receipt.expiresAt)) {
    throw new Error("initial runtime-stop receipt is stale or does not bind this exact run");
  }
  assertCompleteRuntimeSet(receipt.runtime, "initial runtime-stop receipt");
  return { receipt, receiptSha256: canonicalSha256(receipt) };
}

function assertCompleteRuntimeSet(
  runtime: Array<z.infer<typeof RuntimeObservationSchema>>,
  label: string,
): void {
  const orderedServices = runtime.map((entry) => entry.service);
  const expectedServices = [
    "CENTRAL_API", "DRAWPILE_COMMAND_AGENT", "DRAWPILE_EXPORT_WRITER", "MEDIA_GATEWAY",
    "MEDIA_RETENTION_WORKER", "MERGIN_ATTACHMENT_WORKER", "MERGIN_INTAKE_WORKER",
  ];
  if (canonicalJson([...orderedServices].sort(compareUtf8)) !== canonicalJson(expectedServices)) {
    throw new Error(`${label} does not cover every exact writer`);
  }
}

export async function assertQuiescenceReceipt(
  path: string,
  binding: QuiescenceBinding,
  now: () => Date = () => new Date(),
): Promise<{
  initialReceipt: InitialQuiescenceReceipt;
  initialReceiptSha256: string;
  receipt: QuiescenceReceipt;
  receiptSha256: string;
  runtimeStateSha256: string;
}> {
  await assertPrivateDirectoryForCurrentUser(dirname(path));
  const receipt = await readCanonicalJsonFile(path, QuiescenceReceiptSchema);
  if (path === binding.mediaRoot || path.startsWith(`${binding.mediaRoot}/`) ||
      binding.initialReceiptPath === binding.mediaRoot ||
      binding.initialReceiptPath.startsWith(`${binding.mediaRoot}/`)) {
    throw new Error("quiescence evidence must be outside the media root");
  }
  const initial = await readInitialQuiescenceReceipt(
    binding.initialReceiptPath,
    binding,
    now,
  );
  const currentTime = now().getTime();
  if (
    receipt.operation !== binding.operation || receipt.runId !== binding.runId ||
    receipt.planSha256 !== binding.planSha256 || receipt.mediaRoot !== binding.mediaRoot ||
    receipt.sourceCommit !== binding.sourceCommit || receipt.backupEpochId !== binding.backupEpochId ||
    receipt.operationConfigSha256 !== binding.expectedConfigSha256 ||
    receipt.dockerEngineId !== binding.expectedDockerEngineId ||
    receipt.engineClosureSha256 !== initial.receipt.engineClosureSha256 ||
    receipt.initialQuiescenceReceiptSha256 !== initial.receiptSha256 ||
    receipt.databaseBackupManifestSha256 !== binding.databaseBackupManifestSha256 ||
    receipt.mediaBackupManifestSha256 !== binding.mediaBackupManifestSha256 ||
    currentTime < Date.parse(receipt.issuedAt) || currentTime > Date.parse(receipt.expiresAt)
  ) {
    throw new Error("quiescence receipt is stale or does not bind this exact operation");
  }
  assertCompleteRuntimeSet(receipt.runtime, "final quiescence receipt");
  if (runtimeIdentitySha256(receipt) !== runtimeIdentitySha256(initial.receipt) ||
      Date.parse(receipt.issuedAt) < Date.parse(initial.receipt.issuedAt)) {
    throw new Error("final quiescence receipt does not re-attest the exact initially stopped runtimes");
  }
  return {
    initialReceipt: initial.receipt,
    initialReceiptSha256: initial.receiptSha256,
    receipt,
    receiptSha256: canonicalSha256(receipt),
    runtimeStateSha256: canonicalSha256([...receipt.runtime].sort((left, right) =>
      compareUtf8(left.service, right.service))),
  };
}

export async function readBackupManifests(
  config: CatalogMediaReconciliationConfig,
  backedUpMediaRoot: string = config.mediaRoot,
): Promise<{
  database: DatabaseBackupManifest;
  media: MediaBackupManifest;
  databaseSha256: string;
  mediaSha256: string;
}> {
  const [database, media] = await Promise.all([
    readCanonicalJsonFile(config.databaseBackupManifestFile, DatabaseBackupManifestSchema),
    readCanonicalJsonFile(config.mediaBackupManifestFile, MediaBackupManifestSchema),
  ]);
  if (
    database.backupEpochId !== media.backupEpochId ||
    database.sourceCommit !== config.sourceCommit || media.sourceCommit !== config.sourceCommit ||
    database.operationConfigSha256 !== media.operationConfigSha256 ||
    database.initialQuiescenceReceiptSha256 !== media.initialQuiescenceReceiptSha256 ||
    media.mediaRoot !== backedUpMediaRoot
  ) throw new Error("database and media backups do not bind one coordinated source epoch");
  const evidencePaths = [
    config.databaseBackupManifestFile,
    config.mediaBackupManifestFile,
    database.artifactPath,
    media.artifactPath,
  ];
  if (new Set(evidencePaths).size !== evidencePaths.length ||
      evidencePaths.some((path) => path === config.mediaRoot || path.startsWith(`${config.mediaRoot}/`))) {
    throw new Error("backup manifests and artifacts must be distinct and outside the media root");
  }
  await Promise.all([
    verifyPrivateArtifact(database.artifactPath, database.artifactByteSize, database.artifactSha256),
    verifyPrivateArtifact(media.artifactPath, media.artifactByteSize, media.artifactSha256),
  ]);
  return {
    database,
    media,
    databaseSha256: canonicalSha256(database),
    mediaSha256: canonicalSha256(media),
  };
}

export async function readPlatformBuildManifest(
  config: CatalogMediaReconciliationConfig,
): Promise<{ manifest: PlatformBuildManifest; manifestSha256: string; operatorImageId: string }> {
  const bytes = await readPrivateFile(config.platformBuildManifestFile, 1024 * 1024);
  const manifest = PlatformBuildManifestSchema.parse(JSON.parse(bytes.toString("utf8")) as unknown);
  const operator = manifest.images.find((entry) => entry.target === "operator")!;
  if (manifest.source.commit !== config.sourceCommit ||
      manifest.mediaGatewayPixelDecoderSha256 !== config.expectedPixelDecoderSha256) {
    throw new Error("configured source commit or decoder differs from the clean platform build manifest");
  }
  return { manifest, manifestSha256: digest(bytes), operatorImageId: operator.imageId };
}

export async function readRunnerReleaseManifest(
  config: CatalogMediaReconciliationConfig,
  operation: RunnerReleaseManifest["operation"],
  build: { manifest: PlatformBuildManifest; manifestSha256: string; operatorImageId: string },
): Promise<{ manifest: RunnerReleaseManifest; manifestSha256: string }> {
  const manifest = await readCanonicalJsonFile(
    config.runnerReleaseManifestFile,
    RunnerReleaseManifestSchema,
    1024 * 1024,
  );
  const operator = build.manifest.images.find((entry) => entry.target === "operator")!;
  const runtimeFiles = await Promise.all([
    readFile(resolve(process.cwd(), "scripts/lib/catalog-media-reconciliation.ts")),
    readFile(resolve(process.cwd(), "scripts/catalog-media-reconciliation.ts")),
    readFile(resolve(process.cwd(), "package-lock.json")),
  ]);
  if (manifest.operation !== operation ||
      manifest.sourceCommit !== config.sourceCommit ||
      manifest.sourceCommit !== build.manifest.source.commit ||
      manifest.sourceTree !== build.manifest.source.tree ||
      manifest.operationConfigSha256 !== canonicalSha256(config) ||
      manifest.platformBuildManifestSha256 !== build.manifestSha256 ||
      manifest.operatorImageId !== build.operatorImageId ||
      manifest.operatorImageReference !== operator.tag ||
      manifest.reconciliationLibrarySha256 !== digest(runtimeFiles[0]!) ||
      manifest.reconciliationCliSha256 !== digest(runtimeFiles[1]!) ||
      manifest.packageLockSha256 !== digest(runtimeFiles[2]!)) {
    throw new Error("runner release manifest differs from the configured operation, clean build, or running sources");
  }
  return { manifest, manifestSha256: canonicalSha256(manifest) };
}

export interface RunnerAttestationBinding {
  operation: RunnerAttestation["operation"];
  runId: string;
  planSha256: string | null;
  sourceCommit: string;
  expectedConfigSha256: string;
  expectedRunnerReleaseManifestSha256: string;
  expectedEngineClosureSha256?: string;
  platformBuildManifestSha256: string;
  operatorImageId: string;
  expectedUid: number;
  expectedGid: number;
  expectedDockerEngineId: string;
  expectedDatabaseNetwork: z.infer<typeof RunnerNetworkSchema>;
  expectedMounts: Array<z.infer<typeof RunnerMountSchema>>;
  expectedEntrypoint: string[];
  expectedCommand: string[];
}

export interface RunnerRuntimeIdentity {
  hostname: string;
  uid: number;
  gid: number;
}

export async function assertRunnerAttestation(
  path: string,
  binding: RunnerAttestationBinding,
  now: () => Date = () => new Date(),
  runtimeIdentity: () => RunnerRuntimeIdentity = () => ({
    hostname: hostname(),
    uid: process.getuid?.() ?? -1,
    gid: process.getgid?.() ?? -1,
  }),
): Promise<{ attestation: RunnerAttestation; attestationSha256: string }> {
  await assertPrivateDirectoryForCurrentUser(dirname(path));
  const attestation = await readCanonicalJsonFile(path, RunnerAttestationSchema);
  const currentTime = now().getTime();
  const runtime = runtimeIdentity();
  const orderedMounts = [...attestation.mounts].sort((left, right) =>
    compareUtf8(left.destination, right.destination));
  const orderedExpectedMounts = [...binding.expectedMounts].sort((left, right) =>
    compareUtf8(left.destination, right.destination));
  if (attestation.operation !== binding.operation || attestation.runId !== binding.runId ||
      attestation.planSha256 !== binding.planSha256 ||
      attestation.sourceCommit !== binding.sourceCommit ||
      attestation.operationConfigSha256 !== binding.expectedConfigSha256 ||
      attestation.runnerReleaseManifestSha256 !== binding.expectedRunnerReleaseManifestSha256 ||
      (binding.expectedEngineClosureSha256 !== undefined &&
        attestation.engineClosureSha256 !== binding.expectedEngineClosureSha256) ||
      attestation.platformBuildManifestSha256 !== binding.platformBuildManifestSha256 ||
      attestation.operatorImageId !== binding.operatorImageId ||
      attestation.effectiveUser !== `${binding.expectedUid}:${binding.expectedGid}` ||
      attestation.dockerEngineId !== binding.expectedDockerEngineId ||
      canonicalJson(attestation.networks) !== canonicalJson([binding.expectedDatabaseNetwork]) ||
      canonicalJson(attestation.entrypoint) !== canonicalJson(binding.expectedEntrypoint) ||
      canonicalJson(attestation.command) !== canonicalJson(binding.expectedCommand) ||
      runtime.uid !== binding.expectedUid || runtime.gid !== binding.expectedGid ||
      runtime.hostname !== attestation.containerHostname ||
      canonicalJson(orderedMounts) !== canonicalJson(orderedExpectedMounts) ||
      currentTime < Date.parse(attestation.observedAt) || currentTime > Date.parse(attestation.expiresAt)) {
    throw new Error("runner attestation is stale or does not bind the inspected one-shot container image");
  }
  return { attestation, attestationSha256: canonicalSha256(attestation) };
}

export function runnerMountBinding(
  config: CatalogMediaReconciliationConfig,
  backups: { database: DatabaseBackupManifest; media: MediaBackupManifest },
  operation: RunnerAttestation["operation"],
): Pick<RunnerAttestationBinding,
  "expectedUid" | "expectedGid" | "expectedDockerEngineId" |
  "expectedDatabaseNetwork" | "expectedMounts" | "expectedEntrypoint" | "expectedCommand" |
  "expectedConfigSha256"> {
  const evidenceDirectory = dirname(config.planFile);
  const applyReceiptDirectory = dirname(config.applyReceiptFile);
  const mediaReadOnly = operation !== "APPLY";
  const evidenceReadOnly = !["PLAN", "CAPTURE_EMPTY"].includes(operation);
  const applyReceiptReadOnly = operation !== "APPLY";
  const expectedDestinations = new Map([
    [config.mediaRoot, mediaReadOnly],
    [evidenceDirectory, evidenceReadOnly],
    [applyReceiptDirectory, applyReceiptReadOnly],
    [config.configFile, true],
    [config.databaseCredentialFile, true],
    [config.databaseBackupManifestFile, true],
    [config.mediaBackupManifestFile, true],
    [config.platformBuildManifestFile, true],
    [config.runnerReleaseManifestFile, true],
    [config.initialQuiescenceReceiptFile, true],
    [config.quiescenceReceiptFile, true],
    [backups.database.artifactPath, true],
    [backups.media.artifactPath, true],
    ["/tmp", false],
    ...config.additionalReadOnlyRunnerFiles.map((path) => [path, true] as const),
  ]);
  const configured = new Map(config.expectedRunnerMounts.map((mount) => [mount.destination, mount]));
  if (configured.size !== expectedDestinations.size || [...expectedDestinations].some(
    ([destination, readOnly]) => configured.get(destination)?.readOnly !== readOnly,
  ) || configured.get("/tmp")?.type !== "tmpfs" ||
      [...expectedDestinations.keys()].filter((destination) => destination !== "/tmp")
        .some((destination) => configured.get(destination)?.type !== "bind")) {
    throw new Error("configured runner mounts differ from the exact operation-specific allowlist");
  }
  return {
    expectedUid: config.expectedMediaUid,
    expectedGid: config.expectedMediaGid,
    expectedDockerEngineId: config.expectedDockerEngineId,
    expectedDatabaseNetwork: config.expectedDatabaseNetwork,
    expectedMounts: config.expectedRunnerMounts,
    expectedEntrypoint: config.expectedRunnerEntrypoint,
    expectedCommand: config.expectedRunnerCommand,
    expectedConfigSha256: canonicalSha256(config),
  };
}

async function verifyPrivateArtifact(
  path: string,
  expectedByteSize: number,
  expectedSha256: string,
): Promise<void> {
  let handle;
  try {
    handle = await open(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
    const stat = await handle.stat({ bigint: true });
    const currentUid = process.getuid?.();
    const currentGid = process.getgid?.();
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n ||
        stat.size !== BigInt(expectedByteSize) || (stat.mode & 0o777n) !== 0o600n ||
        (currentUid !== undefined && stat.uid !== BigInt(currentUid)) ||
        (currentGid !== undefined && stat.gid !== BigInt(currentGid))) {
      throw new Error(`backup artifact contract failed: ${path}`);
    }
    const hash = createHash("sha256");
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let position = 0;
    while (position < expectedByteSize) {
      const { bytesRead } = await handle.read(
        buffer,
        0,
        Math.min(buffer.length, expectedByteSize - position),
        position,
      );
      if (bytesRead === 0) throw new Error(`backup artifact truncated while hashing: ${path}`);
      hash.update(buffer.subarray(0, bytesRead));
      position += bytesRead;
    }
    if (hash.digest("hex") !== expectedSha256) {
      throw new Error(`backup artifact digest differs from its manifest: ${path}`);
    }
    const after = await handle.stat({ bigint: true });
    if (stat.dev !== after.dev || stat.ino !== after.ino || stat.size !== after.size ||
        stat.mode !== after.mode || stat.uid !== after.uid || stat.gid !== after.gid ||
        stat.nlink !== after.nlink || stat.mtimeNs !== after.mtimeNs ||
        stat.ctimeNs !== after.ctimeNs) {
      throw new Error(`backup artifact changed while verified: ${path}`);
    }
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

async function assertPrivateDirectoryForCurrentUser(path: string): Promise<void> {
  if (!isAbsolute(path) || normalize(path) !== path || await realpath(path) !== path) {
    throw new Error(`private directory path is not canonical: ${path}`);
  }
  const stat = await lstat(path, { bigint: true });
  const currentUid = process.getuid?.();
  const currentGid = process.getgid?.();
  if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o777n) !== 0o700n ||
      (currentUid !== undefined && stat.uid !== BigInt(currentUid)) ||
      (currentGid !== undefined && stat.gid !== BigInt(currentGid))) {
    throw new Error(`private directory ownership contract failed: ${path}`);
  }
}

export async function readDatabaseUrl(config: CatalogMediaReconciliationConfig): Promise<string> {
  const bytes = await readPrivateFile(config.databaseCredentialFile, 16_384);
  const value = bytes.toString("utf8");
  if (!value.endsWith("\n") || value.slice(0, -1).includes("\n")) {
    throw new Error("database credential must be one non-empty newline-terminated line");
  }
  const databaseUrl = value.slice(0, -1);
  if (databaseUrl !== databaseUrl.trim()) {
    throw new Error("database credential must not contain surrounding whitespace");
  }
  const parsed = new URL(databaseUrl);
  if (parsed.protocol !== "postgresql:" ||
      parsed.username !== "topomare_media_reconciler" ||
      !/^[A-Za-z0-9._~-]{32,255}$/u.test(parsed.password) ||
      parsed.hostname !== config.expectedDatabaseHost || parsed.port !== String(config.expectedDatabasePort) ||
      parsed.pathname !== "/topomare" || parsed.search !== "" || parsed.hash !== "") {
    throw new Error("database credential must name only the dedicated reconciler on the exact internal topomare endpoint");
  }
  return databaseUrl;
}

const mandatoryDirectories = new Set([
  "",
  "authorizations",
  "staged",
  "objects",
  "objects/sha256",
  "object-metadata",
  "object-metadata/sha256",
  "finalized-uploads",
  "rejected-uploads",
  "cleanup-preparations",
  "cleanup-receipts",
  "mergin-promotion-outcomes",
  "tombstones",
  "tombstones/sha256",
  "source-images",
  "source-images/requests",
  "source-images/requests/mergin-import",
  "source-images/requests/drawpile-export-write",
  "source-images/receipts",
  "source-images/receipts/mergin-import",
  "source-images/receipts/drawpile-export-write",
  "source-images/objects",
  "source-images/objects/sha256",
  "source-images/object-metadata",
  "source-images/object-metadata/sha256",
  "catalog",
  "catalog/copy-requests",
  "catalog/copy-receipts",
  "catalog/sha256",
]);

function isAllowedDirectory(path: string): boolean {
  return mandatoryDirectories.has(path) ||
    /^(?:objects|object-metadata|tombstones)\/sha256\/[a-f0-9]{2}$/u.test(path) ||
    /^source-images\/(?:objects|object-metadata)\/sha256\/[a-f0-9]{2}$/u.test(path) ||
    /^catalog\/sha256\/[a-f0-9]{2}$/u.test(path) ||
    path === "catalog-quarantine" ||
    /^catalog-quarantine\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(path) ||
    /^catalog-quarantine\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/sha256$/u.test(path) ||
    /^catalog-quarantine\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/sha256\/[a-f0-9]{2}$/u.test(path);
}

function isObjectBytesPath(path: string): boolean {
  return /^(?:objects|source-images\/objects)\/sha256\/[a-f0-9]{2}\/[a-f0-9]{64}$/u.test(path) ||
    /^catalog\/sha256\/[a-f0-9]{2}\/[a-f0-9]{64}$/u.test(path) ||
    /^catalog-quarantine\/[0-9a-f-]{36}\/sha256\/[a-f0-9]{2}\/[a-f0-9]{64}$/u.test(path);
}

function authorityFromDirectory(value: string): "MERGIN_IMPORT" | "DRAWPILE_EXPORT_WRITE" {
  return value === "mergin-import" ? "MERGIN_IMPORT" : "DRAWPILE_EXPORT_WRITE";
}

function parseUuidJson(name: string): string | undefined {
  return UUID_JSON.test(name) ? name.slice(0, -5) : undefined;
}

function assertCanonicalKey(digestValue: string, prefix: string, name: string): void {
  if (!SHA256.test(name) || name.slice(0, 2) !== prefix || name !== digestValue) {
    throw new Error("content-addressed path does not match its digest");
  }
}

async function parseJsonBytes<T>(
  bytes: Buffer,
  schema: z.ZodType<T>,
  path: string,
): Promise<T> {
  const value = schema.parse(JSON.parse(bytes.toString("utf8")) as unknown);
  if (!bytes.equals(Buffer.from(`${canonicalJson(value)}\n`, "utf8"))) {
    throw new Error(`noncanonical JSON at ${path}`);
  }
  return value;
}

export interface StorageScanOptions {
  maximumObjectBytes: number;
  maximumPixels: number;
  expectedPixelDecoderSha256: string;
  expectedMediaUid: number;
  expectedMediaGid: number;
}

export async function scanStorageRoot(
  root: string,
  options: StorageScanOptions,
): Promise<StorageScan> {
  if (!isAbsolute(root) || normalize(root) !== root || root === sep || await realpath(root) !== root) {
    throw new Error("media root must be an existing normalized absolute real path");
  }
  const rootStat = await lstat(root, { bigint: true });
  const currentUid = process.getuid?.();
  const currentGid = process.getgid?.();
  if (currentUid !== options.expectedMediaUid || currentGid !== options.expectedMediaGid) {
    throw new Error("reconciliation process must run as the exact configured media UID:GID");
  }
  if (pixelDecoderSha256() !== options.expectedPixelDecoderSha256) {
    throw new Error("reconciliation pixel decoder does not match the configured release pin");
  }
  await verifyPixelDecoderKnownAnswer();
  if (
    !rootStat.isDirectory() ||
    rootStat.isSymbolicLink() ||
    (rootStat.mode & 0o777n) !== 0o700n ||
    rootStat.uid !== BigInt(options.expectedMediaUid) ||
    rootStat.gid !== BigInt(options.expectedMediaGid)
  ) {
    throw new Error("media root must be a private owner-controlled directory");
  }

  const directories: StorageDirectoryEntry[] = [];
  const files: StorageFileEntry[] = [];
  const physicalDirectories: Array<{
    path: string;
    device: string;
    inode: string;
    mode: "0700";
    uid: number;
    gid: number;
    linkCount: number;
    mtimeNanoseconds: string;
    ctimeNanoseconds: string;
  }> = [];
  const physicalFiles: PhysicalStorageFileEntry[] = [];
  const findings: ReconciliationFinding[] = [];
  const parsed: ParsedStorage = {
    protectedAuthorizations: new Map(), staged: new Map(), protectedObjects: new Map(),
    protectedDecoded: new Map(),
    protectedMetadata: new Map(), finalized: new Map(), rejected: new Map(),
    cleanupPreparations: new Map(), cleanupReceipts: new Map(), promotionOutcomes: new Map(),
    tombstones: new Map(), sourceRequests: new Map(), sourceReceipts: new Map(),
    sourceObjects: new Map(), sourceDecoded: new Map(), sourceMetadata: new Map(), catalogRequests: new Map(),
    catalogReceipts: new Map(), catalogObjects: new Map(), catalogDecoded: new Map(),
    quarantineObjects: new Map(), quarantineDecoded: new Map(),
  };
  const seenDirectories = new Set<string>();

  const walk = async (absoluteDirectory: string, relativeDirectory: string): Promise<void> => {
    if (!isAllowedDirectory(relativeDirectory)) {
      throw new Error(`unexpected media storage directory: ${relativeDirectory}`);
    }
    const directoryStat = await lstat(absoluteDirectory, { bigint: true });
    if (
      !directoryStat.isDirectory() || directoryStat.isSymbolicLink() ||
      (directoryStat.mode & 0o777n) !== 0o700n || directoryStat.dev !== rootStat.dev ||
      directoryStat.uid !== BigInt(options.expectedMediaUid) ||
      directoryStat.gid !== BigInt(options.expectedMediaGid)
    ) {
      throw new Error(`media storage directory contract failed: ${relativeDirectory || "."}`);
    }
    directories.push({ path: relativeDirectory, mode: "0700" });
    seenDirectories.add(relativeDirectory);
    const entries = await readdir(absoluteDirectory, { withFileTypes: true });
    entries.sort((left, right) => compareUtf8(left.name, right.name));
    for (const entry of entries) {
      const absolutePath = join(absoluteDirectory, entry.name);
      const relativePath = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) throw new Error(`symbolic links are forbidden: ${relativePath}`);
      if (entry.isDirectory()) {
        await walk(absolutePath, relativePath);
        continue;
      }
      if (!entry.isFile()) throw new Error(`non-regular media storage node: ${relativePath}`);
      const handle = await open(absolutePath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
      let bytes: Buffer;
      let physicalStat;
      try {
        const stat = await handle.stat({ bigint: true });
        const maximumBytes = isObjectBytesPath(relativePath) || relativeDirectory === "staged"
          ? options.maximumObjectBytes
          : MAX_JSON_BYTES;
        if (
          !stat.isFile() || stat.size <= 0n || stat.size > BigInt(maximumBytes) ||
          (stat.mode & 0o777n) !== 0o600n || stat.nlink !== 1n || stat.dev !== rootStat.dev ||
          stat.uid !== BigInt(options.expectedMediaUid) ||
          stat.gid !== BigInt(options.expectedMediaGid)
        ) {
          throw new Error(`media storage file contract failed: ${relativePath}`);
        }
        bytes = await handle.readFile();
        const after = await handle.stat({ bigint: true });
        if (stat.dev !== after.dev || stat.ino !== after.ino || stat.size !== after.size ||
            stat.mtimeNs !== after.mtimeNs || stat.ctimeNs !== after.ctimeNs ||
            stat.mode !== after.mode || stat.uid !== after.uid || stat.gid !== after.gid ||
            stat.nlink !== after.nlink) {
          throw new Error(`media storage file changed while read: ${relativePath}`);
        }
        physicalStat = after;
      } finally {
        await handle.close();
      }
      const file: PhysicalStorageFileEntry = {
        path: relativePath,
        mode: "0600",
        byteSize: bytes.length,
        sha256: digest(bytes),
        device: physicalStat.dev.toString(),
        inode: physicalStat.ino.toString(),
        uid: Number(physicalStat.uid),
        gid: Number(physicalStat.gid),
        linkCount: Number(physicalStat.nlink),
        mtimeNanoseconds: physicalStat.mtimeNs.toString(),
        ctimeNanoseconds: physicalStat.ctimeNs.toString(),
      };
      physicalFiles.push(file);
      files.push({
        path: file.path,
        mode: file.mode,
        byteSize: file.byteSize,
        sha256: file.sha256,
      });
      await classifyStorageFile(relativePath, bytes, file, parsed, options);
    }
    const directoryAfter = await lstat(absoluteDirectory, { bigint: true });
    if (!directoryAfter.isDirectory() || directoryAfter.isSymbolicLink() ||
        directoryAfter.dev !== directoryStat.dev || directoryAfter.ino !== directoryStat.ino ||
        directoryAfter.mode !== directoryStat.mode || directoryAfter.uid !== directoryStat.uid ||
        directoryAfter.gid !== directoryStat.gid || directoryAfter.nlink !== directoryStat.nlink ||
        directoryAfter.mtimeNs !== directoryStat.mtimeNs ||
        directoryAfter.ctimeNs !== directoryStat.ctimeNs) {
      throw new Error(`media storage directory changed while scanned: ${relativeDirectory || "."}`);
    }
    physicalDirectories.push({
      path: relativeDirectory,
      device: directoryAfter.dev.toString(),
      inode: directoryAfter.ino.toString(),
      mode: "0700",
      uid: Number(directoryAfter.uid),
      gid: Number(directoryAfter.gid),
      linkCount: Number(directoryAfter.nlink),
      mtimeNanoseconds: directoryAfter.mtimeNs.toString(),
      ctimeNanoseconds: directoryAfter.ctimeNs.toString(),
    });
  };
  await walk(root, "");
  for (const required of mandatoryDirectories) {
    if (!seenDirectories.has(required)) {
      findings.push(finding("MISSING_STORAGE_DIRECTORY", required, "required directory is absent"));
    }
  }
  validateStorageSemantics(parsed, findings);
  directories.sort((left, right) => compareUtf8(left.path, right.path));
  files.sort((left, right) => compareUtf8(left.path, right.path));
  physicalDirectories.sort((left, right) => compareUtf8(left.path, right.path));
  physicalFiles.sort((left, right) => compareUtf8(left.path, right.path));
  return {
    manifest: { schemaVersion: 1, directories, files },
    findings: sortFindings(findings),
    parsed,
    rootDevice: rootStat.dev,
    pathIdentitySha256: canonicalSha256({
      rootDevice: rootStat.dev.toString(),
      directories: physicalDirectories,
      files: physicalFiles,
    }),
  };
}

async function classifyStorageFile(
  path: string,
  bytes: Buffer,
  file: PhysicalStorageFileEntry,
  parsed: ParsedStorage,
  options: StorageScanOptions,
): Promise<void> {
  let match: RegExpExecArray | null;
  if ((match = /^authorizations\/([^/]+)[.]json$/u.exec(path))) {
    if (!UUID.test(match[1]!)) throw new Error(`invalid authorization path: ${path}`);
    const value = await parseJsonBytes(bytes, UploadAuthorizationRecordSchema, path);
    if (value.uploadId !== match[1]) throw new Error(`authorization identity mismatch: ${path}`);
    parsed.protectedAuthorizations.set(value.uploadId, value);
    return;
  }
  if ((match = /^staged\/([^/]+)$/u.exec(path))) {
    if (!UUID.test(match[1]!)) throw new Error(`invalid staged path: ${path}`);
    parsed.staged.set(match[1]!, file);
    return;
  }
  if ((match = /^objects\/sha256\/([a-f0-9]{2})\/([a-f0-9]{64})$/u.exec(path))) {
    assertCanonicalKey(file.sha256, match[1]!, match[2]!);
    parsed.protectedObjects.set(match[2]!, file);
    parsed.protectedDecoded.set(
      match[2]!,
      await decodeAndPin(bytes, options, path),
    );
    return;
  }
  if ((match = /^object-metadata\/sha256\/([a-f0-9]{2})\/([a-f0-9]{64})[.]json$/u.exec(path))) {
    const value = await parseJsonBytes(bytes, ObjectMetadataSchema, path);
    assertCanonicalKey(value.sha256, match[1]!, match[2]!);
    parsed.protectedMetadata.set(value.sha256, value);
    return;
  }
  if ((match = /^finalized-uploads\/([^/]+)[.]json$/u.exec(path))) {
    if (!UUID.test(match[1]!)) throw new Error(`invalid finalized path: ${path}`);
    const value = await parseJsonBytes(bytes, FinalizedUploadRecordSchema, path);
    if (value.uploadId !== match[1]) throw new Error(`finalized identity mismatch: ${path}`);
    parsed.finalized.set(value.uploadId, value);
    return;
  }
  if ((match = /^rejected-uploads\/([^/]+)[.]json$/u.exec(path))) {
    if (!UUID.test(match[1]!)) throw new Error(`invalid rejection path: ${path}`);
    const value = await parseJsonBytes(bytes, UploadGatewayRejectionReceiptSchema, path);
    if (value.uploadId !== match[1]) throw new Error(`rejection identity mismatch: ${path}`);
    parsed.rejected.set(value.uploadId, value);
    return;
  }
  if ((match = /^cleanup-preparations\/([^/]+)[.]json$/u.exec(path))) {
    if (!UUID.test(match[1]!)) throw new Error(`invalid cleanup preparation path: ${path}`);
    const value = await parseJsonBytes(bytes, CleanupPreparationSchema, path);
    if (value.request.cleanupRequestId !== match[1]) throw new Error(`cleanup identity mismatch: ${path}`);
    parsed.cleanupPreparations.set(match[1]!, value);
    return;
  }
  if ((match = /^cleanup-receipts\/([^/]+)[.]json$/u.exec(path))) {
    if (!UUID.test(match[1]!)) throw new Error(`invalid cleanup receipt path: ${path}`);
    const value = await parseJsonBytes(bytes, MediaCleanupGatewayReceiptSchema, path);
    if (value.cleanupRequestId !== match[1]) throw new Error(`cleanup receipt identity mismatch: ${path}`);
    parsed.cleanupReceipts.set(match[1]!, value);
    return;
  }
  if ((match = /^mergin-promotion-outcomes\/([^/]+)[.]json$/u.exec(path))) {
    if (!UUID.test(match[1]!)) throw new Error(`invalid promotion outcome path: ${path}`);
    const value = await parseJsonBytes(bytes, MerginProtectedPromotionOutcomeV1Schema, path);
    if (value.requestId !== match[1]) throw new Error(`promotion outcome identity mismatch: ${path}`);
    const { receiptSha256, ...body } = value;
    if (receiptSha256 !== canonicalSha256(body)) throw new Error(`promotion outcome digest mismatch: ${path}`);
    parsed.promotionOutcomes.set(value.requestId, value);
    return;
  }
  if ((match = /^tombstones\/sha256\/([a-f0-9]{2})\/([a-f0-9]{64})[.]json$/u.exec(path))) {
    const value = await parseJsonBytes(bytes, ProtectedObjectTombstoneSchema, path);
    assertCanonicalKey(value.sha256, match[1]!, match[2]!);
    parsed.tombstones.set(value.sha256, value);
    return;
  }
  if ((match = /^source-images\/requests\/(mergin-import|drawpile-export-write)\/([^/]+)[.]json$/u.exec(path))) {
    if (!UUID.test(match[2]!)) throw new Error(`invalid source request path: ${path}`);
    const value = await parseJsonBytes(bytes, SourceImageWriteRequestV1Schema, path);
    const authority = authorityFromDirectory(match[1]!);
    if (value.authority !== authority || value.requestId !== match[2]) {
      throw new Error(`source request identity mismatch: ${path}`);
    }
    parsed.sourceRequests.set(recordKey(authority, value.requestId), value);
    return;
  }
  if ((match = /^source-images\/receipts\/(mergin-import|drawpile-export-write)\/([^/]+)[.]json$/u.exec(path))) {
    if (!UUID.test(match[2]!)) throw new Error(`invalid source receipt path: ${path}`);
    const value = await parseJsonBytes(bytes, SourceImageReceiptV1Schema, path);
    const authority = authorityFromDirectory(match[1]!);
    const { receiptSha256, ...body } = value;
    if (
      value.authority !== authority || value.requestId !== match[2] ||
      receiptSha256 !== canonicalSha256(body)
    ) throw new Error(`source receipt identity mismatch: ${path}`);
    parsed.sourceReceipts.set(recordKey(authority, value.requestId), value);
    return;
  }
  if ((match = /^source-images\/objects\/sha256\/([a-f0-9]{2})\/([a-f0-9]{64})$/u.exec(path))) {
    assertCanonicalKey(file.sha256, match[1]!, match[2]!);
    parsed.sourceObjects.set(match[2]!, file);
    parsed.sourceDecoded.set(match[2]!, await decodeAndPin(bytes, options, path));
    return;
  }
  if ((match = /^source-images\/object-metadata\/sha256\/([a-f0-9]{2})\/([a-f0-9]{64})[.]json$/u.exec(path))) {
    const value = await parseJsonBytes(bytes, SourceImageObjectEvidenceV1Schema, path);
    assertCanonicalKey(value.sha256, match[1]!, match[2]!);
    parsed.sourceMetadata.set(value.sha256, value);
    return;
  }
  if ((match = /^catalog\/copy-requests\/([^/]+)[.]json$/u.exec(path))) {
    if (!UUID.test(match[1]!)) throw new Error(`invalid Catalog request path: ${path}`);
    const value = await parseJsonBytes(bytes, CatalogMediaCopyRequestV1Schema, path);
    if (value.requestId !== match[1]) throw new Error(`Catalog request identity mismatch: ${path}`);
    parsed.catalogRequests.set(value.requestId, value);
    return;
  }
  if ((match = /^catalog\/copy-receipts\/([^/]+)[.]json$/u.exec(path))) {
    if (!UUID.test(match[1]!)) throw new Error(`invalid Catalog receipt path: ${path}`);
    const value = await parseJsonBytes(bytes, CatalogMediaCopyReceiptV1Schema, path);
    const { receiptSha256, ...body } = value;
    if (value.requestId !== match[1] || receiptSha256 !== canonicalSha256(body)) {
      throw new Error(`Catalog receipt identity mismatch: ${path}`);
    }
    parsed.catalogReceipts.set(value.requestId, value);
    return;
  }
  if ((match = /^catalog\/sha256\/([a-f0-9]{2})\/([a-f0-9]{64})$/u.exec(path))) {
    assertCanonicalKey(file.sha256, match[1]!, match[2]!);
    parsed.catalogObjects.set(match[2]!, file);
    parsed.catalogDecoded.set(match[2]!, await decodeAndPin(bytes, options, path));
    return;
  }
  if ((match = /^catalog-quarantine\/([0-9a-f-]{36})\/sha256\/([a-f0-9]{2})\/([a-f0-9]{64})$/u.exec(path))) {
    if (!UUID.test(match[1]!)) throw new Error(`invalid quarantine run path: ${path}`);
    assertCanonicalKey(file.sha256, match[2]!, match[3]!);
    parsed.quarantineObjects.set(`${match[1]}:${match[3]}`, file);
    parsed.quarantineDecoded.set(
      `${match[1]}:${match[3]}`,
      await decodeAndPin(bytes, options, path),
    );
    return;
  }
  throw new Error(`unexpected media storage file: ${path}`);
}

async function decodeAndPin(
  bytes: Buffer,
  options: StorageScanOptions,
  path: string,
): Promise<DecodedImageEvidence> {
  let evidence: DecodedImageEvidence;
  try {
    evidence = await decodeImageEvidence(bytes, options.maximumPixels);
  } catch {
    throw new Error(`stored media object cannot be independently decoded: ${path}`);
  }
  if (evidence.pixelDecoderSha256 !== options.expectedPixelDecoderSha256) {
    throw new Error(`stored media object used an unexpected decoder: ${path}`);
  }
  return evidence;
}

function validateStorageSemantics(parsed: ParsedStorage, findings: ReconciliationFinding[]): void {
  for (const [sha256, object] of parsed.protectedObjects) {
    const metadata = parsed.protectedMetadata.get(sha256);
    const decoded = parsed.protectedDecoded.get(sha256);
    if (!metadata) findings.push(finding("PROTECTED_METADATA_MISSING", object.path, "object has no metadata"));
    else if (metadata.byteSize !== object.byteSize || !decoded || !evidenceMatches(metadata, decoded)) {
      findings.push(finding("PROTECTED_OBJECT_EVIDENCE_CONFLICT", object.path, "decoded object evidence differs from metadata"));
    }
  }
  for (const [sha256] of parsed.protectedMetadata) {
    if (!parsed.protectedObjects.has(sha256)) {
      findings.push(finding("PROTECTED_OBJECT_MISSING", `object-metadata/${sha256}`, "metadata has no object"));
    }
  }
  for (const [uploadId, staged] of parsed.staged) {
    const authorization = parsed.protectedAuthorizations.get(uploadId);
    if (!authorization) findings.push(finding("STAGED_AUTHORIZATION_MISSING", staged.path, "staged bytes lack authorization"));
    else if (authorization.expectedSha256 !== staged.sha256 || authorization.expectedByteSize !== staged.byteSize) {
      findings.push(finding("STAGED_AUTHORIZATION_CONFLICT", staged.path, "staged bytes conflict with authorization"));
    }
  }
  for (const [uploadId, finalized] of parsed.finalized) {
    const object = parsed.protectedObjects.get(finalized.object.sha256);
    const metadata = parsed.protectedMetadata.get(finalized.object.sha256);
    const tombstone = parsed.tombstones.get(finalized.object.sha256);
    if ((!object || !metadata) && !tombstone) {
      findings.push(finding("FINALIZED_OBJECT_MISSING", `finalized-uploads/${uploadId}.json`, "finalized object is absent without a tombstone"));
    } else if (object && metadata && (
      object.byteSize !== finalized.object.byteSize || canonicalJson(metadata) !== canonicalJson(finalized.object)
    )) {
      findings.push(finding("FINALIZED_OBJECT_CONFLICT", `finalized-uploads/${uploadId}.json`, "finalized evidence conflicts with object"));
    }
  }
  for (const [requestId, receipt] of parsed.cleanupReceipts) {
    const preparation = parsed.cleanupPreparations.get(requestId);
    if (!preparation ||
        receipt.targetBindingSha256 !== preparation.request.targetBindingSha256 ||
        receipt.storageKey !== preparation.request.target.storageKey ||
        receipt.sha256 !== preparation.request.target.sha256 ||
        receipt.byteSize !== preparation.request.target.byteSize) {
      findings.push(finding("CLEANUP_EVIDENCE_CONFLICT", `cleanup-receipts/${requestId}.json`, "cleanup receipt lacks its exact preparation"));
    }
  }
  for (const [sha256, tombstone] of parsed.tombstones) {
    if (
      tombstone.object.sha256 !== sha256 ||
      tombstone.cleanupRequest.cleanupRequestId !== tombstone.cleanupRequestId ||
      tombstone.cleanupRequest.target.kind !== "PROTECTED_OBJECT" ||
      tombstone.cleanupRequest.target.sha256 !== sha256 ||
      parsed.protectedObjects.has(sha256) || parsed.protectedMetadata.has(sha256)
    ) {
      findings.push(finding("PROTECTED_TOMBSTONE_CONFLICT", `tombstones/${sha256}`, "tombstone does not exclusively bind removed protected bytes"));
    }
  }
  for (const [sha256, object] of parsed.sourceObjects) {
    const metadata = parsed.sourceMetadata.get(sha256);
    const decoded = parsed.sourceDecoded.get(sha256);
    if (!metadata) findings.push(finding("SOURCE_METADATA_MISSING", object.path, "source object has no metadata"));
    else if (metadata.byteSize !== object.byteSize || !decoded || !evidenceMatches(metadata, decoded)) {
      findings.push(finding("SOURCE_OBJECT_EVIDENCE_CONFLICT", object.path, "decoded source evidence differs from metadata"));
    }
  }
  for (const [sha256] of parsed.sourceMetadata) {
    if (!parsed.sourceObjects.has(sha256)) {
      findings.push(finding("SOURCE_OBJECT_MISSING", `source-images/object-metadata/${sha256}`, "source metadata has no object"));
    }
  }
  for (const [key, receipt] of parsed.sourceReceipts) {
    const request = parsed.sourceRequests.get(key);
    const object = parsed.sourceObjects.get(receipt.object.sha256);
    const metadata = parsed.sourceMetadata.get(receipt.object.sha256);
    const decoded = parsed.sourceDecoded.get(receipt.object.sha256);
    if (!request || receipt.requestSha256 !== canonicalSha256(request) ||
        receipt.sourceBindingSha256 !== canonicalSha256(request?.sourceBinding) ||
        receipt.object.sha256 !== request?.expectedSha256 ||
        receipt.object.byteSize !== request?.expectedByteSize ||
        !object || object.byteSize !== receipt.object.byteSize ||
        !metadata || canonicalJson(metadata) !== canonicalJson(receipt.object) ||
        !decoded || !evidenceMatches(receipt.object, decoded)) {
      findings.push(finding("SOURCE_RECEIPT_CONFLICT", `source-images/receipts/${key}`, "source receipt is not bound to its request and object"));
    }
  }
  for (const [key] of parsed.sourceRequests) {
    if (!parsed.sourceReceipts.has(key)) {
      findings.push(finding("SOURCE_REQUEST_INCOMPLETE", `source-images/requests/${key}`, "source request has no receipt in the quiesced root"));
    }
  }
  const sourceReceiptDigests = new Set(
    [...parsed.sourceReceipts.values()].map((receipt) => receipt.object.sha256),
  );
  for (const [sha256, object] of parsed.sourceObjects) {
    if (!sourceReceiptDigests.has(sha256)) {
      findings.push(finding("UNBOUND_SOURCE_OBJECT", object.path, "source bytes have no receipt"));
    }
  }
  for (const [requestId, receipt] of parsed.catalogReceipts) {
    const request = parsed.catalogRequests.get(requestId);
    const object = parsed.catalogObjects.get(receipt.sha256);
    const decoded = parsed.catalogDecoded.get(receipt.sha256);
    const requestEvidenceMatches = request?.source.kind !== "ROCKDEV_PHOTO" || (
      receipt.width === request.source.width && receipt.height === request.source.height &&
      receipt.canonicalPixelSha256 === request.source.canonicalPixelSha256 &&
      receipt.pixelDecoderSha256 === request.source.pixelDecoderSha256
    );
    if (!request || receipt.requestSha256 !== canonicalSha256(request) ||
        receipt.sha256 !== request.source.sha256 || receipt.byteSize !== request.source.byteSize ||
        receipt.mimeType !== request.source.mimeType || !requestEvidenceMatches ||
        (object && (object.byteSize !== receipt.byteSize || !decoded || !evidenceMatches(receipt, decoded)))) {
      findings.push(finding("CATALOG_RECEIPT_CONFLICT", `catalog/copy-receipts/${requestId}.json`, "Catalog receipt is not bound to its request and object"));
    }
  }
  for (const [requestId] of parsed.catalogRequests) {
    if (!parsed.catalogReceipts.has(requestId)) {
      findings.push(finding("CATALOG_REQUEST_INCOMPLETE", `catalog/copy-requests/${requestId}.json`, "Catalog request has no receipt in the quiesced root"));
    }
  }
}

function evidenceMatches(
  recorded: { mimeType: string; width: number; height: number; canonicalPixelSha256: string; pixelDecoderSha256: string },
  decoded: DecodedImageEvidence,
): boolean {
  return recorded.mimeType === decoded.mimeType && recorded.width === decoded.width &&
    recorded.height === decoded.height &&
    recorded.canonicalPixelSha256 === decoded.canonicalPixelSha256 &&
    recorded.pixelDecoderSha256 === decoded.pixelDecoderSha256;
}

function catalogSourceMatchesDatabase(
  request: CatalogMediaCopyRequestV1,
  database: DatabaseManifest,
  parsed: ParsedStorage,
): boolean {
  if (request.source.kind === "ROCKDEV_PHOTO") {
    const source = request.source;
    const provenance = database.protectedPhotoProvenance.find((row) =>
      row.protectedPhotoId === source.protectedPhotoId);
    const exactPhoto = provenance !== undefined && provenance.blobId === source.blobId &&
      provenance.objectKey === source.objectKey && provenance.sha256 === source.sha256 &&
      provenance.byteSize === source.byteSize && provenance.mimeType === source.mimeType &&
      provenance.width === source.width && provenance.height === source.height &&
      provenance.canonicalPixelSha256 === source.canonicalPixelSha256 &&
      provenance.pixelDecoderSha256 === source.pixelDecoderSha256;
    if (source.sourceLocator.kind === "DIRECT_PROTECTED_UPLOAD") {
      const locator = source.sourceLocator;
      const intent = database.uploadIntents.find((row) => row.id === locator.uploadId);
      return exactPhoto && provenance?.sourceKind === "DIRECT" &&
        provenance.uploadIntentId === locator.uploadId && provenance.merginImportId === null &&
        intent?.state === "COMPLETED" && intent.protectedObjectSha256 === source.sha256 &&
        intent.expectedSha256 === source.sha256 && intent.expectedByteSize === source.byteSize &&
        intent.expectedMimeType === source.mimeType && intent.expectedWidth === source.width &&
        intent.expectedHeight === source.height &&
        parsed.finalized.get(locator.uploadId)?.object.sha256 === source.sha256;
    }
    const locator = source.sourceLocator;
    const importRow = database.merginImports.find((row) => row.id === locator.requestId);
    const outcome = MerginProtectedPromotionOutcomeV1Schema.safeParse(importRow?.protectedOutcome);
    return exactPhoto && provenance?.sourceKind === "MERGIN" && provenance.uploadIntentId === null &&
      provenance.merginImportId === locator.requestId &&
      importRow?.photoSubmissionId === provenance.photoSubmissionId && importRow.state === "COMPLETED" &&
      outcome.success && outcome.data.outcome === "PROMOTED" &&
      outcome.data.object.objectKey === source.objectKey && outcome.data.object.sha256 === source.sha256 &&
      outcome.data.object.byteSize === source.byteSize && outcome.data.object.mimeType === source.mimeType &&
      outcome.data.object.width === source.width && outcome.data.object.height === source.height &&
      outcome.data.object.canonicalPixelSha256 === source.canonicalPixelSha256 &&
      outcome.data.object.pixelDecoderSha256 === source.pixelDecoderSha256 &&
      parsed.finalized.get(locator.requestId)?.object.sha256 === source.sha256;
  }
  const source = request.source;
  const artifact = database.sourceArtifacts.find((row) => row.id === source.exportArtifactId);
  const sourceKey = recordKey("DRAWPILE_EXPORT_WRITE", source.exportArtifactId);
  const sourceRequest = parsed.sourceRequests.get(sourceKey);
  const sourceReceipt = parsed.sourceReceipts.get(sourceKey);
  return artifact !== undefined && artifact.bundleId === source.drawingExportBundleId &&
    artifact.drawingDocumentId === source.drawingDocumentId && artifact.objectKey === source.objectKey &&
    artifact.sha256 === source.sha256 && artifact.byteSize === source.byteSize &&
    artifact.mimeType === source.mimeType && artifact.exportBundleSha256 === source.exportBundleSha256 &&
    artifact.exportManifestSha256 === source.exportManifestSha256 &&
    artifact.lineMappingSha256.length === 1 && artifact.lineMappingSha256[0] === source.lineMappingSha256 &&
    sourceRequest?.sourceBinding.kind === "DRAWPILE_EXPORT" &&
    sourceRequest.sourceBinding.exportArtifactId === source.exportArtifactId &&
    sourceRequest.sourceBinding.drawingExportBundleId === source.drawingExportBundleId &&
    sourceRequest.sourceBinding.drawingDocumentId === source.drawingDocumentId &&
    sourceRequest.sourceBinding.exportBundleSha256 === source.exportBundleSha256 &&
    sourceRequest.sourceBinding.exportManifestSha256 === source.exportManifestSha256 &&
    sourceRequest.sourceBinding.lineMappingSha256 === source.lineMappingSha256 &&
    sourceRequest.expectedSha256 === source.sha256 && sourceRequest.expectedByteSize === source.byteSize &&
    sourceReceipt?.requestSha256 === canonicalSha256(sourceRequest) &&
    sourceReceipt.object.objectKey === source.objectKey && sourceReceipt.object.sha256 === source.sha256 &&
    sourceReceipt.object.byteSize === source.byteSize && sourceReceipt.object.mimeType === source.mimeType;
}

function compareDatabaseAndStorage(
  database: DatabaseManifest,
  storage: StorageScan,
  runId: string,
): { findings: ReconciliationFinding[]; candidates: QuarantineCandidate[] } {
  const findings = [...storage.findings];
  const parsed = storage.parsed;
  const reconciliationRunIds = new Set(database.reconciliationRuns.map((row) => row.id));
  const plansByRun = new Map<string, LedgerPlan>();
  for (const row of database.reconciliationRuns) {
    const plan = LedgerPlanSchema.safeParse(row.plan);
    if (!plan.success || plan.data.runId !== row.id ||
        canonicalSha256(plan.success ? plan.data : null) !== row.planSha256 ||
        (plan.success ? plan.data.quarantineCandidates.length : -1) !== row.quarantineCandidateCount) {
      findings.push(finding("RECONCILIATION_RUN_LEDGER_CONFLICT", row.id, "run row does not bind one exact canonical plan"));
    } else {
      plansByRun.set(row.id, plan.data);
    }
  }
  const eventsByObject = new Map<string, QuarantineEventRow[]>();
  for (const event of database.quarantineEvents) {
    const events = eventsByObject.get(event.objectSha256) ?? [];
    events.push(event);
    eventsByObject.set(event.objectSha256, events);
    if (!reconciliationRunIds.has(event.runId) ||
        event.sourceObjectKey !== `catalog/sha256/${event.objectSha256.slice(0, 2)}/${event.objectSha256}` ||
        event.quarantineObjectKey !==
          `catalog-quarantine/${event.runId}/sha256/${event.objectSha256.slice(0, 2)}/${event.objectSha256}`) {
      findings.push(finding("QUARANTINE_LEDGER_CONFLICT", event.runId, "quarantine event has no exact run/path binding"));
    }
    const planned = plansByRun.get(event.runId)?.quarantineCandidates.find((candidate) =>
      candidate.sha256 === event.objectSha256);
    if (!planned || planned.sourceObjectKey !== event.sourceObjectKey ||
        planned.quarantineObjectKey !== event.quarantineObjectKey || planned.byteSize !== event.byteSize ||
        planned.provenanceStatus !== event.provenanceStatus) {
      findings.push(finding("QUARANTINE_EVENT_PLAN_CONFLICT", event.runId, "quarantine event differs from its immutable candidate"));
    }
    if (event.eventKind === "MOVED") {
      const evidence = event.moveEvidence;
      const physical = parsed.quarantineObjects.get(`${event.runId}:${event.objectSha256}`);
      const plan = plansByRun.get(event.runId);
      if (!evidence || event.moveEvidenceSha256 !== canonicalSha256(evidence) || !planned || !plan ||
          evidence.runId !== event.runId || evidence.planSha256 !== canonicalSha256(plan) ||
          evidence.objectSha256 !== event.objectSha256 ||
          evidence.sourceObjectKey !== event.sourceObjectKey ||
          evidence.quarantineObjectKey !== event.quarantineObjectKey ||
          evidence.destinationByteSize !== event.byteSize ||
          evidence.destinationSha256 !== event.objectSha256 ||
          evidence.mediaRootDevice !== storage.rootDevice.toString() ||
          evidence.destinationDevice !== evidence.mediaRootDevice ||
          !physical || physical.path !== event.quarantineObjectKey ||
          physical.sha256 !== evidence.destinationSha256 ||
          physical.byteSize !== evidence.destinationByteSize ||
          physical.device !== evidence.destinationDevice || physical.inode !== evidence.destinationInode ||
          physical.uid !== evidence.destinationUid || physical.gid !== evidence.destinationGid ||
          physical.linkCount !== evidence.destinationLinkCount ||
          parsed.catalogObjects.has(event.objectSha256)) {
        findings.push(finding(
          "QUARANTINE_MOVE_EVIDENCE_CONFLICT",
          event.quarantineObjectKey,
          "MOVED ledger row lacks the exact canonical post-move filesystem receipt",
        ));
      }
    }
  }
  for (const directory of storage.manifest.directories) {
    const match = /^catalog-quarantine\/([0-9a-f-]{36})$/u.exec(directory.path);
    if (match && !reconciliationRunIds.has(match[1]!)) {
      findings.push(finding("UNKNOWN_QUARANTINE_DIRECTORY", directory.path, "quarantine directory has no reconciliation run"));
    }
    const prefixMatch = /^catalog-quarantine\/([0-9a-f-]{36})\/sha256\/([a-f0-9]{2})$/u.exec(directory.path);
    if (prefixMatch && !database.quarantineEvents.some((event) =>
      event.runId === prefixMatch[1] && event.objectSha256.startsWith(prefixMatch[2]!))) {
      findings.push(finding("UNKNOWN_QUARANTINE_PREFIX_DIRECTORY", directory.path, "quarantine prefix has no planned event"));
    }
    const shaDirectoryMatch = /^catalog-quarantine\/([0-9a-f-]{36})\/sha256$/u.exec(directory.path);
    if (shaDirectoryMatch && !database.quarantineEvents.some((event) => event.runId === shaDirectoryMatch[1])) {
      findings.push(finding("UNKNOWN_QUARANTINE_SHA_DIRECTORY", directory.path, "quarantine SHA directory has no planned event"));
    }
  }
  for (const [key, object] of parsed.quarantineObjects) {
    const [existingRunId, objectSha256] = key.split(":") as [string, string];
    const moved = database.quarantineEvents.find((event) =>
      event.runId === existingRunId && event.objectSha256 === objectSha256 && event.eventKind === "MOVED");
    if (!moved || moved.byteSize !== object.byteSize ||
        moved.quarantineObjectKey !== object.path || parsed.catalogObjects.has(objectSha256)) {
      findings.push(finding("FILESYSTEM_QUARANTINE_CONFLICT", object.path, "quarantine bytes lack one exact MOVED event or retain their source"));
    }
  }
  for (const [objectSha256, events] of eventsByObject) {
    for (const event of events.filter((candidate) => candidate.eventKind === "MOVED")) {
      if (!events.some((candidate) => candidate.runId === event.runId && candidate.eventKind === "REQUESTED")) {
        findings.push(finding("MOVED_QUARANTINE_WITHOUT_REQUEST", event.quarantineObjectKey, "MOVED event has no matching REQUESTED event"));
      }
    }
    for (const event of events.filter((candidate) => candidate.eventKind === "REQUESTED")) {
      const moved = events.some((candidate) =>
        candidate.runId === event.runId && candidate.eventKind === "MOVED");
      const destination = parsed.quarantineObjects.get(`${event.runId}:${objectSha256}`);
      const source = parsed.catalogObjects.get(objectSha256);
      if (moved) {
        if (!destination || destination.byteSize !== event.byteSize || source) {
          findings.push(finding("MOVED_QUARANTINE_STORAGE_CONFLICT", event.quarantineObjectKey, "MOVED event does not match exclusive destination bytes"));
        }
      } else {
        findings.push(finding(
          "REQUESTED_QUARANTINE_INCOMPLETE",
          event.quarantineObjectKey,
          source && !destination
            ? "prior REQUESTED event must be resumed before a new plan"
            : "prior REQUESTED event has an unexpected source/destination state",
        ));
      }
    }
  }
  for (const [existingRunId, plan] of plansByRun) {
    for (const candidate of plan.quarantineCandidates) {
      const exactEvents = database.quarantineEvents.filter((event) =>
        event.runId === existingRunId && event.objectSha256 === candidate.sha256);
      if (!exactEvents.some((event) => event.eventKind === "REQUESTED") ||
          !exactEvents.some((event) => event.eventKind === "MOVED")) {
        findings.push(finding("RECORDED_QUARANTINE_PLAN_INCOMPLETE", candidate.quarantineObjectKey, "recorded prior candidate lacks its terminal append-only events"));
      }
    }
  }
  const protectedReferences = new Set<string>();
  for (const row of database.protectedObjects) {
    if (row.objectKey !== `sha256/${row.sha256.slice(0, 2)}/${row.sha256}`) {
      findings.push(finding("DATABASE_PROTECTED_KEY_CONFLICT", row.id, "protected object key is not canonical"));
      continue;
    }
    if (row.purgedAt === null) {
      protectedReferences.add(row.sha256);
      const object = parsed.protectedObjects.get(row.sha256);
      const metadata = parsed.protectedMetadata.get(row.sha256);
      if (!object || !metadata || object.byteSize !== row.byteSize ||
          metadata.objectKey !== row.objectKey || metadata.byteSize !== row.byteSize ||
          metadata.mimeType !== row.mimeType || metadata.width !== row.width ||
          metadata.height !== row.height || metadata.verifiedAt !== row.verifiedAt ||
          row.photoEvidence.some((evidence) =>
            evidence.canonicalPixelSha256 !== metadata.canonicalPixelSha256 ||
            evidence.pixelDecoderSha256 !== metadata.pixelDecoderSha256)) {
        findings.push(finding("DATABASE_PROTECTED_OBJECT_MISMATCH", row.objectKey, "database protected object is missing or conflicts with storage"));
      }
    } else if (parsed.protectedObjects.has(row.sha256) || parsed.protectedMetadata.has(row.sha256)) {
      findings.push(finding("PURGED_PROTECTED_OBJECT_PRESENT", row.objectKey, "purged protected object still has primary bytes"));
    }
  }
  for (const [sha256, object] of parsed.protectedObjects) {
    if (!protectedReferences.has(sha256)) {
      findings.push(finding("FILESYSTEM_ONLY_PROTECTED_OBJECT", object.path, "protected bytes have no active media_blobs row"));
    }
  }

  const uploadIntentsById = new Map(database.uploadIntents.map((row) => [row.id, row]));
  const expectedFinalizedIds = new Set<string>();
  for (const intent of database.uploadIntents) {
    const expectedAuthorization = UploadAuthorizationRecordSchema.safeParse({
      schemaVersion: 1, uploadId: intent.id, stagedObjectKey: intent.stagedObjectKey,
      expectedSha256: intent.expectedSha256, expectedByteSize: intent.expectedByteSize,
      expectedMimeType: intent.expectedMimeType, expectedWidth: intent.expectedWidth,
      expectedHeight: intent.expectedHeight, expiresAt: intent.expiresAt,
    });
    if (!expectedAuthorization.success) {
      findings.push(finding("DATABASE_UPLOAD_INTENT_INVALID", intent.id, "upload intent cannot form gateway evidence"));
      continue;
    }
    if (intent.state === "PENDING") {
      const actual = parsed.protectedAuthorizations.get(intent.id);
      if (!actual || canonicalJson(actual) !== canonicalJson(expectedAuthorization.data)) {
        findings.push(finding("UPLOAD_AUTHORIZATION_MISMATCH", intent.id, "pending intent lacks its exact authorization"));
      }
    } else if (parsed.protectedAuthorizations.has(intent.id) || parsed.staged.has(intent.id)) {
      findings.push(finding("TERMINAL_UPLOAD_STAGING_PRESENT", intent.id, "terminal upload retains staging evidence"));
    }
    if (intent.state === "COMPLETED") {
      expectedFinalizedIds.add(intent.id);
      const finalized = parsed.finalized.get(intent.id);
      if (!finalized || finalized.object.sha256 !== intent.protectedObjectSha256) {
        findings.push(finding("COMPLETED_UPLOAD_FINALIZATION_MISMATCH", intent.id, "completed upload lacks exact finalization"));
      }
    }
    if (intent.state === "CANCELLED") {
      const rejected = parsed.rejected.get(intent.id);
      if (!rejected || canonicalJson(rejected) !== canonicalJson(intent.gatewayRejectionReceipt)) {
        findings.push(finding("CANCELLED_UPLOAD_REJECTION_MISMATCH", intent.id, "cancelled upload lacks exact rejection receipt"));
      }
    }
  }
  for (const uploadId of parsed.protectedAuthorizations.keys()) {
    if (!uploadIntentsById.has(uploadId)) {
      findings.push(finding("FILESYSTEM_ONLY_UPLOAD_AUTHORIZATION", uploadId, "authorization has no upload intent"));
    }
  }
  for (const uploadId of parsed.staged.keys()) {
    if (!uploadIntentsById.has(uploadId)) {
      findings.push(finding("FILESYSTEM_ONLY_STAGED_UPLOAD", uploadId, "staged bytes have no upload intent"));
    }
  }
  for (const uploadId of parsed.rejected.keys()) {
    const intent = uploadIntentsById.get(uploadId);
    if (!intent || intent.state !== "CANCELLED") {
      findings.push(finding("FILESYSTEM_ONLY_UPLOAD_REJECTION", uploadId, "rejection receipt has no cancelled upload intent"));
    }
  }
  const cleanupById = new Map(database.cleanupRequests.map((row) => [row.id, row]));
  for (const row of database.cleanupRequests) {
    const preparation = parsed.cleanupPreparations.get(row.id);
    if (preparation && (
      preparation.request.targetBindingSha256 !== row.targetBindingSha256 ||
      preparation.request.target.kind !== row.targetKind ||
      preparation.request.target.storageKey !== row.storageKey ||
      preparation.request.target.sha256 !== row.expectedSha256 ||
      preparation.request.target.byteSize !== row.expectedByteSize
    )) {
      findings.push(finding("CLEANUP_DATABASE_PREPARATION_MISMATCH", row.id, "cleanup preparation differs from database target"));
    }
    if (row.completionReceipt !== null) {
      const actual = parsed.cleanupReceipts.get(row.id);
      if (!actual || canonicalJson(actual) !== canonicalJson(row.completionReceipt)) {
        findings.push(finding("CLEANUP_DATABASE_RECEIPT_MISMATCH", row.id, "database cleanup receipt differs from storage"));
      }
    }
  }
  for (const requestId of parsed.cleanupPreparations.keys()) {
    if (!cleanupById.has(requestId)) {
      findings.push(finding("FILESYSTEM_ONLY_CLEANUP_PREPARATION", requestId, "cleanup preparation has no database request"));
    }
  }
  for (const requestId of parsed.cleanupReceipts.keys()) {
    if (!cleanupById.has(requestId)) {
      findings.push(finding("FILESYSTEM_ONLY_CLEANUP_RECEIPT", requestId, "cleanup receipt has no database request"));
    }
  }
  const merginById = new Map(database.merginImports.map((row) => [row.id, row]));
  for (const row of database.merginImports) {
    const key = recordKey("MERGIN_IMPORT", row.id);
    const sourceRequest = parsed.sourceRequests.get(key);
    const sourceReceipt = parsed.sourceReceipts.get(key);
    if (row.gatewayRequest !== null && canonicalJson(parsed.sourceRequests.get(key)) !== canonicalJson(row.gatewayRequest)) {
      findings.push(finding("MERGIN_SOURCE_REQUEST_MISMATCH", row.id, "Mergin database request differs from storage"));
    }
    if (row.sourceGatewayReceipt !== null && canonicalJson(parsed.sourceReceipts.get(key)) !== canonicalJson(row.sourceGatewayReceipt)) {
      findings.push(finding("MERGIN_SOURCE_RECEIPT_MISMATCH", row.id, "Mergin database receipt differs from storage"));
    }
    if (row.protectedOutcome !== null && canonicalJson(parsed.promotionOutcomes.get(row.id)) !== canonicalJson(row.protectedOutcome)) {
      findings.push(finding("MERGIN_PROMOTION_OUTCOME_MISMATCH", row.id, "Mergin promotion outcome differs from storage"));
    }
    const intent = MerginProtectedPromotionIntentV1Schema.safeParse(row.promotionIntent);
    const outcome = MerginProtectedPromotionOutcomeV1Schema.safeParse(row.protectedOutcome);
    if ((row.promotionIntent !== null || row.protectedOutcome !== null) && (
      !intent.success || !outcome.success || !sourceRequest || !sourceReceipt ||
      intent.data.requestId !== row.id ||
      intent.data.sourceRequestSha256 !== canonicalSha256(sourceRequest) ||
      intent.data.sourceBindingSha256 !== canonicalSha256(sourceRequest.sourceBinding) ||
      intent.data.sourceReceiptSha256 !== sourceReceipt.receiptSha256 ||
      intent.data.sourceObjectSha256 !== sourceReceipt.object.sha256 ||
      intent.data.sourceObjectByteSize !== sourceReceipt.object.byteSize ||
      outcome.data.promotionIntentSha256 !== canonicalSha256(intent.success ? intent.data : null) ||
      outcome.data.sourceRequestSha256 !== canonicalSha256(sourceRequest) ||
      outcome.data.sourceBindingSha256 !== canonicalSha256(sourceRequest.sourceBinding) ||
      outcome.data.sourceReceiptSha256 !== sourceReceipt.receiptSha256
    )) {
      findings.push(finding("MERGIN_PROMOTION_BINDING_MISMATCH", row.id, "promotion intent/outcome does not bind the exact source evidence"));
    }
    if (outcome.success && outcome.data.outcome === "PROMOTED") {
      if (!sourceReceipt || canonicalJson(outcome.data.object) !== canonicalJson(sourceReceipt.object)) {
        findings.push(finding("MERGIN_PROMOTED_OBJECT_MISMATCH", row.id, "promotion outcome object differs from source receipt"));
      }
      expectedFinalizedIds.add(row.id);
      const finalized = parsed.finalized.get(row.id);
      if (!finalized || canonicalJson(finalized.object) !== canonicalJson(outcome.data.object)) {
        findings.push(finding("MERGIN_PROTECTED_FINALIZATION_MISMATCH", row.id, "promoted import lacks exact protected finalization"));
      }
    } else if (outcome.success && outcome.data.outcome === "REJECTED" &&
        (!sourceReceipt || outcome.data.sourceObjectSha256 !== sourceReceipt.object.sha256)) {
      findings.push(finding("MERGIN_REJECTED_OBJECT_MISMATCH", row.id, "promotion rejection differs from source receipt"));
    }
  }
  for (const [key, request] of parsed.sourceRequests) {
    if (request.authority !== "MERGIN_IMPORT") continue;
    const row = merginById.get(request.requestId);
    if (!row || canonicalJson(row.gatewayRequest) !== canonicalJson(request)) {
      findings.push(finding("FILESYSTEM_ONLY_MERGIN_SOURCE_REQUEST", key, "Mergin source request has no exact database import"));
    }
  }
  for (const [key, receipt] of parsed.sourceReceipts) {
    if (receipt.authority !== "MERGIN_IMPORT") continue;
    const row = merginById.get(receipt.requestId);
    if (!row || canonicalJson(row.sourceGatewayReceipt) !== canonicalJson(receipt)) {
      findings.push(finding("FILESYSTEM_ONLY_MERGIN_SOURCE_RECEIPT", key, "Mergin source receipt has no exact database import"));
    }
  }
  for (const [requestId, outcome] of parsed.promotionOutcomes) {
    const row = merginById.get(requestId);
    if (!row || canonicalJson(row.protectedOutcome) !== canonicalJson(outcome)) {
      findings.push(finding("FILESYSTEM_ONLY_MERGIN_PROMOTION_OUTCOME", requestId, "promotion outcome has no exact database import"));
    }
  }
  for (const uploadId of parsed.finalized.keys()) {
    if (!expectedFinalizedIds.has(uploadId)) {
      findings.push(finding("FILESYSTEM_ONLY_FINALIZATION", uploadId, "finalization has no completed upload or promoted import"));
    }
  }
  for (const [key, request] of parsed.sourceRequests) {
    if (request.authority === "DRAWPILE_EXPORT_WRITE") {
      const row = database.sourceArtifacts.find((candidate) => candidate.id === request.requestId);
      if (!row || request.sourceBinding.kind !== "DRAWPILE_EXPORT" ||
          request.sourceBinding.exportArtifactId !== row.id ||
          request.sourceBinding.drawingExportBundleId !== row.bundleId ||
          request.sourceBinding.drawingDocumentId !== row.drawingDocumentId ||
          request.sourceBinding.exportBundleSha256 !== row.exportBundleSha256 ||
          request.sourceBinding.exportManifestSha256 !== row.exportManifestSha256 ||
          request.sourceBinding.sessionUlid !== row.sessionUlid ||
          request.sourceBinding.resetStartId !== row.resetStartId ||
          request.sourceBinding.historyPosition !== row.historyPosition ||
          request.sourceBinding.artifactRole !== "TOPO_PNG" ||
          (row.lineMappingSha256.length > 0 && (
            row.lineMappingSha256.length !== 1 ||
            row.lineMappingSha256[0] !== request.sourceBinding.lineMappingSha256
          )) ||
          request.expectedSha256 !== row.sha256 || request.expectedByteSize !== row.byteSize ||
          row.objectKey !== `sha256/${row.sha256.slice(0, 2)}/${row.sha256}` ||
          row.mimeType !== "image/png") {
        findings.push(finding("DRAWPILE_SOURCE_REQUEST_MISMATCH", key, "Drawpile source request lacks its exact database artifact"));
      }
    }
  }
  for (const row of database.sourceArtifacts) {
    const key = recordKey("DRAWPILE_EXPORT_WRITE", row.id);
    const request = parsed.sourceRequests.get(key);
    const receipt = parsed.sourceReceipts.get(key);
    const decoded = parsed.sourceDecoded.get(row.sha256);
    if (!request || !receipt || receipt.object.objectKey !== row.objectKey ||
        receipt.object.sha256 !== row.sha256 || receipt.object.byteSize !== row.byteSize ||
        receipt.object.mimeType !== row.mimeType || !decoded ||
        !evidenceMatches(receipt.object, decoded)) {
      findings.push(finding("DRAWPILE_SOURCE_STORAGE_MISSING", row.id, "database PNG artifact lacks complete source request and receipt storage"));
    }
  }

  const catalogAssetById = new Map(database.catalogAssets.map((row) => [row.id, row]));
  const protectedPhotoById = new Map(database.protectedPhotoProvenance.map((row) =>
    [row.protectedPhotoId, row]));
  const sourceArtifactById = new Map(database.sourceArtifacts.map((row) => [row.id, row]));
  const referencedDigests = new Set<string>();
  for (const asset of database.catalogAssets) {
    referencedDigests.add(asset.sha256);
    const object = parsed.catalogObjects.get(asset.sha256);
    const decoded = parsed.catalogDecoded.get(asset.sha256);
    if (asset.objectKey !== `catalog/sha256/${asset.sha256.slice(0, 2)}/${asset.sha256}` ||
        !object || object.byteSize !== asset.byteSize || !decoded || !evidenceMatches(asset, decoded)) {
      findings.push(finding("DATABASE_CATALOG_OBJECT_MISMATCH", asset.objectKey, "Catalog asset is missing or conflicts with physical storage"));
    }
  }
  for (const [requestId, request] of parsed.catalogRequests) {
    if (!catalogSourceMatchesDatabase(request, database, parsed)) {
      findings.push(finding(
        "CATALOG_COPY_SOURCE_PROVENANCE_MISMATCH",
        requestId,
        "Catalog copy request is not joined to exact immutable source and terminal evidence",
      ));
    }
  }
  for (const [key, object] of parsed.quarantineObjects) {
    const objectSha256 = key.split(":")[1]!;
    if (referencedDigests.has(objectSha256)) {
      findings.push(finding("REFERENCED_CATALOG_OBJECT_QUARANTINED", object.path, "database-referenced Catalog bytes are quarantined"));
    }
  }
  const verifiedRequestIds = new Set<string>();
  const verifiedAssetIds = new Set<string>();
  for (const verification of database.catalogVerifications) {
    const request = CatalogMediaCopyRequestV1Schema.safeParse(verification.copyRequest);
    const receipt = CatalogMediaCopyReceiptV1Schema.safeParse(verification.copyReceipt);
    const asset = catalogAssetById.get(verification.assetId);
    let sourceIsExact = false;
    if (request.success && request.data.source.kind === "ROCKDEV_PHOTO") {
      const source = request.data.source;
      const provenance = protectedPhotoById.get(source.protectedPhotoId);
      const exactPhoto = provenance !== undefined &&
        provenance.blobId === source.blobId && provenance.objectKey === source.objectKey &&
        provenance.sha256 === source.sha256 && provenance.byteSize === source.byteSize &&
        provenance.mimeType === source.mimeType && provenance.width === source.width &&
        provenance.height === source.height &&
        provenance.canonicalPixelSha256 === source.canonicalPixelSha256 &&
        provenance.pixelDecoderSha256 === source.pixelDecoderSha256;
      if (source.sourceLocator.kind === "DIRECT_PROTECTED_UPLOAD") {
        const intent = uploadIntentsById.get(source.sourceLocator.uploadId);
        sourceIsExact = exactPhoto && provenance?.sourceKind === "DIRECT" &&
          provenance.uploadIntentId === source.sourceLocator.uploadId && provenance.merginImportId === null &&
          intent?.state === "COMPLETED" && intent.protectedObjectSha256 === source.sha256 &&
          intent.expectedSha256 === source.sha256 && intent.expectedByteSize === source.byteSize &&
          intent.expectedMimeType === source.mimeType && intent.expectedWidth === source.width &&
          intent.expectedHeight === source.height &&
          parsed.finalized.get(source.sourceLocator.uploadId)?.object.sha256 === source.sha256;
      } else {
        const importRow = merginById.get(source.sourceLocator.requestId);
        const outcome = MerginProtectedPromotionOutcomeV1Schema.safeParse(importRow?.protectedOutcome);
        sourceIsExact = exactPhoto && provenance?.sourceKind === "MERGIN" &&
          provenance.uploadIntentId === null && provenance.merginImportId === source.sourceLocator.requestId &&
          importRow?.photoSubmissionId === provenance.photoSubmissionId && importRow.state === "COMPLETED" &&
          outcome.success && outcome.data.outcome === "PROMOTED" &&
          outcome.data.object.objectKey === source.objectKey && outcome.data.object.sha256 === source.sha256 &&
          outcome.data.object.byteSize === source.byteSize && outcome.data.object.mimeType === source.mimeType &&
          outcome.data.object.width === source.width && outcome.data.object.height === source.height &&
          outcome.data.object.canonicalPixelSha256 === source.canonicalPixelSha256 &&
          outcome.data.object.pixelDecoderSha256 === source.pixelDecoderSha256 &&
          parsed.finalized.get(source.sourceLocator.requestId)?.object.sha256 === source.sha256;
      }
    } else if (request.success && request.data.source.kind === "DRAWPILE_TOPO_PNG") {
      const source = request.data.source;
      const artifact = sourceArtifactById.get(source.exportArtifactId);
      const sourceKey = recordKey("DRAWPILE_EXPORT_WRITE", source.exportArtifactId);
      const sourceRequest = parsed.sourceRequests.get(sourceKey);
      const sourceReceipt = parsed.sourceReceipts.get(sourceKey);
      sourceIsExact = artifact !== undefined && artifact.bundleId === source.drawingExportBundleId &&
        artifact.drawingDocumentId === source.drawingDocumentId && artifact.objectKey === source.objectKey &&
        artifact.sha256 === source.sha256 && artifact.byteSize === source.byteSize &&
        artifact.mimeType === source.mimeType && artifact.exportBundleSha256 === source.exportBundleSha256 &&
        artifact.exportManifestSha256 === source.exportManifestSha256 &&
        artifact.lineMappingSha256.length === 1 &&
        artifact.lineMappingSha256[0] === source.lineMappingSha256 &&
        sourceRequest?.sourceBinding.kind === "DRAWPILE_EXPORT" &&
        sourceRequest.sourceBinding.exportArtifactId === source.exportArtifactId &&
        sourceRequest.sourceBinding.drawingExportBundleId === source.drawingExportBundleId &&
        sourceRequest.sourceBinding.drawingDocumentId === source.drawingDocumentId &&
        sourceRequest.sourceBinding.exportBundleSha256 === source.exportBundleSha256 &&
        sourceRequest.sourceBinding.exportManifestSha256 === source.exportManifestSha256 &&
        sourceRequest.sourceBinding.lineMappingSha256 === source.lineMappingSha256 &&
        sourceRequest.expectedSha256 === source.sha256 && sourceRequest.expectedByteSize === source.byteSize &&
        sourceReceipt?.requestSha256 === canonicalSha256(sourceRequest) &&
        sourceReceipt.object.objectKey === source.objectKey && sourceReceipt.object.sha256 === source.sha256 &&
        sourceReceipt.object.byteSize === source.byteSize && sourceReceipt.object.mimeType === source.mimeType;
    }
    if (!request.success || !receipt.success || !asset || !sourceIsExact ||
        canonicalJson(parsed.catalogRequests.get(request.data.requestId)) !== canonicalJson(request.data) ||
        canonicalJson(parsed.catalogReceipts.get(request.data.requestId)) !== canonicalJson(receipt.data) ||
        receipt.data.catalogObjectKey !== asset.objectKey ||
        receipt.data.sha256 !== asset.sha256 || receipt.data.byteSize !== asset.byteSize ||
        receipt.data.mimeType !== asset.mimeType || receipt.data.width !== asset.width ||
        receipt.data.height !== asset.height ||
        receipt.data.canonicalPixelSha256 !== asset.canonicalPixelSha256 ||
        receipt.data.pixelDecoderSha256 !== asset.pixelDecoderSha256) {
      findings.push(finding("DATABASE_CATALOG_VERIFICATION_MISMATCH", verification.checkpointId, "Catalog verification is not exact in storage"));
    } else {
      verifiedRequestIds.add(request.data.requestId);
      verifiedAssetIds.add(asset.id);
    }
  }
  for (const asset of database.catalogAssets) {
    if (!verifiedAssetIds.has(asset.id)) {
      findings.push(finding(
        "DATABASE_CATALOG_ASSET_WITHOUT_VERIFICATION",
        asset.id,
        "Catalog asset is not reached by an exact media import verification",
      ));
    }
  }
  for (const [requestId, receipt] of parsed.catalogReceipts) {
    if (referencedDigests.has(receipt.sha256) && !verifiedRequestIds.has(requestId)) {
      findings.push(finding(
        "UNTRACKED_CATALOG_COPY_LEDGER",
        requestId,
        "copy ledger is not checkpointed but its deduplicated physical object is database-referenced",
      ));
    }
  }
  for (const [requestId, receipt] of parsed.catalogReceipts) {
    const active = parsed.catalogObjects.get(receipt.sha256);
    const moved = (eventsByObject.get(receipt.sha256) ?? []).find((event) =>
      event.eventKind === "MOVED" && parsed.quarantineObjects.has(`${event.runId}:${receipt.sha256}`));
    const physical = active ?? (moved ? parsed.quarantineObjects.get(`${moved.runId}:${receipt.sha256}`) : undefined);
    const decoded = active
      ? parsed.catalogDecoded.get(receipt.sha256)
      : moved ? parsed.quarantineDecoded.get(`${moved.runId}:${receipt.sha256}`) : undefined;
    if (!physical || physical.byteSize !== receipt.byteSize || !decoded || !evidenceMatches(receipt, decoded)) {
      findings.push(finding("CATALOG_RECEIPT_OBJECT_MISSING", requestId, "Catalog receipt has no exact active or ledger-quarantined object"));
    }
  }
  const candidatesByDigest = new Map<string, QuarantineCandidate>();
  for (const [sha256, object] of parsed.catalogObjects) {
    if (referencedDigests.has(sha256)) continue;
    const receipts = [...parsed.catalogReceipts.values()].filter((receipt) => receipt.sha256 === sha256);
    const complete = receipts.filter((receipt) => {
      const request = parsed.catalogRequests.get(receipt.requestId);
      return request !== undefined &&
        receipt.requestSha256 === canonicalSha256(request) &&
        receipt.byteSize === object.byteSize &&
        !verifiedRequestIds.has(receipt.requestId);
    });
    candidatesByDigest.set(sha256, {
      sha256,
      sourceObjectKey: `catalog/sha256/${sha256.slice(0, 2)}/${sha256}`,
      quarantineObjectKey: `catalog-quarantine/${runId}/sha256/${sha256.slice(0, 2)}/${sha256}`,
      byteSize: object.byteSize,
      provenanceStatus: complete.length > 0
        ? "COMPLETE_UNCHECKPOINTED_COPY_LEDGER"
        : "UNBOUND_DISCOVERED",
    });
  }
  return {
    findings: sortFindings(findings),
    candidates: [...candidatesByDigest.values()].sort((left, right) => compareUtf8(left.sha256, right.sha256)),
  };
}

export async function createReconciliationBundle(
  config: CatalogMediaReconciliationConfig,
  database: ReconciliationDatabase,
  now: () => Date = () => new Date(),
  runId: string = randomUUID(),
  runtimeIdentity?: () => RunnerRuntimeIdentity,
  publishExclusive = false,
): Promise<ReconciliationBundle> {
  UuidSchema.parse(runId);
  const operationTime = now();
  const [backups, build] = await Promise.all([
    readBackupManifests(config),
    readPlatformBuildManifest(config),
  ]);
  const runnerRelease = await readRunnerReleaseManifest(config, "PLAN", build);
  const quiescence = await assertQuiescenceReceipt(config.quiescenceReceiptFile, {
    operation: "PLAN",
    runId,
    planSha256: null,
    mediaRoot: config.mediaRoot,
    sourceCommit: config.sourceCommit,
    backupEpochId: backups.database.backupEpochId,
    databaseBackupManifestSha256: backups.databaseSha256,
    mediaBackupManifestSha256: backups.mediaSha256,
    initialReceiptPath: config.initialQuiescenceReceiptFile,
    expectedConfigSha256: canonicalSha256(config),
    expectedDockerEngineId: config.expectedDockerEngineId,
  }, () => operationTime);
  const runner = await assertRunnerAttestation(config.runnerAttestationFile, {
    operation: "PLAN",
    runId,
    planSha256: null,
    sourceCommit: config.sourceCommit,
    expectedRunnerReleaseManifestSha256: runnerRelease.manifestSha256,
    expectedEngineClosureSha256: quiescence.receipt.engineClosureSha256,
    platformBuildManifestSha256: build.manifestSha256,
    operatorImageId: build.operatorImageId,
    ...runnerMountBinding(config, backups, "PLAN"),
  }, () => operationTime, runtimeIdentity);
  if (backups.database.initialQuiescenceReceiptSha256 !== quiescence.initialReceiptSha256 ||
      backups.media.initialQuiescenceReceiptSha256 !== quiescence.initialReceiptSha256 ||
      backups.database.operationConfigSha256 !== canonicalSha256(config) ||
      Date.parse(backups.database.capturedAt) < Date.parse(quiescence.initialReceipt.issuedAt) ||
      Date.parse(backups.media.capturedAt) < Date.parse(quiescence.initialReceipt.issuedAt) ||
      Date.parse(backups.database.capturedAt) > Date.parse(quiescence.receipt.issuedAt) ||
      Date.parse(backups.media.capturedAt) > Date.parse(quiescence.receipt.issuedAt)) {
    throw new Error("backup epoch does not form initial-stop -> backup -> final-stop evidence");
  }
  const release = await database.acquireGlobalLock(true);
  try {
    const [databaseManifest, fullDatabaseManifest, storage] = await Promise.all([
      database.captureManifest(),
      database.captureFullManifest(),
      scanStorageRoot(config.mediaRoot, storageScanOptions(config)),
    ]);
    const capturedAt = operationTime.toISOString();
    IsoMillisecondsSchema.parse(capturedAt);
    const databaseManifestSha256 = canonicalSha256(databaseManifest);
    const fullDatabaseManifestSha256 = canonicalSha256(fullDatabaseManifest);
    const storageManifestSha256 = canonicalSha256(storage.manifest);
    const comparison = compareDatabaseAndStorage(databaseManifest, storage, runId);
    if (databaseManifest.reconciliationRuns.some((row) => row.id === runId)) {
      comparison.findings.push(finding(
        "RUN_ID_ALREADY_RECORDED",
        runId,
        "planning run ID already exists in the append-only reconciliation ledger",
      ));
      sortFindings(comparison.findings);
    }
    const ready = comparison.findings.length === 0;
    const plan: LedgerPlan | null = ready ? {
      schemaVersion: 1,
      status: "READY",
      runId,
      capturedAt,
      sourceCommit: config.sourceCommit,
      planConfigSha256: canonicalSha256(config),
      runnerReleaseManifestSha256: runnerRelease.manifestSha256,
      databaseManifestSha256,
      fullDatabaseManifestSha256,
      storageManifestSha256,
      backupEpochId: backups.database.backupEpochId,
      databaseBackupManifestSha256: backups.databaseSha256,
      mediaBackupManifestSha256: backups.mediaSha256,
      platformBuildManifestSha256: build.manifestSha256,
      operatorImageId: build.operatorImageId,
      runnerAttestationSha256: runner.attestationSha256,
      quiescenceReceiptSha256: quiescence.receiptSha256,
      runtimeStateSha256: quiescence.runtimeStateSha256,
      pixelDecoderSha256: config.expectedPixelDecoderSha256,
      quarantineCandidates: comparison.candidates,
    } : null;
    const bundle: ReconciliationBundle = {
      schemaVersion: 1,
      status: ready ? "READY" : "BLOCKED",
      releaseAuthorizationStatus: "BLOCKED_RESTORE_EXECUTOR_REQUIRED",
      runId,
      capturedAt,
      sourceCommit: config.sourceCommit,
      planConfigSha256: canonicalSha256(config),
      runnerReleaseManifest: runnerRelease.manifest,
      runnerReleaseManifestSha256: runnerRelease.manifestSha256,
      databaseManifest,
      databaseManifestSha256,
      fullDatabaseManifest,
      fullDatabaseManifestSha256,
      storageManifest: storage.manifest,
      storageManifestSha256,
      databaseBackupManifest: backups.database,
      databaseBackupManifestSha256: backups.databaseSha256,
      mediaBackupManifest: backups.media,
      mediaBackupManifestSha256: backups.mediaSha256,
      platformBuildManifest: build.manifest,
      platformBuildManifestSha256: build.manifestSha256,
      operatorImageId: build.operatorImageId,
      runnerAttestation: runner.attestation,
      runnerAttestationSha256: runner.attestationSha256,
      backupEpochId: backups.database.backupEpochId,
      initialQuiescenceReceipt: quiescence.initialReceipt,
      initialQuiescenceReceiptSha256: quiescence.initialReceiptSha256,
      quiescenceReceipt: quiescence.receipt,
      quiescenceReceiptSha256: quiescence.receiptSha256,
      runtimeStateSha256: quiescence.runtimeStateSha256,
      pixelDecoderSha256: config.expectedPixelDecoderSha256,
      findings: comparison.findings,
      plan,
      planSha256: plan ? canonicalSha256(plan) : null,
    };
    const [recheckedBackups, recheckedBuild] = await Promise.all([
      readBackupManifests(config),
      readPlatformBuildManifest(config),
    ]);
    const recheckedRelease = await readRunnerReleaseManifest(config, "PLAN", recheckedBuild);
    if (recheckedBackups.databaseSha256 !== backups.databaseSha256 ||
        recheckedBackups.mediaSha256 !== backups.mediaSha256 ||
        canonicalJson(recheckedBackups.database) !== canonicalJson(backups.database) ||
        canonicalJson(recheckedBackups.media) !== canonicalJson(backups.media) ||
        recheckedBuild.manifestSha256 !== build.manifestSha256 ||
        canonicalJson(recheckedBuild.manifest) !== canonicalJson(build.manifest) ||
        recheckedRelease.manifestSha256 !== runnerRelease.manifestSha256 ||
        canonicalJson(recheckedRelease.manifest) !== canonicalJson(runnerRelease.manifest)) {
      throw new Error("reviewed backup/build/release inputs changed during plan derivation");
    }
    const [finalDatabase, finalFullDatabase, finalStorage] = await Promise.all([
      database.captureManifest(),
      database.captureFullManifest(),
      scanStorageRoot(config.mediaRoot, storageScanOptions(config)),
    ]);
    if (canonicalJson(finalDatabase) !== canonicalJson(databaseManifest) ||
        canonicalJson(finalFullDatabase) !== canonicalJson(fullDatabaseManifest) ||
        canonicalJson(finalStorage.manifest) !== canonicalJson(storage.manifest) ||
        canonicalJson(finalStorage.findings) !== canonicalJson(storage.findings) ||
        finalStorage.rootDevice !== storage.rootDevice ||
        finalStorage.pathIdentitySha256 !== storage.pathIdentitySha256) {
      throw new Error("database or storage path identity changed during plan derivation");
    }
    const finalQuiescence = await assertQuiescenceReceipt(config.quiescenceReceiptFile, {
      operation: "PLAN",
      runId,
      planSha256: null,
      mediaRoot: config.mediaRoot,
      sourceCommit: config.sourceCommit,
      backupEpochId: backups.database.backupEpochId,
      databaseBackupManifestSha256: backups.databaseSha256,
      mediaBackupManifestSha256: backups.mediaSha256,
      initialReceiptPath: config.initialQuiescenceReceiptFile,
      expectedConfigSha256: canonicalSha256(config),
      expectedDockerEngineId: config.expectedDockerEngineId,
    }, now);
    const finalRunner = await assertRunnerAttestation(config.runnerAttestationFile, {
      operation: "PLAN",
      runId,
      planSha256: null,
      sourceCommit: config.sourceCommit,
      expectedRunnerReleaseManifestSha256: runnerRelease.manifestSha256,
      expectedEngineClosureSha256: finalQuiescence.receipt.engineClosureSha256,
      platformBuildManifestSha256: build.manifestSha256,
      operatorImageId: build.operatorImageId,
      ...runnerMountBinding(config, backups, "PLAN"),
    }, now, runtimeIdentity);
    if (finalQuiescence.initialReceiptSha256 !== quiescence.initialReceiptSha256 ||
        finalQuiescence.receiptSha256 !== quiescence.receiptSha256 ||
        finalQuiescence.runtimeStateSha256 !== quiescence.runtimeStateSha256 ||
        finalRunner.attestationSha256 !== runner.attestationSha256) {
      throw new Error("quiescence or runner evidence changed before plan publication");
    }
    if (publishExclusive) await writeExclusiveCanonicalJson(config.planFile, bundle);
    return bundle;
  } finally {
    await release();
  }
}

export async function createAndPublishReconciliationBundle(
  config: CatalogMediaReconciliationConfig,
  database: ReconciliationDatabase,
  now: () => Date = () => new Date(),
  runId: string = randomUUID(),
  runtimeIdentity?: () => RunnerRuntimeIdentity,
): Promise<ReconciliationBundle> {
  return createReconciliationBundle(config, database, now, runId, runtimeIdentity, true);
}

export async function writeExclusiveCanonicalJson(path: string, value: unknown): Promise<void> {
  if (!isAbsolute(path) || normalize(path) !== path) throw new Error("evidence path must be normalized and absolute");
  const bytes = Buffer.from(`${canonicalJson(value)}\n`, "utf8");
  let handle;
  try {
    handle = await open(
      path,
      fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW,
      0o600,
    );
    await handle.writeFile(bytes);
    await handle.sync();
    const stat = await handle.stat({ bigint: true });
    const currentUid = process.getuid?.();
    const currentGid = process.getgid?.();
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== BigInt(bytes.length) ||
        (stat.mode & 0o777n) !== 0o600n || stat.nlink !== 1n ||
        (currentUid !== undefined && stat.uid !== BigInt(currentUid)) ||
        (currentGid !== undefined && stat.gid !== BigInt(currentGid))) {
      throw new Error(`new evidence descriptor failed its private file contract: ${path}`);
    }
  } finally {
    await handle?.close().catch(() => undefined);
  }
  await syncDirectory(dirname(path));
}

export async function readReconciliationBundle(path: string): Promise<ReconciliationBundle> {
  const bytes = await readPrivateFile(path, MAX_PLAN_BYTES);
  const raw = JSON.parse(bytes.toString("utf8")) as unknown;
  const value = ReconciliationBundleSchema.parse(raw) as ReconciliationBundle;
  if (!bytes.equals(Buffer.from(`${canonicalJson(value)}\n`, "utf8"))) {
    throw new Error("reconciliation bundle is not canonical JSON");
  }
  assertBundleBindings(value);
  return value;
}

function assertBundleBindings(value: ReconciliationBundle): void {
  if (
    value.runnerReleaseManifestSha256 !== canonicalSha256(value.runnerReleaseManifest) ||
    value.runnerReleaseManifest.operation !== "PLAN" ||
    value.runnerReleaseManifest.sourceCommit !== value.sourceCommit ||
    value.runnerReleaseManifest.sourceTree !== value.platformBuildManifest.source.tree ||
    value.runnerReleaseManifest.operationConfigSha256 !== value.planConfigSha256 ||
    value.runnerReleaseManifest.platformBuildManifestSha256 !== value.platformBuildManifestSha256 ||
    value.runnerReleaseManifest.operatorImageId !== value.operatorImageId ||
    value.runnerReleaseManifest.operatorImageReference !==
      value.platformBuildManifest.images.find((entry) => entry.target === "operator")?.tag ||
    value.databaseManifestSha256 !== canonicalSha256(value.databaseManifest) ||
    value.fullDatabaseManifestSha256 !== canonicalSha256(value.fullDatabaseManifest) ||
    value.storageManifestSha256 !== canonicalSha256(value.storageManifest) ||
    value.databaseBackupManifestSha256 !== canonicalSha256(value.databaseBackupManifest) ||
    value.mediaBackupManifestSha256 !== canonicalSha256(value.mediaBackupManifest) ||
    value.sourceCommit !== value.platformBuildManifest.source.commit ||
    value.planConfigSha256 !== value.runnerAttestation.operationConfigSha256 ||
    value.runnerReleaseManifestSha256 !== value.runnerAttestation.runnerReleaseManifestSha256 ||
    value.pixelDecoderSha256 !== value.platformBuildManifest.mediaGatewayPixelDecoderSha256 ||
    value.operatorImageId !== value.platformBuildManifest.images.find((entry) => entry.target === "operator")?.imageId ||
    value.runnerAttestationSha256 !== canonicalSha256(value.runnerAttestation) ||
    value.runnerAttestation.operation !== "PLAN" || value.runnerAttestation.planSha256 !== null ||
    value.runnerAttestation.runId !== value.runId ||
    value.runnerAttestation.sourceCommit !== value.sourceCommit ||
    value.runnerAttestation.platformBuildManifestSha256 !== value.platformBuildManifestSha256 ||
    value.runnerAttestation.operatorImageId !== value.operatorImageId ||
    Date.parse(value.capturedAt) < Date.parse(value.runnerAttestation.observedAt) ||
    Date.parse(value.capturedAt) > Date.parse(value.runnerAttestation.expiresAt) ||
    value.backupEpochId !== value.databaseBackupManifest.backupEpochId ||
    value.backupEpochId !== value.mediaBackupManifest.backupEpochId ||
    value.sourceCommit !== value.databaseBackupManifest.sourceCommit ||
    value.sourceCommit !== value.mediaBackupManifest.sourceCommit ||
    value.initialQuiescenceReceiptSha256 !== canonicalSha256(value.initialQuiescenceReceipt) ||
    value.databaseBackupManifest.initialQuiescenceReceiptSha256 !== value.initialQuiescenceReceiptSha256 ||
    value.mediaBackupManifest.initialQuiescenceReceiptSha256 !== value.initialQuiescenceReceiptSha256 ||
    value.databaseBackupManifest.operationConfigSha256 !== value.planConfigSha256 ||
    value.mediaBackupManifest.operationConfigSha256 !== value.planConfigSha256 ||
    value.initialQuiescenceReceipt.runId !== value.runId ||
    value.initialQuiescenceReceipt.mediaRoot !== value.mediaBackupManifest.mediaRoot ||
    value.initialQuiescenceReceipt.sourceCommit !== value.sourceCommit ||
    value.initialQuiescenceReceipt.operationConfigSha256 !== value.planConfigSha256 ||
    value.initialQuiescenceReceipt.dockerEngineId !== value.runnerAttestation.dockerEngineId ||
    value.initialQuiescenceReceipt.engineClosureSha256 !== value.runnerAttestation.engineClosureSha256 ||
    value.databaseBackupManifest.databaseName !== value.fullDatabaseManifest.databaseName ||
    value.quiescenceReceiptSha256 !== canonicalSha256(value.quiescenceReceipt) ||
    value.quiescenceReceipt.operation !== "PLAN" ||
    value.quiescenceReceipt.planSha256 !== null ||
    value.quiescenceReceipt.runId !== value.runId ||
    value.quiescenceReceipt.sourceCommit !== value.sourceCommit ||
    value.quiescenceReceipt.operationConfigSha256 !== value.planConfigSha256 ||
    value.quiescenceReceipt.dockerEngineId !== value.runnerAttestation.dockerEngineId ||
    value.quiescenceReceipt.engineClosureSha256 !== value.runnerAttestation.engineClosureSha256 ||
    value.quiescenceReceipt.initialQuiescenceReceiptSha256 !== value.initialQuiescenceReceiptSha256 ||
    value.quiescenceReceipt.backupEpochId !== value.backupEpochId ||
    value.quiescenceReceipt.databaseBackupManifestSha256 !== value.databaseBackupManifestSha256 ||
    value.quiescenceReceipt.mediaBackupManifestSha256 !== value.mediaBackupManifestSha256 ||
    value.quiescenceReceipt.mediaRoot !== value.mediaBackupManifest.mediaRoot ||
    value.runtimeStateSha256 !== canonicalSha256([...value.quiescenceReceipt.runtime].sort((left, right) =>
      compareUtf8(left.service, right.service))) ||
    Date.parse(value.capturedAt) < Date.parse(value.quiescenceReceipt.issuedAt) ||
    Date.parse(value.capturedAt) > Date.parse(value.quiescenceReceipt.expiresAt) ||
    runtimeIdentitySha256(value.initialQuiescenceReceipt) !== runtimeIdentitySha256(value.quiescenceReceipt) ||
    Date.parse(value.databaseBackupManifest.capturedAt) < Date.parse(value.initialQuiescenceReceipt.issuedAt) ||
    Date.parse(value.mediaBackupManifest.capturedAt) < Date.parse(value.initialQuiescenceReceipt.issuedAt) ||
    Date.parse(value.databaseBackupManifest.capturedAt) > Date.parse(value.quiescenceReceipt.issuedAt) ||
    Date.parse(value.mediaBackupManifest.capturedAt) > Date.parse(value.quiescenceReceipt.issuedAt) ||
    Date.parse(value.databaseBackupManifest.capturedAt) > Date.parse(value.capturedAt) ||
    Date.parse(value.mediaBackupManifest.capturedAt) > Date.parse(value.capturedAt) ||
    (value.status === "READY" && (
      value.plan === null || value.planSha256 !== canonicalSha256(value.plan) ||
      value.plan.runId !== value.runId ||
      value.plan.capturedAt !== value.capturedAt ||
      value.plan.sourceCommit !== value.sourceCommit ||
      value.plan.planConfigSha256 !== value.planConfigSha256 ||
      value.plan.runnerReleaseManifestSha256 !== value.runnerReleaseManifestSha256 ||
      value.plan.databaseManifestSha256 !== value.databaseManifestSha256 ||
      value.plan.fullDatabaseManifestSha256 !== value.fullDatabaseManifestSha256 ||
      value.plan.storageManifestSha256 !== value.storageManifestSha256 ||
      value.plan.backupEpochId !== value.backupEpochId ||
      value.plan.databaseBackupManifestSha256 !== value.databaseBackupManifestSha256 ||
      value.plan.mediaBackupManifestSha256 !== value.mediaBackupManifestSha256 ||
      value.plan.platformBuildManifestSha256 !== value.platformBuildManifestSha256 ||
      value.plan.operatorImageId !== value.operatorImageId ||
      value.plan.runnerAttestationSha256 !== value.runnerAttestationSha256 ||
      value.plan.quiescenceReceiptSha256 !== value.quiescenceReceiptSha256 ||
      value.plan.runtimeStateSha256 !== value.runtimeStateSha256 ||
      value.plan.pixelDecoderSha256 !== value.pixelDecoderSha256 ||
      value.findings.length !== 0
    )) ||
    (value.status === "BLOCKED" && (
      value.plan !== null || value.planSha256 !== null || value.findings.length === 0
    ))
  ) throw new Error("reconciliation bundle binding is invalid");
  DatabaseManifestSchema.parse(value.databaseManifest);
  const directoryPaths = value.storageManifest.directories.map((entry) => entry.path);
  const filePaths = value.storageManifest.files.map((entry) => entry.path);
  if (
    new Set(directoryPaths).size !== directoryPaths.length ||
    new Set(filePaths).size !== filePaths.length ||
    canonicalJson(directoryPaths) !== canonicalJson([...directoryPaths].sort(compareUtf8)) ||
    canonicalJson(filePaths) !== canonicalJson([...filePaths].sort(compareUtf8))
  ) throw new Error("storage manifest paths are duplicated or unsorted");
  const candidateDigests = new Set<string>();
  const orderedCandidateDigests = (value.plan?.quarantineCandidates ?? []).map(
    (candidate) => candidate.sha256,
  );
  if (canonicalJson(orderedCandidateDigests) !== canonicalJson([...orderedCandidateDigests].sort(compareUtf8))) {
    throw new Error("reconciliation candidates are not sorted");
  }
  for (const candidate of value.plan?.quarantineCandidates ?? []) {
    if (candidateDigests.has(candidate.sha256) ||
        candidate.sourceObjectKey !== `catalog/sha256/${candidate.sha256.slice(0, 2)}/${candidate.sha256}` ||
        candidate.quarantineObjectKey !==
          `catalog-quarantine/${value.runId}/sha256/${candidate.sha256.slice(0, 2)}/${candidate.sha256}`) {
      throw new Error("reconciliation candidate path or uniqueness binding is invalid");
    }
    candidateDigests.add(candidate.sha256);
  }
}

function storageScanOptions(config: CatalogMediaReconciliationConfig): StorageScanOptions {
  return {
    maximumObjectBytes: config.maximumObjectBytes,
    maximumPixels: config.maximumPixels,
    expectedPixelDecoderSha256: config.expectedPixelDecoderSha256,
    expectedMediaUid: config.expectedMediaUid,
    expectedMediaGid: config.expectedMediaGid,
  };
}

function runtimeIdentitySha256(receipt: { runtime: QuiescenceReceipt["runtime"] }): string {
  return canonicalSha256(receipt.runtime.map(({ observedAt: _observedAt, ...identity }) => identity)
    .sort((left, right) => compareUtf8(left.service, right.service)));
}

function withoutRunLedger(manifest: DatabaseManifest, runId: string): DatabaseManifest {
  return {
    ...manifest,
    reconciliationRuns: manifest.reconciliationRuns.filter((row) => row.id !== runId),
    quarantineEvents: manifest.quarantineEvents.filter((row) => row.runId !== runId),
  };
}

function fullDatabaseMatchesForApply(
  current: FullDatabaseManifest,
  baseline: FullDatabaseManifest,
  currentDomain: DatabaseManifest,
  runId: string,
): boolean {
  const baselineAuditSequence = auditEventsSequenceState(baseline);
  const currentAuditSequence = auditEventsSequenceState(current);
  if (!baselineAuditSequence || !currentAuditSequence ||
      !auditSequenceAdvancesMonotonically(baselineAuditSequence, currentAuditSequence)) return false;
  const operationalIds = [
    ...currentDomain.reconciliationRuns.filter((row) => row.id === runId).map((row) => row.auditEventId),
    ...currentDomain.quarantineEvents.filter((row) => row.runId === runId).map((row) => row.auditEventId),
  ].map(BigInt);
  const baselineAllocated = lastAllocatedSequenceValue(baselineAuditSequence);
  const currentAllocated = lastAllocatedSequenceValue(currentAuditSequence);
  if (new Set(operationalIds.map(String)).size !== operationalIds.length || operationalIds.some(
    (id) => id <= baselineAllocated || id > currentAllocated,
  )) return false;
  const normalized: FullDatabaseManifest = {
    ...current,
    reconciliationAuditEvents: current.reconciliationAuditEvents.filter((entry) =>
      !operationalIds.some((id) => id.toString() === entry.id)),
    sequences: current.sequences.map((entry) =>
      entry.ownedBy === "audit.events.id" ? baselineAuditSequence : entry),
  };
  return canonicalJson(normalized) === canonicalJson(baseline);
}

function auditEventsSequenceState(manifest: FullDatabaseManifest): DatabaseSequenceState | null {
  const matches = manifest.sequences.filter((entry) => entry.ownedBy === "audit.events.id");
  return matches.length === 1 ? matches[0]! : null;
}

function auditSequenceAdvancesMonotonically(
  baseline: DatabaseSequenceState,
  current: DatabaseSequenceState,
): boolean {
  const { lastValue: _baselineLast, isCalled: _baselineCalled, ...baselineDefinition } = baseline;
  const { lastValue: _currentLast, isCalled: _currentCalled, ...currentDefinition } = current;
  if (canonicalJson(baselineDefinition) !== canonicalJson(currentDefinition) ||
      baseline.incrementBy !== "1" || baseline.cacheSize !== "1" || baseline.cycles ||
      current.incrementBy !== "1" || current.cacheSize !== "1" || current.cycles) return false;
  if (!baseline.isCalled && !current.isCalled) return current.lastValue === baseline.lastValue;
  if (baseline.isCalled && !current.isCalled) return false;
  return BigInt(current.lastValue) >= BigInt(baseline.lastValue);
}

function lastAllocatedSequenceValue(sequence: DatabaseSequenceState): bigint {
  return BigInt(sequence.lastValue) - (sequence.isCalled ? 0n : BigInt(sequence.incrementBy));
}

function requireAuditEventsSequenceState(
  manifest: FullDatabaseManifest,
  description: string,
): DatabaseSequenceState {
  const state = auditEventsSequenceState(manifest);
  if (!state) throw new Error(`${description} lacks one exact audit.events.id sequence`);
  return state;
}

function normalizedManifestForPlan(
  current: StorageManifest,
  original: StorageManifest,
  candidates: QuarantineCandidate[],
): StorageManifest {
  const originalDirectories = new Set(original.directories.map((entry) => entry.path));
  const candidateDestinations = new Map(candidates.map((candidate) => [candidate.quarantineObjectKey, candidate]));
  const normalizedFiles = current.files.map((entry) => {
    const candidate = candidateDestinations.get(entry.path);
    return candidate ? { ...entry, path: candidate.sourceObjectKey } : entry;
  });
  const filesByPath = new Map<string, StorageFileEntry>();
  for (const entry of normalizedFiles) {
    const existing = filesByPath.get(entry.path);
    if (existing && canonicalJson(existing) !== canonicalJson(entry)) {
      throw new Error("dual-link crash recovery paths do not describe the same planned object");
    }
    filesByPath.set(entry.path, entry);
  }
  const files = [...filesByPath.values()];
  const allowedNewDirectories = new Set<string>();
  for (const candidate of candidates) {
    let cursor = dirname(candidate.quarantineObjectKey);
    while (cursor !== "." && cursor !== "") {
      allowedNewDirectories.add(cursor);
      cursor = dirname(cursor);
    }
  }
  const directories = current.directories.filter((entry) =>
    originalDirectories.has(entry.path) || !allowedNewDirectories.has(entry.path)
  );
  files.sort((left, right) => compareUtf8(left.path, right.path));
  directories.sort((left, right) => compareUtf8(left.path, right.path));
  return { schemaVersion: 1, directories, files };
}

async function ensurePrivateDirectory(path: string, rootDevice: bigint): Promise<void> {
  try {
    await mkdir(path, { mode: 0o700 });
  } catch (error) {
    if (errorCode(error) !== "EEXIST") throw error;
  }
  const stat = await lstat(path, { bigint: true });
  const currentUid = process.getuid?.();
  const currentGid = process.getgid?.();
  if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o777n) !== 0o700n ||
      stat.dev !== rootDevice || (currentUid !== undefined && stat.uid !== BigInt(currentUid)) ||
      (currentGid !== undefined && stat.gid !== BigInt(currentGid))) {
    throw new Error(`quarantine directory contract failed: ${path}`);
  }
  await syncDirectory(dirname(path));
}

async function prepareQuarantineParent(root: string, candidate: QuarantineCandidate, rootDevice: bigint): Promise<string> {
  const segments = dirname(candidate.quarantineObjectKey).split("/");
  let cursor = root;
  for (const segment of segments) {
    cursor = join(cursor, segment);
    await ensurePrivateDirectory(cursor, rootDevice);
  }
  return cursor;
}

async function moveNoReplace(
  root: string,
  candidate: QuarantineCandidate,
  rootDevice: bigint,
): Promise<void> {
  const source = resolveStorageKey(root, candidate.sourceObjectKey);
  const destination = resolveStorageKey(root, candidate.quarantineObjectKey);
  const destinationParent = await prepareQuarantineParent(root, candidate, rootDevice);
  const sourceStat = await lstat(source, { bigint: true });
  const currentUid = process.getuid?.();
  const currentGid = process.getgid?.();
  if (!sourceStat.isFile() || sourceStat.isSymbolicLink() || sourceStat.dev !== rootDevice ||
      (sourceStat.mode & 0o777n) !== 0o600n || sourceStat.nlink !== 1n ||
      sourceStat.size !== BigInt(candidate.byteSize) ||
      (currentUid !== undefined && sourceStat.uid !== BigInt(currentUid)) ||
      (currentGid !== undefined && sourceStat.gid !== BigInt(currentGid))) {
    throw new Error(`quarantine source contract failed: ${candidate.sourceObjectKey}`);
  }
  const bytes = await readPrivateFile(source, candidate.byteSize);
  if (digest(bytes) !== candidate.sha256) throw new Error("quarantine source digest changed");
  if (await pathExists(destination)) throw new Error("quarantine destination already exists");
  const parentStat = await lstat(destinationParent, { bigint: true });
  if (parentStat.dev !== sourceStat.dev) throw new Error("quarantine move crosses filesystems");
  await link(source, destination);
  await syncDirectory(destinationParent);
  const destinationStat = await lstat(destination, { bigint: true });
  if (destinationStat.dev !== sourceStat.dev || destinationStat.ino !== sourceStat.ino || destinationStat.nlink !== 2n) {
    throw new Error("quarantine no-overwrite link did not bind the source inode");
  }
  await unlink(source);
  await syncDirectory(dirname(source));
  const stable = await readPrivateFile(destination, candidate.byteSize);
  if (digest(stable) !== candidate.sha256) throw new Error("quarantine destination verification failed");
}

async function resumeDualLink(
  root: string,
  candidate: QuarantineCandidate,
): Promise<boolean> {
  const source = resolveStorageKey(root, candidate.sourceObjectKey);
  const destination = resolveStorageKey(root, candidate.quarantineObjectKey);
  const [sourceStat, destinationStat] = await Promise.all([
    lstat(source, { bigint: true }).catch(() => undefined),
    lstat(destination, { bigint: true }).catch(() => undefined),
  ]);
  if (!sourceStat || !destinationStat) return false;
  if (!sourceStat.isFile() || !destinationStat.isFile() ||
      sourceStat.dev !== destinationStat.dev || sourceStat.ino !== destinationStat.ino ||
      sourceStat.nlink !== 2n || destinationStat.nlink !== 2n) {
    throw new Error("both quarantine paths exist but are not the same crash-recovery inode");
  }
  const handle = await open(destination, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
  let bytes: Buffer;
  try {
    bytes = await handle.readFile();
  } finally {
    await handle.close();
  }
  if (bytes.length !== candidate.byteSize || digest(bytes) !== candidate.sha256) {
    throw new Error("dual-link quarantine recovery digest mismatch");
  }
  await unlink(source);
  await syncDirectory(dirname(source));
  return true;
}

export async function applyReconciliationBundle(
  config: CatalogMediaReconciliationConfig,
  database: ReconciliationDatabase,
  bundle: ReconciliationBundle,
  reviewedPlanSha256: string,
  now: () => Date = () => new Date(),
  runtimeIdentity?: () => RunnerRuntimeIdentity,
  publicationCheckpoint: (stage: ApplyReceiptPublicationStage) => void | Promise<void> = () => undefined,
): Promise<{
  moved: number;
  resumed: number;
  alreadyMoved: number;
  applyReceiptSha256: string;
  applyReceiptFile: string;
}> {
  ReconciliationBundleSchema.parse(bundle);
  assertBundleBindings(bundle);
  if (bundle.status !== "READY" || !bundle.plan || !bundle.planSha256) {
    throw new Error("only a READY reconciliation bundle can be applied");
  }
  const readyBundle = bundle as ReadyReconciliationBundle;
  if (!SHA256.test(reviewedPlanSha256) || reviewedPlanSha256 !== bundle.planSha256) {
    throw new Error("apply requires the exact reviewed plan SHA-256");
  }
  if (config.sourceCommit !== bundle.sourceCommit || config.sourceCommit !== bundle.plan.sourceCommit) {
    throw new Error("configured, bundled, and planned source commits differ");
  }
  if (config.expectedPixelDecoderSha256 !== bundle.pixelDecoderSha256 ||
      config.expectedPixelDecoderSha256 !== bundle.plan.pixelDecoderSha256) {
    throw new Error("configured, bundled, and planned pixel decoders differ");
  }
  if (config.planFile === config.mediaRoot || config.planFile.startsWith(`${config.mediaRoot}/`)) {
    throw new Error("plan file must be outside the media root");
  }
  const [backups, build] = await Promise.all([
    readBackupManifests(config),
    readPlatformBuildManifest(config),
  ]);
  const applyRunnerRelease = await readRunnerReleaseManifest(config, "APPLY", build);
  if (backups.databaseSha256 !== bundle.databaseBackupManifestSha256 ||
      backups.mediaSha256 !== bundle.mediaBackupManifestSha256 ||
      canonicalJson(backups.database) !== canonicalJson(bundle.databaseBackupManifest) ||
      canonicalJson(backups.media) !== canonicalJson(bundle.mediaBackupManifest) ||
      build.manifestSha256 !== bundle.platformBuildManifestSha256 ||
      build.operatorImageId !== bundle.operatorImageId ||
      canonicalJson(build.manifest) !== canonicalJson(bundle.platformBuildManifest)) {
    throw new Error("apply backup or clean-build manifests differ from the reviewed bundle");
  }
  const applyQuiescence = await assertQuiescenceReceipt(config.quiescenceReceiptFile, {
    operation: "APPLY",
    runId: bundle.runId,
    planSha256: bundle.planSha256,
    mediaRoot: config.mediaRoot,
    sourceCommit: config.sourceCommit,
    backupEpochId: bundle.backupEpochId,
    databaseBackupManifestSha256: bundle.databaseBackupManifestSha256,
    mediaBackupManifestSha256: bundle.mediaBackupManifestSha256,
    initialReceiptPath: config.initialQuiescenceReceiptFile,
    expectedConfigSha256: canonicalSha256(config),
    expectedDockerEngineId: config.expectedDockerEngineId,
  }, now);
  const applyRunner = await assertRunnerAttestation(config.runnerAttestationFile, {
    operation: "APPLY",
    runId: bundle.runId,
    planSha256: bundle.planSha256,
    sourceCommit: bundle.sourceCommit,
    expectedRunnerReleaseManifestSha256: applyRunnerRelease.manifestSha256,
    expectedEngineClosureSha256: applyQuiescence.receipt.engineClosureSha256,
    platformBuildManifestSha256: bundle.platformBuildManifestSha256,
    operatorImageId: bundle.operatorImageId,
    ...runnerMountBinding(config, backups, "APPLY"),
  }, now, runtimeIdentity);
  if (runtimeIdentitySha256(applyQuiescence.receipt) !== runtimeIdentitySha256(bundle.quiescenceReceipt)) {
    throw new Error("apply quiescence does not identify the exact runtimes stopped for planning");
  }
  const release = await database.acquireGlobalLock();
  try {
    // A receipt is terminal authority. Inspect it under the global lock before
    // recordPlan, REQUESTED, or any filesystem mutation can occur.
    const existingReceipt = await readApplyExecutionReceiptIfPresent(config.applyReceiptFile);
    const pendingReceipt = existingReceipt
      ? null
      : await readRecoverableApplyReceiptPending(config.applyReceiptFile);
    const terminalReceipt = existingReceipt ?? pendingReceipt;
    const [rawCurrentDatabase, currentFullDatabase, currentStorage] = await Promise.all([
      database.captureManifest(),
      database.captureFullManifest(),
      scanStorageRoot(config.mediaRoot, storageScanOptions(config)),
    ]);
    const currentDatabase = withoutRunLedger(rawCurrentDatabase, bundle.runId);
    if (canonicalSha256(currentDatabase) !== bundle.databaseManifestSha256 ||
        canonicalJson(currentDatabase) !== canonicalJson(bundle.databaseManifest) ||
        !fullDatabaseMatchesForApply(currentFullDatabase, bundle.fullDatabaseManifest, rawCurrentDatabase, bundle.runId)) {
      throw new Error("database manifest changed after planning");
    }
    const preApplyAuditEventsSequenceState = requireAuditEventsSequenceState(
      currentFullDatabase,
      "pre-apply database manifest",
    );
    const recorded = await database.readRecordedPlan(bundle.runId);
    const events = new Map<string, QuarantineEventState>();
    for (const candidate of bundle.plan.quarantineCandidates) {
      events.set(candidate.sha256, await database.readEventState(bundle.runId, candidate.sha256));
    }
    const normalized = normalizedManifestForPlan(
      currentStorage.manifest,
      bundle.storageManifest,
      bundle.plan.quarantineCandidates.filter((candidate) => {
        const state = events.get(candidate.sha256)!;
        return state.requested;
      }),
    );
    if (canonicalJson(normalized) !== canonicalJson(bundle.storageManifest)) {
      throw new Error(terminalReceipt
        ? "pre-existing apply receipt does not match the exact terminal storage state"
        : "storage manifest changed after planning outside resumable quarantine moves");
    }
    if (terminalReceipt) {
      if (!recorded || recorded.planSha256 !== bundle.planSha256 ||
          canonicalJson(recorded.plan) !== canonicalJson(bundle.plan)) {
        throw new Error("pre-existing apply receipt lacks its exact recorded reconciliation plan");
      }
      const movedObjects = await collectTerminalMovedObjects(readyBundle, currentStorage, database);
      assertExistingApplyExecutionReceipt(
        terminalReceipt,
        readyBundle,
        rawCurrentDatabase,
        currentFullDatabase,
        currentStorage.manifest,
        movedObjects,
      );
      if (existingReceipt) {
        await cleanupLinkedApplyReceiptPending(config.applyReceiptFile);
      } else {
        await publishApplyExecutionReceipt(
          config.applyReceiptFile,
          terminalReceipt,
          publicationCheckpoint,
        );
      }
      return {
        moved: 0,
        resumed: 0,
        alreadyMoved: bundle.plan.quarantineCandidates.length,
        applyReceiptSha256: canonicalSha256(terminalReceipt),
        applyReceiptFile: config.applyReceiptFile,
      };
    }
    if (recorded) {
      if (recorded.planSha256 !== bundle.planSha256 || canonicalJson(recorded.plan) !== canonicalJson(bundle.plan)) {
        throw new Error("recorded reconciliation plan conflicts with the evidence file");
      }
    } else {
      await database.recordPlan(bundle.plan);
    }

    let moved = 0;
    let resumed = 0;
    let alreadyMoved = 0;
    for (const candidate of bundle.plan.quarantineCandidates) {
      let state = await database.readEventState(bundle.runId, candidate.sha256);
      const source = resolveStorageKey(config.mediaRoot, candidate.sourceObjectKey);
      const destination = resolveStorageKey(config.mediaRoot, candidate.quarantineObjectKey);
      let sourceExists = await pathExists(source);
      let destinationExists = await pathExists(destination);
      if (state.moved) {
        if (sourceExists || !destinationExists) throw new Error("MOVED event conflicts with storage state");
        await assertCandidateDestination(destination, candidate);
        alreadyMoved += 1;
        continue;
      }
      if (!state.requested) {
        if (!sourceExists || destinationExists) throw new Error("unrequested candidate is not at its source path");
        await database.recordEvent(bundle.runId, candidate.sha256, "REQUESTED");
        state = {
          requested: true,
          moved: false,
          moveEvidence: null,
          moveEvidenceSha256: null,
        };
      }
      await database.finalizeMove(bundle.runId, candidate.sha256, async () => {
        if (sourceExists && destinationExists) {
          if (await resumeDualLink(config.mediaRoot, candidate)) resumed += 1;
        } else if (sourceExists && !destinationExists) {
          await moveNoReplace(config.mediaRoot, candidate, currentStorage.rootDevice);
          moved += 1;
        } else if (!sourceExists && destinationExists) {
          await assertCandidateDestination(destination, candidate);
          resumed += 1;
        } else {
          throw new Error("requested quarantine candidate is absent from both exact paths");
        }
        sourceExists = await pathExists(source);
        destinationExists = await pathExists(destination);
        if (sourceExists || !destinationExists) {
          throw new Error("quarantine move did not reach its terminal path state");
        }
        return captureMoveEvidence(
          config,
          bundle,
          candidate,
          currentStorage.rootDevice,
          destination,
          applyQuiescence.receiptSha256,
          applyRunner.attestationSha256,
          applyRunnerRelease.manifestSha256,
          now,
        );
      });
    }
    const [postDatabase, postFullDatabase, postStorage] = await Promise.all([
      database.captureManifest(),
      database.captureFullManifest(),
      scanStorageRoot(config.mediaRoot, storageScanOptions(config)),
    ]);
    const normalizedPostStorage = normalizedManifestForPlan(
      postStorage.manifest,
      bundle.storageManifest,
      bundle.plan.quarantineCandidates,
    );
    const normalizedPostDatabase = withoutRunLedger(postDatabase, bundle.runId);
    if (canonicalJson(normalizedPostStorage) !== canonicalJson(bundle.storageManifest) ||
        canonicalJson(normalizedPostDatabase) !== canonicalJson(bundle.databaseManifest) ||
        !fullDatabaseMatchesForApply(postFullDatabase, bundle.fullDatabaseManifest, postDatabase, bundle.runId)) {
      throw new Error("post-apply database/media manifests do not normalize to the reviewed pre-apply state");
    }
    const movedObjects = await collectTerminalMovedObjects(readyBundle, postStorage, database);
    const postApplyAuditEventsSequenceState = requireAuditEventsSequenceState(
      postFullDatabase,
      "post-apply database manifest",
    );
    const receiptStatic = {
      schemaVersion: 1 as const,
      status: "APPLIED_VERIFIED" as const,
      releaseAuthorizationStatus: "BLOCKED_RESTORE_EXECUTOR_REQUIRED" as const,
      runId: bundle.runId,
      planSha256: bundle.planSha256,
      sourceCommit: bundle.sourceCommit,
      operationConfigSha256: canonicalSha256(config),
      planningRunnerReleaseManifestSha256: bundle.runnerReleaseManifestSha256,
      preApplyDatabaseManifestSha256: bundle.databaseManifestSha256,
      preApplyFullDatabaseManifestSha256: bundle.fullDatabaseManifestSha256,
      preApplyStorageManifestSha256: bundle.storageManifestSha256,
      preApplyAuditEventsSequenceState,
      postApplyDatabaseManifestSha256: canonicalSha256(postDatabase),
      postApplyFullDatabaseManifestSha256: canonicalSha256(postFullDatabase),
      postApplyStorageManifestSha256: canonicalSha256(postStorage.manifest),
      postApplyAuditEventsSequenceState,
      movedObjects,
    };
    const receipt = ApplyExecutionReceiptSchema.parse({
      ...receiptStatic,
      finalizationRunnerReleaseManifestSha256: applyRunnerRelease.manifestSha256,
      finalizationRunnerAttestationSha256: applyRunner.attestationSha256,
      finalizationQuiescenceReceiptSha256: applyQuiescence.receiptSha256,
      completedAt: now().toISOString(),
    });
    assertApplyExecutionReceiptBindings(receipt, receiptStatic);
    await publishApplyExecutionReceipt(config.applyReceiptFile, receipt, publicationCheckpoint);
    return {
      moved,
      resumed,
      alreadyMoved,
      applyReceiptSha256: canonicalSha256(receipt),
      applyReceiptFile: config.applyReceiptFile,
    };
  } finally {
    await release();
  }
}

export type ApplyReceiptPublicationStage =
  | "PENDING_SYNCED"
  | "RECOVERED_PENDING_RESYNCED"
  | "FINAL_LINKED"
  | "FINAL_DIRECTORY_SYNCED";

async function readApplyExecutionReceiptIfPresent(
  path: string,
): Promise<ApplyExecutionReceipt | null> {
  let finalStat;
  try {
    finalStat = await lstat(path, { bigint: true });
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  }
  await assertPrivateDirectoryForCurrentUser(dirname(path));
  const pendingPath = applyReceiptPendingPath(path);
  const pendingStat = await lstat(pendingPath, { bigint: true }).catch((error: unknown) => {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  });
  if (pendingStat) {
    if (!finalStat.isFile() || finalStat.isSymbolicLink() || !pendingStat.isFile() ||
        pendingStat.isSymbolicLink() || finalStat.dev !== pendingStat.dev ||
        finalStat.ino !== pendingStat.ino || finalStat.nlink !== 2n || pendingStat.nlink !== 2n) {
      throw new Error("final and pending apply receipts are not the same exact publication inode");
    }
    return readCanonicalJsonFile(path, ApplyExecutionReceiptSchema, MAX_PLAN_BYTES, [2n]);
  }
  return readCanonicalJsonFile(path, ApplyExecutionReceiptSchema, MAX_PLAN_BYTES);
}

function applyReceiptPendingPath(path: string): string {
  return `${path}.pending`;
}

function fileIdentity(stat: BigIntStats): string {
  return [stat.dev, stat.ino, stat.size, stat.mode, stat.uid, stat.gid, stat.nlink,
    stat.mtimeNs, stat.ctimeNs].join(":");
}

async function readRecoverableApplyReceiptPending(
  finalPath: string,
): Promise<ApplyExecutionReceipt | null> {
  const pendingPath = applyReceiptPendingPath(finalPath);
  const stat = await lstat(pendingPath, { bigint: true }).catch((error: unknown) => {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  });
  if (!stat) return null;
  const currentUid = process.getuid?.();
  const currentGid = process.getgid?.();
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n ||
      (stat.mode & 0o777n) !== 0o600n ||
      (currentUid !== undefined && stat.uid !== BigInt(currentUid)) ||
      (currentGid !== undefined && stat.gid !== BigInt(currentGid))) {
    throw new Error("pending apply receipt violates its private publication contract");
  }
  let bytes: Buffer;
  try {
    bytes = await readPrivateFile(pendingPath, MAX_PLAN_BYTES);
  } catch (error) {
    const current = await lstat(pendingPath, { bigint: true });
    if (fileIdentity(current) !== fileIdentity(stat)) throw error;
    await unlink(pendingPath);
    await syncDirectory(dirname(finalPath));
    return null;
  }
  let value: unknown;
  try {
    value = JSON.parse(bytes.toString("utf8")) as unknown;
  } catch {
    const current = await lstat(pendingPath, { bigint: true });
    if (fileIdentity(current) !== fileIdentity(stat)) {
      throw new Error("partial pending apply receipt changed during recovery");
    }
    await unlink(pendingPath);
    await syncDirectory(dirname(finalPath));
    return null;
  }
  if (!bytes.equals(Buffer.from(`${canonicalJson(value)}\n`, "utf8"))) {
    throw new Error("pending apply receipt is complete but non-canonical");
  }
  const parsed = ApplyExecutionReceiptSchema.safeParse(value);
  if (!parsed.success) throw new Error("pending apply receipt is a conflicting canonical document");
  return parsed.data;
}

async function publishApplyExecutionReceipt(
  finalPath: string,
  receipt: ApplyExecutionReceipt,
  checkpoint: (stage: ApplyReceiptPublicationStage) => void | Promise<void>,
): Promise<void> {
  const pendingPath = applyReceiptPendingPath(finalPath);
  const canonicalBytes = Buffer.from(`${canonicalJson(receipt)}\n`, "utf8");
  const pendingExists = await pathExists(pendingPath);
  if (!pendingExists) {
    const handle = await open(
      pendingPath,
      fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW,
      0o600,
    );
    try {
      await handle.writeFile(canonicalBytes);
      await handle.chmod(0o600);
      await handle.sync();
      const stat = await handle.stat({ bigint: true });
      const currentUid = process.getuid?.();
      const currentGid = process.getgid?.();
      if (!stat.isFile() || stat.nlink !== 1n || (stat.mode & 0o777n) !== 0o600n ||
          (currentUid !== undefined && stat.uid !== BigInt(currentUid)) ||
          (currentGid !== undefined && stat.gid !== BigInt(currentGid))) {
        throw new Error("pending apply receipt failed its final descriptor contract");
      }
    } finally {
      await handle.close();
    }
    await syncDirectory(dirname(finalPath));
    await checkpoint("PENDING_SYNCED");
  } else {
    const handle = await open(pendingPath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
    try {
      const before = await handle.stat({ bigint: true });
      const bytes = await handle.readFile();
      const currentUid = process.getuid?.();
      const currentGid = process.getgid?.();
      if (!before.isFile() || before.nlink !== 1n || (before.mode & 0o777n) !== 0o600n ||
          (currentUid !== undefined && before.uid !== BigInt(currentUid)) ||
          (currentGid !== undefined && before.gid !== BigInt(currentGid)) ||
          !bytes.equals(canonicalBytes)) {
        throw new Error("pending apply receipt conflicts with the terminal receipt");
      }
      await handle.sync();
      const after = await handle.stat({ bigint: true });
      if (fileIdentity(before) !== fileIdentity(after)) {
        throw new Error("pending apply receipt changed while it was re-synced");
      }
    } finally {
      await handle.close();
    }
    await syncDirectory(dirname(finalPath));
    await checkpoint("RECOVERED_PENDING_RESYNCED");
  }
  await link(pendingPath, finalPath);
  await checkpoint("FINAL_LINKED");
  await syncDirectory(dirname(finalPath));
  await checkpoint("FINAL_DIRECTORY_SYNCED");
  const [pendingStat, finalStat] = await Promise.all([
    lstat(pendingPath, { bigint: true }),
    lstat(finalPath, { bigint: true }),
  ]);
  if (pendingStat.dev !== finalStat.dev || pendingStat.ino !== finalStat.ino ||
      pendingStat.nlink !== 2n || finalStat.nlink !== 2n ||
      canonicalJson(await readCanonicalJsonFile(
        finalPath,
        ApplyExecutionReceiptSchema,
        MAX_PLAN_BYTES,
        [2n],
      )) !== canonicalJson(receipt)) {
    throw new Error("final apply receipt publication did not preserve the complete pending inode");
  }
  await unlink(pendingPath);
  await syncDirectory(dirname(finalPath));
  if (canonicalJson(await readCanonicalJsonFile(
    finalPath,
    ApplyExecutionReceiptSchema,
    MAX_PLAN_BYTES,
  )) !== canonicalJson(receipt)) {
    throw new Error("final apply receipt changed while its pending link was removed");
  }
}

async function cleanupLinkedApplyReceiptPending(finalPath: string): Promise<void> {
  const pendingPath = applyReceiptPendingPath(finalPath);
  const pendingStat = await lstat(pendingPath, { bigint: true }).catch((error: unknown) => {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  });
  if (!pendingStat) return;
  const finalStat = await lstat(finalPath, { bigint: true });
  if (!pendingStat.isFile() || pendingStat.isSymbolicLink() || !finalStat.isFile() ||
      finalStat.isSymbolicLink() || pendingStat.dev !== finalStat.dev ||
      pendingStat.ino !== finalStat.ino || pendingStat.nlink !== 2n || finalStat.nlink !== 2n) {
    throw new Error("cannot clean a pending apply receipt that is not the final receipt inode");
  }
  await unlink(pendingPath);
  await syncDirectory(dirname(finalPath));
  const stableFinal = await lstat(finalPath, { bigint: true });
  if (stableFinal.dev !== finalStat.dev || stableFinal.ino !== finalStat.ino || stableFinal.nlink !== 1n) {
    throw new Error("final apply receipt did not stabilize after pending-link cleanup");
  }
}

type ReadyReconciliationBundle = ReconciliationBundle & {
  status: "READY";
  plan: LedgerPlan;
  planSha256: string;
};

async function collectTerminalMovedObjects(
  bundle: ReadyReconciliationBundle,
  storage: StorageScan,
  database: ReconciliationDatabase,
): Promise<ApplyExecutionReceipt["movedObjects"]> {
  const movedObjects: ApplyExecutionReceipt["movedObjects"] = [];
  for (const candidate of bundle.plan.quarantineCandidates) {
    const state = await database.readEventState(bundle.runId, candidate.sha256);
    const evidence = state.moveEvidence === null ? null : MoveEvidenceSchema.parse(state.moveEvidence);
    const physical = storage.parsed.quarantineObjects.get(`${bundle.runId}:${candidate.sha256}`);
    if (!state.requested || !state.moved || !evidence ||
        state.moveEvidenceSha256 !== canonicalSha256(evidence) ||
        evidence.runId !== bundle.runId || evidence.planSha256 !== bundle.planSha256 ||
        evidence.objectSha256 !== candidate.sha256 ||
        evidence.sourceObjectKey !== candidate.sourceObjectKey ||
        evidence.quarantineObjectKey !== candidate.quarantineObjectKey ||
        evidence.mediaRootDevice !== storage.rootDevice.toString() ||
        evidence.destinationDevice !== physical?.device || evidence.destinationInode !== physical.inode ||
        evidence.destinationUid !== physical.uid || evidence.destinationGid !== physical.gid ||
        evidence.destinationLinkCount !== physical.linkCount ||
        evidence.destinationByteSize !== physical.byteSize ||
        evidence.destinationSha256 !== physical.sha256 ||
        storage.parsed.catalogObjects.has(candidate.sha256)) {
      throw new Error("terminal MOVED event lacks its exact post-apply filesystem receipt");
    }
    movedObjects.push({
      objectSha256: candidate.sha256,
      moveEvidence: evidence,
      moveEvidenceSha256: state.moveEvidenceSha256,
    });
  }
  return movedObjects.sort((left, right) => compareUtf8(left.objectSha256, right.objectSha256));
}

function assertExistingApplyExecutionReceipt(
  receipt: ApplyExecutionReceipt,
  bundle: ReadyReconciliationBundle,
  currentDatabase: DatabaseManifest,
  currentFullDatabase: FullDatabaseManifest,
  currentStorage: StorageManifest,
  movedObjects: ApplyExecutionReceipt["movedObjects"],
): void {
  const reviewedAuditSequence = requireAuditEventsSequenceState(
    bundle.fullDatabaseManifest,
    "reviewed full database manifest",
  );
  const currentAuditSequence = requireAuditEventsSequenceState(
    currentFullDatabase,
    "terminal full database manifest",
  );
  if (!auditSequenceAdvancesMonotonically(
    reviewedAuditSequence,
    receipt.preApplyAuditEventsSequenceState,
  ) || !auditSequenceAdvancesMonotonically(
    receipt.preApplyAuditEventsSequenceState,
    receipt.postApplyAuditEventsSequenceState,
  ) || canonicalJson(receipt.postApplyAuditEventsSequenceState) !== canonicalJson(currentAuditSequence)) {
    throw new Error("pre-existing apply receipt has an impossible or stale audit sequence history");
  }
  const expected = {
    schemaVersion: 1 as const,
    status: "APPLIED_VERIFIED" as const,
    releaseAuthorizationStatus: "BLOCKED_RESTORE_EXECUTOR_REQUIRED" as const,
    runId: bundle.runId,
    planSha256: bundle.planSha256,
    sourceCommit: bundle.sourceCommit,
    // Historical terminal authority is intentionally not rebound to this
    // retry's fresh APPLY config/evidence.
    operationConfigSha256: receipt.operationConfigSha256,
    planningRunnerReleaseManifestSha256: bundle.runnerReleaseManifestSha256,
    preApplyDatabaseManifestSha256: bundle.databaseManifestSha256,
    preApplyFullDatabaseManifestSha256: bundle.fullDatabaseManifestSha256,
    preApplyStorageManifestSha256: bundle.storageManifestSha256,
    preApplyAuditEventsSequenceState: receipt.preApplyAuditEventsSequenceState,
    postApplyDatabaseManifestSha256: canonicalSha256(currentDatabase),
    postApplyFullDatabaseManifestSha256: canonicalSha256(currentFullDatabase),
    postApplyStorageManifestSha256: canonicalSha256(currentStorage),
    postApplyAuditEventsSequenceState: currentAuditSequence,
    movedObjects,
  };
  assertApplyExecutionReceiptBindings(receipt, expected);
}

function assertApplyExecutionReceiptBindings(
  receipt: ApplyExecutionReceipt,
  expected: Omit<ApplyExecutionReceipt,
    "finalizationRunnerReleaseManifestSha256" | "finalizationRunnerAttestationSha256" |
    "finalizationQuiescenceReceiptSha256" | "completedAt">,
): void {
  const { finalizationRunnerReleaseManifestSha256: _release,
    finalizationRunnerAttestationSha256: _attestation,
    finalizationQuiescenceReceiptSha256: _quiescence,
    completedAt: _completedAt,
    ...staticReceipt } = receipt;
  const ordered = receipt.movedObjects.map((entry) => entry.objectSha256);
  if (canonicalJson(staticReceipt) !== canonicalJson(expected) ||
      canonicalJson(ordered) !== canonicalJson([...ordered].sort(compareUtf8)) ||
      new Set(ordered).size !== ordered.length ||
      receipt.movedObjects.some((entry) =>
        entry.moveEvidenceSha256 !== canonicalSha256(entry.moveEvidence) ||
        Date.parse(entry.moveEvidence.verifiedAt) > Date.parse(receipt.completedAt))) {
    throw new Error("final apply receipt does not bind the exact terminal manifests and move evidence");
  }
}

async function assertCandidateDestination(path: string, candidate: QuarantineCandidate): Promise<void> {
  const bytes = await readPrivateFile(path, candidate.byteSize);
  if (bytes.length !== candidate.byteSize || digest(bytes) !== candidate.sha256) {
    throw new Error("quarantine destination conflicts with the recorded plan");
  }
}

async function captureMoveEvidence(
  config: CatalogMediaReconciliationConfig,
  bundle: ReconciliationBundle,
  candidate: QuarantineCandidate,
  rootDevice: bigint,
  destination: string,
  finalApplyQuiescenceReceiptSha256: string,
  applyRunnerAttestationSha256: string,
  applyRunnerReleaseManifestSha256: string,
  now: () => Date,
): Promise<MoveEvidence> {
  const source = resolveStorageKey(config.mediaRoot, candidate.sourceObjectKey);
  if (await pathExists(source)) throw new Error("post-move evidence found the source object still present");
  const handle = await open(destination, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
  try {
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || before.isSymbolicLink() || before.dev !== rootDevice ||
        before.size !== BigInt(candidate.byteSize) || (before.mode & 0o777n) !== 0o600n ||
        before.uid !== BigInt(config.expectedMediaUid) ||
        before.gid !== BigInt(config.expectedMediaGid) || before.nlink !== 1n) {
      throw new Error("post-move destination does not satisfy its exact physical contract");
    }
    const bytes = await handle.readFile();
    const after = await handle.stat({ bigint: true });
    if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size ||
        before.mode !== after.mode || before.uid !== after.uid || before.gid !== after.gid ||
        before.nlink !== after.nlink || before.mtimeNs !== after.mtimeNs ||
        before.ctimeNs !== after.ctimeNs || bytes.length !== candidate.byteSize ||
        digest(bytes) !== candidate.sha256 || await pathExists(source)) {
      throw new Error("post-move destination/source changed while filesystem evidence was captured");
    }
    return MoveEvidenceSchema.parse({
      schemaVersion: 1,
      status: "MOVED_VERIFIED",
      runId: bundle.runId,
      planSha256: bundle.planSha256,
      objectSha256: candidate.sha256,
      sourceObjectKey: candidate.sourceObjectKey,
      quarantineObjectKey: candidate.quarantineObjectKey,
      sourceAbsent: true,
      mediaRootDevice: rootDevice.toString(),
      destinationDevice: after.dev.toString(),
      destinationInode: after.ino.toString(),
      destinationMode: "0600",
      destinationUid: Number(after.uid),
      destinationGid: Number(after.gid),
      destinationLinkCount: 1,
      destinationByteSize: bytes.length,
      destinationSha256: digest(bytes),
      finalApplyQuiescenceReceiptSha256,
      applyRunnerAttestationSha256,
      applyRunnerReleaseManifestSha256,
      verifiedAt: now().toISOString(),
    });
  } finally {
    await handle.close();
  }
}

function resolveStorageKey(root: string, key: string): string {
  if (key.startsWith("/") || key.includes("\\") || key.split("/").some((part) => !part || part === "." || part === "..")) {
    throw new Error("storage key is not normalized and relative");
  }
  const resolved = resolve(root, key);
  if (relative(root, resolved).startsWith(`..${sep}`) || resolved === root) {
    throw new Error("storage key escapes the media root");
  }
  return resolved;
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (errorCode(error) === "ENOENT") return false;
    throw error;
  }
}

async function syncDirectory(path: string): Promise<void> {
  let handle;
  try {
    handle = await open(path, fsConstants.O_RDONLY | fsConstants.O_DIRECTORY | fsConstants.O_NOFOLLOW);
    await handle.sync();
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code?: unknown }).code)
    : undefined;
}

export class PostgresReconciliationDatabase implements ReconciliationDatabase {
  constructor(private readonly pool: Pool) {}

  async acquireGlobalLock(lockApplicationTables = false): Promise<() => Promise<void>> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [LOCK_NAME]);
      if (lockApplicationTables) {
        const relations = await client.query<{ qualified_name: string }>(`
          SELECT pg_catalog.format('%I.%I', namespace.nspname, relation.relname) AS qualified_name
          FROM pg_catalog.pg_class AS relation
          JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = relation.relnamespace
          WHERE relation.relkind IN ('r', 'p')
            AND namespace.nspname <> 'information_schema'
            AND namespace.nspname !~ '^pg_'
          ORDER BY convert_to(namespace.nspname, 'UTF8'), convert_to(relation.relname, 'UTF8')
        `);
        if (relations.rows.length === 0) throw new Error("plan publication lock found no application tables");
        await client.query(
          `LOCK TABLE ${relations.rows.map((row) => row.qualified_name).join(", ")} IN SHARE MODE`,
        );
      }
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
      throw error;
    }
    let released = false;
    return async () => {
      if (released) return;
      released = true;
      try {
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    };
  }

  async captureManifest(): Promise<DatabaseManifest> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE READ ONLY");
      await client.query("SET LOCAL TIME ZONE 'UTC'");
      await client.query("SET LOCAL DateStyle = 'ISO, YMD'");
      await client.query("SET LOCAL IntervalStyle = 'iso_8601'");
      await client.query("SET LOCAL extra_float_digits = 3");
      await client.query("SET LOCAL bytea_output = 'hex'");
      await client.query(`
        LOCK TABLE rockdev.media_blobs, rockdev.protected_photos, rockdev.photo_submissions,
          rockdev.photo_upload_intents, rockdev.media_cleanup_requests,
          rockdev.mergin_attachment_imports, rockdev.drawing_export_artifacts,
          rockdev.drawing_export_bundles, catalog.media_assets,
          catalog.media_import_asset_verifications,
          catalog.media_reconciliation_runs, catalog.media_quarantine_events IN SHARE MODE
      `);
      const result = await client.query<{ manifest: unknown }>(DATABASE_MANIFEST_SQL);
      await client.query("COMMIT");
      return DatabaseManifestSchema.parse(result.rows[0]?.manifest) as DatabaseManifest;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async captureFullManifest(): Promise<FullDatabaseManifest> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE READ ONLY");
      await client.query("SET LOCAL TIME ZONE 'UTC'");
      await client.query("SET LOCAL DateStyle = 'ISO, YMD'");
      await client.query("SET LOCAL IntervalStyle = 'iso_8601'");
      await client.query("SET LOCAL extra_float_digits = 3");
      await client.query("SET LOCAL bytea_output = 'hex'");
      const databaseResult = await client.query<{
        database_name: string;
        current_user_name: string;
        session_user_name: string;
      }>(
        `SELECT current_database() AS database_name,
                current_user AS current_user_name,
                session_user AS session_user_name`,
      );
      const identity = databaseResult.rows[0];
      if (identity?.database_name !== "topomare" ||
          identity.current_user_name !== "topomare_media_reconciler" ||
          identity.session_user_name !== "topomare_media_reconciler") {
        throw new Error("database session is not the dedicated topomare media reconciler identity");
      }
      const tableResult = await client.query<{ schema_name: string; table_name: string }>(`
        SELECT namespace.nspname AS schema_name, relation.relname AS table_name
        FROM pg_catalog.pg_class AS relation
        JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = relation.relnamespace
        WHERE relation.relkind IN ('r', 'p')
          AND namespace.nspname <> 'information_schema'
          AND namespace.nspname !~ '^pg_'
          AND NOT (
            namespace.nspname = 'catalog'
            AND relation.relname IN ('media_reconciliation_runs', 'media_quarantine_events')
          )
          AND NOT EXISTS (
            SELECT 1
            FROM pg_catalog.pg_depend AS dependency
            JOIN pg_catalog.pg_extension AS extension
              ON extension.oid = dependency.refobjid
            WHERE dependency.classid = 'pg_catalog.pg_class'::regclass
              AND dependency.objid = relation.oid
              AND dependency.deptype = 'e'
          )
        ORDER BY convert_to(namespace.nspname, 'UTF8'), convert_to(relation.relname, 'UTF8')
      `);
      const tables: FullDatabaseManifest["tables"] = [];
      for (const table of tableResult.rows) {
        const qualified = `${quoteIdentifier(table.schema_name)}.${quoteIdentifier(table.table_name)}`;
        const where = table.schema_name === "audit" && table.table_name === "events"
          ? "WHERE source.actor_service IS DISTINCT FROM 'catalog-media-reconciliation'"
          : "";
        const fingerprint = await client.query<{ row_count: string; rows_sha256: string }>(`
          SELECT count(*)::text AS row_count,
                 encode(public.digest(convert_to(COALESCE(
                   string_agg(row_data, E'\\n' ORDER BY convert_to(row_data, 'UTF8')),
                   ''
                 ), 'UTF8'), 'sha256'), 'hex') AS rows_sha256
          FROM (
            SELECT to_jsonb(source)::text AS row_data
            FROM ${qualified} AS source
            ${where}
          ) AS rows
        `);
        tables.push({
          schema: table.schema_name,
          table: table.table_name,
          rowCount: fingerprint.rows[0]!.row_count,
          rowsSha256: fingerprint.rows[0]!.rows_sha256,
        });
      }
      const sequenceResult = await client.query<{
        schema_name: string;
        sequence_name: string;
        owned_by: string | null;
        start_value: string;
        minimum_value: string;
        maximum_value: string;
        increment_by: string;
        cache_size: string;
        cycles: boolean;
      }>(`
        SELECT namespace.nspname AS schema_name,
               sequence.relname AS sequence_name,
               CASE WHEN owner_table.oid IS NULL THEN NULL ELSE
                 owner_namespace.nspname || '.' || owner_table.relname || '.' || owner_attribute.attname
               END AS owned_by,
               parameters.seqstart::text AS start_value,
               parameters.seqmin::text AS minimum_value,
               parameters.seqmax::text AS maximum_value,
               parameters.seqincrement::text AS increment_by,
               parameters.seqcache::text AS cache_size,
               parameters.seqcycle AS cycles
        FROM pg_catalog.pg_class AS sequence
        JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = sequence.relnamespace
        JOIN pg_catalog.pg_sequence AS parameters ON parameters.seqrelid = sequence.oid
        LEFT JOIN pg_catalog.pg_depend AS ownership
          ON ownership.classid = 'pg_catalog.pg_class'::regclass
         AND ownership.objid = sequence.oid
         AND ownership.deptype IN ('a', 'i')
        LEFT JOIN pg_catalog.pg_class AS owner_table ON owner_table.oid = ownership.refobjid
        LEFT JOIN pg_catalog.pg_namespace AS owner_namespace ON owner_namespace.oid = owner_table.relnamespace
        LEFT JOIN pg_catalog.pg_attribute AS owner_attribute
          ON owner_attribute.attrelid = owner_table.oid
         AND owner_attribute.attnum = ownership.refobjsubid
        WHERE sequence.relkind = 'S'
          AND namespace.nspname <> 'information_schema'
          AND namespace.nspname !~ '^pg_'
          AND NOT EXISTS (
            SELECT 1 FROM pg_catalog.pg_depend AS dependency
            WHERE dependency.classid = 'pg_catalog.pg_class'::regclass
              AND dependency.objid = sequence.oid
              AND dependency.deptype = 'e'
          )
        ORDER BY convert_to(namespace.nspname, 'UTF8'), convert_to(sequence.relname, 'UTF8')
      `);
      const sequences: FullDatabaseManifest["sequences"] = [];
      for (const sequence of sequenceResult.rows) {
        const state = await client.query<{ last_value: string; is_called: boolean }>(
          `SELECT last_value::text AS last_value, is_called FROM ${quoteIdentifier(sequence.schema_name)}.${quoteIdentifier(sequence.sequence_name)}`,
        );
        sequences.push({
          schema: sequence.schema_name,
          sequence: sequence.sequence_name,
          ownedBy: sequence.owned_by,
          startValue: sequence.start_value,
          minimumValue: sequence.minimum_value,
          maximumValue: sequence.maximum_value,
          incrementBy: sequence.increment_by,
          cacheSize: sequence.cache_size,
          cycles: sequence.cycles,
          lastValue: state.rows[0]!.last_value,
          isCalled: state.rows[0]!.is_called,
        });
      }
      const structure = await captureDatabaseStructureFingerprint(client);
      const reconciliationAuditResult = await client.query<{
        id: string;
        action: string;
        target_type: string;
        target_id: string;
        request_id: string | null;
        detail: unknown;
        occurred_at: string;
      }>(`
        SELECT id::text AS id, action, target_type, target_id, request_id::text AS request_id,
               detail,
               to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS occurred_at
        FROM audit.events
        WHERE actor_service = 'catalog-media-reconciliation'
        ORDER BY id
      `);
      await client.query("COMMIT");
      return FullDatabaseManifestSchema.parse({
        schemaVersion: 1,
        databaseName: identity.database_name,
        currentUser: identity.current_user_name,
        sessionUser: identity.session_user_name,
        excludedOperationalRows: [
          "audit.events:catalog-media-reconciliation",
          "catalog.media_quarantine_events",
          "catalog.media_reconciliation_runs",
        ],
        reconciliationAuditEvents: reconciliationAuditResult.rows.map((row) => ({
          id: row.id,
          action: row.action,
          targetType: row.target_type,
          targetId: row.target_id,
          requestId: row.request_id,
          detail: row.detail,
          occurredAt: row.occurred_at,
        })),
        tables,
        sequences,
        structureFingerprintVersion: 1,
        structureObjectCount: structure.objects.length,
        structureSha256: canonicalSha256(structure.objects),
        runtimeRoleCount: structure.runtimeRoles.length,
        runtimeRolesSha256: canonicalSha256(structure.runtimeRoles),
      }) as FullDatabaseManifest;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async readRecordedPlan(runId: string): Promise<{ planSha256: string; plan: unknown } | null> {
    const result = await this.pool.query<{ plan_sha256: string; plan: unknown }>(
      "SELECT plan_sha256, plan FROM catalog.media_reconciliation_runs WHERE id = $1",
      [runId],
    );
    const row = result.rows[0];
    return row ? { planSha256: row.plan_sha256, plan: row.plan } : null;
  }

  async recordPlan(plan: LedgerPlan): Promise<void> {
    await this.pool.query("SELECT catalog.record_media_reconciliation_plan($1::jsonb)", [plan]);
  }

  async readEventState(runId: string, sha256: string): Promise<QuarantineEventState> {
    const result = await this.pool.query<{
      requested: boolean;
      moved: boolean;
      move_evidence: unknown | null;
      move_evidence_sha256: string | null;
    }>(`
      SELECT
        bool_or(event_kind = 'REQUESTED') AS requested,
        bool_or(event_kind = 'MOVED') AS moved,
        (array_agg(move_evidence) FILTER (WHERE event_kind = 'MOVED'))[1] AS move_evidence,
        max(move_evidence_sha256) FILTER (WHERE event_kind = 'MOVED') AS move_evidence_sha256
      FROM catalog.media_quarantine_events
      WHERE run_id = $1 AND object_sha256 = $2
    `, [runId, sha256]);
    const evidence = result.rows[0]?.move_evidence === null ||
      result.rows[0]?.move_evidence === undefined
      ? null
      : MoveEvidenceSchema.parse(result.rows[0].move_evidence);
    return {
      requested: result.rows[0]?.requested === true,
      moved: result.rows[0]?.moved === true,
      moveEvidence: evidence,
      moveEvidenceSha256: result.rows[0]?.move_evidence_sha256 ?? null,
    };
  }

  async recordEvent(runId: string, sha256: string, kind: "REQUESTED"): Promise<void> {
    await this.pool.query(
      "SELECT catalog.record_media_quarantine_event($1, $2, $3::catalog.media_quarantine_event_kind, NULL::jsonb)",
      [runId, sha256, kind],
    );
  }

  async finalizeMove(
    runId: string,
    sha256: string,
    move: () => Promise<MoveEvidence>,
  ): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      // Take the writer-conflicting table lock in its own statement. Under
      // READ COMMITTED the following zero-reference assertion receives a
      // fresh snapshot after every pre-existing writer has committed.
      await client.query("LOCK TABLE catalog.media_assets IN SHARE MODE");
      await client.query(
        "SELECT catalog.assert_media_quarantine_move_allowed($1, $2)",
        [runId, sha256],
      );
      const evidence = MoveEvidenceSchema.parse(await move());
      await client.query(
        "SELECT catalog.record_media_quarantine_event($1, $2, 'MOVED'::catalog.media_quarantine_event_kind, $3::jsonb)",
        [runId, sha256, evidence],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
}

function quoteIdentifier(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

async function captureDatabaseStructureFingerprint(client: PoolClient): Promise<{
  objects: Array<{ kind: string; identity: string; definition: unknown }>;
  runtimeRoles: Array<{ kind: string; identity: string; definition: unknown }>;
}> {
  const result = await client.query<{ kind: string; identity: string; definition: unknown }>(`
    WITH user_namespaces AS (
      SELECT oid, nspname
      FROM pg_catalog.pg_namespace
      WHERE nspname <> 'information_schema' AND nspname !~ '^pg_'
    )
    SELECT 'DATABASE' AS kind, database_row.datname AS identity,
           jsonb_build_object(
             'owner', pg_catalog.pg_get_userbyid(database_row.datdba),
             'acl', database_row.datacl,
             'collationProvider', database_row.datlocprovider,
             'encoding', pg_catalog.pg_encoding_to_char(database_row.encoding),
             'collate', database_row.datcollate,
             'ctype', database_row.datctype
           ) AS definition
    FROM pg_catalog.pg_database AS database_row
    WHERE database_row.datname = pg_catalog.current_database()
    UNION ALL
    SELECT 'EXTENSION', extension.extname,
           jsonb_build_object('version', extension.extversion, 'schema', namespace.nspname)
    FROM pg_catalog.pg_extension AS extension
    JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = extension.extnamespace
    UNION ALL
    SELECT 'SCHEMA', namespace.nspname,
           jsonb_build_object(
             'owner', pg_catalog.pg_get_userbyid(namespace.nspowner),
             'acl', namespace.nspacl
           )
    FROM user_namespaces AS namespace
    UNION ALL
    SELECT 'RELATION', namespace.nspname || '.' || relation.relname,
           jsonb_build_object(
             'kind', relation.relkind,
             'persistence', relation.relpersistence,
             'owner', pg_catalog.pg_get_userbyid(relation.relowner),
             'acl', relation.relacl,
             'options', relation.reloptions,
             'rowSecurity', relation.relrowsecurity,
             'forceRowSecurity', relation.relforcerowsecurity,
             'partitionKey', pg_catalog.pg_get_partkeydef(relation.oid),
             'viewDefinition', CASE WHEN relation.relkind IN ('v', 'm')
               THEN pg_catalog.pg_get_viewdef(relation.oid, false) ELSE NULL END
           )
    FROM pg_catalog.pg_class AS relation
    JOIN user_namespaces AS namespace ON namespace.oid = relation.relnamespace
    WHERE relation.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
    UNION ALL
    SELECT 'COLUMN', namespace.nspname || '.' || relation.relname || '.' || attribute.attname,
           jsonb_build_object(
             'position', attribute.attnum,
             'type', pg_catalog.format_type(attribute.atttypid, attribute.atttypmod),
             'notNull', attribute.attnotnull,
             'identity', attribute.attidentity,
             'generated', attribute.attgenerated,
             'collation', collation_namespace.nspname || '.' || collation.collname,
             'default', pg_catalog.pg_get_expr(default_value.adbin, default_value.adrelid),
             'acl', attribute.attacl
           )
    FROM pg_catalog.pg_attribute AS attribute
    JOIN pg_catalog.pg_class AS relation ON relation.oid = attribute.attrelid
    JOIN user_namespaces AS namespace ON namespace.oid = relation.relnamespace
    LEFT JOIN pg_catalog.pg_attrdef AS default_value
      ON default_value.adrelid = relation.oid AND default_value.adnum = attribute.attnum
    LEFT JOIN pg_catalog.pg_collation AS collation ON collation.oid = attribute.attcollation
    LEFT JOIN pg_catalog.pg_namespace AS collation_namespace ON collation_namespace.oid = collation.collnamespace
    WHERE attribute.attnum > 0 AND NOT attribute.attisdropped
      AND relation.relkind IN ('r', 'p', 'v', 'm', 'f')
    UNION ALL
    SELECT 'CONSTRAINT', namespace.nspname || '.' || relation.relname || '.' || constraint_row.conname,
           jsonb_build_object(
             'type', constraint_row.contype,
             'definition', pg_catalog.pg_get_constraintdef(constraint_row.oid, false),
             'deferrable', constraint_row.condeferrable,
             'deferred', constraint_row.condeferred,
             'validated', constraint_row.convalidated
           )
    FROM pg_catalog.pg_constraint AS constraint_row
    JOIN pg_catalog.pg_class AS relation ON relation.oid = constraint_row.conrelid
    JOIN user_namespaces AS namespace ON namespace.oid = relation.relnamespace
    UNION ALL
    SELECT 'INDEX', namespace.nspname || '.' || index_relation.relname,
           jsonb_build_object(
             'table', table_relation.relname,
             'definition', pg_catalog.pg_get_indexdef(index_relation.oid),
             'valid', index_row.indisvalid,
             'ready', index_row.indisready,
             'unique', index_row.indisunique
           )
    FROM pg_catalog.pg_index AS index_row
    JOIN pg_catalog.pg_class AS index_relation ON index_relation.oid = index_row.indexrelid
    JOIN pg_catalog.pg_class AS table_relation ON table_relation.oid = index_row.indrelid
    JOIN user_namespaces AS namespace ON namespace.oid = index_relation.relnamespace
    UNION ALL
    SELECT 'TRIGGER', namespace.nspname || '.' || relation.relname || '.' || trigger_row.tgname,
           jsonb_build_object(
             'definition', pg_catalog.pg_get_triggerdef(trigger_row.oid, false),
             'enabled', trigger_row.tgenabled
           )
    FROM pg_catalog.pg_trigger AS trigger_row
    JOIN pg_catalog.pg_class AS relation ON relation.oid = trigger_row.tgrelid
    JOIN user_namespaces AS namespace ON namespace.oid = relation.relnamespace
    WHERE NOT trigger_row.tgisinternal
    UNION ALL
    SELECT 'POLICY', namespace.nspname || '.' || relation.relname || '.' || policy.polname,
           jsonb_build_object(
             'permissive', policy.polpermissive,
             'roles', policy.polroles,
             'command', policy.polcmd,
             'using', pg_catalog.pg_get_expr(policy.polqual, policy.polrelid),
             'check', pg_catalog.pg_get_expr(policy.polwithcheck, policy.polrelid)
           )
    FROM pg_catalog.pg_policy AS policy
    JOIN pg_catalog.pg_class AS relation ON relation.oid = policy.polrelid
    JOIN user_namespaces AS namespace ON namespace.oid = relation.relnamespace
    UNION ALL
    SELECT 'ROUTINE', namespace.nspname || '.' || routine.proname ||
             '(' || pg_catalog.pg_get_function_identity_arguments(routine.oid) || ')',
           jsonb_build_object(
             'kind', routine.prokind,
             'owner', pg_catalog.pg_get_userbyid(routine.proowner),
             'acl', routine.proacl,
             'config', routine.proconfig,
             'definition', pg_catalog.pg_get_functiondef(routine.oid)
           )
    FROM pg_catalog.pg_proc AS routine
    JOIN user_namespaces AS namespace ON namespace.oid = routine.pronamespace
    WHERE routine.prokind IN ('f', 'p', 'w')
    UNION ALL
    SELECT 'TYPE', namespace.nspname || '.' || type_row.typname,
           jsonb_build_object(
             'kind', type_row.typtype,
             'category', type_row.typcategory,
             'owner', pg_catalog.pg_get_userbyid(type_row.typowner),
             'acl', type_row.typacl,
             'baseType', CASE WHEN type_row.typbasetype = 0 THEN NULL
               ELSE pg_catalog.format_type(type_row.typbasetype, type_row.typtypmod) END,
             'notNull', type_row.typnotnull,
             'default', type_row.typdefault,
             'enumLabels', (SELECT jsonb_agg(enum_row.enumlabel ORDER BY enum_row.enumsortorder)
               FROM pg_catalog.pg_enum AS enum_row WHERE enum_row.enumtypid = type_row.oid)
           )
    FROM pg_catalog.pg_type AS type_row
    JOIN user_namespaces AS namespace ON namespace.oid = type_row.typnamespace
  `);
  const objects = result.rows.sort((left, right) =>
    compareUtf8(`${left.kind}\0${left.identity}`, `${right.kind}\0${right.identity}`));
  const roleResult = await client.query<{ kind: string; identity: string; definition: unknown }>(`
    SELECT 'ROLE' AS kind, role_row.rolname AS identity,
           jsonb_build_object(
             'superuser', role_row.rolsuper,
             'inherit', role_row.rolinherit,
             'createRole', role_row.rolcreaterole,
             'createDb', role_row.rolcreatedb,
             'canLogin', role_row.rolcanlogin,
             'replication', role_row.rolreplication,
             'bypassRls', role_row.rolbypassrls,
             'connectionLimit', role_row.rolconnlimit,
             'validUntil', role_row.rolvaliduntil,
             'config', role_row.rolconfig
           ) AS definition
    FROM pg_catalog.pg_roles AS role_row
    WHERE role_row.rolname LIKE 'topomare\\_%' ESCAPE '\\'
    UNION ALL
    SELECT 'MEMBERSHIP', granted.rolname || '->' || member.rolname,
           jsonb_build_object('adminOption', membership.admin_option, 'grantor', grantor.rolname)
    FROM pg_catalog.pg_auth_members AS membership
    JOIN pg_catalog.pg_roles AS granted ON granted.oid = membership.roleid
    JOIN pg_catalog.pg_roles AS member ON member.oid = membership.member
    JOIN pg_catalog.pg_roles AS grantor ON grantor.oid = membership.grantor
    WHERE granted.rolname LIKE 'topomare\\_%' ESCAPE '\\'
       OR member.rolname LIKE 'topomare\\_%' ESCAPE '\\'
    UNION ALL
    SELECT 'ROLE_SETTING', role_row.rolname || '@' || COALESCE(database_row.datname, '*'),
           jsonb_build_object('settings', setting.setconfig)
    FROM pg_catalog.pg_db_role_setting AS setting
    JOIN pg_catalog.pg_roles AS role_row ON role_row.oid = setting.setrole
    LEFT JOIN pg_catalog.pg_database AS database_row ON database_row.oid = setting.setdatabase
    WHERE role_row.rolname LIKE 'topomare\\_%' ESCAPE '\\'
  `);
  const runtimeRoles = roleResult.rows.sort((left, right) =>
    compareUtf8(`${left.kind}\0${left.identity}`, `${right.kind}\0${right.identity}`));
  return { objects, runtimeRoles };
}

const DATABASE_MANIFEST_SQL = `
  SELECT jsonb_build_object(
    'schemaVersion', 1,
    'protectedObjects', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', blob.id::text,
        'objectKey', blob.object_key,
        'sha256', blob.sha256,
        'byteSize', blob.byte_size,
        'mimeType', blob.mime_type,
        'width', blob.width,
        'height', blob.height,
        'verifiedAt', to_char(blob.verified_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'purgedAt', CASE WHEN blob.purged_at IS NULL THEN NULL ELSE
          to_char(blob.purged_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END,
        'photoEvidence', COALESCE((
          SELECT jsonb_agg(evidence.value ORDER BY evidence.value::text)
          FROM (
            SELECT DISTINCT jsonb_build_object(
              'canonicalPixelSha256', photo.canonical_pixel_sha256,
              'pixelDecoderSha256', photo.pixel_decoder_sha256
            ) AS value
            FROM rockdev.protected_photos AS photo WHERE photo.blob_id = blob.id
          ) AS evidence
        ), '[]'::jsonb)
      ) ORDER BY blob.id) FROM rockdev.media_blobs AS blob
    ), '[]'::jsonb),
    'uploadIntents', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', intent.id::text,
        'stagedObjectKey', intent.staged_object_key,
        'expectedSha256', intent.expected_sha256,
        'expectedByteSize', intent.expected_byte_size,
        'expectedMimeType', intent.expected_mime_type,
        'expectedWidth', intent.expected_width,
        'expectedHeight', intent.expected_height,
        'expiresAt', to_char(intent.expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'state', intent.state::text,
        'gatewayRejectionReceipt', intent.gateway_rejection_receipt,
        'protectedObjectSha256', blob.sha256
      ) ORDER BY intent.id)
      FROM rockdev.photo_upload_intents AS intent
      LEFT JOIN rockdev.photo_submissions AS submission ON submission.upload_intent_id = intent.id
      LEFT JOIN rockdev.protected_photos AS photo ON photo.submission_id = submission.id
      LEFT JOIN rockdev.media_blobs AS blob ON blob.id = photo.blob_id
    ), '[]'::jsonb),
    'cleanupRequests', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', cleanup.id::text,
        'state', cleanup.state::text,
        'targetKind', cleanup.target_kind::text,
        'storageKey', cleanup.storage_key,
        'expectedSha256', cleanup.expected_sha256,
        'expectedByteSize', cleanup.expected_byte_size,
        'targetBindingSha256', cleanup.target_binding_sha256,
        'completionReceipt', cleanup.completion_receipt
      ) ORDER BY cleanup.id) FROM rockdev.media_cleanup_requests AS cleanup
    ), '[]'::jsonb),
    'merginImports', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', attachment_import.id::text,
        'photoSubmissionId', attachment_import.photo_submission_id::text,
        'state', attachment_import.state::text,
        'gatewayRequest', attachment_import.gateway_request,
        'sourceGatewayReceipt', attachment_import.source_gateway_receipt,
        'promotionIntent', attachment_import.promotion_intent,
        'protectedOutcome', COALESCE(
          attachment_import.protected_gateway_receipt,
          attachment_import.promotion_rejection
        )
      ) ORDER BY attachment_import.id)
      FROM rockdev.mergin_attachment_imports AS attachment_import
    ), '[]'::jsonb),
    'protectedPhotoProvenance', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'protectedPhotoId', photo.id::text,
        'photoSubmissionId', submission.id::text,
        'blobId', blob.id::text,
        'sourceKind', submission.source_kind::text,
        'uploadIntentId', submission.upload_intent_id::text,
        'merginImportId', attachment_import.id::text,
        'objectKey', blob.object_key,
        'sha256', blob.sha256,
        'byteSize', blob.byte_size,
        'mimeType', blob.mime_type,
        'width', blob.width,
        'height', blob.height,
        'canonicalPixelSha256', photo.canonical_pixel_sha256,
        'pixelDecoderSha256', photo.pixel_decoder_sha256
      ) ORDER BY photo.id)
      FROM rockdev.protected_photos AS photo
      JOIN rockdev.photo_submissions AS submission ON submission.id = photo.submission_id
      JOIN rockdev.media_blobs AS blob ON blob.id = photo.blob_id
      LEFT JOIN rockdev.mergin_attachment_imports AS attachment_import
        ON attachment_import.id = photo.id
       AND attachment_import.photo_submission_id = submission.id
    ), '[]'::jsonb),
    'sourceArtifacts', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', artifact.id::text,
        'bundleId', bundle.id::text,
        'drawingDocumentId', bundle.drawing_document_id::text,
        'objectKey', artifact.object_key,
        'sha256', artifact.sha256,
        'byteSize', artifact.byte_size,
        'mimeType', artifact.mime_type,
        'exportBundleSha256', bundle.bundle_sha256,
        'exportManifestSha256', bundle.manifest_sha256,
        'sessionUlid', bundle.cut_session_ulid,
        'resetStartId', bundle.cut_reset_start_id,
        'historyPosition', bundle.cut_history_position,
        'lineMappingSha256', COALESCE((
          SELECT jsonb_agg(mapping_digest.value ORDER BY mapping_digest.value)
          FROM (
            SELECT DISTINCT checkpoint.line_mapping_sha256 AS value
            FROM catalog.rockdev_topo_media_checkpoints AS checkpoint
            WHERE checkpoint.drawing_export_artifact_id = artifact.id
          ) AS mapping_digest
        ), '[]'::jsonb)
      ) ORDER BY artifact.id)
      FROM rockdev.drawing_export_artifacts AS artifact
      JOIN rockdev.drawing_export_bundles AS bundle ON bundle.id = artifact.bundle_id
      WHERE artifact.kind = 'PNG'
    ), '[]'::jsonb),
    'catalogAssets', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', asset.id::text,
        'objectKey', asset.object_key,
        'sha256', asset.sha256,
        'byteSize', asset.byte_size,
        'mimeType', asset.mime_type,
        'width', asset.width,
        'height', asset.height,
        'canonicalPixelSha256', asset.canonical_pixel_sha256,
        'pixelDecoderSha256', asset.pixel_decoder_sha256
      ) ORDER BY asset.id) FROM catalog.media_assets AS asset
    ), '[]'::jsonb),
    'catalogVerifications', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'checkpointId', verification.checkpoint_id::text,
        'mediaRole', verification.media_role::text,
        'assetId', verification.asset_id::text,
        'copyRequest', verification.copy_request,
        'copyReceipt', verification.copy_receipt
      ) ORDER BY verification.checkpoint_id, verification.media_role)
      FROM catalog.media_import_asset_verifications AS verification
    ), '[]'::jsonb),
    'reconciliationRuns', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', run.id::text,
        'planSha256', run.plan_sha256,
        'quarantineCandidateCount', run.quarantine_candidate_count,
        'plan', run.plan,
        'auditEventId', run.audit_event_id::text
      ) ORDER BY run.id)
      FROM catalog.media_reconciliation_runs AS run
    ), '[]'::jsonb),
    'quarantineEvents', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'runId', event.run_id::text,
        'objectSha256', event.object_sha256,
        'eventKind', event.event_kind::text,
        'sourceObjectKey', event.source_object_key,
        'quarantineObjectKey', event.quarantine_object_key,
        'byteSize', event.byte_size,
        'provenanceStatus', event.provenance_status,
        'moveEvidence', event.move_evidence,
        'moveEvidenceSha256', event.move_evidence_sha256,
        'auditEventId', event.audit_event_id::text
      ) ORDER BY event.run_id, event.object_sha256, event.event_kind)
      FROM catalog.media_quarantine_events AS event
    ), '[]'::jsonb)
  ) AS manifest
`;

export async function verifyRestoredState(
  bundle: ReconciliationBundle,
  restoredConfig: CatalogMediaReconciliationConfig,
  restoredDatabase: ReconciliationDatabase,
  emptyTargetReceiptPath: string,
  now: () => Date = () => new Date(),
  runtimeIdentity?: () => RunnerRuntimeIdentity,
): Promise<void> {
  ReconciliationBundleSchema.parse(bundle);
  assertBundleBindings(bundle);
  void restoredConfig;
  void restoredDatabase;
  void emptyTargetReceiptPath;
  void now;
  void runtimeIdentity;
  throw new Error(
    "release authorization is blocked: no bounded artifact-consuming database/media restore executor receipt exists",
  );
}

export interface EmptyRestoreTargetReceipt {
  schemaVersion: 1;
  status: "EMPTY_TARGET_VERIFIED";
  target: string;
  device: string;
  inode: string;
  runId: string;
  planSha256: string;
  sourceCommit: string;
  backupEpochId: string;
  databaseBackupManifestSha256: string;
  mediaBackupManifestSha256: string;
  expectedUid: number;
  expectedGid: number;
  verifiedAt: string;
}

interface EmptyRestoreTargetBinding {
  runId: string;
  planSha256: string;
  sourceCommit: string;
  backupEpochId: string;
  databaseBackupManifestSha256: string;
  mediaBackupManifestSha256: string;
  expectedUid: number;
  expectedGid: number;
}

const EmptyRestoreTargetReceiptSchema = z.object({
  schemaVersion: z.literal(1),
  status: z.literal("EMPTY_TARGET_VERIFIED"),
  target: AbsolutePathSchema,
  device: z.string().regex(/^[0-9]+$/u),
  inode: z.string().regex(/^[0-9]+$/u),
  runId: UuidSchema,
  planSha256: Sha256Schema,
  sourceCommit: z.string().regex(/^[a-f0-9]{40}$/u),
  backupEpochId: BackupEpochIdSchema,
  databaseBackupManifestSha256: Sha256Schema,
  mediaBackupManifestSha256: Sha256Schema,
  expectedUid: z.number().int().nonnegative().max(2_147_483_647),
  expectedGid: z.number().int().nonnegative().max(2_147_483_647),
  verifiedAt: IsoMillisecondsSchema,
}).strict();

export async function captureEmptyRestoreTarget(
  target: string,
  receiptPath: string,
  binding: EmptyRestoreTargetBinding,
  now: () => Date = () => new Date(),
): Promise<EmptyRestoreTargetReceipt> {
  EmptyRestoreTargetReceiptSchema.omit({
    schemaVersion: true, status: true, target: true, device: true, inode: true, verifiedAt: true,
  }).parse(binding);
  if (!isAbsolute(target) || normalize(target) !== target || await realpath(target) !== target) {
    throw new Error("restore target must be a normalized absolute real directory");
  }
  if (!isAbsolute(receiptPath) || normalize(receiptPath) !== receiptPath ||
      receiptPath === target || receiptPath.startsWith(`${target}/`)) {
    throw new Error("empty-target receipt must be a normalized absolute path outside the restore target");
  }
  await assertPrivateDirectoryForCurrentUser(dirname(receiptPath));
  const stat = await lstat(target, { bigint: true });
  const entries = await readdir(target);
  const currentUid = process.getuid?.();
  const currentGid = process.getgid?.();
  if (currentUid !== binding.expectedUid || currentGid !== binding.expectedGid ||
      !stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o777n) !== 0o700n ||
      entries.length !== 0 || stat.uid !== BigInt(binding.expectedUid) ||
      stat.gid !== BigInt(binding.expectedGid)) {
    throw new Error("restore target must be empty, private, and owned by the exact media UID:GID");
  }
  const receipt: EmptyRestoreTargetReceipt = {
    schemaVersion: 1,
    status: "EMPTY_TARGET_VERIFIED",
    target,
    device: stat.dev.toString(),
    inode: stat.ino.toString(),
    ...binding,
    verifiedAt: now().toISOString(),
  };
  EmptyRestoreTargetReceiptSchema.parse(receipt);
  await writeExclusiveCanonicalJson(receiptPath, receipt);
  return receipt;
}

export async function assertRestoreTargetReceipt(
  receiptPath: string,
  target: string,
  binding: EmptyRestoreTargetBinding,
): Promise<void> {
  if (receiptPath === target || receiptPath.startsWith(`${target}/`)) {
    throw new Error("empty-target receipt must remain outside the restored target");
  }
  await assertPrivateDirectoryForCurrentUser(dirname(receiptPath));
  const receipt = await readCanonicalJsonFile(receiptPath, EmptyRestoreTargetReceiptSchema);
  const stat = await lstat(target, { bigint: true });
  const currentUid = process.getuid?.();
  const currentGid = process.getgid?.();
  const exactBinding = {
    runId: receipt.runId,
    planSha256: receipt.planSha256,
    sourceCommit: receipt.sourceCommit,
    backupEpochId: receipt.backupEpochId,
    databaseBackupManifestSha256: receipt.databaseBackupManifestSha256,
    mediaBackupManifestSha256: receipt.mediaBackupManifestSha256,
    expectedUid: receipt.expectedUid,
    expectedGid: receipt.expectedGid,
  };
  if (canonicalJson(exactBinding) !== canonicalJson(binding) ||
      currentUid !== binding.expectedUid || currentGid !== binding.expectedGid ||
      !stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o777n) !== 0o700n ||
      stat.uid !== BigInt(binding.expectedUid) || stat.gid !== BigInt(binding.expectedGid) ||
      receipt.target !== target || receipt.device !== stat.dev.toString() || receipt.inode !== stat.ino.toString()) {
    throw new Error("restore target was replaced after empty-target verification");
  }
}
