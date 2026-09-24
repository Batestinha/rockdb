import { z } from "zod";
import {
  CatalogMediaCopyRequestV1Schema,
  CatalogDrawpileTopoCopySourceSchema,
  CatalogRockdevPhotoCopySourceSchema,
  CatalogRockdevMediaImportRequestV1Schema,
  MAX_CATALOG_TOPOS_PER_PROPOSAL,
  MAX_CATALOG_TOPO_LINES,
} from "./catalog.js";
import {
  IsoDateTimeSchema,
  NonEmptyIdentifierSchema,
  Sha256Schema,
  UuidSchema,
} from "./common.js";

export const PLATFORM_AUTHORIZATION_CONTRACT =
  "topomare.platform.request-authorization.v1" as const;
export const ROCKDEV_CATALOG_EVIDENCE_CONTRACT =
  "topomare.rockdev.catalog-evidence.v1" as const;
export const ROCKDEV_CATALOG_SOURCE_CONTRACT =
  "topomare.rockdev.catalog-source.v1" as const;

const BoundedHeaderSchema = z.string().min(1).max(16_384);

export const PlatformRequestCredentialV1Schema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("BEARER"),
      authorization: BoundedHeaderSchema.regex(/^Bearer [!-~]+$/u),
    })
    .strict(),
  z
    .object({
      kind: z.literal("BROWSER_SESSION"),
      cookie: BoundedHeaderSchema,
      host: z.string().min(1).max(255),
      origin: z.string().url().max(2_048).optional(),
      csrf: z.string().min(1).max(1_024).optional(),
    })
    .strict(),
]);

export const PlatformAuthorizationRequestV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    contract: z.literal(PLATFORM_AUTHORIZATION_CONTRACT),
    requestId: UuidSchema,
    method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
    path: z.string().startsWith("/").max(2_048),
    credential: PlatformRequestCredentialV1Schema,
    permissionKey: z
      .string()
      .regex(/^(?:catalog(?:[.][a-z][a-z0-9_-]*)+|climbing_ingest[.]review|rockdev[.]topo[.]draw)$/u)
      .max(120),
    resourceType: z.literal("catalog.proposal").optional(),
    resourceId: UuidSchema.optional(),
    requestResourceScope: z.boolean().default(false),
  })
  .strict()
  .superRefine((request, context) => {
    if ((request.resourceType === undefined) !== (request.resourceId === undefined)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["resourceId"],
        message: "resourceType and resourceId must be supplied together",
      });
    }
    if (request.requestResourceScope && request.resourceId !== undefined) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["requestResourceScope"],
        message: "a list scope cannot target one resource",
      });
    }
  });
export type PlatformAuthorizationRequestV1 = z.infer<
  typeof PlatformAuthorizationRequestV1Schema
>;

const PlatformDecisionEvidenceSchema = z
  .object({
    decisionId: UuidSchema,
    issuedAt: IsoDateTimeSchema,
    expiresAt: IsoDateTimeSchema,
    decisionSha256: Sha256Schema,
  })
  .strict()
  .superRefine((evidence, context) => {
    if (Date.parse(evidence.expiresAt) <= Date.parse(evidence.issuedAt)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["expiresAt"],
        message: "authorization evidence must expire after it is issued",
      });
    }
  });

export const PlatformResourceScopeV1Schema = z
  .object({
    resourceType: z.literal("catalog.proposal"),
    allowAll: z.boolean(),
    allowedResourceIds: z.array(UuidSchema).max(1_000),
    deniedResourceIds: z.array(UuidSchema).max(1_000),
  })
  .strict()
  .superRefine((scope, context) => {
    const allowed = new Set(scope.allowedResourceIds);
    const denied = new Set(scope.deniedResourceIds);
    if (allowed.size !== scope.allowedResourceIds.length) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["allowedResourceIds"], message: "resource IDs must be unique" });
    }
    if (denied.size !== scope.deniedResourceIds.length) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["deniedResourceIds"], message: "resource IDs must be unique" });
    }
    for (const id of allowed) {
      if (denied.has(id)) {
        context.addIssue({ code: z.ZodIssueCode.custom, path: ["deniedResourceIds"], message: "deny and allow resource sets must not overlap" });
        break;
      }
    }
    if (scope.allowAll && scope.allowedResourceIds.length > 0) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["allowedResourceIds"],
        message: "allowAll scopes cannot also enumerate allowed resources",
      });
    }
  });
export type PlatformResourceScopeV1 = z.infer<typeof PlatformResourceScopeV1Schema>;

