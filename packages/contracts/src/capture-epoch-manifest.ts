import { z } from "zod";
import { Sha256Schema, UuidSchema } from "./common.js";

const CANONICAL_UTC_INSTANT_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;

export const CanonicalUtcInstantSchema = z
  .string()
  .regex(
    CANONICAL_UTC_INSTANT_PATTERN,
    "expected an exact canonical UTC millisecond instant",
  )
  .refine(
    (value) => {
      const parsed = new Date(value);
      return !Number.isNaN(parsed.getTime()) && parsed.toISOString() === value;
    },
    "expected an exact canonical UTC millisecond instant",
  );

/**
 * Operator-authored receipt for one coordinated migration freeze. Its
 * canonical byte SHA-256 is the captureEpochSha256 bound into every derived
 * identity evidence and ledger artifact.
 */
export const CaptureEpochManifestV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    manifestType: z.literal("TOPOMARE_COORDINATED_FREEZE"),
    captureEpochUuid: UuidSchema,
    writesFrozenAt: CanonicalUtcInstantSchema,
    sourceReceipts: z
      .object({
        keycloakRealmSnapshotSha256: Sha256Schema,
        piwigoDatabaseSnapshotSha256: Sha256Schema,
        wabpPostgresSnapshotSha256: Sha256Schema,
        wabpGalleryStoreSetSnapshotSha256: Sha256Schema,
      })
      .strict(),
  })
  .strict();

export type CaptureEpochManifestV1 = z.infer<
  typeof CaptureEpochManifestV1Schema
>;
