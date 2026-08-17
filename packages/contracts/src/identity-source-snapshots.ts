import { z } from "zod";
import { canonicalJson } from "./canonical-json.js";
import { NonEmptyIdentifierSchema, Sha256Schema } from "./common.js";
import {
  IdentityProviderNamespaceSchema,
  KeycloakRealmIssuerSchema,
  KeycloakSubjectSchema,
  WABP_PIWIGO_JOIN_TOKEN_DOMAIN,
} from "./migration.js";

const KEYCLOAK_FACT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/u;
const CANONICAL_INSTANT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;
const CONTROLLED_AUTHORIZATION_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;

const KeycloakFactSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(KEYCLOAK_FACT_PATTERN);

const CanonicalKeycloakFactSetSchema = canonicallySortedArray(
  KeycloakFactSchema,
  compareStrings,
);

const KeycloakEnrollmentSubjectV1Schema = z
  .object({
    subject: KeycloakSubjectSchema,
    enabled: z.boolean(),
    emailVerified: z.boolean(),
    localAccount: z.literal(true),
    platformOperatorBootstrap: z.boolean(),
    requiredActions: CanonicalKeycloakFactSetSchema,
    credentialTypes: CanonicalKeycloakFactSetSchema,
  })
  .strict();

export const KeycloakEnrollmentEvidenceSnapshotV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    source: z.literal("KEYCLOAK"),
    captureEpochSha256: Sha256Schema,
    issuer: KeycloakRealmIssuerSchema,
    providerNamespace: KeycloakRealmIssuerSchema,
    authorityIsolation: z
      .object({
        externalUserFederation: z.literal("ABSENT"),
        legacyIdentityProviders: z.literal("ABSENT"),
        registrationAllowed: z.boolean(),
      })
      .strict(),
    subjects: canonicallySortedArray(
      KeycloakEnrollmentSubjectV1Schema,
      (left, right) => compareStrings(left.subject, right.subject),
      1,
    ),
  })
  .strict()
  .superRefine((snapshot, context) => {
    if (snapshot.providerNamespace !== snapshot.issuer) {
      addIssue(
        context,
        ["providerNamespace"],
        "the Keycloak provider namespace must exactly equal the realm issuer",
      );
    }
    if (
      snapshot.subjects.filter((subject) => subject.platformOperatorBootstrap)
        .length !== 1
    ) {
      addIssue(
        context,
        ["subjects"],
        "exactly one Keycloak subject must carry the platform-operator bootstrap marker",
      );
    }
  });

export type KeycloakEnrollmentEvidenceSnapshotV1 = z.infer<
  typeof KeycloakEnrollmentEvidenceSnapshotV1Schema
>;

const WabpStableIdentifierSchema = NonEmptyIdentifierSchema;
const WabpControlledAuthorizationKeySchema = z
  .string()
  .min(1)
  .max(255)
  .regex(CONTROLLED_AUTHORIZATION_KEY_PATTERN);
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

const WabpIdentitySchema = z
  .object({ identityId: WabpStableIdentifierSchema })
  .strict();

const WabpScopeSchema = z
  .object({
    accountId: WabpStableIdentifierSchema,
    scopeId: WabpStableIdentifierSchema,
    parentScopeId: WabpStableIdentifierSchema.nullable(),
    kind: z.enum([
      "GLOBAL",
      "COMMUNITY_LIKE",
      "GROUP_BUNDLE",
      "STANDALONE_GROUP",
      "SINGLE_GROUP",
    ]),
  })
  .strict();

const CanonicalScopeIdSetSchema = canonicallySortedArray(
  WabpStableIdentifierSchema,
  compareStrings,
);

const WabpAccountOwnerSchema = z
  .object({
    kind: z.literal("ACCOUNT_OWNER"),
    accountId: WabpStableIdentifierSchema,
    identityId: WabpStableIdentifierSchema,
    scopeIds: CanonicalScopeIdSetSchema,
  })
  .strict();

const WabpSubownerSchema = z
  .object({
    kind: z.literal("SUBOWNER"),
    accountId: WabpStableIdentifierSchema,
    identityId: WabpStableIdentifierSchema,
    scopeIds: CanonicalScopeIdSetSchema,
    status: z.enum(["ACTIVE", "REVOKED"]),
  })
  .strict();

const WabpOwnershipSchema = z.discriminatedUnion("kind", [
  WabpAccountOwnerSchema,
  WabpSubownerSchema,
]);

const WabpRoleAssignmentSchema = z
  .object({
    kind: z.literal("ROLE_ASSIGNMENT"),
    identityId: WabpStableIdentifierSchema,
    scopeId: WabpStableIdentifierSchema,
    roleKey: WabpControlledAuthorizationKeySchema,
    expiresAt: CanonicalInstantSchema.nullable(),
    revokedAt: CanonicalInstantSchema.nullable(),
  })
  .strict();

const WabpPermissionOverrideSchema = z
  .object({
    kind: z.literal("PERMISSION_OVERRIDE"),
    identityId: WabpStableIdentifierSchema,
    scopeId: WabpStableIdentifierSchema,
    permissionKey: WabpControlledAuthorizationKeySchema,
    effect: z.enum(["ALLOW", "DENY"]),
    expiresAt: CanonicalInstantSchema.nullable(),
  })
  .strict();

