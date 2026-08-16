import { createHash } from "node:crypto";
import {
  canonicalJson,
  MerginEntityKindSchema,
  NonEmptyIdentifierSchema,
  Sha256Schema,
  UuidSchema,
} from "@topomare/contracts";
import { z } from "zod";

export const MERGIN_CE_IMAGE_TARGET_TAG = "2025.7.3" as const;
export const MERGIN_CE_REPORTED_VERSION = "2025.6.2" as const;
export const MERGIN_CE_REPORTED_BUILD_HASH =
  "8e650d6ba51695ba3071b0a7ed34e864e1773aa8" as const;
export const MERGIN_NATIVE_EMPTY_V0_PROVENANCE = "MERGIN_NATIVE_EMPTY_V0" as const;
export const MERGIN_NATIVE_GPKG_V1_PROVENANCE = "MERGIN_NATIVE_GPKG_V1" as const;
export const ROCKDEV_GEOPACKAGE_PATH = "rockdev.gpkg" as const;

export type MerginVersionProvenanceKind =
  | typeof MERGIN_NATIVE_EMPTY_V0_PROVENANCE
  | typeof MERGIN_NATIVE_GPKG_V1_PROVENANCE;

const Sha1Schema = z
  .string()
  .regex(/^[a-f0-9]{40}$/u, "expected lowercase SHA-1 hex");

const ProjectPathSchema = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .refine(
    (path) =>
      !path.startsWith("/") &&
      !path.includes("\\") &&
      path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== ".."),
    "expected a normalized namespace-relative Mergin project path",
  );

const CompatibilityDocumentSchema = z
  .object({
    product: z.literal("Mergin Maps Server"),
    edition: z.literal("CE"),
    imageTargetTag: z.literal(MERGIN_CE_IMAGE_TARGET_TAG),
    reportedVersion: z.literal(MERGIN_CE_REPORTED_VERSION),
    buildHash: z.literal(MERGIN_CE_REPORTED_BUILD_HASH),
  })
  .strict();

/**
 * The extractor must retain an addressable source identity even when the
 * feature payload is invalid. This lets Rockdev quarantine bad source data
 * without minting a false entity kind or feature identifier.
 */
export const AddressableMerginChangeSchema = z
  .object({
    operation: z.enum(["UPSERT", "DELETE"]),
    entityKind: MerginEntityKindSchema,
    featureId: UuidSchema,
  })
  .passthrough();
export type AddressableMerginChange = z.infer<typeof AddressableMerginChangeSchema>;

export const MerginSourceChangeKindSchema = z.enum(["ADDED", "UPDATED", "UNCHANGED"]);
export type MerginSourceChangeKind = z.infer<typeof MerginSourceChangeKindSchema>;

const NativeGpkgV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    finalized: z.literal(true),
    provenanceKind: z.literal(MERGIN_NATIVE_GPKG_V1_PROVENANCE),
    providerNamespace: NonEmptyIdentifierSchema,
    upstreamProjectId: UuidSchema,
    projectPath: ProjectPathSchema,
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

const NativeEmptyV0BaselineSchema = z
  .object({
    schemaVersion: z.literal(1),
    finalized: z.literal(true),
    provenanceKind: z.literal(MERGIN_NATIVE_EMPTY_V0_PROVENANCE),
    providerNamespace: NonEmptyIdentifierSchema,
    upstreamProjectId: UuidSchema,
    projectPath: ProjectPathSchema,
    projectVersion: z.literal(0),
    versionManifestSha256: Sha256Schema,
    merginAuthor: NonEmptyIdentifierSchema,
    changes: z.array(AddressableMerginChangeSchema).length(0),
  })
  .strict();

