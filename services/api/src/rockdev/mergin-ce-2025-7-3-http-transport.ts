import { createHash } from "node:crypto";
import {
  canonicalJson,
  NonEmptyIdentifierSchema,
  ProjectRelativeAttachmentPathSchema,
  Sha256Schema,
  UuidSchema,
} from "@topomare/contracts";
import { z } from "zod";
import {
  AddressableMerginChangeSchema,
  MERGIN_CE_IMAGE_TARGET_TAG,
  MERGIN_CE_REPORTED_BUILD_HASH,
  MERGIN_CE_REPORTED_VERSION,
  MERGIN_NATIVE_EMPTY_V0_PROVENANCE,
  MERGIN_NATIVE_GPKG_V1_PROVENANCE,
  MerginSourceChangeKindSchema,
  ROCKDEV_GEOPACKAGE_PATH,
  type AddressableMerginChange,
  type MerginCeNetworkTransport,
  type MerginSourceChangeKind,
} from "./mergin-ce-2025-7-3-adapter.js";

const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;
const DEFAULT_METADATA_MAX_BYTES = 8 * 1024 * 1024;
const DEFAULT_GEOPACKAGE_MAX_BYTES = 32 * 1024 * 1024;
const DEFAULT_NATIVE_CHANGESET_MAX_BYTES = 16 * 1024 * 1024;
const DEFAULT_ATTACHMENT_MAX_BYTES = 32 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 32 * 1024 * 1024;
const COMPATIBILITY_CACHE_MS = 60_000;
const TOKEN_REFRESH_SKEW_MS = 30_000;
const MAX_PROJECT_FILES = 100_000;

const MerginVersionNameSchema = z.string().regex(/^v(?:0|[1-9]\d*)$/u);
const MerginPathSegmentSchema = z
  .string()
  .min(1)
  .max(255)
  .refine(
    (value) =>
      value === value.trim() &&
      value !== "." &&
      value !== ".." &&
      !value.includes("\\") &&
      !/[\u0000-\u001f\u007f]/u.test(value),
    { message: "invalid Mergin project-path segment" },
  );
const MerginProjectPathSchema = z
  .string()
  .min(3)
  .max(511)
  .transform((value, context) => {
    const segments = value.split("/");
    if (segments.length !== 2) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "expected namespace/project_name",
      });
      return z.NEVER;
    }

    const namespace = MerginPathSegmentSchema.safeParse(segments[0]);
    const projectName = MerginPathSegmentSchema.safeParse(segments[1]);
    if (!namespace.success || !projectName.success) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "invalid Mergin project path",
      });
      return z.NEVER;
    }
    return { namespace: namespace.data, projectName: projectName.data };
  });

const RequestSchema = z
  .object({
    providerNamespace: NonEmptyIdentifierSchema,
    expectedProjectId: UuidSchema,
    projectPath: z.string(),
    expectedVersion: z.number().int().nonnegative().safe(),
    fieldSchemaVersion: NonEmptyIdentifierSchema,
  })
  .strict();

const HistoricalAttachmentRequestSchema = z
  .object({
    providerNamespace: NonEmptyIdentifierSchema,
    expectedProjectId: UuidSchema,
    projectPath: z.string(),
    expectedVersion: z.number().int().positive().safe(),
    expectedVersionManifestSha256: Sha256Schema,
    expectedMerginAuthor: NonEmptyIdentifierSchema,
    relativePath: ProjectRelativeAttachmentPathSchema,
  })
  .strict();

const CredentialSchema = z
  .object({
    login: z.string().min(1).max(255),
    password: z.string().min(1).max(4096),
  })
  .strict();

/*
 * The image target tag and the server's own reported build are intentionally
 * pinned separately. The exercised 2025.7.3 image reports 2025.6.2 and this
 * exact build hash at `/config`.
 */
const MerginConfigResponseSchema = z
  .object({
    docs_url: z.string().min(1).max(2048),
    server_type: z.literal("ce"),
    blacklist_dirs: z.array(z.string().max(1024)).max(10_000),
    blacklist_files: z.array(z.string().max(1024)).max(10_000),
    version: z.literal(MERGIN_CE_REPORTED_VERSION),
    collect_statistics: z.boolean(),
    server_configured: z.literal(true),
    fix: z.literal(2),
    major: z.literal(2025),
    minor: z.literal(6),
    user_self_registration: z.literal(false),
    build_hash: z.literal(MERGIN_CE_REPORTED_BUILD_HASH),
    global_admin: z.literal(false),
    global_read: z.literal(false),
    global_write: z.literal(false),
    enable_superadmin_assignment: z.boolean(),
    diagnostic_logs_url: z.string().max(2048),
  })
  .strict();

const ParseableDateTimeSchema = z
  .string()
  .min(1)
  .max(128)
  .refine((value) => Number.isFinite(Date.parse(value)), "invalid date-time");

/*
 * The 2025.7.3 implementation returns session under `session`, and the pinned
 * Python client consumes that shape. Other profile fields are deliberately
 * stripped at this boundary because authentication does not trust or use them.
 */
const LoginResponseSchema = z
  .object({
    username: z.string().min(1).max(255),
    session: z
      .object({
        token: z.string().min(1).max(8192),
        expire: ParseableDateTimeSchema,
      })
      .strict(),
  })
  .strip();

const Sha1Schema = z
  .string()
  .regex(/^[a-f0-9]{40}$/u, "expected lowercase SHA-1 hex");

const MerginFileResponseSchema = z
  .object({
    path: z.string().min(1).max(4096),
    size: z.number().int().nonnegative().safe(),
    checksum: Sha1Schema,
  })
  .strip();

/*
 * Project endpoints have additional documented access/profile fields. They
 * are stripped, leaving a strict normalized shape containing only values used
 * for project/version binding and hashing.
 */
const ProjectSummaryResponseSchema = z
  .object({
    id: UuidSchema,
    name: MerginPathSegmentSchema,
    namespace: MerginPathSegmentSchema,
    version: MerginVersionNameSchema,
  })
  .strip();

const ProjectSnapshotResponseSchema = ProjectSummaryResponseSchema.extend({
  files: z.array(MerginFileResponseSchema).max(MAX_PROJECT_FILES),
}).strip();