const WabpAuthorizationSchema = z.discriminatedUnion("kind", [
  WabpRoleAssignmentSchema,
  WabpPermissionOverrideSchema,
]);

const WabpActiveIdentityAccessProvenanceSchema = z
  .object({
    kind: z.literal("ACTIVE_IDENTITY_ACCESS_RECORD"),
    plane: z.enum(["BOT_ADMIN", "GROUP_ADMIN", "GROUP_MEMBER"]),
    sourceKind: z.enum([
      "OWNER",
      "SUBOWNER",
      "ROLE_ASSIGNMENT",
      "PERMISSION_OVERRIDE",
      "MANAGED_GROUP_MEMBER",
      "MANAGED_GROUP_ADMIN",
      "MANUAL",
    ]),
  })
  .strict();

const WabpPiwigoBindingProvenanceSchema = z.discriminatedUnion("kind", [
  WabpActiveIdentityAccessProvenanceSchema,
  z.object({ kind: z.literal("PIWIGO_GALLERY_IDENTITY_CONFIG") }).strict(),
  z.object({ kind: z.literal("PIWIGO_GALLERY_UPLOAD") }).strict(),
]);

const CanonicalWabpPiwigoBindingProvenanceSetSchema = canonicallySortedArray(
  WabpPiwigoBindingProvenanceSchema,
  (left, right) => compareStrings(canonicalJson(left), canonicalJson(right)),
  1,
);

const WabpPiwigoScopeAliasSchema = z
  .object({
    identityId: WabpStableIdentifierSchema,
    scopeId: WabpStableIdentifierSchema,
    piwigoJoinToken: Sha256Schema,
    provenance: CanonicalWabpPiwigoBindingProvenanceSetSchema,
  })
  .strict();

type WabpScope = z.infer<typeof WabpScopeSchema>;
type WabpOwnership = z.infer<typeof WabpOwnershipSchema>;
type WabpAuthorization = z.infer<typeof WabpAuthorizationSchema>;
type WabpPiwigoScopeAlias = z.infer<typeof WabpPiwigoScopeAliasSchema>;

export const WabpIdentitySourceSnapshotV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    source: z.literal("WABP"),
    captureEpochSha256: Sha256Schema,
    providerNamespace: IdentityProviderNamespaceSchema,
    joinToken: z
      .object({
        algorithm: z.literal("HMAC-SHA-256"),
        domain: z.literal(WABP_PIWIGO_JOIN_TOKEN_DOMAIN),
      })
      .strict(),
    identities: canonicallySortedArray(
      WabpIdentitySchema,
      (left, right) => compareStrings(left.identityId, right.identityId),
    ),
    scopes: canonicallySortedArray(
      WabpScopeSchema,
      (left, right) => compareStrings(left.scopeId, right.scopeId),
    ),
    ownership: canonicallySortedArray(WabpOwnershipSchema, compareOwnership),
    authorizations: canonicallySortedArray(
      WabpAuthorizationSchema,
      compareAuthorizations,
    ),
    piwigoScopeAliases: canonicallySortedArray(
      WabpPiwigoScopeAliasSchema,
      comparePiwigoAliases,
    ),
  })
  .strict()
  .superRefine(validateWabpSnapshotRelations);

export type WabpIdentitySourceSnapshotV1 = z.infer<
  typeof WabpIdentitySourceSnapshotV1Schema
>;