const FinalTransportVersionSchema = z
  .discriminatedUnion("provenanceKind", [NativeEmptyV0BaselineSchema, NativeGpkgV1Schema])
  .superRefine((version, context) => {
    if (version.provenanceKind !== MERGIN_NATIVE_GPKG_V1_PROVENANCE) return;
    if (version.sourceChangeKind === "UPDATED" && version.nativeChangesetSha256 === null) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["nativeChangesetSha256"],
        message: "an updated GeoPackage requires native GeoDiff provenance",
      });
    }
    if (version.sourceChangeKind !== "UPDATED" && version.nativeChangesetSha256 !== null) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["nativeChangesetSha256"],
        message: "only an updated GeoPackage has native GeoDiff provenance",
      });
    }
    if (version.sourceChangeKind === "UNCHANGED" && version.changes.length !== 0) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["changes"],
        message: "an unchanged GeoPackage must be a domain no-op",
      });
    }
  });

export interface RegisteredMerginProject {
  id: string;
  providerNamespace: string;
  upstreamProjectId: string;
  projectPath: string;
  fieldSchemaVersion: string;
  nextVersion: number;
}

export interface MerginCeNetworkTransport {
  /** Returns a normalized, release-pinned view of Mergin's `/config` response. */
  readCompatibilityDocument(): Promise<unknown>;

  /**
   * Returns the immutable native empty v0 baseline or an exact-version native
   * GeoPackage extraction, or null when that version does not exist yet.
   */
  readFinalProjectVersion(input: {
    providerNamespace: string;
    expectedProjectId: string;
    projectPath: string;
    expectedVersion: number;
    fieldSchemaVersion: string;
  }): Promise<unknown | null>;
}

interface MerginCeFinalVersionCommon {
  schemaVersion: 1;
  providerNamespace: string;
  upstreamProjectId: string;
  projectPath: string;
  projectVersion: number;
  versionManifestSha256: string;
  fieldSchemaVersion: string;
  merginAuthor: string;
  changes: AddressableMerginChange[];
  changesetSha256: string;
  canonicalPayload: string;
}

export interface MerginCeEmptyV0FinalVersion extends MerginCeFinalVersionCommon {
  provenanceKind: typeof MERGIN_NATIVE_EMPTY_V0_PROVENANCE;
  projectVersion: 0;
}

export interface MerginCeNativeGpkgV1FinalVersion extends MerginCeFinalVersionCommon {
  provenanceKind: typeof MERGIN_NATIVE_GPKG_V1_PROVENANCE;
  sourceGeoPackagePath: typeof ROCKDEV_GEOPACKAGE_PATH;
  sourceGeoPackageSize: number;
  sourceGeoPackageSha1: string;
  sourceGeoPackageSha256: string;
  sourceChangeKind: MerginSourceChangeKind;
  nativeChangesetSha256: string | null;
}

export type MerginCeFinalVersion =
  | MerginCeEmptyV0FinalVersion
  | MerginCeNativeGpkgV1FinalVersion;

export class MerginCeAdapterError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly cause?: unknown,
  ) {
    super(message);
  }
}

export class MerginCe2025_7_3Adapter {
  constructor(private readonly transport: MerginCeNetworkTransport) {}