const VersionChangesResponseSchema = z
  .object({
    added: z.array(MerginFileResponseSchema).max(MAX_PROJECT_FILES),
    updated: z.array(MerginFileResponseSchema).max(MAX_PROJECT_FILES),
    removed: z.array(MerginFileResponseSchema).max(MAX_PROJECT_FILES),
  })
  .strict();

const ProjectVersionResponseSchema = z
  .object({
    name: MerginVersionNameSchema,
    author: NonEmptyIdentifierSchema,
    created: ParseableDateTimeSchema,
    changes: VersionChangesResponseSchema,
    project_name: MerginPathSegmentSchema,
    namespace: MerginPathSegmentSchema,
  })
  .strip();

const NativeChangeColumnSchema = z
  .object({
    column: z.number().int().nonnegative().safe(),
    name: z.string().min(1).max(1024),
    type: z.string().min(1).max(255),
    old: z.unknown().optional(),
    new: z.unknown().optional(),
  })
  .strict()
  .refine(
    (column) => Object.hasOwn(column, "old") || Object.hasOwn(column, "new"),
    "native GeoDiff column change must contain old or new",
  );

const NativeChangeSchema = z
  .object({
    table: z.string().min(1).max(1024),
    type: z.enum(["insert", "update", "delete"]),
    changes: z.array(NativeChangeColumnSchema).max(10_000),
  })
  .strict();

export const NativeMerginChangesetSchema = z.array(NativeChangeSchema).max(10_000);
export type NativeMerginChangeset = z.infer<typeof NativeMerginChangesetSchema>;

const GeoPackageExtractionOutputSchema = z
  .object({
    fieldSchemaVersion: NonEmptyIdentifierSchema,
    changes: z.array(AddressableMerginChangeSchema).max(10_000),
  })
  .strict();

export interface MerginGeoPackageExtractionInput {
  providerNamespace: string;
  upstreamProjectId: string;
  projectPath: string;
  projectVersion: number;
  expectedFieldSchemaVersion: string;
  merginAuthor: string;
  sourceGeoPackage: {
    path: typeof ROCKDEV_GEOPACKAGE_PATH;
    bytes: Uint8Array;
    size: number;
    sha1: string;
    sha256: string;
    changeKind: Exclude<MerginSourceChangeKind, "UNCHANGED">;
  };
  nativeChangeset: NativeMerginChangeset | null;
  nativeChangesetSha256: string | null;
}

export type MerginGeoPackageExtractor = (
  input: MerginGeoPackageExtractionInput,
) => Promise<unknown>;

/**
 * A stable, non-sensitive reason emitted by the deterministic extractor. The
 * transport preserves this code in poll evidence while continuing to hide
 * SQLite contents and upstream response bodies from logs and errors.
 */
export class MerginGeoPackageExtractionError extends Error {
  override readonly name = "MerginGeoPackageExtractionError";

  constructor(readonly code: string) {
    super("the immutable GeoPackage failed deterministic extraction");
  }
}

const FinalTransportValueSchema = z
  .object({
    schemaVersion: z.literal(1),
    finalized: z.literal(true),
    provenanceKind: z.literal(MERGIN_NATIVE_GPKG_V1_PROVENANCE),
    providerNamespace: NonEmptyIdentifierSchema,
    upstreamProjectId: UuidSchema,
    projectPath: z.string(),
    projectVersion: z.number().int().positive().safe(),
    versionManifestSha256: Sha256Schema,
    fieldSchemaVersion: NonEmptyIdentifierSchema,
    merginAuthor: NonEmptyIdentifierSchema,
    sourceGeoPackagePath: z.literal(ROCKDEV_GEOPACKAGE_PATH),
    sourceGeoPackageSize: z.number().int().positive().safe(),
    sourceGeoPackageSha1: Sha1Schema,
    sourceGeoPackageSha256: Sha256Schema,
    sourceChangeKind: MerginSourceChangeKindSchema,
    nativeChangesetSha256: Sha256Schema.nullable(),
    changes: z.array(AddressableMerginChangeSchema).max(10_000),
  })
  .strict();

const NativeEmptyV0TransportValueSchema = z
  .object({
    schemaVersion: z.literal(1),
    finalized: z.literal(true),
    provenanceKind: z.literal(MERGIN_NATIVE_EMPTY_V0_PROVENANCE),
    providerNamespace: NonEmptyIdentifierSchema,
    upstreamProjectId: UuidSchema,
    projectPath: z.string(),
    projectVersion: z.literal(0),
    versionManifestSha256: Sha256Schema,
    merginAuthor: NonEmptyIdentifierSchema,
    changes: z.array(AddressableMerginChangeSchema).length(0),
  })
  .strict();

export interface MerginCeReaderCredential {
  login: string;
  password: string;
}

export interface MerginCe2025_7_3HttpTransportOptions {
  baseUrl: string | URL;
  /** Stable identifier for this one configured Mergin server. */
  providerNamespace: string;
  /** Read on login so the transport never exposes or copies a secret to errors. */
  readCredential: () => Promise<unknown>;
  /** Extracts domain changes from one immutable, integrity-checked GeoPackage. */
  extractGeoPackage: MerginGeoPackageExtractor;
  fetch?: MerginCeFetch;
  requestTimeoutMs?: number;
  metadataMaxBytes?: number;
  geoPackageMaxBytes?: number;
  nativeChangesetMaxBytes?: number;
  attachmentMaxBytes?: number;
  now?: () => number;
}

export interface MerginHistoricalAttachment {
  schemaVersion: 1;
  providerNamespace: string;
  upstreamProjectId: string;
  projectPath: string;
  projectVersion: number;
  versionManifestSha256: string;
  merginAuthor: string;
  versionCreatedAt: string;
  relativePath: string;
  manifestFileChangeKind: "ADDED" | "UPDATED";
  previousManifestFileSha1: string | null;
  manifestFileSha1: string;
  manifestFileByteSize: number;
  bytes: Uint8Array;
}

export type MerginCeFetch = (
  input: string | URL,
  init?: RequestInit,
) => Promise<Response>;

