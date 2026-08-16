import { z } from "zod";
import {
  IsoDateTimeSchema,
  NonEmptyIdentifierSchema,
  Sha256Schema,
  UuidSchema,
} from "./common.js";
import { AccountStatusSchema } from "./access.js";

const LedgerGrantSchema = z
  .object({
    applicationKey: NonEmptyIdentifierSchema,
    roleKey: NonEmptyIdentifierSchema,
    resourceType: NonEmptyIdentifierSchema.optional(),
    resourceId: NonEmptyIdentifierSchema.optional(),
    source: NonEmptyIdentifierSchema,
  })
  .strict()
  .superRefine((grant, context) => {
    if ((grant.resourceType === undefined) !== (grant.resourceId === undefined)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "resourceType and resourceId must be supplied together",
      });
    }
  });

const LedgerWaScopeLinkSchema = z
  .object({
    waIdentityId: NonEmptyIdentifierSchema,
    scopeId: NonEmptyIdentifierSchema,
    piwigoUserId: z.number().int().positive(),
  })
  .strict();

const IdentityMigrationLedgerRowSchema = z
  .object({
    topomareUserId: UuidSchema,
    oidcSubject: z.string().min(1).max(512),
    accountState: AccountStatusSchema,
    piwigoUserId: z.number().int().positive(),
    waIdentityIds: z.array(NonEmptyIdentifierSchema).max(100),
    waScopeLinks: z.array(LedgerWaScopeLinkSchema).max(1_000),
    grants: z.array(LedgerGrantSchema).max(1_000),
  })
  .strict()
  .superRefine((row, context) => {
    const declaredWaIdentities = new Set(row.waIdentityIds);
    const scopeLinks = new Set<string>();
    row.waScopeLinks.forEach((link, linkIndex) => {
      if (!declaredWaIdentities.has(link.waIdentityId)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["waScopeLinks", linkIndex, "waIdentityId"],
          message: "scope links must reference a WaIdentity declared on the same ledger row",
        });
      }
      if (link.piwigoUserId !== row.piwigoUserId) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["waScopeLinks", linkIndex, "piwigoUserId"],
          message: "scope links must reference the Piwigo user declared on the same ledger row",
        });
      }
      const key = `${link.waIdentityId}:${link.scopeId}`;
      if (scopeLinks.has(key)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["waScopeLinks", linkIndex],
          message: "WaIdentity and scope pairs must be unique on a ledger row",
        });
      }
      scopeLinks.add(key);
    });
  });

export const IdentityMigrationLedgerV1Schema = z
  .object({
    version: z.literal(1),
    issuer: z.string().url(),
    generatedAt: IsoDateTimeSchema,
    rows: z.array(IdentityMigrationLedgerRowSchema).min(1),
    sourceDigests: z
      .object({
        piwigo: Sha256Schema,
        wabp: Sha256Schema,
      })
      .strict(),
  })
  .strict()
  .superRefine((ledger, context) => {
    const users = new Set<string>();
    const subjects = new Set<string>();
    const piwigoUsers = new Set<number>();
    const waIdentities = new Set<string>();

    ledger.rows.forEach((row, rowIndex) => {
      const checks: Array<[Set<string | number>, string | number, string]> = [
        [users, row.topomareUserId, "topomareUserId"],
        [subjects, row.oidcSubject, "oidcSubject"],
        [piwigoUsers, row.piwigoUserId, "piwigoUserId"],
      ];
      for (const [seen, value, field] of checks) {
        if (seen.has(value)) {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["rows", rowIndex, field],
            message: `${field} must be unique in a migration ledger`,
          });
        }
        seen.add(value);
      }

      for (const waIdentityId of row.waIdentityIds) {
        if (waIdentities.has(waIdentityId)) {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["rows", rowIndex, "waIdentityIds"],
            message: "a WaIdentity cannot belong to two Topomare users",
          });
        }
        waIdentities.add(waIdentityId);
      }
    });
  });

export type IdentityMigrationLedgerV1 = z.infer<typeof IdentityMigrationLedgerV1Schema>;
