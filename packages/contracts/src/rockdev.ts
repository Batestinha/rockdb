import { z } from "zod";
import {
  GeoJsonPointSchema,
  IsoDateTimeSchema,
  NonEmptyIdentifierSchema,
  Sha256Schema,
  UuidSchema,
} from "./common.js";

export const RockdevSiteStateSchema = z.enum([
  "POTENTIAL_UNVISITED",
  "SCOUTED",
  "BUSTED",
  "DEVELOPMENT_STARTED",
  "DEVELOPMENT_ADVANCED",
]);

const MerginSitePayloadSchema = z
  .object({
    id: UuidSchema,
    areaId: UuidSchema.optional(),
    name: z.string().trim().min(1).max(240),
    location: GeoJsonPointSchema,
    state: RockdevSiteStateSchema,
    potential: z.number().int().min(1).max(3).optional(),
    transitionReason: z.string().trim().min(1).max(2_000).optional(),
    observedAt: IsoDateTimeSchema,
  })
  .strict()
  .superRefine((site, context) => {
    if (site.state === "SCOUTED" && site.potential === undefined) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["potential"],
        message: "scouted sites require potential from 1 to 3",
      });
    }
    if (site.state !== "SCOUTED" && site.potential !== undefined) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["potential"],
        message: "potential is recorded on scouting observations only",
      });
    }
  });

const MerginBoulderPayloadSchema = z
  .object({
    id: UuidSchema,
    siteId: UuidSchema,
    name: z.string().trim().min(1).max(240),
    notes: z.string().trim().max(10_000).optional(),
  })
  .strict();

const MerginPhotoPayloadSchema = z
  .object({
    id: UuidSchema,
    boulderId: UuidSchema,
    relativePath: z.string().min(1).max(1_000),
    sha256: Sha256Schema,
    capturedAt: IsoDateTimeSchema,
  })
  .strict();

export const MerginFeatureChangeSchema = z.discriminatedUnion("entityKind", [
  z.object({ operation: z.enum(["UPSERT", "DELETE"]), entityKind: z.literal("SITE"), payload: MerginSitePayloadSchema }).strict(),
  z.object({ operation: z.enum(["UPSERT", "DELETE"]), entityKind: z.literal("BOULDER"), payload: MerginBoulderPayloadSchema }).strict(),
  z.object({ operation: z.enum(["UPSERT", "DELETE"]), entityKind: z.literal("PHOTO_SUBMISSION"), payload: MerginPhotoPayloadSchema }).strict(),
]);

export const MerginChangesetEnvelopeV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    projectId: NonEmptyIdentifierSchema,
    projectVersion: z.number().int().nonnegative(),
    changesetSha256: Sha256Schema,
    merginAuthor: NonEmptyIdentifierSchema,
    topomareUserId: UuidSchema,
    changes: z.array(MerginFeatureChangeSchema).min(1).max(10_000),
  })
  .strict();
export type MerginChangesetEnvelopeV1 = z.infer<typeof MerginChangesetEnvelopeV1Schema>;