export class MerginCeHttpTransportError extends Error {
  override readonly name = "MerginCeHttpTransportError";

  constructor(
    readonly code: string,
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

interface HttpResult {
  status: number;
  contentType: string | null;
  bytes: Uint8Array | null;
}

interface CachedToken {
  value: string;
  expiresAt: number;
}

export class MerginCe2025_7_3HttpTransport implements MerginCeNetworkTransport {
  private readonly baseUrl: URL;
  private readonly providerNamespace: string;
  private readonly readCredential: () => Promise<unknown>;
  private readonly extractGeoPackage: MerginGeoPackageExtractor;
  private readonly fetchImplementation: MerginCeFetch;
  private readonly requestTimeoutMs: number;
  private readonly metadataMaxBytes: number;
  private readonly geoPackageMaxBytes: number;
  private readonly nativeChangesetMaxBytes: number;
  private readonly attachmentMaxBytes: number;
  private readonly now: () => number;
  private compatibilityVerifiedAt: number | null = null;
  private token: CachedToken | null = null;
  private loginPromise: Promise<CachedToken> | null = null;

  constructor(options: MerginCe2025_7_3HttpTransportOptions) {
    this.baseUrl = parseBaseUrl(options.baseUrl);
    this.providerNamespace = NonEmptyIdentifierSchema.parse(options.providerNamespace);
    if (typeof options.readCredential !== "function") {
      throw new TypeError("Mergin credential reader must be a function");
    }
    this.readCredential = options.readCredential;
    if (typeof options.extractGeoPackage !== "function") {
      throw new TypeError("a GeoPackage extractor callback is required");
    }
    this.extractGeoPackage = options.extractGeoPackage;
    this.fetchImplementation = options.fetch ?? globalThis.fetch;
    if (typeof this.fetchImplementation !== "function") {
      throw new TypeError("a Fetch implementation is required");
    }
    this.requestTimeoutMs = boundedInteger(
      options.requestTimeoutMs,
      DEFAULT_REQUEST_TIMEOUT_MS,
      25,
      60_000,
      "requestTimeoutMs",
    );
    this.metadataMaxBytes = boundedInteger(
      options.metadataMaxBytes,
      DEFAULT_METADATA_MAX_BYTES,
      256,
      MAX_RESPONSE_BYTES,
      "metadataMaxBytes",
    );
    this.geoPackageMaxBytes = boundedInteger(
      options.geoPackageMaxBytes,
      DEFAULT_GEOPACKAGE_MAX_BYTES,
      256,
      MAX_RESPONSE_BYTES,
      "geoPackageMaxBytes",
    );
    this.nativeChangesetMaxBytes = boundedInteger(
      options.nativeChangesetMaxBytes,
      DEFAULT_NATIVE_CHANGESET_MAX_BYTES,
      256,
      MAX_RESPONSE_BYTES,
      "nativeChangesetMaxBytes",
    );
    this.attachmentMaxBytes = boundedInteger(
      options.attachmentMaxBytes,
      DEFAULT_ATTACHMENT_MAX_BYTES,
      256,
      MAX_RESPONSE_BYTES,
      "attachmentMaxBytes",
    );
    this.now = options.now ?? Date.now;
  }

  async readCompatibilityDocument(): Promise<unknown> {
    const result = await this.performRequest(
      "server compatibility",
      this.url("config"),
      { method: "GET", headers: { accept: "application/json" } },
      this.metadataMaxBytes,
    );
    requireStatus(result, 200, "server compatibility");
    const config = parseJsonResponse(
      result,
      MerginConfigResponseSchema,
      "server compatibility",
    );
    this.compatibilityVerifiedAt = this.now();
    return {
      product: "Mergin Maps Server",
      edition: "CE",
      imageTargetTag: MERGIN_CE_IMAGE_TARGET_TAG,
      reportedVersion: config.version,
      buildHash: config.build_hash,
    };
  }

  async readFinalProjectVersion(input: {
    providerNamespace: string;
    expectedProjectId: string;
    projectPath: string;
    expectedVersion: number;
    fieldSchemaVersion: string;
  }): Promise<unknown | null> {
    const request = RequestSchema.parse(input);
    if (request.providerNamespace !== this.providerNamespace) {
      throw new MerginCeHttpTransportError(
        "provider_namespace_mismatch",
        "the registered project belongs to another configured Mergin provider",
      );
    }
    const projectPath = MerginProjectPathSchema.parse(request.projectPath);
    await this.ensureCompatibility();

    const versionName = `v${request.expectedVersion}`;
    const projectEndpoint = `v1/project/${encodeURIComponent(projectPath.namespace)}/${encodeURIComponent(projectPath.projectName)}`;
    const currentResult = await this.authenticatedRequest(
      "current project",
      this.url(projectEndpoint),
      this.metadataMaxBytes,
    );
    if (currentResult.status === 404) {
      throw new MerginCeHttpTransportError(
        "registered_project_not_found",
        "the registered Mergin project does not exist or is not readable",
        404,
      );
    }
    requireStatus(currentResult, 200, "current project");
    const currentProject = parseJsonResponse(
      currentResult,
      ProjectSummaryResponseSchema,
      "current project",
    );
    assertProjectIdentity(currentProject, projectPath.namespace, projectPath.projectName);
    if (currentProject.id !== request.expectedProjectId) {
      throw new MerginCeHttpTransportError(
        "upstream_project_identity_mismatch",
        "the Mergin project path now resolves to a different immutable project UUID",
      );
    }
    const currentVersion = parseVersionNumber(currentProject.version);
    if (currentVersion < request.expectedVersion) return null;

    const snapshotUrl = this.url(projectEndpoint);
    snapshotUrl.searchParams.set("version", versionName);
    const snapshotResult = await this.authenticatedRequest(
      "project version snapshot",
      snapshotUrl,
      this.metadataMaxBytes,
    );
    if (snapshotResult.status === 404) {
      throw versionGapError();
    }
    requireStatus(snapshotResult, 200, "project version snapshot");
    const snapshot = parseJsonResponse(
      snapshotResult,
      ProjectSnapshotResponseSchema,
      "project version snapshot",
    );
    assertProjectIdentity(snapshot, projectPath.namespace, projectPath.projectName);
    if (
      snapshot.id !== request.expectedProjectId ||
      snapshot.id !== currentProject.id ||
      snapshot.version !== versionName
    ) {
      throw new MerginCeHttpTransportError(
        "project_version_identity_mismatch",
        "Mergin returned a project snapshot with inconsistent identity",
      );
    }
    assertUniqueFilePaths(snapshot.files);

    const versionResult = await this.authenticatedRequest(
      "project version detail",
      this.url(
        `v1/project/version/${encodeURIComponent(snapshot.id)}/${encodeURIComponent(versionName)}`,
      ),
      this.metadataMaxBytes,
    );
    if (versionResult.status === 404) {
      throw versionGapError();
    }
    requireStatus(versionResult, 200, "project version detail");
    const version = parseJsonResponse(
      versionResult,
      ProjectVersionResponseSchema,
      "project version detail",
    );
    if (
      version.name !== versionName ||
      version.namespace !== projectPath.namespace ||
      version.project_name !== projectPath.projectName
    ) {
      throw new MerginCeHttpTransportError(
        "project_version_identity_mismatch",
        "Mergin returned version metadata with inconsistent identity",
      );
    }

    const versionManifestSha256 = projectVersionManifestSha256(snapshot, version);

    if (request.expectedVersion === 0) {
      const nativeV0IsEmpty =
        snapshot.files.length === 0 &&
        version.changes.added.length === 0 &&
        version.changes.updated.length === 0 &&
        version.changes.removed.length === 0;
      if (!nativeV0IsEmpty) {
        throw new MerginCeHttpTransportError(
          "invalid_native_v0_baseline",
          "Mergin v0 is not the native empty project-creation baseline",
        );
      }
      return NativeEmptyV0TransportValueSchema.parse({
        schemaVersion: 1,
        finalized: true,
        provenanceKind: MERGIN_NATIVE_EMPTY_V0_PROVENANCE,
        providerNamespace: this.providerNamespace,
        upstreamProjectId: snapshot.id,
        projectPath: `${snapshot.namespace}/${snapshot.name}`,
        projectVersion: 0,
        versionManifestSha256,
        merginAuthor: version.author,
        changes: [],
      });
    }

    const sourceMetadata = snapshot.files.find(
      (file) => file.path === ROCKDEV_GEOPACKAGE_PATH,
    );
    if (!sourceMetadata) {
      throw new MerginCeHttpTransportError(
        "source_geopackage_missing",
        "the immutable Mergin version has no Rockdev GeoPackage",
      );
    }
    if (sourceMetadata.size === 0) {
      throw new MerginCeHttpTransportError(
        "source_geopackage_integrity_failure",
        "the immutable Rockdev GeoPackage is empty",
      );
    }
    const sourceChangeKind = classifySourceChange(version.changes, sourceMetadata);
    if (sourceMetadata.size > this.geoPackageMaxBytes) {
      throw new MerginCeHttpTransportError(
        "response_too_large",
        "the Rockdev GeoPackage exceeds the configured byte limit",
      );
    }

    const sourceUrl = this.url(
      `v1/project/raw/${encodeURIComponent(projectPath.namespace)}/${encodeURIComponent(projectPath.projectName)}`,
    );
    sourceUrl.searchParams.set("file", ROCKDEV_GEOPACKAGE_PATH);
    sourceUrl.searchParams.set("version", versionName);
    const sourceResult = await this.authenticatedRequest(
      "project version GeoPackage",
      sourceUrl,
      this.geoPackageMaxBytes,
    );
    if (sourceResult.status === 404) {
      throw new MerginCeHttpTransportError(
        "source_geopackage_missing",
        "the immutable Rockdev GeoPackage cannot be read",
        404,
      );
    }
    requireStatus(sourceResult, 200, "project version GeoPackage");
    const sourceBytes = sourceResult.bytes ?? new Uint8Array();
    if (sourceBytes.byteLength !== sourceMetadata.size) {
      throw new MerginCeHttpTransportError(
        "source_geopackage_integrity_failure",
        "the Rockdev GeoPackage size does not match Mergin metadata",
      );
    }
    const sourceGeoPackageSha1 = createHash("sha1").update(sourceBytes).digest("hex");
    if (sourceGeoPackageSha1 !== sourceMetadata.checksum) {
      throw new MerginCeHttpTransportError(
        "source_geopackage_integrity_failure",
        "the Rockdev GeoPackage checksum does not match Mergin metadata",
      );
    }
    const sourceGeoPackageSha256 = createHash("sha256").update(sourceBytes).digest("hex");

    let nativeChangeset: NativeMerginChangeset | null = null;
    let nativeChangesetSha256: string | null = null;
    let changes: AddressableMerginChange[] = [];
    if (sourceChangeKind === "UPDATED") {
      const nativeChangesetUrl = this.url(
        `v1/resource/changesets/${encodeURIComponent(projectPath.namespace)}/${encodeURIComponent(projectPath.projectName)}/${encodeURIComponent(versionName)}`,
      );
      nativeChangesetUrl.searchParams.set("path", ROCKDEV_GEOPACKAGE_PATH);
      const nativeChangesetResult = await this.authenticatedRequest(
        "native GeoDiff changeset",
        nativeChangesetUrl,
        this.nativeChangesetMaxBytes,
      );
      if (nativeChangesetResult.status === 404) {
        throw new MerginCeHttpTransportError(
          "native_changeset_unavailable",
          "Mergin has no native GeoDiff for the updated Rockdev GeoPackage",
          404,
        );
      }
      requireStatus(nativeChangesetResult, 200, "native GeoDiff changeset");
      nativeChangeset = parseJsonResponse(
        nativeChangesetResult,
        NativeMerginChangesetSchema,
        "native GeoDiff changeset",
      );
      nativeChangesetSha256 = createHash("sha256")
        .update(canonicalJson(nativeChangeset))
        .digest("hex");
    }

    if (sourceChangeKind !== "UNCHANGED") {
      let extraction: z.infer<typeof GeoPackageExtractionOutputSchema>;
      try {
        extraction = GeoPackageExtractionOutputSchema.parse(
          await this.extractGeoPackage({
            providerNamespace: this.providerNamespace,
            upstreamProjectId: snapshot.id,
            projectPath: `${snapshot.namespace}/${snapshot.name}`,
            projectVersion: request.expectedVersion,
            expectedFieldSchemaVersion: request.fieldSchemaVersion,
            merginAuthor: version.author,
            sourceGeoPackage: {
              path: ROCKDEV_GEOPACKAGE_PATH,
              bytes: sourceBytes.slice(),
              size: sourceMetadata.size,
              sha1: sourceGeoPackageSha1,
              sha256: sourceGeoPackageSha256,
              changeKind: sourceChangeKind,
            },
            nativeChangeset,
            nativeChangesetSha256,
          }),
        );
      } catch (error) {
        if (error instanceof MerginGeoPackageExtractionError) {
          throw new MerginCeHttpTransportError(
            error.code,
            "the immutable GeoPackage failed deterministic extraction",
          );
        }
        throw new MerginCeHttpTransportError(
          "invalid_geopackage_extraction",
          "the GeoPackage extractor returned an invalid domain change set",
        );
      }
      if (extraction.fieldSchemaVersion !== request.fieldSchemaVersion) {
        throw new MerginCeHttpTransportError(
          "field_schema_version_mismatch",
          "the GeoPackage extractor used another registered field schema version",
        );
      }
      changes = extraction.changes;
    }

    return FinalTransportValueSchema.parse({
      schemaVersion: 1,
      finalized: true,
      provenanceKind: MERGIN_NATIVE_GPKG_V1_PROVENANCE,
      providerNamespace: this.providerNamespace,
      upstreamProjectId: snapshot.id,
      projectPath: `${snapshot.namespace}/${snapshot.name}`,
      projectVersion: request.expectedVersion,
      versionManifestSha256,
      fieldSchemaVersion: request.fieldSchemaVersion,
      merginAuthor: version.author,
      sourceGeoPackagePath: ROCKDEV_GEOPACKAGE_PATH,
      sourceGeoPackageSize: sourceMetadata.size,
      sourceGeoPackageSha1,
      sourceGeoPackageSha256,
      sourceChangeKind,
      nativeChangesetSha256,
      changes,
    });
  }

  /**
   * Reads one attachment from an immutable historical CE version. The method
   * re-reads the exact current and prior snapshots plus version-detail page,
   * proves that the target path was added or content-updated in this version,
   * verifies the full manifest digest and accepted author, and only then
   * fetches and checks the named historical file.
   */
  async readHistoricalAttachment(input: {
    providerNamespace: string;
    expectedProjectId: string;
    projectPath: string;
    expectedVersion: number;
    expectedVersionManifestSha256: string;
    expectedMerginAuthor: string;
    relativePath: string;
  }): Promise<MerginHistoricalAttachment> {
    const request = HistoricalAttachmentRequestSchema.parse(input);
    if (request.providerNamespace !== this.providerNamespace) {
      throw new MerginCeHttpTransportError(
        "provider_namespace_mismatch",
        "the attachment source belongs to another configured Mergin provider",
      );
    }
    const projectPath = MerginProjectPathSchema.parse(request.projectPath);
    await this.ensureCompatibility();

    const versionName = `v${request.expectedVersion}`;
    const projectEndpoint = `v1/project/${encodeURIComponent(projectPath.namespace)}/${encodeURIComponent(projectPath.projectName)}`;
    const currentResult = await this.authenticatedRequest(
      "current project for historical attachment",
      this.url(projectEndpoint),
      this.metadataMaxBytes,
    );
    if (currentResult.status === 404) {
      throw new MerginCeHttpTransportError(
        "registered_project_not_found",
        "the registered Mergin project does not exist or is not readable",
        404,
      );
    }
    requireStatus(currentResult, 200, "current project for historical attachment");
    const currentProject = parseJsonResponse(
      currentResult,
      ProjectSummaryResponseSchema,
      "current project for historical attachment",
    );
    assertProjectIdentity(currentProject, projectPath.namespace, projectPath.projectName);
    if (currentProject.id !== request.expectedProjectId) {
      throw new MerginCeHttpTransportError(
        "upstream_project_identity_mismatch",
        "the Mergin project path resolves to another immutable project UUID",
      );
    }
    if (parseVersionNumber(currentProject.version) < request.expectedVersion) {
      throw versionGapError();
    }

    const snapshotUrl = this.url(projectEndpoint);
    snapshotUrl.searchParams.set("version", versionName);
    const snapshotResult = await this.authenticatedRequest(
      "historical attachment project snapshot",
      snapshotUrl,
      this.metadataMaxBytes,
    );
    if (snapshotResult.status === 404) throw versionGapError();
    requireStatus(snapshotResult, 200, "historical attachment project snapshot");
    const snapshot = parseJsonResponse(
      snapshotResult,
      ProjectSnapshotResponseSchema,
      "historical attachment project snapshot",
    );
    assertProjectIdentity(snapshot, projectPath.namespace, projectPath.projectName);
    if (
      snapshot.id !== request.expectedProjectId ||
      snapshot.id !== currentProject.id ||
      snapshot.version !== versionName
    ) {
      throw new MerginCeHttpTransportError(
        "project_version_identity_mismatch",
        "Mergin returned a historical attachment snapshot with inconsistent identity",
      );
    }
    assertUniqueFilePaths(snapshot.files);

    const versionResult = await this.authenticatedRequest(
      "historical attachment version detail",
      this.url(
        `v1/project/version/${encodeURIComponent(snapshot.id)}/${encodeURIComponent(versionName)}`,
      ),
      this.metadataMaxBytes,
    );
    if (versionResult.status === 404) throw versionGapError();
    requireStatus(versionResult, 200, "historical attachment version detail");
    const version = parseJsonResponse(
      versionResult,
      ProjectVersionResponseSchema,
      "historical attachment version detail",
    );
    if (
      version.name !== versionName ||
      version.namespace !== projectPath.namespace ||
      version.project_name !== projectPath.projectName
    ) {
      throw new MerginCeHttpTransportError(
        "project_version_identity_mismatch",
        "Mergin returned historical attachment version metadata with inconsistent identity",
      );
    }

    const versionManifestSha256 = projectVersionManifestSha256(snapshot, version);
    if (
      versionManifestSha256 !== request.expectedVersionManifestSha256 ||
      version.author !== request.expectedMerginAuthor
    ) {
      throw new MerginCeHttpTransportError(
        "historical_attachment_identity_mismatch",
        "the historical attachment version evidence no longer matches the accepted Rockdev event",
      );
    }
    const file = snapshot.files.find((candidate) => candidate.path === request.relativePath);
    if (!file) {
      throw new MerginCeHttpTransportError(
        "historical_attachment_missing",
        "the accepted attachment path is absent from the immutable Mergin version manifest",
        404,
      );
    }
    const addedMatches = version.changes.added.filter(
      (candidate) => candidate.path === request.relativePath,
    );
    const updatedMatches = version.changes.updated.filter(
      (candidate) => candidate.path === request.relativePath,
    );
    const removedMatches = version.changes.removed.filter(
      (candidate) => candidate.path === request.relativePath,
    );
    if (
      removedMatches.length !== 0 ||
      addedMatches.length + updatedMatches.length !== 1
    ) {
      throw new MerginCeHttpTransportError(
        "historical_attachment_identity_mismatch",
        "the attachment path was not changed exactly once in the accepted Mergin version",
      );
    }
    const manifestFileChangeKind = addedMatches.length === 1 ? "ADDED" : "UPDATED";
    const changeDescriptor = (addedMatches[0] ?? updatedMatches[0])!;
    if (
      changeDescriptor.size !== file.size ||
      changeDescriptor.checksum !== file.checksum
    ) {
      throw new MerginCeHttpTransportError(
        "historical_attachment_identity_mismatch",
        "the attachment change descriptor does not match the immutable version manifest",
      );
    }

    const previousVersionName = `v${request.expectedVersion - 1}`;
    const previousSnapshotUrl = this.url(projectEndpoint);
    previousSnapshotUrl.searchParams.set("version", previousVersionName);
    const previousSnapshotResult = await this.authenticatedRequest(
      "previous historical attachment project snapshot",
      previousSnapshotUrl,
      this.metadataMaxBytes,
    );
    if (previousSnapshotResult.status === 404) {
      throw new MerginCeHttpTransportError(
        "historical_attachment_identity_mismatch",
        "the prior immutable project snapshot required for attachment provenance is absent",
        404,
      );
    }
    requireStatus(
      previousSnapshotResult,
      200,
      "previous historical attachment project snapshot",
    );
    const previousSnapshot = parseJsonResponse(
      previousSnapshotResult,
      ProjectSnapshotResponseSchema,
      "previous historical attachment project snapshot",
    );
    assertProjectIdentity(
      previousSnapshot,
      projectPath.namespace,
      projectPath.projectName,
    );
    if (
      previousSnapshot.id !== request.expectedProjectId ||
      previousSnapshot.id !== currentProject.id ||
      previousSnapshot.id !== snapshot.id ||
      previousSnapshot.version !== previousVersionName
    ) {
      throw new MerginCeHttpTransportError(
        "project_version_identity_mismatch",
        "Mergin returned a prior attachment snapshot with inconsistent identity",
      );
    }
    assertUniqueFilePaths(previousSnapshot.files);
    const previousFile = previousSnapshot.files.find(
      (candidate) => candidate.path === request.relativePath,
    );
    if (
      (manifestFileChangeKind === "ADDED" && previousFile !== undefined) ||
      (manifestFileChangeKind === "UPDATED" && (
        previousFile === undefined || previousFile.checksum === file.checksum
      ))
    ) {
      throw new MerginCeHttpTransportError(
        "historical_attachment_identity_mismatch",
        "the attachment change kind is inconsistent with the prior immutable manifest",
      );
    }
    const previousManifestFileSha1 = manifestFileChangeKind === "UPDATED"
      ? previousFile!.checksum
      : null;
    if (file.size <= 0 || file.size > this.attachmentMaxBytes) {
      throw new MerginCeHttpTransportError(
        file.size <= 0 ? "historical_attachment_integrity_failure" : "response_too_large",
        "the historical attachment violates the configured byte boundary",
      );
    }

    const fileUrl = this.url(
      `v1/project/raw/${encodeURIComponent(projectPath.namespace)}/${encodeURIComponent(projectPath.projectName)}`,
    );
    fileUrl.searchParams.set("file", request.relativePath);
    fileUrl.searchParams.set("version", versionName);
    const fileResult = await this.authenticatedRequest(
      "historical attachment file",
      fileUrl,
      this.attachmentMaxBytes,
    );
    if (fileResult.status === 404) {
      throw new MerginCeHttpTransportError(
        "historical_attachment_missing",
        "the immutable historical attachment cannot be read",
        404,
      );
    }
    requireStatus(fileResult, 200, "historical attachment file");
    const bytes = fileResult.bytes ?? new Uint8Array();
    if (
      bytes.byteLength !== file.size ||
      createHash("sha1").update(bytes).digest("hex") !== file.checksum
    ) {
      throw new MerginCeHttpTransportError(
        "historical_attachment_integrity_failure",
        "the historical attachment bytes do not match their immutable manifest entry",
      );
    }

    return {
      schemaVersion: 1,
      providerNamespace: this.providerNamespace,
      upstreamProjectId: snapshot.id,
      projectPath: `${snapshot.namespace}/${snapshot.name}`,
      projectVersion: request.expectedVersion,
      versionManifestSha256,
      merginAuthor: version.author,
      versionCreatedAt: new Date(version.created).toISOString(),
      relativePath: request.relativePath,
      manifestFileChangeKind,
      previousManifestFileSha1,
      manifestFileSha1: file.checksum,
      manifestFileByteSize: file.size,
      bytes: bytes.slice(),
    };
  }

  private async ensureCompatibility(): Promise<void> {
    const compatibilityAge =
      this.compatibilityVerifiedAt === null
        ? null
        : this.now() - this.compatibilityVerifiedAt;
    if (
      compatibilityAge !== null &&
      compatibilityAge >= 0 &&
      compatibilityAge < COMPATIBILITY_CACHE_MS
    ) {
      return;
    }
    await this.readCompatibilityDocument();
  }

  private async authenticatedRequest(
    label: string,
    url: URL,
    maxBytes: number,
  ): Promise<HttpResult> {
    let token = await this.getToken();
    let result = await this.performRequest(
      label,
      url,
      {
        method: "GET",
        headers: { accept: "application/json", authorization: `Bearer ${token.value}` },
      },
      maxBytes,
    );
    if (result.status !== 401) return result;

    if (this.token?.value === token.value) this.token = null;
    token = await this.getToken();
    result = await this.performRequest(
      label,
      url,
      {
        method: "GET",
        headers: { accept: "application/json", authorization: `Bearer ${token.value}` },
      },
      maxBytes,
    );
    if (result.status === 401) {
      if (this.token?.value === token.value) this.token = null;
      throw new MerginCeHttpTransportError(
        "authentication_failed",
        "Mergin rejected the dedicated reader session",
        401,
      );
    }
    return result;
  }

  private async getToken(): Promise<CachedToken> {
    if (this.token && this.token.expiresAt - TOKEN_REFRESH_SKEW_MS > this.now()) {
      return this.token;
    }
    if (!this.loginPromise) {
      this.loginPromise = this.login().finally(() => {
        this.loginPromise = null;
      });
    }
    this.token = await this.loginPromise;
    return this.token;
  }

  private async login(): Promise<CachedToken> {
    let credential: z.infer<typeof CredentialSchema>;
    try {
      credential = CredentialSchema.parse(await this.readCredential());
    } catch {
      throw new MerginCeHttpTransportError(
        "credential_unavailable",
        "the dedicated Mergin reader credential is unavailable",
      );
    }

    const result = await this.performRequest(
      "reader login",
      this.url("v1/auth/login"),
      {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify(credential),
      },
      this.metadataMaxBytes,
    );
    if (result.status === 400 || result.status === 401 || result.status === 403) {
      throw new MerginCeHttpTransportError(
        "authentication_failed",
        "Mergin rejected the dedicated reader credential",
        result.status,
      );
    }
    requireStatus(result, 200, "reader login");
    const response = parseJsonResponse(result, LoginResponseSchema, "reader login");
    const expiresAt = Date.parse(response.session.expire);
    if (!Number.isFinite(expiresAt) || expiresAt <= this.now()) {
      throw new MerginCeHttpTransportError(
        "invalid_mergin_response",
        "Mergin returned an expired reader session",
      );
    }
    return { value: response.session.token, expiresAt };
  }

  private async performRequest(
    label: string,
    url: URL,
    init: RequestInit,
    maxBytes: number,
  ): Promise<HttpResult> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.requestTimeoutMs);
    try {
      const response = await this.fetchImplementation(url, {
        ...init,
        signal: controller.signal,
        redirect: "error",
        credentials: "omit",
      });
      if (response.status < 200 || response.status >= 300) {
        await discardResponse(response);
        return {
          status: response.status,
          contentType: response.headers.get("content-type"),
          bytes: null,
        };
      }
      const bytes = await readBoundedBody(response, maxBytes, label);
      return {
        status: response.status,
        contentType: response.headers.get("content-type"),
        bytes,
      };
    } catch (error) {
      if (error instanceof MerginCeHttpTransportError) throw error;
      if (controller.signal.aborted) {
        throw new MerginCeHttpTransportError(
          "upstream_timeout",
          `Mergin ${label} request timed out`,
        );
      }
      throw new MerginCeHttpTransportError(
        "upstream_network_error",
        `Mergin ${label} request failed`,
      );
    } finally {
      clearTimeout(timeout);
    }
  }

