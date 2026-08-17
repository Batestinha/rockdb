import { createHash } from "node:crypto";
import {
  AccountStatusSchema,
  canonicalJson,
  IdentityMigrationLedgerV2Schema,
  KeycloakEnrollmentEvidenceSnapshotV1Schema,
  KeycloakSubjectSchema,
  NonEmptyIdentifierSchema,
  Sha256Schema,
  UuidSchema,
  WabpIdentitySourceSnapshotV1Schema,
  type IdentityMigrationLedgerV2,
} from "@topomare/contracts";
import { z } from "zod";
import {
  PiwigoSourceSnapshotV1Schema,
  type PiwigoSourceSnapshotV1,
} from "./piwigo-source-snapshot.js";

const MAXIMUM_MAPPED_USERS = 100_000;
const MAXIMUM_WABP_IDENTITIES_PER_USER = 100;
const MAXIMUM_DECISION_REASON_LENGTH = 2_000;
const CANONICAL_INSTANT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;

const CanonicalInstantSchema = z
  .string()
  .regex(CANONICAL_INSTANT_PATTERN)
  .refine(
    (value) => {
      const parsed = new Date(value);
      return !Number.isNaN(parsed.getTime()) && parsed.toISOString() === value;
    },
    "expected an exact canonical UTC millisecond instant",
  );

const DisplayNameSchema = z
  .string()
  .min(1)
  .max(240)
  .refine((value) => value === value.trim(), "displayName must not have surrounding whitespace")
  .refine(
    (value) => !/[\u0000-\u001f\u007f]/u.test(value),
    "displayName contains control characters",
  );
const LocaleSchema = z
  .string()
  .max(64)
  .regex(/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/u, "invalid locale");
const GalleryRoleSchema = z.enum(["viewer", "contributor", "admin"]);
const DecisionReasonSchema = z
  .string()
  .min(1)
  .max(MAXIMUM_DECISION_REASON_LENGTH)
  .refine((value) => value === value.trim(), "decision reason must be trimmed")
  .refine(
    (value) => !/[\u0000-\u001f\u007f]/u.test(value),
    "decision reason contains control characters",
  );

const GalleryDecisionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("PRESERVE") }).strict(),
  z
    .object({
      kind: z.literal("DEMOTE"),
      reason: DecisionReasonSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("RETIRE"),
      reason: DecisionReasonSchema,
    })
    .strict(),
]);

const AccountLifecycleDecisionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("PRESERVE") }).strict(),
  z
    .object({
      kind: z.literal("UNCLAIMED_RECOVERY"),
      reason: DecisionReasonSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("SUSPEND"),
      reason: DecisionReasonSchema,
    })
    .strict(),
]);

const UnresolvedWabpAliasDecisionSchema = z
  .object({
    identityId: NonEmptyIdentifierSchema,
    scopeId: NonEmptyIdentifierSchema,
    piwigoJoinToken: Sha256Schema,
    decision: z.discriminatedUnion("kind", [
      z
        .object({
          kind: z.literal("RETAIN"),
          reason: DecisionReasonSchema,
        })
        .strict(),
      z
        .object({
          kind: z.literal("RETIRE"),
          reason: DecisionReasonSchema,
        })
        .strict(),
    ]),
  })
  .strict();

const CanonicalWabpIdentityIdSetSchema = z
  .array(NonEmptyIdentifierSchema)
  .max(MAXIMUM_WABP_IDENTITIES_PER_USER)
  .superRefine((values, context) => {
    for (let index = 1; index < values.length; index += 1) {
      const previous = values[index - 1];
      const current = values[index];
      if (previous !== undefined && current !== undefined && compareText(previous, current) >= 0) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: [index],
          message: "WABP identity IDs must be unique and canonically sorted",
        });
      }
    }
  });

const OperatorUserMappingSchema = z
  .object({
    piwigoUserId: z.number().int().positive().safe(),
    keycloakSubject: KeycloakSubjectSchema,
    topomareUserId: UuidSchema,
    displayName: DisplayNameSchema,
    locale: LocaleSchema.optional(),
    accountState: AccountStatusSchema,
    accountLifecycleDecision: AccountLifecycleDecisionSchema,
    wabpIdentityIds: CanonicalWabpIdentityIdSetSchema,
    galleryRole: GalleryRoleSchema,
    galleryDecision: GalleryDecisionSchema,
  })
  .strict();

export const IdentityLedgerOperatorMappingV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    captureEpochSha256: Sha256Schema,
    generatedAt: CanonicalInstantSchema,
    operatorConsoleOwnerTopomareUserId: UuidSchema,
    users: z.array(OperatorUserMappingSchema).min(1).max(MAXIMUM_MAPPED_USERS),
    unresolvedWabpAliasDecisions: z
      .array(UnresolvedWabpAliasDecisionSchema)
      .max(100_000),
  })
  .strict()
  .superRefine((mapping, context) => {
    for (let index = 1; index < mapping.users.length; index += 1) {
      const previous = mapping.users[index - 1];
      const current = mapping.users[index];
      if (
        previous !== undefined &&
        current !== undefined &&
        previous.piwigoUserId >= current.piwigoUserId
      ) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["users", index, "piwigoUserId"],
          message: "operator user mappings must be unique and sorted by Piwigo user ID",
        });
      }
    }
    for (let index = 1; index < mapping.unresolvedWabpAliasDecisions.length; index += 1) {
      const previous = mapping.unresolvedWabpAliasDecisions[index - 1];
      const current = mapping.unresolvedWabpAliasDecisions[index];
      if (
        previous !== undefined &&
        current !== undefined &&
        compareUnresolvedAliasDecisions(previous, current) >= 0
      ) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["unresolvedWabpAliasDecisions", index],
          message: "unresolved WABP alias decisions must be unique and canonically sorted",
        });
      }
    }
  });

export type IdentityLedgerOperatorMappingV1 = z.infer<
  typeof IdentityLedgerOperatorMappingV1Schema
>;

const EffectiveCommunityRightsReportSchema = z
  .object({
    communityEnabled: z.boolean(),
    hasEffectiveUpload: z.boolean(),
    uploadWholeGallery: z.boolean(),
    createWholeGallery: z.boolean(),
    userAlbum: z.boolean(),
    uploadCategoryIds: z.array(z.number().int().positive().safe()),
    createCategoryIds: z.array(z.number().int().positive().safe()),
    permissionIds: z.array(z.number().int().positive().safe()),
  })
  .strict();

