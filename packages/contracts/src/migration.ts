import { z } from "zod";
import { AccountStatusSchema } from "./access.js";
import {
  IsoDateTimeSchema,
  NonEmptyIdentifierSchema,
  Sha256Schema,
  UuidSchema,
} from "./common.js";

export const IdentityProviderNamespaceSchema = NonEmptyIdentifierSchema;
export const IdentityLedgerSigningKeyIdSchema = NonEmptyIdentifierSchema;
export const WABP_PIWIGO_JOIN_TOKEN_DOMAIN =
  "topomare.identity-migration.wabp-piwigo-join.v1" as const;
const PiwigoProviderSubjectSchema = z
  .number()
  .int()
  .positive()
  .max(Number.MAX_SAFE_INTEGER);
export const KeycloakRealmIssuerSchema = z
  .string()
  .url()
  .max(1_000)
  .superRefine((value, context) => {
    const issuer = new URL(value);
    if (
      value !== value.trim() ||
      /[\u0000-\u001f\u007f]/u.test(value) ||
      issuer.protocol !== "https:" ||
      issuer.username !== "" ||
      issuer.password !== "" ||
      issuer.search !== "" ||
      issuer.hash !== "" ||
      !/^\/realms\/[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(issuer.pathname) ||
      issuer.toString() !== value
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "expected a credential-free HTTPS Keycloak realm issuer",
      });
    }
  });
export const KeycloakSubjectSchema = z
  .string()
  .min(1)
  .max(255)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:~-]*$/u, "invalid Keycloak subject");

const LedgerGrantSchema = z
  .object({
    applicationKey: NonEmptyIdentifierSchema,
    roleKey: NonEmptyIdentifierSchema,
    resourceType: NonEmptyIdentifierSchema.optional(),
    resourceId: NonEmptyIdentifierSchema.optional(),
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

const LedgerOidcIdentitySchema = z
  .object({
    providerNamespace: KeycloakRealmIssuerSchema,
    providerSubject: KeycloakSubjectSchema,
  })
  .strict();

const LedgerPiwigoIdentitySchema = z
  .object({
    providerNamespace: IdentityProviderNamespaceSchema,
    providerSubject: PiwigoProviderSubjectSchema,
  })
  .strict();

const LedgerWabpIdentitySchema = z
  .object({
    providerNamespace: IdentityProviderNamespaceSchema,
    providerSubject: NonEmptyIdentifierSchema,
  })
  .strict();

const LedgerWabpScopeLinkSchema = z
  .object({
    wabpProviderNamespace: IdentityProviderNamespaceSchema,
    wabpProviderSubject: NonEmptyIdentifierSchema,
    scopeId: NonEmptyIdentifierSchema,
    piwigoProviderNamespace: IdentityProviderNamespaceSchema,
    piwigoProviderSubject: PiwigoProviderSubjectSchema,
  })
  .strict();

const IdentityMigrationLedgerRowSchema = z
  .object({
    topomareUserId: UuidSchema,
    displayName: z
      .string()
      .min(1)
      .max(240)
      .refine((value) => value === value.trim(), "displayName must not have surrounding whitespace"),
    locale: z
      .string()
      .max(64)
      .regex(/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/u, "invalid locale")
      .optional(),
    accountState: AccountStatusSchema,
    oidcIdentity: LedgerOidcIdentitySchema,
    piwigoIdentity: LedgerPiwigoIdentitySchema,
    wabpIdentities: z.array(LedgerWabpIdentitySchema).max(100),
    wabpScopeLinks: z.array(LedgerWabpScopeLinkSchema).max(1_000),
    grants: z.array(LedgerGrantSchema).max(1_000),
  })
  .strict()
  .superRefine((row, context) => {
    const wabpIdentities = new Set(
      row.wabpIdentities.map(
        (identity) => `${identity.providerNamespace}\u0000${identity.providerSubject}`,
      ),
    );
    if (wabpIdentities.size !== row.wabpIdentities.length) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["wabpIdentities"],
        message: "WABP identities must be unique on a migration ledger row",
      });
    }

    const scopeLinks = new Set<string>();
    row.wabpScopeLinks.forEach((link, linkIndex) => {
      const wabpKey = `${link.wabpProviderNamespace}\u0000${link.wabpProviderSubject}`;
      if (!wabpIdentities.has(wabpKey)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["wabpScopeLinks", linkIndex, "wabpProviderSubject"],
          message: "scope links must reference a WABP identity declared on the same row",
        });
      }
      if (
        link.piwigoProviderNamespace !== row.piwigoIdentity.providerNamespace ||
        link.piwigoProviderSubject !== row.piwigoIdentity.providerSubject
      ) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["wabpScopeLinks", linkIndex, "piwigoProviderSubject"],
          message: "scope links must reference the Piwigo identity declared on the same row",
        });
      }
      const key = `${wabpKey}\u0000${link.scopeId}`;
      if (scopeLinks.has(key)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["wabpScopeLinks", linkIndex],
          message: "WABP identity and scope pairs must be unique on a ledger row",
        });
      }
      scopeLinks.add(key);
    });

    const grants = new Set<string>();
    row.grants.forEach((grant, grantIndex) => {
      const key = [
        grant.applicationKey,
        grant.roleKey,
        grant.resourceType ?? "",
        grant.resourceId ?? "",
      ].join("\u0000");
      if (grants.has(key)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["grants", grantIndex],
          message: "grant targets must be unique on a migration ledger row",
        });
      }
      grants.add(key);
    });
  });