  private url(path: string): URL {
    return new URL(path, this.baseUrl);
  }
}

function parseBaseUrl(input: string | URL): URL {
  let url: URL;
  try {
    url = new URL(input.toString());
  } catch {
    throw new TypeError("Mergin base URL must be an absolute URL");
  }
  const loopback =
    url.hostname === "localhost" ||
    url.hostname.endsWith(".localhost") ||
    isIpv4Loopback(url.hostname) ||
    url.hostname === "[::1]";
  const internalControl =
    url.protocol === "http:" &&
    url.hostname === "mergin-server" &&
    url.port === "5000";
  if (
    url.protocol !== "https:" &&
    !(url.protocol === "http:" && loopback) &&
    !internalControl
  ) {
    throw new TypeError(
      "Mergin base URL must use HTTPS except on loopback or the exact internal control origin",
    );
  }
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/") {
    throw new TypeError("Mergin base URL must be an origin without credentials or a path");
  }
  return url;
}

function isIpv4Loopback(hostname: string): boolean {
  const parts = hostname.split(".");
  if (parts.length !== 4 || parts[0] !== "127") return false;
  return parts.every((part) => /^\d{1,3}$/u.test(part) && Number(part) <= 255);
}

function boundedInteger(
  value: number | undefined,
  fallback: number,
  minimum: number,
  maximum: number,
  label: string,
): number {
  const parsed = value ?? fallback;
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new TypeError(`${label} must be an integer between ${minimum} and ${maximum}`);
  }
  return parsed;
}