const ReconciliationUserSchema = z
  .object({
    piwigoUserId: z.number().int().positive().safe(),
    keycloakSubject: KeycloakSubjectSchema,
    topomareUserId: UuidSchema,
    accountState: AccountStatusSchema,
    accountLifecycleDerivation: z
      .object({
        pendingApproval: z.boolean(),
        activeEnrollmentComplete: z.boolean(),
        selectedState: AccountStatusSchema,
        decision: AccountLifecycleDecisionSchema,
      })
      .strict(),
    keycloakEnrollment: z
      .object({
        enabled: z.boolean(),
        emailVerified: z.boolean(),
        platformOperatorBootstrap: z.boolean(),
        requiredActions: z.array(z.string()),
        credentialTypes: z.array(z.string()),
      })
      .strict(),
    galleryRoleDerivation: z
      .object({
        piwigoStatus: z.enum(["webmaster", "admin", "normal"]),
        effectiveUpload: z.boolean(),
        derivedRole: GalleryRoleSchema,
        selectedRole: GalleryRoleSchema,
        decision: GalleryDecisionSchema,
      })
      .strict(),
    effectiveCommunityRights: EffectiveCommunityRightsReportSchema,
    wabpIdentityIds: CanonicalWabpIdentityIdSetSchema,
    resolvedFinalizedLinks: z.array(
      z
        .object({
          identityId: NonEmptyIdentifierSchema,
          scopeId: NonEmptyIdentifierSchema,
          piwigoJoinToken: Sha256Schema,
        })
        .strict(),
    ),
  })
  .strict();

const RetainedPiwigoCategoryOwnerSchema = z
  .object({
    categoryId: z.number().int().positive().safe(),
    piwigoUserId: z.number().int().positive().safe(),
    topomareUserId: UuidSchema,
  })
  .strict();

const RetainedPiwigoMediaOwnerSchema = z
  .object({
    piwigoUserId: z.number().int().positive().safe(),
    topomareUserId: UuidSchema,
    mediaCount: z.number().int().positive().safe(),
    mediaIdSetSha256: Sha256Schema,
  })
  .strict();

const RetainedPiwigoCategoryMediaOwnerSchema = RetainedPiwigoMediaOwnerSchema.extend({
  categoryId: z.number().int().positive().safe(),
}).strict();

const RetainedWabpOwnershipSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("ACCOUNT_OWNER"),
      accountId: NonEmptyIdentifierSchema,
      identityId: NonEmptyIdentifierSchema,
      topomareUserId: UuidSchema,
      scopeIds: z.array(NonEmptyIdentifierSchema),
    })
    .strict(),
  z
    .object({
      kind: z.literal("SUBOWNER"),
      accountId: NonEmptyIdentifierSchema,
      identityId: NonEmptyIdentifierSchema,
      topomareUserId: UuidSchema,
      scopeIds: z.array(NonEmptyIdentifierSchema),
      status: z.enum(["ACTIVE", "REVOKED"]),
    })
    .strict(),
]);

export const IdentityLedgerReconciliationReportV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    reportKind: z.literal("IDENTITY_LEDGER_V2_RECONCILIATION"),
    captureEpochSha256: Sha256Schema,
    generatedAt: CanonicalInstantSchema,
    evidenceDigests: z
      .object({
        oidcEnrollment: Sha256Schema,
        piwigo: Sha256Schema,
        wabp: Sha256Schema,
      })
      .strict(),
    operatorMappingSha256: Sha256Schema,
    ledgerRowsSha256: Sha256Schema,
    joinToken: z
      .object({
        algorithm: z.literal("HMAC-SHA-256"),
        domain: z.literal("topomare.identity-migration.wabp-piwigo-join.v1"),
      })
      .strict(),
    operatorConsoleOwnerTopomareUserId: UuidSchema,
    users: z.array(ReconciliationUserSchema).min(1).max(MAXIMUM_MAPPED_USERS),
    retainedPiwigoCategoryOwners: z.array(RetainedPiwigoCategoryOwnerSchema),
    retainedPiwigoMediaOwners: z.array(RetainedPiwigoMediaOwnerSchema),
    retainedPiwigoCategoryMediaOwners: z.array(
      RetainedPiwigoCategoryMediaOwnerSchema,
    ),
    retainedWabpOwnership: z.array(RetainedWabpOwnershipSchema),
    accountedUnresolvedWabpAliases: z.array(
      z
        .object({
          identityId: NonEmptyIdentifierSchema,
          scopeId: NonEmptyIdentifierSchema,
          piwigoJoinToken: Sha256Schema,
          topomareUserId: UuidSchema.nullable(),
          decision: UnresolvedWabpAliasDecisionSchema.shape.decision,
        })
        .strict(),
    ),
    coverage: z
      .object({
        piwigoHumanCount: z.number().int().nonnegative().safe(),
        keycloakSubjectCount: z.number().int().nonnegative().safe(),
        mappedWabpIdentityCount: z.number().int().nonnegative().safe(),
        finalizedPiwigoLinkCount: z.number().int().nonnegative().safe(),
        retainedPiwigoCategoryOwnerCount: z.number().int().nonnegative().safe(),
        retainedPiwigoMediaOwnerCount: z.number().int().nonnegative().safe(),
        retainedPiwigoCategoryMediaOwnerCount: z.number().int().nonnegative().safe(),
        retainedWabpOwnershipCount: z.number().int().nonnegative().safe(),
        wabpAliasCount: z.number().int().nonnegative().safe(),
        resolvedWabpAliasCount: z.number().int().nonnegative().safe(),
        accountedUnresolvedWabpAliasCount: z.number().int().nonnegative().safe(),
      })
      .strict(),
  })
  .strict();

export type IdentityLedgerReconciliationReportV1 = z.infer<
  typeof IdentityLedgerReconciliationReportV1Schema
>;

export interface CanonicalCompositionArtifactInput {
  canonicalPayload: string;
  sha256: string;
}

export interface IdentityLedgerComposerInput {
  oidcEnrollment: CanonicalCompositionArtifactInput;
  piwigo: CanonicalCompositionArtifactInput;
  wabp: CanonicalCompositionArtifactInput;
  operatorMapping: CanonicalCompositionArtifactInput;
}

export interface IdentityLedgerCompositionArtifact {
  ledger: IdentityMigrationLedgerV2;
  ledgerCanonicalPayload: string;
  ledgerSha256: string;
  reconciliationReport: IdentityLedgerReconciliationReportV1;
  reconciliationReportCanonicalPayload: string;
  reconciliationReportSha256: string;
  operatorMappingSha256: string;
  evidenceDigests: {
    oidcEnrollment: string;
    piwigo: string;
    wabp: string;
  };
}

export type IdentityLedgerCompositionErrorCode =
  | "INVALID_INPUT"
  | "SOURCE_NOT_FROZEN"
  | "DIGEST_MISMATCH"
  | "NON_CANONICAL_INPUT"
  | "INVALID_EVIDENCE"
  | "INVALID_OPERATOR_MAPPING"
  | "CAPTURE_EPOCH_MISMATCH"
  | "INCOMPLETE_MAPPING"
  | "MAPPING_COLLISION"
  | "INVALID_ACTIVE_ENROLLMENT"
  | "INVALID_ACCOUNT_LIFECYCLE_DECISION"
  | "UNMATCHED_FINALIZED_LINK"
  | "UNACCOUNTED_WABP_ALIAS"
  | "INVALID_ALIAS_DECISION"
  | "ROLE_ELEVATION"
  | "INVALID_ROLE_DECISION"
  | "OWNERSHIP_OMISSION"
  | "INVALID_CONSOLE_OWNER"
  | "INCONSISTENT_EVIDENCE";