export const IdentityMigrationLedgerV2Schema = z
  .object({
    version: z.literal(2),
    issuer: KeycloakRealmIssuerSchema,
    providerNamespaces: z
      .object({
        oidc: KeycloakRealmIssuerSchema,
        piwigo: IdentityProviderNamespaceSchema,
        wabp: IdentityProviderNamespaceSchema,
      })
      .strict(),
    generatedAt: IsoDateTimeSchema,
    operatorConsoleOwnerTopomareUserId: UuidSchema,
    rows: z.array(IdentityMigrationLedgerRowSchema).min(1).max(100_000),
    evidenceDigests: z
      .object({
        oidcEnrollment: Sha256Schema,
        piwigo: Sha256Schema,
        wabp: Sha256Schema,
      })
      .strict(),
    composition: z
      .object({
        captureEpochSha256: Sha256Schema,
        operatorMappingSha256: Sha256Schema,
        reconciliationReportSha256: Sha256Schema,
        joinToken: z
          .object({
            algorithm: z.literal("HMAC-SHA-256"),
            domain: z.literal(WABP_PIWIGO_JOIN_TOKEN_DOMAIN),
          })
          .strict(),
      })
      .strict(),
  })
  .strict()
  .superRefine((ledger, context) => {
    const users = new Set<string>();
    const oidcIdentities = new Set<string>();
    const piwigoIdentities = new Set<string>();
    const wabpIdentities = new Set<string>();
    let operatorConsoleGrantCount = 0;
    let operatorOwnerRowFound = false;

    if (ledger.providerNamespaces.oidc !== ledger.issuer) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["providerNamespaces", "oidc"],
        message: "OIDC provider namespace must equal the ledger issuer",
      });
    }

    ledger.rows.forEach((row, rowIndex) => {
      const galleryGrants = row.grants.filter(
        (grant) => grant.applicationKey === "gallery",
      );
      if (
        galleryGrants.length !== 1 ||
        !["viewer", "contributor", "admin"].includes(galleryGrants[0]?.roleKey ?? "") ||
        galleryGrants[0]?.resourceType !== undefined ||
        galleryGrants[0]?.resourceId !== undefined
      ) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["rows", rowIndex, "grants"],
          message: "each migrated user must have exactly one global gallery role",
        });
      }

      const operatorGrants = row.grants.filter(
        (grant) => grant.applicationKey === "operator-console",
      );
      operatorConsoleGrantCount += operatorGrants.length;
      const isOperatorOwner = row.topomareUserId === ledger.operatorConsoleOwnerTopomareUserId;
      if (isOperatorOwner) {
        operatorOwnerRowFound = true;
        if (row.accountState !== "ACTIVE") {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["rows", rowIndex, "accountState"],
            message: "the operator-console owner must be active",
          });
        }
        if (
          operatorGrants.length !== 1 ||
          operatorGrants[0]?.roleKey !== "platform-operator" ||
          operatorGrants[0]?.resourceType !== undefined ||
          operatorGrants[0]?.resourceId !== undefined
        ) {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["rows", rowIndex, "grants"],
            message: "the operator-console owner must have the sole global platform-operator role",
          });
        }
      } else if (operatorGrants.length !== 0) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["rows", rowIndex, "grants"],
          message: "only the declared owner may receive an operator-console grant",
        });
      }

      if (row.oidcIdentity.providerNamespace !== ledger.providerNamespaces.oidc) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["rows", rowIndex, "oidcIdentity", "providerNamespace"],
          message: "OIDC provider namespace must equal the ledger issuer",
        });
      }
      if (row.piwigoIdentity.providerNamespace !== ledger.providerNamespaces.piwigo) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["rows", rowIndex, "piwigoIdentity", "providerNamespace"],
          message: "Piwigo provider namespace must equal the ledger namespace",
        });
      }
      row.wabpIdentities.forEach((identity, identityIndex) => {
        if (identity.providerNamespace !== ledger.providerNamespaces.wabp) {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["rows", rowIndex, "wabpIdentities", identityIndex, "providerNamespace"],
            message: "WABP provider namespace must equal the ledger namespace",
          });
        }
      });
      row.wabpScopeLinks.forEach((link, linkIndex) => {
        if (
          link.piwigoProviderNamespace !== ledger.providerNamespaces.piwigo ||
          link.wabpProviderNamespace !== ledger.providerNamespaces.wabp
        ) {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["rows", rowIndex, "wabpScopeLinks", linkIndex],
            message: "scope-link provider namespaces must equal the ledger namespaces",
          });
        }
      });

      const identities: Array<[Set<string>, string, string]> = [
        [users, row.topomareUserId, "topomareUserId"],
        [
          oidcIdentities,
          `${row.oidcIdentity.providerNamespace}\u0000${row.oidcIdentity.providerSubject}`,
          "oidcIdentity",
        ],
        [
          piwigoIdentities,
          `${row.piwigoIdentity.providerNamespace}\u0000${row.piwigoIdentity.providerSubject}`,
          "piwigoIdentity",
        ],
      ];
      for (const [seen, value, field] of identities) {
        if (seen.has(value)) {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["rows", rowIndex, field],
            message: `${field} must be unique in a migration ledger`,
          });
        }
        seen.add(value);
      }

      for (const identity of row.wabpIdentities) {
        const key = `${identity.providerNamespace}\u0000${identity.providerSubject}`;
        if (wabpIdentities.has(key)) {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["rows", rowIndex, "wabpIdentities"],
            message: "a WABP identity cannot belong to two Topomare users",
          });
        }
        wabpIdentities.add(key);
      }
    });
    if (!operatorOwnerRowFound || operatorConsoleGrantCount !== 1) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["operatorConsoleOwnerTopomareUserId"],
        message: "the ledger must declare exactly one active operator-console owner",
      });
    }
  });