function parseVersionNumber(versionName: string): number {
  const parsed = Number.parseInt(versionName.slice(1), 10);
  if (!Number.isSafeInteger(parsed)) {
    throw new MerginCeHttpTransportError(
      "invalid_mergin_response",
      "Mergin returned an invalid project version",
    );
  }
  return parsed;
}

/**
 * Orders manifest paths by Unicode scalar value without consulting the host's
 * locale or ICU data. Unpaired UTF-16 surrogates are compared by their code
 * unit value, which also remains deterministic for malformed-but-parseable
 * JSON strings.
 */
export function compareMerginManifestPaths(left: string, right: string): number {
  const leftIterator = left[Symbol.iterator]();
  const rightIterator = right[Symbol.iterator]();
  while (true) {
    const leftPart = leftIterator.next();
    const rightPart = rightIterator.next();
    if (leftPart.done || rightPart.done) {
      if (leftPart.done && rightPart.done) return 0;
      return leftPart.done ? -1 : 1;
    }
    const leftCodePoint = leftPart.value.codePointAt(0);
    const rightCodePoint = rightPart.value.codePointAt(0);
    if (leftCodePoint === undefined || rightCodePoint === undefined) {
      throw new Error("unreachable empty Unicode iterator value");
    }
    if (leftCodePoint < rightCodePoint) return -1;
    if (leftCodePoint > rightCodePoint) return 1;
  }
}