export class IdentityLedgerCompositionError extends Error {
  override readonly name = "IdentityLedgerCompositionError";

  constructor(
    readonly code: IdentityLedgerCompositionErrorCode,
    message: string,
  ) {
    super(message);
  }
}

type KeycloakSnapshot = z.infer<typeof KeycloakEnrollmentEvidenceSnapshotV1Schema>;
type WabpSnapshot = z.infer<typeof WabpIdentitySourceSnapshotV1Schema>;
type OperatorUserMapping = z.infer<typeof OperatorUserMappingSchema>;
type GalleryRole = z.infer<typeof GalleryRoleSchema>;

const CanonicalArtifactInputSchema = z
  .object({
    canonicalPayload: z.string().min(1),
    sha256: Sha256Schema,
  })
  .strict();

const IdentityLedgerComposerInputSchema = z
  .object({
    oidcEnrollment: CanonicalArtifactInputSchema,
    piwigo: CanonicalArtifactInputSchema,
    wabp: CanonicalArtifactInputSchema,
    operatorMapping: CanonicalArtifactInputSchema,
  })
  .strict();

export function composeIdentityMigrationLedgerV2(
  input: IdentityLedgerComposerInput,
): IdentityLedgerCompositionArtifact {
  const parsedInput = IdentityLedgerComposerInputSchema.safeParse(input);
  if (!parsedInput.success) {
    throw compositionError("INVALID_INPUT", "A complete composition input is required.");
  }

  const oidcArtifact = parseCanonicalArtifact(
    "OIDC enrollment evidence",
    parsedInput.data.oidcEnrollment,
    KeycloakEnrollmentEvidenceSnapshotV1Schema,
    "INVALID_EVIDENCE",
  );
  const piwigoArtifact = parseCanonicalArtifact(
    "Piwigo evidence",
    parsedInput.data.piwigo,
    PiwigoSourceSnapshotV1Schema,
    "INVALID_EVIDENCE",
  );
  const wabpArtifact = parseCanonicalArtifact(
    "WABP evidence",
    parsedInput.data.wabp,
    WabpIdentitySourceSnapshotV1Schema,
    "INVALID_EVIDENCE",
  );
  const mappingArtifact = parseCanonicalArtifact(
    "operator mapping",
    parsedInput.data.operatorMapping,
    IdentityLedgerOperatorMappingV1Schema,
    "INVALID_OPERATOR_MAPPING",
  );

  const oidc = oidcArtifact.value;
  const piwigo = piwigoArtifact.value;
  const wabp = wabpArtifact.value;
  const mapping = mappingArtifact.value;
  assertCaptureEpoch(oidc, piwigo, wabp, mapping);
  assertJoinTokenContract(piwigo, wabp);
  assertKeycloakRegistrationFrozen(oidc);
  assertPiwigoRegistrationFrozen(piwigo);

  const humanByPiwigoId = uniquePiwigoHumans(piwigo);
  const rightsByPiwigoId = effectiveRightsByHuman(piwigo, humanByPiwigoId);
  const mappingByPiwigoId = new Map<number, OperatorUserMapping>();
  const mappingByTopomareUserId = new Map<string, OperatorUserMapping>();
  const mappingByKeycloakSubject = new Map<string, OperatorUserMapping>();
  const mappingByWabpIdentityId = new Map<string, OperatorUserMapping>();

  for (const userMapping of mapping.users) {
    addUniqueMapping(
      mappingByPiwigoId,
      userMapping.piwigoUserId,
      userMapping,
      "Piwigo user",
    );
    addUniqueMapping(
      mappingByTopomareUserId,
      userMapping.topomareUserId,
      userMapping,
      "Topomare user",
    );
    addUniqueMapping(
      mappingByKeycloakSubject,
      userMapping.keycloakSubject,
      userMapping,
      "Keycloak subject",
    );
    for (const identityId of userMapping.wabpIdentityIds) {
      addUniqueMapping(
        mappingByWabpIdentityId,
        identityId,
        userMapping,
        "WABP identity",
      );
    }
  }

  requireExactPiwigoCoverage(humanByPiwigoId, mappingByPiwigoId);
  const enrollmentBySubject = requireExactKeycloakCoverage(
    oidc,
    mappingByKeycloakSubject,
  );
  requireDeclaredWabpMappings(wabp, mappingByWabpIdentityId);
  requireOwnershipCoverage(piwigo, wabp, mappingByPiwigoId, mappingByWabpIdentityId);

  const ownerMapping = mappingByTopomareUserId.get(
    mapping.operatorConsoleOwnerTopomareUserId,
  );
  const bootstrapEnrollments = oidc.subjects.filter(
    (enrollment) => enrollment.platformOperatorBootstrap,
  );
  if (
    ownerMapping === undefined ||
    ownerMapping.accountState !== "ACTIVE" ||
    bootstrapEnrollments.length !== 1 ||
    bootstrapEnrollments[0]?.subject !== ownerMapping.keycloakSubject
  ) {
    throw compositionError(
      "INVALID_CONSOLE_OWNER",
      "The explicitly chosen operator-console owner must be one active mapped user.",
    );
  }

  for (const userMapping of mapping.users) {
    const enrollment = enrollmentBySubject.get(userMapping.keycloakSubject)!;
    const human = humanByPiwigoId.get(userMapping.piwigoUserId)!;
    validateAccountLifecycleDecision(userMapping, human, enrollment);
    if (userMapping.accountState === "ACTIVE" && !isValidActiveEnrollment(enrollment)) {
      throw compositionError(
        "INVALID_ACTIVE_ENROLLMENT",
        "An active central account lacks a complete active local Keycloak enrollment.",
      );
    }
  }

  const resolvedLinks = resolveFinalizedLinks(
    piwigo,
    wabp,
    mappingByPiwigoId,
    mappingByWabpIdentityId,
  );
  const accountedUnresolvedWabpAliases = accountUnresolvedWabpAliases(
    wabp,
    mapping.unresolvedWabpAliasDecisions,
    resolvedLinks.resolvedAliasKeys,
    mappingByWabpIdentityId,
  );

  const galleryDecisionByPiwigoId = new Map<
    number,
    { derivedRole: GalleryRole; effectiveUpload: boolean }
  >();
  const rows: IdentityMigrationLedgerV2["rows"] = mapping.users.map((userMapping) => {
    const human = humanByPiwigoId.get(userMapping.piwigoUserId)!;
    const rights = rightsByPiwigoId.get(userMapping.piwigoUserId)!;
    const derived = deriveGalleryRole(human.status, rights.hasEffectiveUpload);
    validateGalleryDecision(userMapping, derived.role);
    galleryDecisionByPiwigoId.set(userMapping.piwigoUserId, {
      derivedRole: derived.role,
      effectiveUpload: derived.effectiveUpload,
    });
    const wabpIdentities = userMapping.wabpIdentityIds.map((identityId) => ({
      providerNamespace: wabp.providerNamespace,
      providerSubject: identityId,
    }));
    const wabpScopeLinks = (resolvedLinks.byPiwigoId.get(userMapping.piwigoUserId) ?? [])
      .map((link) => ({
        wabpProviderNamespace: wabp.providerNamespace,
        wabpProviderSubject: link.identityId,
        scopeId: link.scopeId,
        piwigoProviderNamespace: piwigo.providerNamespace,
        piwigoProviderSubject: userMapping.piwigoUserId,
      }))
      .sort(compareLedgerScopeLinks);
    const grants: IdentityMigrationLedgerV2["rows"][number]["grants"] = [
      { applicationKey: "gallery", roleKey: userMapping.galleryRole },
    ];
    if (userMapping.topomareUserId === mapping.operatorConsoleOwnerTopomareUserId) {
      grants.push({ applicationKey: "operator-console", roleKey: "platform-operator" });
    }

    return {
      topomareUserId: userMapping.topomareUserId,
      displayName: userMapping.displayName,
      ...(userMapping.locale === undefined ? {} : { locale: userMapping.locale }),
      accountState: userMapping.accountState,
      oidcIdentity: {
        providerNamespace: oidc.providerNamespace,
        providerSubject: userMapping.keycloakSubject,
      },
      piwigoIdentity: {
        providerNamespace: piwigo.providerNamespace,
        providerSubject: userMapping.piwigoUserId,
      },
      wabpIdentities,
      wabpScopeLinks,
      grants,
    };
  });

  const evidenceDigests = {
    oidcEnrollment: oidcArtifact.sha256,
    piwigo: piwigoArtifact.sha256,
    wabp: wabpArtifact.sha256,
  };
  const ledgerRowsSha256 = sha256(canonicalJson(rows));
  const reconciliationReport = buildReconciliationReport({
    oidc,
    piwigo,
    wabp,
    mapping,
    evidenceDigests,
    operatorMappingSha256: mappingArtifact.sha256,
    ledgerRowsSha256,
    enrollmentBySubject,
    humanByPiwigoId,
    rightsByPiwigoId,
    resolvedLinksByPiwigoId: resolvedLinks.byPiwigoId,
    resolvedWabpAliasCount: resolvedLinks.resolvedAliasKeys.size,
    accountedUnresolvedWabpAliases,
    galleryDecisionByPiwigoId,
    mappingByPiwigoId,
    mappingByWabpIdentityId,
  });
  const reconciliationReportCanonicalPayload = canonicalJson(reconciliationReport);
  const reconciliationReportSha256 = sha256(reconciliationReportCanonicalPayload);
  const parsedLedger = IdentityMigrationLedgerV2Schema.safeParse({
    version: 2,
    issuer: oidc.issuer,
    providerNamespaces: {
      oidc: oidc.providerNamespace,
      piwigo: piwigo.providerNamespace,
      wabp: wabp.providerNamespace,
    },
    generatedAt: mapping.generatedAt,
    operatorConsoleOwnerTopomareUserId: mapping.operatorConsoleOwnerTopomareUserId,
    rows,
    evidenceDigests,
    composition: {
      captureEpochSha256: mapping.captureEpochSha256,
      operatorMappingSha256: mappingArtifact.sha256,
      reconciliationReportSha256,
      joinToken: wabp.joinToken,
    },
  });
  if (!parsedLedger.success) {
    throw compositionError(
      "INCONSISTENT_EVIDENCE",
      "The composed identity ledger violates the central v2 ledger contract.",
    );
  }
  const ledgerCanonicalPayload = canonicalJson(parsedLedger.data);

  return {
    ledger: parsedLedger.data,
    ledgerCanonicalPayload,
    ledgerSha256: sha256(ledgerCanonicalPayload),
    reconciliationReport,
    reconciliationReportCanonicalPayload,
    reconciliationReportSha256,
    operatorMappingSha256: mappingArtifact.sha256,
    evidenceDigests,
  };
}

