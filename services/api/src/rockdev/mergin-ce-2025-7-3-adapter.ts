import { createHash } from "node:crypto";
import {
  canonicalJson,
  MerginEntityKindSchema,
  NonEmptyIdentifierSchema,
  Sha256Schema,
  UuidSchema,
} from "@topomare/contracts";
import { z } from "zod";

export const MERGIN_CE_SUPPORTED_VERSION = "2025.7.3" as const;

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
    version: z.literal(MERGIN_CE_SUPPORTED_VERSION),
  })
  .strict();

/**
 * The companion transport must retain an addressable source identity even when
 * the feature payload is invalid. This lets Rockdev quarantine bad source data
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

const FinalVersionCompanionSchema = z
  .object({
    schemaVersion: z.literal(1),
    finalized: z.literal(true),
    providerNamespace: NonEmptyIdentifierSchema,
    projectPath: ProjectPathSchema,
    projectVersion: z.number().int().nonnegative().safe(),
    versionManifestSha256: Sha256Schema,
    fieldSchemaVersion: NonEmptyIdentifierSchema,
    merginAuthor: NonEmptyIdentifierSchema,
    changes: z.array(AddressableMerginChangeSchema).max(10_000),
  })
  .strict();

export interface RegisteredMerginProject {
  id: string;
  providerNamespace: string;
  projectPath: string;
  fieldSchemaVersion: string;
  nextVersion: number;
}

export interface MerginCeNetworkTransport {
  /**
   * Returns a normalized view of Mergin's `/config` response. The concrete
   * HTTP/login implementation owns response-shape translation and secrets.
   */
  readCompatibilityDocument(): Promise<unknown>;

  /**
   * Returns the immutable, fully extracted companion record for one project
   * version, or null when that version does not exist yet.
   */
  readFinalProjectVersion(input: {
    providerNamespace: string;
    projectPath: string;
    expectedVersion: number;
  }): Promise<unknown | null>;
}

export interface MerginCeFinalVersion {
  schemaVersion: 1;
  providerNamespace: string;
  projectPath: string;
  projectVersion: number;
  versionManifestSha256: string;
  fieldSchemaVersion: string;
  merginAuthor: string;
  changes: AddressableMerginChange[];
  changesetSha256: string;
  canonicalPayload: string;
}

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
    let compatibility: z.infer<typeof CompatibilityDocumentSchema>;
    try {
      compatibility = CompatibilityDocumentSchema.parse(
        await this.transport.readCompatibilityDocument(),
      );
    } catch (error) {
      throw new MerginCeAdapterError(
        "incompatible_mergin_server",
        `the adapter requires Mergin Maps CE ${MERGIN_CE_SUPPORTED_VERSION}`,
        error,
      );
    }

    if (
      compatibility.edition !== "CE" ||
      compatibility.version !== MERGIN_CE_SUPPORTED_VERSION
    ) {
      throw new MerginCeAdapterError(
        "incompatible_mergin_server",
        `the adapter requires Mergin Maps CE ${MERGIN_CE_SUPPORTED_VERSION}`,
      );
    }

    const transportValue = await this.transport.readFinalProjectVersion({
      providerNamespace: project.providerNamespace,
      projectPath: project.projectPath,
      expectedVersion: project.nextVersion,
    });
    if (transportValue === null) return null;

    let finalVersion: z.infer<typeof FinalVersionCompanionSchema>;
    try {
      finalVersion = FinalVersionCompanionSchema.parse(transportValue);
    } catch (error) {
      throw new MerginCeAdapterError(
        "invalid_final_version_companion",
        "Mergin final-version companion payload is invalid or not finalized",
        error,
      );
    }

    if (
      finalVersion.providerNamespace !== project.providerNamespace ||
      finalVersion.projectPath !== project.projectPath
    ) {
      throw new MerginCeAdapterError(
        "project_identity_mismatch",
        "Mergin final-version companion belongs to another registered project",
      );
    }

    const canonicalPayload = canonicalJson({
      schemaVersion: finalVersion.schemaVersion,
      providerNamespace: finalVersion.providerNamespace,
      projectPath: finalVersion.projectPath,
      projectVersion: finalVersion.projectVersion,
      versionManifestSha256: finalVersion.versionManifestSha256,
      fieldSchemaVersion: finalVersion.fieldSchemaVersion,
      merginAuthor: finalVersion.merginAuthor,
      changes: finalVersion.changes,
    });
    const changesetSha256 = createHash("sha256").update(canonicalPayload).digest("hex");

    return {
      schemaVersion: 1,
      providerNamespace: finalVersion.providerNamespace,
      projectPath: finalVersion.projectPath,
      projectVersion: finalVersion.projectVersion,
      versionManifestSha256: finalVersion.versionManifestSha256,
      fieldSchemaVersion: finalVersion.fieldSchemaVersion,
      merginAuthor: finalVersion.merginAuthor,
      changes: finalVersion.changes,
      changesetSha256,
      canonicalPayload,
    };
  }
}