  async readFinalVersion(project: RegisteredMerginProject): Promise<MerginCeFinalVersion | null> {
    try {
      CompatibilityDocumentSchema.parse(await this.transport.readCompatibilityDocument());
    } catch (error) {
      throw new MerginCeAdapterError(
        "incompatible_mergin_server",
        `the adapter requires Mergin Maps CE image target ${MERGIN_CE_IMAGE_TARGET_TAG} reporting ${MERGIN_CE_REPORTED_VERSION} build ${MERGIN_CE_REPORTED_BUILD_HASH}`,
        error,
      );
    }

    const transportValue = await this.transport.readFinalProjectVersion({
      providerNamespace: project.providerNamespace,
      expectedProjectId: project.upstreamProjectId,
      projectPath: project.projectPath,
      expectedVersion: project.nextVersion,
      fieldSchemaVersion: project.fieldSchemaVersion,
    });
    if (transportValue === null) return null;

    let finalVersion: z.infer<typeof FinalTransportVersionSchema>;
    try {
      finalVersion = FinalTransportVersionSchema.parse(transportValue);
    } catch (error) {
      throw new MerginCeAdapterError(
        "invalid_final_native_version",
        "Mergin final-version native provenance payload is invalid or not finalized",
        error,
      );
    }

    if (
      finalVersion.providerNamespace !== project.providerNamespace ||
      finalVersion.upstreamProjectId !== project.upstreamProjectId ||
      finalVersion.projectPath !== project.projectPath
    ) {
      throw new MerginCeAdapterError(
        "project_identity_mismatch",
        "Mergin final-version provenance belongs to another registered project",
      );
    }
    if (finalVersion.projectVersion !== project.nextVersion) {
      throw new MerginCeAdapterError(
        "project_version_identity_mismatch",
        "Mergin final-version provenance names another requested project version",
      );
    }
    if (
      finalVersion.provenanceKind === MERGIN_NATIVE_GPKG_V1_PROVENANCE &&
      finalVersion.fieldSchemaVersion !== project.fieldSchemaVersion
    ) {
      throw new MerginCeAdapterError(
        "field_schema_version_mismatch",
        "Mergin GeoPackage extraction used another registered field schema version",
      );
    }

    const positiveVersionFields =
      finalVersion.provenanceKind === MERGIN_NATIVE_GPKG_V1_PROVENANCE
        ? {
            fieldSchemaVersion: finalVersion.fieldSchemaVersion,
            sourceGeoPackagePath: finalVersion.sourceGeoPackagePath,
            sourceGeoPackageSize: finalVersion.sourceGeoPackageSize,
            sourceGeoPackageSha1: finalVersion.sourceGeoPackageSha1,
            sourceGeoPackageSha256: finalVersion.sourceGeoPackageSha256,
            sourceChangeKind: finalVersion.sourceChangeKind,
            nativeChangesetSha256: finalVersion.nativeChangesetSha256,
          }
        : {};
    const canonicalPayload = canonicalJson({
      schemaVersion: finalVersion.schemaVersion,
      provenanceKind: finalVersion.provenanceKind,
      providerNamespace: finalVersion.providerNamespace,
      upstreamProjectId: finalVersion.upstreamProjectId,
      projectPath: finalVersion.projectPath,
      projectVersion: finalVersion.projectVersion,
      versionManifestSha256: finalVersion.versionManifestSha256,
      ...positiveVersionFields,
      merginAuthor: finalVersion.merginAuthor,
      changes: finalVersion.changes,
    });
    const changesetSha256 = createHash("sha256").update(canonicalPayload).digest("hex");

    const common = {
      schemaVersion: 1 as const,
      providerNamespace: finalVersion.providerNamespace,
      upstreamProjectId: finalVersion.upstreamProjectId,
      projectPath: finalVersion.projectPath,
      projectVersion: finalVersion.projectVersion,
      versionManifestSha256: finalVersion.versionManifestSha256,
      fieldSchemaVersion:
        finalVersion.provenanceKind === MERGIN_NATIVE_GPKG_V1_PROVENANCE
          ? finalVersion.fieldSchemaVersion
          : project.fieldSchemaVersion,
      merginAuthor: finalVersion.merginAuthor,
      changes: finalVersion.changes,
      changesetSha256,
      canonicalPayload,
    };

    if (finalVersion.provenanceKind === MERGIN_NATIVE_EMPTY_V0_PROVENANCE) {
      return {
        ...common,
        provenanceKind: MERGIN_NATIVE_EMPTY_V0_PROVENANCE,
        projectVersion: 0,
      };
    }
    return {
      ...common,
      provenanceKind: MERGIN_NATIVE_GPKG_V1_PROVENANCE,
      sourceGeoPackagePath: finalVersion.sourceGeoPackagePath,
      sourceGeoPackageSize: finalVersion.sourceGeoPackageSize,
      sourceGeoPackageSha1: finalVersion.sourceGeoPackageSha1,
      sourceGeoPackageSha256: finalVersion.sourceGeoPackageSha256,
      sourceChangeKind: finalVersion.sourceChangeKind,
      nativeChangesetSha256: finalVersion.nativeChangesetSha256,
    };
  }
}