function assertProjectIdentity(
  project: { namespace: string; name: string },
  namespace: string,
  projectName: string,
): void {
  if (project.namespace !== namespace || project.name !== projectName) {
    throw new MerginCeHttpTransportError(
      "project_identity_mismatch",
      "Mergin returned a project with inconsistent identity",
    );
  }
}

function assertUniqueFilePaths(files: Array<{ path: string }>): void {
  const paths = new Set<string>();
  for (const file of files) {
    if (paths.has(file.path)) {
      throw new MerginCeHttpTransportError(
        "invalid_mergin_response",
        "Mergin returned duplicate paths in the project manifest",
      );
    }
    paths.add(file.path);
  }
}

function projectVersionManifestSha256(
  snapshot: z.infer<typeof ProjectSnapshotResponseSchema>,
  version: z.infer<typeof ProjectVersionResponseSchema>,
): string {
  const files = snapshot.files
    .map((file) => ({ path: file.path, size: file.size, checksum: file.checksum }))
    .sort((left, right) => compareMerginManifestPaths(left.path, right.path));
  return createHash("sha256")
    .update(
      canonicalJson({
        schemaVersion: 1,
        projectId: snapshot.id,
        namespace: snapshot.namespace,
        projectName: snapshot.name,
        version: snapshot.version,
        author: version.author,
        created: version.created,
        files,
      }),
    )
    .digest("hex");
}