function assertCaptureEpoch(
  oidc: KeycloakSnapshot,
  piwigo: PiwigoSourceSnapshotV1,
  wabp: WabpSnapshot,
  mapping: IdentityLedgerOperatorMappingV1,
): void {
  if (
    oidc.captureEpochSha256 !== mapping.captureEpochSha256 ||
    piwigo.captureEpochSha256 !== mapping.captureEpochSha256 ||
    wabp.captureEpochSha256 !== mapping.captureEpochSha256
  ) {
    throw compositionError(
      "CAPTURE_EPOCH_MISMATCH",
      "All source snapshots and the operator mapping must bind the same coordinated-freeze manifest digest.",
    );
  }
}

function parseCanonicalArtifact<Schema extends z.ZodTypeAny>(
  label: string,
  input: CanonicalCompositionArtifactInput,
  schema: Schema,
  invalidCode: "INVALID_EVIDENCE" | "INVALID_OPERATOR_MAPPING",
): { value: z.infer<Schema>; sha256: string } {
  const artifact = CanonicalArtifactInputSchema.safeParse(input);
  if (!artifact.success) {
    throw compositionError("INVALID_INPUT", `The ${label} artifact input is invalid.`);
  }
  const computedSha256 = sha256(artifact.data.canonicalPayload);
  if (computedSha256 !== artifact.data.sha256) {
    throw compositionError("DIGEST_MISMATCH", `The ${label} digest does not match its bytes.`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(artifact.data.canonicalPayload) as unknown;
  } catch {
    throw compositionError(invalidCode, `The ${label} is not valid JSON evidence.`);
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw compositionError(invalidCode, `The ${label} violates its strict schema.`);
  }
  if (canonicalJson(parsed.data) !== artifact.data.canonicalPayload) {
    throw compositionError(
      "NON_CANONICAL_INPUT",
      `The ${label} bytes are not the exact canonical representation.`,
    );
  }
  return { value: parsed.data, sha256: computedSha256 };
}

type PiwigoHuman = PiwigoSourceSnapshotV1["humanAccounts"][number];
type EffectiveCommunityRights = PiwigoSourceSnapshotV1["effectiveCommunityRights"][number];
type KeycloakEnrollment = KeycloakSnapshot["subjects"][number];
type ResolvedFinalizedLink = {
  identityId: string;
  scopeId: string;
  piwigoJoinToken: string;
};
type UnresolvedWabpAliasDecision = z.infer<typeof UnresolvedWabpAliasDecisionSchema>;
type AccountedUnresolvedWabpAlias = UnresolvedWabpAliasDecision & {
  topomareUserId: string | null;
};

function assertJoinTokenContract(
  piwigo: PiwigoSourceSnapshotV1,
  wabp: WabpSnapshot,
): void {
  if (
    piwigo.wabpJoinTokenMetadata.algorithm !== wabp.joinToken.algorithm ||
    piwigo.wabpJoinTokenMetadata.domain !== wabp.joinToken.domain
  ) {
    throw compositionError(
      "INCONSISTENT_EVIDENCE",
      "The Piwigo and WABP evidence use different join-token contracts.",
    );
  }
}

function assertPiwigoRegistrationFrozen(piwigo: PiwigoSourceSnapshotV1): void {
  if (
    piwigo.registrationPolicy.allowUserRegistration ||
    piwigo.registrationPolicy.localAdminApprovalRegistrationOpen
  ) {
    throw compositionError(
      "SOURCE_NOT_FROZEN",
      "Piwigo registration must be closed before deterministic identity composition.",
    );
  }
}

function assertKeycloakRegistrationFrozen(oidc: KeycloakSnapshot): void {
  if (oidc.authorityIsolation.registrationAllowed) {
    throw compositionError(
      "SOURCE_NOT_FROZEN",
      "Keycloak self-registration must be closed before deterministic identity composition.",
    );
  }
}

function uniquePiwigoHumans(
  piwigo: PiwigoSourceSnapshotV1,
): Map<number, PiwigoHuman> {
  const humanById = new Map<number, PiwigoHuman>();
  const allPiwigoIds = new Set<number>();
  for (const human of piwigo.humanAccounts) {
    if (humanById.has(human.piwigoUserId) || allPiwigoIds.has(human.piwigoUserId)) {
      throw inconsistentEvidence();
    }
    humanById.set(human.piwigoUserId, human);
    allPiwigoIds.add(human.piwigoUserId);
  }
  for (const principal of piwigo.systemPrincipals) {
    if (allPiwigoIds.has(principal.piwigoUserId)) throw inconsistentEvidence();
    allPiwigoIds.add(principal.piwigoUserId);
  }
  const categoryIds = new Set<number>();
  for (const category of piwigo.categories) {
    if (categoryIds.has(category.id)) throw inconsistentEvidence();
    categoryIds.add(category.id);
  }
  if (humanById.size === 0) {
    throw compositionError(
      "INCOMPLETE_MAPPING",
      "Piwigo evidence contains no human identity to compose.",
    );
  }
  return humanById;
}

function effectiveRightsByHuman(
  piwigo: PiwigoSourceSnapshotV1,
  humanById: ReadonlyMap<number, PiwigoHuman>,
): Map<number, EffectiveCommunityRights> {
  const rightsById = new Map<number, EffectiveCommunityRights>();
  const categoryIds = new Set(piwigo.categories.map((category) => category.id));
  const permissionIds = new Set(
    piwigo.communityPermissions.map((permission) => permission.id),
  );
  for (const rights of piwigo.effectiveCommunityRights) {
    if (!humanById.has(rights.piwigoUserId) || rightsById.has(rights.piwigoUserId)) {
      throw inconsistentEvidence();
    }
    for (const values of [
      rights.uploadCategoryIds,
      rights.createCategoryIds,
      rights.permissionIds,
    ]) {
      if (!numbersAreCanonical(values)) throw inconsistentEvidence();
    }
    if (
      rights.hasEffectiveUpload !==
        (rights.uploadWholeGallery ||
          rights.userAlbum ||
          rights.uploadCategoryIds.length > 0) ||
      rights.communityEnabled !==
        (rights.uploadCategoryIds.length > 0 ||
          rights.createWholeGallery ||
          rights.userAlbum) ||
      rights.uploadCategoryIds.some((categoryId) => !categoryIds.has(categoryId)) ||
      rights.createCategoryIds.some((categoryId) => !categoryIds.has(categoryId)) ||
      rights.permissionIds.some((permissionId) => !permissionIds.has(permissionId))
    ) {
      throw inconsistentEvidence();
    }
    rightsById.set(rights.piwigoUserId, rights);
  }
  if (
    rightsById.size !== humanById.size ||
    [...humanById.keys()].some((piwigoUserId) => !rightsById.has(piwigoUserId))
  ) {
    throw inconsistentEvidence();
  }
  return rightsById;
}

function addUniqueMapping<Key extends string | number>(
  mappings: Map<Key, OperatorUserMapping>,
  key: Key,
  mapping: OperatorUserMapping,
  label: string,
): void {
  if (mappings.has(key)) {
    throw compositionError(
      "MAPPING_COLLISION",
      `The operator mapping assigns one ${label} more than once.`,
    );
  }
  mappings.set(key, mapping);
}

function requireExactPiwigoCoverage(
  humanByPiwigoId: ReadonlyMap<number, PiwigoHuman>,
  mappingByPiwigoId: ReadonlyMap<number, OperatorUserMapping>,
): void {
  if (
    mappingByPiwigoId.size !== humanByPiwigoId.size ||
    [...humanByPiwigoId.keys()].some((piwigoUserId) => !mappingByPiwigoId.has(piwigoUserId)) ||
    [...mappingByPiwigoId.keys()].some((piwigoUserId) => !humanByPiwigoId.has(piwigoUserId))
  ) {
    throw compositionError(
      "INCOMPLETE_MAPPING",
      "Every Piwigo human must appear exactly once in the explicit operator mapping.",
    );
  }
}

function requireExactKeycloakCoverage(
  oidc: KeycloakSnapshot,
  mappingByKeycloakSubject: ReadonlyMap<string, OperatorUserMapping>,
): Map<string, KeycloakEnrollment> {
  const enrollmentBySubject = new Map(
    oidc.subjects.map((enrollment) => [enrollment.subject, enrollment]),
  );
  if (
    enrollmentBySubject.size !== mappingByKeycloakSubject.size ||
    [...enrollmentBySubject.keys()].some(
      (subject) => !mappingByKeycloakSubject.has(subject),
    ) ||
    [...mappingByKeycloakSubject.keys()].some(
      (subject) => !enrollmentBySubject.has(subject),
    )
  ) {
    throw compositionError(
      "INCOMPLETE_MAPPING",
      "The operator mapping must cover the exact frozen Keycloak subject set.",
    );
  }
  return enrollmentBySubject;
}

function requireDeclaredWabpMappings(
  wabp: WabpSnapshot,
  mappingByWabpIdentityId: ReadonlyMap<string, OperatorUserMapping>,
): void {
  const declaredIdentityIds = new Set(wabp.identities.map((identity) => identity.identityId));
  if (
    [...mappingByWabpIdentityId.keys()].some(
      (identityId) => !declaredIdentityIds.has(identityId),
    )
  ) {
    throw compositionError(
      "INCOMPLETE_MAPPING",
      "An explicitly mapped WABP identity is absent from the WABP snapshot.",
    );
  }
}

function requireOwnershipCoverage(
  piwigo: PiwigoSourceSnapshotV1,
  wabp: WabpSnapshot,
  mappingByPiwigoId: ReadonlyMap<number, OperatorUserMapping>,
  mappingByWabpIdentityId: ReadonlyMap<string, OperatorUserMapping>,
): void {
  const piwigoOwnerIds = new Set<number>();
  for (const category of piwigo.categories) {
    if (category.communityOwnerUserId !== null) {
      piwigoOwnerIds.add(category.communityOwnerUserId);
    }
  }
  for (const evidence of piwigo.mediaOwnershipEvidence) {
    piwigoOwnerIds.add(evidence.piwigoUserId);
  }
  for (const evidence of piwigo.categoryMediaOwnershipEvidence) {
    piwigoOwnerIds.add(evidence.piwigoUserId);
  }
  for (const grant of piwigo.communityDeleteGrants) {
    piwigoOwnerIds.add(grant.ownerUserId);
    piwigoOwnerIds.add(grant.granteeUserId);
  }
  for (const marker of piwigo.wabpAccountMarkers) {
    piwigoOwnerIds.add(marker.userId);
  }
  if ([...piwigoOwnerIds].some((piwigoUserId) => !mappingByPiwigoId.has(piwigoUserId))) {
    throw compositionError(
      "OWNERSHIP_OMISSION",
      "A Piwigo ownership-bearing fact would be omitted from central reconciliation.",
    );
  }
  if (
    wabp.ownership.some(
      (ownership) => !mappingByWabpIdentityId.has(ownership.identityId),
    )
  ) {
    throw compositionError(
      "OWNERSHIP_OMISSION",
      "A WABP ownership-bearing identity is missing from the explicit operator mapping.",
    );
  }
}

function resolveFinalizedLinks(
  piwigo: PiwigoSourceSnapshotV1,
  wabp: WabpSnapshot,
  mappingByPiwigoId: ReadonlyMap<number, OperatorUserMapping>,
  mappingByWabpIdentityId: ReadonlyMap<string, OperatorUserMapping>,
): {
  byPiwigoId: Map<number, ResolvedFinalizedLink[]>;
  resolvedAliasKeys: Set<string>;
} {
  const aliasByScopeAndToken = new Map<
    string,
    WabpSnapshot["piwigoScopeAliases"][number]
  >();
  for (const alias of wabp.piwigoScopeAliases) {
    const key = scopeTokenKey(alias.scopeId, alias.piwigoJoinToken);
    if (aliasByScopeAndToken.has(key)) throw inconsistentEvidence();
    aliasByScopeAndToken.set(key, alias);
  }

  const resolvedByPiwigoId = new Map<number, ResolvedFinalizedLink[]>();
  const resolvedAliasKeys = new Set<string>();
  for (const link of piwigo.finalizedWabpLinks) {
    const userMapping = mappingByPiwigoId.get(link.piwigoUserId);
    if (userMapping === undefined) {
      throw compositionError(
        "INCOMPLETE_MAPPING",
        "A finalized Piwigo link belongs to an unmapped source identity.",
      );
    }
    const aliasKey = scopeTokenKey(link.scopeId, link.wabpJoinToken);
    const alias = aliasByScopeAndToken.get(aliasKey);
    if (alias === undefined) {
      throw compositionError(
        "UNMATCHED_FINALIZED_LINK",
        "A finalized Piwigo link has no exact WABP scope and HMAC-token match.",
      );
    }
    if (resolvedAliasKeys.has(aliasKey)) {
      throw compositionError(
        "MAPPING_COLLISION",
        "One WABP alias resolves more than one finalized Piwigo link.",
      );
    }
    resolvedAliasKeys.add(aliasKey);
    const explicitlyAssigned = mappingByWabpIdentityId.get(alias.identityId);
    if (
      explicitlyAssigned === undefined ||
      explicitlyAssigned.topomareUserId !== userMapping.topomareUserId
    ) {
      throw compositionError(
        "MAPPING_COLLISION",
        "A finalized Piwigo link disagrees with the explicit WABP identity assignment.",
      );
    }
    const resolved = resolvedByPiwigoId.get(link.piwigoUserId) ?? [];
    resolved.push({
      identityId: alias.identityId,
      scopeId: alias.scopeId,
      piwigoJoinToken: alias.piwigoJoinToken,
    });
    resolvedByPiwigoId.set(link.piwigoUserId, resolved);
  }
  for (const resolved of resolvedByPiwigoId.values()) {
    resolved.sort(compareResolvedLinks);
  }
  return { byPiwigoId: resolvedByPiwigoId, resolvedAliasKeys };
}

function accountUnresolvedWabpAliases(
  wabp: WabpSnapshot,
  decisions: readonly UnresolvedWabpAliasDecision[],
  resolvedAliasKeys: ReadonlySet<string>,
  mappingByWabpIdentityId: ReadonlyMap<string, OperatorUserMapping>,
): AccountedUnresolvedWabpAlias[] {
  const unresolvedAliases = new Map(
    wabp.piwigoScopeAliases
      .filter(
        (alias) =>
          !resolvedAliasKeys.has(scopeTokenKey(alias.scopeId, alias.piwigoJoinToken)),
      )
      .map((alias) => [scopeTokenKey(alias.scopeId, alias.piwigoJoinToken), alias]),
  );
  const decisionByAliasKey = new Map<string, UnresolvedWabpAliasDecision>();
  for (const decision of decisions) {
    const key = scopeTokenKey(decision.scopeId, decision.piwigoJoinToken);
    const alias = unresolvedAliases.get(key);
    if (
      alias === undefined ||
      alias.identityId !== decision.identityId ||
      decisionByAliasKey.has(key)
    ) {
      throw compositionError(
        "INVALID_ALIAS_DECISION",
        "An unresolved WABP alias decision does not identify one exact unresolved alias.",
      );
    }
    if (
      decision.decision.kind === "RETAIN" &&
      !mappingByWabpIdentityId.has(decision.identityId)
    ) {
      throw compositionError(
        "INVALID_ALIAS_DECISION",
        "A retained unresolved WABP alias must belong to an explicitly mapped identity.",
      );
    }
    decisionByAliasKey.set(key, decision);
  }
  if (
    decisionByAliasKey.size !== unresolvedAliases.size ||
    [...unresolvedAliases.keys()].some((key) => !decisionByAliasKey.has(key))
  ) {
    throw compositionError(
      "UNACCOUNTED_WABP_ALIAS",
      "Every WABP Piwigo alias must resolve or have one explicit closure decision.",
    );
  }
  return [...decisionByAliasKey.values()]
    .map((decision) => ({
      ...decision,
      topomareUserId:
        mappingByWabpIdentityId.get(decision.identityId)?.topomareUserId ?? null,
    }))
    .sort(compareAccountedUnresolvedAliases);
}

function isValidActiveEnrollment(enrollment: KeycloakEnrollment): boolean {
  return (
    enrollment.enabled &&
    enrollment.emailVerified &&
    enrollment.requiredActions.length === 0 &&
    enrollment.credentialTypes.length > 0
  );
}

function validateAccountLifecycleDecision(
  mapping: OperatorUserMapping,
  human: PiwigoHuman,
  enrollment: KeycloakEnrollment,
): void {
  if (mapping.accountLifecycleDecision.kind === "PRESERVE") {
    const expectedState = human.pendingApproval ? "PENDING" : "ACTIVE";
    if (mapping.accountState !== expectedState) throw invalidLifecycleDecision();
    return;
  }
  if (mapping.accountLifecycleDecision.kind === "UNCLAIMED_RECOVERY") {
    if (
      human.pendingApproval ||
      mapping.accountState !== "UNCLAIMED" ||
      enrollment.credentialTypes.length !== 0
    ) {
      throw invalidLifecycleDecision();
    }
    return;
  }
  if (mapping.accountState !== "SUSPENDED") throw invalidLifecycleDecision();
}

function deriveGalleryRole(
  status: PiwigoHuman["status"],
  hasEffectiveUpload: boolean,
): { role: GalleryRole; effectiveUpload: boolean } {
  if (status === "webmaster" || status === "admin") {
    return { role: "admin", effectiveUpload: true };
  }
  return hasEffectiveUpload
    ? { role: "contributor", effectiveUpload: true }
    : { role: "viewer", effectiveUpload: false };
}

function validateGalleryDecision(
  mapping: OperatorUserMapping,
  derivedRole: GalleryRole,
): void {
  const selectedRank = galleryRoleRank(mapping.galleryRole);
  const derivedRank = galleryRoleRank(derivedRole);
  if (selectedRank > derivedRank) {
    throw compositionError(
      "ROLE_ELEVATION",
      "The operator mapping attempts to elevate a gallery role above source evidence.",
    );
  }
  if (mapping.galleryDecision.kind === "PRESERVE") {
    if (mapping.galleryRole !== derivedRole) {
      throw invalidRoleDecision();
    }
    return;
  }
  if (mapping.galleryDecision.kind === "DEMOTE") {
    if (selectedRank >= derivedRank) throw invalidRoleDecision();
    return;
  }
  if (
    mapping.galleryRole !== "viewer" ||
    mapping.accountState !== "SUSPENDED" ||
    mapping.accountLifecycleDecision.kind !== "SUSPEND"
  ) {
    throw invalidRoleDecision();
  }
}

function buildReconciliationReport(input: {
  oidc: KeycloakSnapshot;
  piwigo: PiwigoSourceSnapshotV1;
  wabp: WabpSnapshot;
  mapping: IdentityLedgerOperatorMappingV1;
  evidenceDigests: {
    oidcEnrollment: string;
    piwigo: string;
    wabp: string;
  };
  operatorMappingSha256: string;
  ledgerRowsSha256: string;
  enrollmentBySubject: ReadonlyMap<string, KeycloakEnrollment>;
  humanByPiwigoId: ReadonlyMap<number, PiwigoHuman>;
  rightsByPiwigoId: ReadonlyMap<number, EffectiveCommunityRights>;
  resolvedLinksByPiwigoId: ReadonlyMap<number, ResolvedFinalizedLink[]>;
  resolvedWabpAliasCount: number;
  accountedUnresolvedWabpAliases: readonly AccountedUnresolvedWabpAlias[];
  galleryDecisionByPiwigoId: ReadonlyMap<
    number,
    { derivedRole: GalleryRole; effectiveUpload: boolean }
  >;
  mappingByPiwigoId: ReadonlyMap<number, OperatorUserMapping>;
  mappingByWabpIdentityId: ReadonlyMap<string, OperatorUserMapping>;
}): IdentityLedgerReconciliationReportV1 {
  const users = input.mapping.users.map((userMapping) => {
    const enrollment = input.enrollmentBySubject.get(userMapping.keycloakSubject)!;
    const human = input.humanByPiwigoId.get(userMapping.piwigoUserId)!;
    const rights = input.rightsByPiwigoId.get(userMapping.piwigoUserId)!;
    const derivation = input.galleryDecisionByPiwigoId.get(userMapping.piwigoUserId)!;
    return {
      piwigoUserId: userMapping.piwigoUserId,
      keycloakSubject: userMapping.keycloakSubject,
      topomareUserId: userMapping.topomareUserId,
      accountState: userMapping.accountState,
      accountLifecycleDerivation: {
        pendingApproval: human.pendingApproval,
        activeEnrollmentComplete: isValidActiveEnrollment(enrollment),
        selectedState: userMapping.accountState,
        decision: userMapping.accountLifecycleDecision,
      },
      keycloakEnrollment: {
        enabled: enrollment.enabled,
        emailVerified: enrollment.emailVerified,
        platformOperatorBootstrap: enrollment.platformOperatorBootstrap,
        requiredActions: [...enrollment.requiredActions],
        credentialTypes: [...enrollment.credentialTypes],
      },
      galleryRoleDerivation: {
        piwigoStatus: human.status,
        effectiveUpload: derivation.effectiveUpload,
        derivedRole: derivation.derivedRole,
        selectedRole: userMapping.galleryRole,
        decision: userMapping.galleryDecision,
      },
      effectiveCommunityRights: {
        communityEnabled: rights.communityEnabled,
        hasEffectiveUpload: rights.hasEffectiveUpload,
        uploadWholeGallery: rights.uploadWholeGallery,
        createWholeGallery: rights.createWholeGallery,
        userAlbum: rights.userAlbum,
        uploadCategoryIds: [...rights.uploadCategoryIds],
        createCategoryIds: [...rights.createCategoryIds],
        permissionIds: [...rights.permissionIds],
      },
      wabpIdentityIds: [...userMapping.wabpIdentityIds],
      resolvedFinalizedLinks: [
        ...(input.resolvedLinksByPiwigoId.get(userMapping.piwigoUserId) ?? []),
      ],
    };
  });

  const retainedPiwigoCategoryOwners = input.piwigo.categories
    .flatMap((category) => {
      if (category.communityOwnerUserId === null) return [];
      const mapping = input.mappingByPiwigoId.get(category.communityOwnerUserId)!;
      return [{
        categoryId: category.id,
        piwigoUserId: category.communityOwnerUserId,
        topomareUserId: mapping.topomareUserId,
      }];
    })
    .sort(
      (left, right) =>
        left.categoryId - right.categoryId || left.piwigoUserId - right.piwigoUserId,
    );
  const retainedPiwigoMediaOwners = input.piwigo.mediaOwnershipEvidence
    .map((evidence) => ({
      piwigoUserId: evidence.piwigoUserId,
      topomareUserId: input.mappingByPiwigoId.get(evidence.piwigoUserId)!.topomareUserId,
      mediaCount: evidence.mediaCount,
      mediaIdSetSha256: evidence.mediaIdSetSha256,
    }))
    .sort((left, right) => left.piwigoUserId - right.piwigoUserId);
  const retainedPiwigoCategoryMediaOwners = input.piwigo.categoryMediaOwnershipEvidence
    .map((evidence) => ({
      categoryId: evidence.categoryId,
      piwigoUserId: evidence.piwigoUserId,
      topomareUserId: input.mappingByPiwigoId.get(evidence.piwigoUserId)!.topomareUserId,
      mediaCount: evidence.mediaCount,
      mediaIdSetSha256: evidence.mediaIdSetSha256,
    }))
    .sort(
      (left, right) =>
        left.categoryId - right.categoryId || left.piwigoUserId - right.piwigoUserId,
    );
  const retainedWabpOwnership = input.wabp.ownership
    .map((ownership) => {
      const topomareUserId = input.mappingByWabpIdentityId.get(
        ownership.identityId,
      )!.topomareUserId;
      return ownership.kind === "ACCOUNT_OWNER"
        ? {
            kind: ownership.kind,
            accountId: ownership.accountId,
            identityId: ownership.identityId,
            topomareUserId,
            scopeIds: [...ownership.scopeIds],
          }
        : {
            kind: ownership.kind,
            accountId: ownership.accountId,
            identityId: ownership.identityId,
            topomareUserId,
            scopeIds: [...ownership.scopeIds],
            status: ownership.status,
          };
    })
    .sort(compareRetainedWabpOwnership);

  const parsed = IdentityLedgerReconciliationReportV1Schema.safeParse({
    schemaVersion: 1,
    reportKind: "IDENTITY_LEDGER_V2_RECONCILIATION",
    captureEpochSha256: input.mapping.captureEpochSha256,
    generatedAt: input.mapping.generatedAt,
    evidenceDigests: input.evidenceDigests,
    operatorMappingSha256: input.operatorMappingSha256,
    ledgerRowsSha256: input.ledgerRowsSha256,
    joinToken: input.wabp.joinToken,
    operatorConsoleOwnerTopomareUserId:
      input.mapping.operatorConsoleOwnerTopomareUserId,
    users,
    retainedPiwigoCategoryOwners,
    retainedPiwigoMediaOwners,
    retainedPiwigoCategoryMediaOwners,
    retainedWabpOwnership,
    accountedUnresolvedWabpAliases: input.accountedUnresolvedWabpAliases,
    coverage: {
      piwigoHumanCount: input.piwigo.humanAccounts.length,
      keycloakSubjectCount: input.oidc.subjects.length,
      mappedWabpIdentityCount: input.mappingByWabpIdentityId.size,
      finalizedPiwigoLinkCount: input.piwigo.finalizedWabpLinks.length,
      retainedPiwigoCategoryOwnerCount: retainedPiwigoCategoryOwners.length,
      retainedPiwigoMediaOwnerCount: retainedPiwigoMediaOwners.length,
      retainedPiwigoCategoryMediaOwnerCount:
        retainedPiwigoCategoryMediaOwners.length,
      retainedWabpOwnershipCount: retainedWabpOwnership.length,
      wabpAliasCount: input.wabp.piwigoScopeAliases.length,
      resolvedWabpAliasCount: input.resolvedWabpAliasCount,
      accountedUnresolvedWabpAliasCount:
        input.accountedUnresolvedWabpAliases.length,
    },
  });
  if (!parsed.success) throw inconsistentEvidence();
  return parsed.data;
}

function galleryRoleRank(role: GalleryRole): number {
  return role === "viewer" ? 0 : role === "contributor" ? 1 : 2;
}

function invalidRoleDecision(): IdentityLedgerCompositionError {
  return compositionError(
    "INVALID_ROLE_DECISION",
    "A gallery demotion or retirement requires a consistent explicit decision.",
  );
}

function invalidLifecycleDecision(): IdentityLedgerCompositionError {
  return compositionError(
    "INVALID_ACCOUNT_LIFECYCLE_DECISION",
    "The selected central account state lacks a consistent explicit lifecycle decision.",
  );
}

function numbersAreCanonical(values: readonly number[]): boolean {
  for (let index = 1; index < values.length; index += 1) {
    const previous = values[index - 1];
    const current = values[index];
    if (previous === undefined || current === undefined || previous >= current) return false;
  }
  return true;
}

function scopeTokenKey(scopeId: string, token: string): string {
  return `${scopeId}\u0000${token}`;
}

function compareResolvedLinks(
  left: ResolvedFinalizedLink,
  right: ResolvedFinalizedLink,
): number {
  return (
    compareText(left.identityId, right.identityId) ||
    compareText(left.scopeId, right.scopeId) ||
    compareText(left.piwigoJoinToken, right.piwigoJoinToken)
  );
}

function compareLedgerScopeLinks(
  left: IdentityMigrationLedgerV2["rows"][number]["wabpScopeLinks"][number],
  right: IdentityMigrationLedgerV2["rows"][number]["wabpScopeLinks"][number],
): number {
  return (
    compareText(left.wabpProviderSubject, right.wabpProviderSubject) ||
    compareText(left.scopeId, right.scopeId)
  );
}

function compareRetainedWabpOwnership(
  left: z.infer<typeof RetainedWabpOwnershipSchema>,
  right: z.infer<typeof RetainedWabpOwnershipSchema>,
): number {
  return (
    compareText(left.identityId, right.identityId) ||
    compareText(left.kind, right.kind) ||
    compareText(left.accountId, right.accountId)
  );
}

function compareUnresolvedAliasDecisions(
  left: UnresolvedWabpAliasDecision,
  right: UnresolvedWabpAliasDecision,
): number {
  return (
    compareText(left.identityId, right.identityId) ||
    compareText(left.scopeId, right.scopeId) ||
    compareText(left.piwigoJoinToken, right.piwigoJoinToken)
  );
}

function compareAccountedUnresolvedAliases(
  left: AccountedUnresolvedWabpAlias,
  right: AccountedUnresolvedWabpAlias,
): number {
  return compareUnresolvedAliasDecisions(left, right);
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function inconsistentEvidence(): IdentityLedgerCompositionError {
  return compositionError(
    "INCONSISTENT_EVIDENCE",
    "The source evidence contains inconsistent identity relations.",
  );
}

function compositionError(
  code: IdentityLedgerCompositionErrorCode,
  message: string,
): IdentityLedgerCompositionError {
  return new IdentityLedgerCompositionError(code, message);
}