function validateWabpSnapshotRelations(
  snapshot: {
    identities: Array<{ identityId: string }>;
    scopes: WabpScope[];
    ownership: WabpOwnership[];
    authorizations: WabpAuthorization[];
    piwigoScopeAliases: WabpPiwigoScopeAlias[];
  },
  context: z.RefinementCtx,
): void {
  const identityIds = new Set(snapshot.identities.map((identity) => identity.identityId));
  const scopeById = new Map(snapshot.scopes.map((scope) => [scope.scopeId, scope]));
  const scopesByAccount = new Map<string, string[]>();
  snapshot.scopes.forEach((scope, scopeIndex) => {
    const accountScopes = scopesByAccount.get(scope.accountId) ?? [];
    accountScopes.push(scope.scopeId);
    scopesByAccount.set(scope.accountId, accountScopes);
    if (scope.parentScopeId === null) return;
    const parent = scopeById.get(scope.parentScopeId);
    if (parent === undefined || parent.accountId !== scope.accountId) {
      addIssue(
        context,
        ["scopes", scopeIndex, "parentScopeId"],
        "scope parents must exist and belong to the same account",
      );
    }
  });

  snapshot.scopes.forEach((scope, scopeIndex) => {
    const visited = new Set<string>();
    let current: WabpScope | undefined = scope;
    while (current !== undefined) {
      if (visited.has(current.scopeId)) {
        addIssue(
          context,
          ["scopes", scopeIndex, "parentScopeId"],
          "the WABP scope hierarchy must be acyclic",
        );
        break;
      }
      visited.add(current.scopeId);
      current = current.parentScopeId === null
        ? undefined
        : scopeById.get(current.parentScopeId);
    }
  });

  const ownerAccounts = new Set<string>();
  const ownerIdentities = new Set<string>();
  const subownerPairs = new Set<string>();
  snapshot.ownership.forEach((claim, claimIndex) => {
    if (!identityIds.has(claim.identityId)) {
      addIssue(
        context,
        ["ownership", claimIndex, "identityId"],
        "ownership must reference a declared WABP identity",
      );
    }
    const expectedScopeIds = scopesByAccount.get(claim.accountId) ?? [];
    if (!sameStrings(claim.scopeIds, expectedScopeIds)) {
      addIssue(
        context,
        ["ownership", claimIndex, "scopeIds"],
        "ownership scope IDs must exactly match the account's canonical scope set",
      );
    }
    if (claim.kind === "ACCOUNT_OWNER") {
      if (ownerAccounts.has(claim.accountId) || ownerIdentities.has(claim.identityId)) {
        addIssue(
          context,
          ["ownership", claimIndex],
          "accounts and identities may have only one account-owner claim",
        );
      }
      ownerAccounts.add(claim.accountId);
      ownerIdentities.add(claim.identityId);
    } else {
      const pair = `${claim.accountId}\u0000${claim.identityId}`;
      if (subownerPairs.has(pair)) {
        addIssue(
          context,
          ["ownership", claimIndex],
          "an identity may have only one subowner claim per account",
        );
      }
      subownerPairs.add(pair);
    }
  });

  const authorizationClaims = new Set<string>();
  snapshot.authorizations.forEach((authorization, authorizationIndex) => {
    requireIdentityAndScope(
      authorization.identityId,
      authorization.scopeId,
      ["authorizations", authorizationIndex],
      identityIds,
      scopeById,
      context,
    );
    const claim = canonicalJson(authorization);
    if (authorizationClaims.has(claim)) {
      addIssue(
        context,
        ["authorizations", authorizationIndex],
        "authorization claims must be unique",
      );
    }
    authorizationClaims.add(claim);
  });

  const joinTokens = new Set<string>();
  snapshot.piwigoScopeAliases.forEach((alias, aliasIndex) => {
    requireIdentityAndScope(
      alias.identityId,
      alias.scopeId,
      ["piwigoScopeAliases", aliasIndex],
      identityIds,
      scopeById,
      context,
    );
    if (joinTokens.has(alias.piwigoJoinToken)) {
      addIssue(
        context,
        ["piwigoScopeAliases", aliasIndex, "piwigoJoinToken"],
        "Piwigo join tokens must be globally unique",
      );
    }
    joinTokens.add(alias.piwigoJoinToken);
  });
}

function requireIdentityAndScope(
  identityId: string,
  scopeId: string,
  path: Array<string | number>,
  identityIds: ReadonlySet<string>,
  scopeById: ReadonlyMap<string, WabpScope>,
  context: z.RefinementCtx,
): void {
  if (!identityIds.has(identityId)) {
    addIssue(
      context,
      [...path, "identityId"],
      "the row must reference a declared WABP identity",
    );
  }
  if (!scopeById.has(scopeId)) {
    addIssue(
      context,
      [...path, "scopeId"],
      "the row must reference a declared WABP scope",
    );
  }
}

function compareOwnership(left: WabpOwnership, right: WabpOwnership): number {
  return compareStrings(left.identityId, right.identityId)
    || compareStrings(left.kind, right.kind)
    || compareStrings(left.accountId, right.accountId)
    || compareStrings(left.scopeIds.join("\u0000"), right.scopeIds.join("\u0000"));
}

function compareAuthorizations(left: WabpAuthorization, right: WabpAuthorization): number {
  return compareStrings(left.identityId, right.identityId)
    || compareStrings(left.scopeId, right.scopeId)
    || compareStrings(canonicalJson(left), canonicalJson(right));
}

function comparePiwigoAliases(
  left: WabpPiwigoScopeAlias,
  right: WabpPiwigoScopeAlias,
): number {
  return compareStrings(left.identityId, right.identityId)
    || compareStrings(left.scopeId, right.scopeId)
    || compareStrings(left.piwigoJoinToken, right.piwigoJoinToken);
}

function canonicallySortedArray<Schema extends z.ZodTypeAny>(
  itemSchema: Schema,
  compare: (left: z.infer<Schema>, right: z.infer<Schema>) => number,
  minimumLength = 0,
) {
  return z.array(itemSchema).min(minimumLength).superRefine((values, context) => {
    for (let index = 1; index < values.length; index += 1) {
      const previous = values[index - 1];
      const current = values[index];
      if (previous !== undefined && current !== undefined && compare(previous, current) >= 0) {
        addIssue(
          context,
          [index],
          "values must be unique and in canonical ascending order",
        );
      }
    }
  });
}

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function addIssue(
  context: z.RefinementCtx,
  path: Array<string | number>,
  message: string,
): void {
  context.addIssue({
    code: z.ZodIssueCode.custom,
    path,
    message,
  });
}