export const PlatformAuthorizationResponseV1Schema = z.discriminatedUnion("allowed", [
  z
    .object({
      schemaVersion: z.literal(1),
      contract: z.literal(PLATFORM_AUTHORIZATION_CONTRACT),
      requestId: UuidSchema,
      allowed: z.literal(false),
      reason: z.enum([
        "UNAUTHENTICATED",
        "ACCOUNT_INACTIVE",
        "APPLICATION_DISABLED",
        "DEFAULT_DENY",
        "EXPLICIT_DENY",
        "RESOURCE_DENIED",
      ]),
      evidence: PlatformDecisionEvidenceSchema,
    })
    .strict(),
  z
    .object({
      schemaVersion: z.literal(1),
      contract: z.literal(PLATFORM_AUTHORIZATION_CONTRACT),
      requestId: UuidSchema,
      allowed: z.literal(true),
      actor: z
        .object({
          topomareUserId: UuidSchema,
          displayName: z.string().trim().min(1).max(240),
          credentialKind: z.enum(["BEARER", "BROWSER_SESSION"]),
        })
        .strict(),
      catalogVisibilities: z
        .array(z.enum(["PUBLIC", "MEMBERS", "PRIVATE"]))
        .min(1)
        .max(3)
        .refine((values) => new Set(values).size === values.length, {
          message: "catalog visibilities must be unique",
        }),
      scope: PlatformResourceScopeV1Schema.optional(),
      evidence: PlatformDecisionEvidenceSchema,
    })
    .strict(),
]);
export type PlatformAuthorizationResponseV1 = z.infer<
  typeof PlatformAuthorizationResponseV1Schema
>;

export const RockdevCatalogEvidenceRequestV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    contract: z.literal(ROCKDEV_CATALOG_EVIDENCE_CONTRACT),
    requestId: UuidSchema,
    proposalId: UuidSchema,
    proposalPayloadSha256: Sha256Schema,
    importRequest: CatalogRockdevMediaImportRequestV1Schema,
  })
  .strict();
export type RockdevCatalogEvidenceRequestV1 = z.infer<
  typeof RockdevCatalogEvidenceRequestV1Schema
>;

export const RockdevCatalogTopoEvidenceV1Schema = z
  .object({
    localRef: NonEmptyIdentifierSchema,
    sourceSnapshotId: UuidSchema,
    photoSource: CatalogRockdevPhotoCopySourceSchema,
    exportSource: CatalogDrawpileTopoCopySourceSchema,
    lines: z
      .array(
        z
          .object({
            rockdevLineId: UuidSchema,
            semanticLayerId: NonEmptyIdentifierSchema,
            drawpileLayerId: z.number().int().min(1).max(8_388_607),
            problem: z.discriminatedUnion("kind", [
              z.object({ kind: z.literal("SOURCE"), localRef: NonEmptyIdentifierSchema }).strict(),
              z.object({ kind: z.literal("CATALOG"), catalogEntityId: UuidSchema }).strict(),
            ]),
            label: z.string().trim().min(1).max(120),
            sortOrder: z.number().int().min(0).max(999),
          })
          .strict(),
      )
      .min(1)
      .max(MAX_CATALOG_TOPO_LINES),
    lineMappingSha256: Sha256Schema,
  })
  .strict();
export type RockdevCatalogTopoEvidenceV1 = z.infer<
  typeof RockdevCatalogTopoEvidenceV1Schema
>;

export const RockdevCatalogEvidenceResponseV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    contract: z.literal(ROCKDEV_CATALOG_EVIDENCE_CONTRACT),
    requestId: UuidSchema,
    proposalId: UuidSchema,
    proposalPayloadSha256: Sha256Schema,
    generatedAt: IsoDateTimeSchema,
    expiresAt: IsoDateTimeSchema,
    topos: z
      .array(RockdevCatalogTopoEvidenceV1Schema)
      .min(1)
      .max(MAX_CATALOG_TOPOS_PER_PROPOSAL),
    evidenceSha256: Sha256Schema,
  })
  .strict()
  .superRefine((response, context) => {
    if (Date.parse(response.expiresAt) <= Date.parse(response.generatedAt)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["expiresAt"],
        message: "Rockdev evidence must expire after it is generated",
      });
    }
    const refs = new Set(response.topos.map((topo) => topo.localRef));
    if (refs.size !== response.topos.length) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["topos"],
        message: "Rockdev evidence topo refs must be unique",
      });
    }
  });
export type RockdevCatalogEvidenceResponseV1 = z.infer<
  typeof RockdevCatalogEvidenceResponseV1Schema
>;

export const RockdevCatalogSourceRequestV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    contract: z.literal(ROCKDEV_CATALOG_SOURCE_CONTRACT),
    copyRequest: CatalogMediaCopyRequestV1Schema,
  })
  .strict();
export type RockdevCatalogSourceRequestV1 = z.infer<
  typeof RockdevCatalogSourceRequestV1Schema
>;

export const RockdevCatalogSourceReceiptV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    contract: z.literal(ROCKDEV_CATALOG_SOURCE_CONTRACT),
    requestId: UuidSchema,
    copyRequestSha256: Sha256Schema,
    sourceObjectKey: z.string().min(1).max(1_000),
    sha256: Sha256Schema,
    byteSize: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    mimeType: z.enum(["image/jpeg", "image/png", "image/webp"]),
    width: z.number().int().positive().max(2_147_483_647),
    height: z.number().int().positive().max(2_147_483_647),
    canonicalPixelSha256: Sha256Schema,
    pixelDecoderSha256: Sha256Schema,
    servedAt: IsoDateTimeSchema,
    receiptSha256: Sha256Schema,
  })
  .strict();
export type RockdevCatalogSourceReceiptV1 = z.infer<
  typeof RockdevCatalogSourceReceiptV1Schema
>;