export type IdentityMigrationLedgerV2 = z.infer<typeof IdentityMigrationLedgerV2Schema>;

export const IdentityLedgerImportExpectationsV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    expectedIssuer: KeycloakRealmIssuerSchema,
    expectedKeyId: IdentityLedgerSigningKeyIdSchema,
    expectedPublicKeySpkiSha256: Sha256Schema,
    expectedEvidenceDigests: z
      .object({
        oidcEnrollment: Sha256Schema,
        piwigo: Sha256Schema,
        wabp: Sha256Schema,
      })
      .strict(),
    expectedProviderNamespaces: z
      .object({
        piwigo: IdentityProviderNamespaceSchema,
        wabp: IdentityProviderNamespaceSchema,
      })
      .strict(),
    expectedComposition: z
      .object({
        operatorConsoleOwnerTopomareUserId: UuidSchema,
        captureEpochSha256: Sha256Schema,
        operatorMappingSha256: Sha256Schema,
        reconciliationReportSha256: Sha256Schema,
        joinToken: z
          .object({
            algorithm: z.literal("HMAC-SHA-256"),
            domain: z.literal(WABP_PIWIGO_JOIN_TOKEN_DOMAIN),
          })
          .strict(),
      })
      .strict(),
  })
  .strict();

const IdentityLedgerImportTotalsV1Schema = z
  .object({
    usersDesired: z.number().int().nonnegative(),
    usersCreate: z.number().int().nonnegative(),
    usersUnchanged: z.number().int().nonnegative(),
    oidcIdentitiesCreate: z.number().int().nonnegative(),
    oidcIdentitiesUnchanged: z.number().int().nonnegative(),
    piwigoLinksCreate: z.number().int().nonnegative(),
    piwigoLinksUnchanged: z.number().int().nonnegative(),
    wabpLinksCreate: z.number().int().nonnegative(),
    wabpLinksUnchanged: z.number().int().nonnegative(),
    grantsCreate: z.number().int().nonnegative(),
    grantsUnchanged: z.number().int().nonnegative(),
  })
  .strict();