function classifySourceChange(
  changes: z.infer<typeof VersionChangesResponseSchema>,
  snapshotFile: z.infer<typeof MerginFileResponseSchema>,
): MerginSourceChangeKind {
  const addedChanges = changes.added.filter(
    (file) => file.path === ROCKDEV_GEOPACKAGE_PATH,
  );
  const updatedChanges = changes.updated.filter(
    (file) => file.path === ROCKDEV_GEOPACKAGE_PATH,
  );
  const removedChanges = changes.removed.filter(
    (file) => file.path === ROCKDEV_GEOPACKAGE_PATH,
  );
  if (removedChanges.length !== 0) {
    throw new MerginCeHttpTransportError(
      "source_geopackage_removed",
      "the immutable version removes the Rockdev GeoPackage",
    );
  }
  if (addedChanges.length === 0 && updatedChanges.length === 0) return "UNCHANGED";
  if (addedChanges.length + updatedChanges.length !== 1) {
    throw new MerginCeHttpTransportError(
      "invalid_mergin_response",
      "Mergin returned an ambiguous Rockdev GeoPackage change",
    );
  }
  const changedFile = addedChanges[0] ?? updatedChanges[0];
  if (
    changedFile?.size !== snapshotFile.size ||
    changedFile.checksum !== snapshotFile.checksum
  ) {
    throw new MerginCeHttpTransportError(
      "source_geopackage_integrity_failure",
      "the Rockdev GeoPackage change does not match the immutable version manifest",
    );
  }
  return addedChanges.length === 1 ? "ADDED" : "UPDATED";
}

