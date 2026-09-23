import { z } from "zod";
import { UuidSchema, Sha256Schema } from "./common.js";
import { CatalogReadEntityKindSchema, CatalogSearchSortSchema, CatalogSortDirectionSchema } from "./catalog.js";
import { CatalogPlaceKindV2Schema } from "./catalog-v2.js";

export const CatalogSearchQuerySchema = z
  .object({
    q: z.string().trim().max(240).default(""),
    entityKind: CatalogReadEntityKindSchema.optional(),
    placeKind: CatalogPlaceKindV2Schema.optional(),
    gradeSystem: z.string().trim().min(1).max(50).optional(),
    ancestorId: UuidSchema.optional(),
    sort: CatalogSearchSortSchema.default("RELEVANCE"),
    direction: CatalogSortDirectionSchema.default("DESC"),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    offset: z.coerce.number().int().min(0).max(100_000).default(0),
    characteristics:z.string().max(4_096).optional(),
  })
  .strict();

export const CatalogTreeQuerySchema = z
  .object({
    parentId: UuidSchema.optional(),
    sort: z.enum(["NAME", "KIND", "UPDATED"]).default("NAME"),
    direction: CatalogSortDirectionSchema.default("ASC"),
    limit: z.coerce.number().int().min(1).max(100).default(100),
    offset: z.coerce.number().int().min(0).max(100_000).default(0),
  })
  .strict();

export const CatalogProposalStoredResponseSchema = z.object({ id: UuidSchema, state: z.string(), payloadSha256: Sha256Schema, created: z.boolean() }).strict();