export const IdentityLedgerImportReportV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    mode: z.enum(["dry-run", "apply"]),
    outcome: z.enum(["planned", "applied", "replayed"]),
    issuer: KeycloakRealmIssuerSchema,
    ledgerGeneratedAt: IsoDateTimeSchema,
    ledgerContentSha256: Sha256Schema,
    planSha256: Sha256Schema,
    signature: z
      .object({
        algorithm: z.literal("Ed25519"),
        keyId: IdentityLedgerSigningKeyIdSchema,
        publicKeySpkiSha256: Sha256Schema,
      })
      .strict(),
    evidenceDigests: z
      .object({
        oidcEnrollment: Sha256Schema,
        piwigo: Sha256Schema,
        wabp: Sha256Schema,
      })
      .strict(),
    providerNamespaces: z
      .object({
        piwigo: IdentityProviderNamespaceSchema,
        wabp: IdentityProviderNamespaceSchema,
      })
      .strict(),
    composition: z
      .object({
        operatorConsoleOwnerTopomareUserId: UuidSchema,
        captureEpochSha256: Sha256Schema,
        operatorMappingSha256: Sha256Schema,
        reconciliationReportSha256: Sha256Schema,
        joinToken: z
          .object({
            algorithm: z.literal("HMAC-SHA-256"),
            domain: z.literal(WABP_PIWIGO_JOIN_TOKEN_DOMAIN),
          })
          .strict(),
      })
      .strict(),
    totals: IdentityLedgerImportTotalsV1Schema,
    auditEventId: z.string().regex(/^[1-9][0-9]*$/u).optional(),
  })
  .strict()
  .superRefine((report, context) => {
    if (report.mode === "dry-run" && report.outcome !== "planned") {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["outcome"],
        message: "dry-run reports must have planned outcome",
      });
    }
    if (report.mode === "dry-run" && report.auditEventId !== undefined) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["auditEventId"],
        message: "dry-run reports cannot contain an audit event",
      });
    }
    if (report.mode === "apply" && report.outcome === "planned") {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["outcome"],
        message: "apply reports must have applied or replayed outcome",
      });
    }
    if (report.mode === "apply" && report.auditEventId === undefined) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["auditEventId"],
        message: "apply reports must identify their audit event",
      });
    }
  });

export type IdentityLedgerImportExpectationsV1 = z.infer<
  typeof IdentityLedgerImportExpectationsV1Schema
>;
export type IdentityLedgerImportReportV1 = z.infer<typeof IdentityLedgerImportReportV1Schema>;