function versionGapError(): MerginCeHttpTransportError {
  return new MerginCeHttpTransportError(
    "project_version_gap",
    "Mergin reports a later project version but the expected immutable version is missing",
    404,
  );
}

function requireStatus(result: HttpResult, expected: number, label: string): void {
  if (result.status === expected) return;
  if (result.status === 401) {
    throw new MerginCeHttpTransportError(
      "authentication_failed",
      "Mergin rejected the dedicated reader session",
      401,
    );
  }
  if (result.status === 403) {
    throw new MerginCeHttpTransportError(
      "upstream_forbidden",
      `Mergin denied the ${label} request`,
      403,
    );
  }
  throw new MerginCeHttpTransportError(
    "upstream_http_error",
    `Mergin ${label} request returned an unexpected status`,
    result.status,
  );
}

function parseJsonResponse<Output>(
  result: HttpResult,
  schema: z.ZodType<Output>,
  label: string,
): Output {
  const contentType = result.contentType?.split(";", 1)[0]?.trim().toLowerCase();
  if (contentType !== "application/json") {
    throw new MerginCeHttpTransportError(
      "invalid_mergin_response",
      `Mergin ${label} response is not JSON`,
    );
  }
  return parseJsonBytes(result.bytes ?? new Uint8Array(), schema, label);
}

function parseJsonBytes<Output>(
  bytes: Uint8Array,
  schema: z.ZodType<Output>,
  label: string,
): Output {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return schema.parse(JSON.parse(text) as unknown);
  } catch {
    throw new MerginCeHttpTransportError(
      "invalid_mergin_response",
      `Mergin ${label} response failed schema validation`,
    );
  }
}

async function readBoundedBody(
  response: Response,
  maxBytes: number,
  label: string,
): Promise<Uint8Array> {
  const declaredLength = response.headers.get("content-length");
  if (declaredLength !== null) {
    const parsedLength = Number(declaredLength);
    if (!Number.isSafeInteger(parsedLength) || parsedLength < 0) {
      await discardResponse(response);
      throw new MerginCeHttpTransportError(
        "invalid_mergin_response",
        `Mergin ${label} response has an invalid content length`,
      );
    }
    if (parsedLength > maxBytes) {
      await discardResponse(response);
      throw new MerginCeHttpTransportError(
        "response_too_large",
        `Mergin ${label} response exceeds the configured byte limit`,
      );
    }
  }

  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      total += chunk.value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new MerginCeHttpTransportError(
          "response_too_large",
          `Mergin ${label} response exceeds the configured byte limit`,
        );
      }
      chunks.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

async function discardResponse(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Error responses are intentionally not read or retained: their bodies may
    // contain echoed credentials, tokens, internal paths, or proxy details.
  }
}
