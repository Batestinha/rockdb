import { describe, expect, it } from "vitest";
import {
  KeycloakEnrollmentEvidenceSnapshotV1Schema,
  WabpIdentitySourceSnapshotV1Schema,
} from "../src/identity-source-snapshots.js";
import { WABP_PIWIGO_JOIN_TOKEN_DOMAIN } from "../src/migration.js";

const identityOne = "cm4waidentity0001abcdefghij";
const identityTwo = "cm4waidentity0002abcdefghij";
const rootScope = "cm4scope0001abcdefghijklmno";
const childScope = "cm4scope0002abcdefghijklmno";
const captureEpochSha256 = "9".repeat(64);

describe("WABP identity source snapshot v1 contract", () => {
  it("accepts the committed canonical snapshot shape", () => {
    const parsed = WabpIdentitySourceSnapshotV1Schema.parse(wabpSnapshot());

    expect(parsed).toMatchObject({
      schemaVersion: 1,
      source: "WABP",
      providerNamespace: "wabp-production-eu-west",
      joinToken: {
        algorithm: "HMAC-SHA-256",
        domain: WABP_PIWIGO_JOIN_TOKEN_DOMAIN,
      },
    });
    expect(parsed.ownership).toHaveLength(2);
    expect(parsed.authorizations).toHaveLength(2);
    expect(parsed.piwigoScopeAliases).toHaveLength(2);
  });

  it("rejects extra profile data and malformed stable namespace, IDs, join metadata, and SHA values", () => {
    const snapshot = wabpSnapshot();
    const invalidSnapshots = [
      { ...snapshot, rawWhatsAppJid: "351000000001@c.us" },
      {
        ...snapshot,
        identities: [
          { ...snapshot.identities[0]!, email: "private-person@example.test" },
          snapshot.identities[1]!,
        ],
      },
      { ...snapshot, providerNamespace: "wabp production" },
      {
        ...snapshot,
        identities: [{ identityId: "person@example.test" }, snapshot.identities[1]!],
      },
      {
        ...snapshot,
        joinToken: { ...snapshot.joinToken, algorithm: "SHA-256" },
      },
      {
        ...snapshot,
        joinToken: { ...snapshot.joinToken, domain: "wrong-join-domain" },
      },
      {
        ...snapshot,
        piwigoScopeAliases: snapshot.piwigoScopeAliases.map((alias, index) =>
          index === 0 ? { ...alias, piwigoJoinToken: "A".repeat(64) } : alias
        ),
      },
    ];

    for (const invalid of invalidSnapshots) {
      expect(WabpIdentitySourceSnapshotV1Schema.safeParse(invalid).success).toBe(false);
    }
  });

  it("requires every collection, scope set, and provenance set to be unique and canonical", () => {
    const snapshot = wabpSnapshot();
    const reversedIdentities = {
      ...snapshot,
      identities: [...snapshot.identities].reverse(),
    };
    const reversedScopes = {
      ...snapshot,
      scopes: [...snapshot.scopes].reverse(),
    };
    const reversedOwnership = {
      ...snapshot,
      ownership: [...snapshot.ownership].reverse(),
    };
    const reversedAuthorizations = {
      ...snapshot,
      authorizations: [...snapshot.authorizations].reverse(),
    };
    const reversedAliases = {
      ...snapshot,
      piwigoScopeAliases: [...snapshot.piwigoScopeAliases].reverse(),
    };
    const reversedScopeIds = {
      ...snapshot,
      ownership: snapshot.ownership.map((claim, index) =>
        index === 0 ? { ...claim, scopeIds: [...claim.scopeIds].reverse() } : claim
      ),
    };
    const reversedProvenance = {
      ...snapshot,
      piwigoScopeAliases: snapshot.piwigoScopeAliases.map((alias, index) =>
        index === 0 ? { ...alias, provenance: [...alias.provenance].reverse() } : alias
      ),
    };
    const duplicateIdentity = {
      ...snapshot,
      identities: [snapshot.identities[0]!, snapshot.identities[0]!, snapshot.identities[1]!],
    };

    for (const invalid of [
      reversedIdentities,
      reversedScopes,
      reversedOwnership,
      reversedAuthorizations,
      reversedAliases,
      reversedScopeIds,
      reversedProvenance,
      duplicateIdentity,
    ]) {
      expect(WabpIdentitySourceSnapshotV1Schema.safeParse(invalid).success).toBe(false);
    }
  });

  it("enforces scope hierarchy, references, ownership scope closure, and token uniqueness", () => {
    const snapshot = wabpSnapshot();
    const unknownAuthorizationIdentity = {
      ...snapshot,
      authorizations: snapshot.authorizations.map((authorization, index) =>
        index === 0
          ? { ...authorization, identityId: "cm4waidentity0000unknown" }
          : authorization
      ),
    };
    const unknownAliasScope = {
      ...snapshot,
      piwigoScopeAliases: snapshot.piwigoScopeAliases.map((alias, index) =>
        index === 0 ? { ...alias, scopeId: "unknown-scope" } : alias
      ),
    };
    const crossAccountParent = {
      ...snapshot,
      scopes: snapshot.scopes.map((scope) =>
        scope.scopeId === childScope ? { ...scope, accountId: "account-beta" } : scope
      ),
    };
    const scopeCycle = {
      ...snapshot,
      scopes: snapshot.scopes.map((scope) =>
        scope.scopeId === rootScope ? { ...scope, parentScopeId: childScope } : scope
      ),
    };
    const incompleteOwnerScopes = {
      ...snapshot,
      ownership: snapshot.ownership.map((claim, index) =>
        index === 0 ? { ...claim, scopeIds: [rootScope] } : claim
      ),
    };
    const duplicateJoinToken = {
      ...snapshot,
      piwigoScopeAliases: snapshot.piwigoScopeAliases.map((alias, index) =>
        index === 1
          ? { ...alias, piwigoJoinToken: snapshot.piwigoScopeAliases[0]!.piwigoJoinToken }
          : alias
      ),
    };
    const missingProvenance = {
      ...snapshot,
      piwigoScopeAliases: snapshot.piwigoScopeAliases.map((alias, index) =>
        index === 0 ? { ...alias, provenance: [] } : alias
      ),
    };

    for (const invalid of [
      unknownAuthorizationIdentity,
      unknownAliasScope,
      crossAccountParent,
      scopeCycle,
      incompleteOwnerScopes,
      duplicateJoinToken,
      missingProvenance,
    ]) {
      expect(WabpIdentitySourceSnapshotV1Schema.safeParse(invalid).success).toBe(false);
    }
  });

  it("accepts only canonical UTC millisecond authorization instants", () => {
    const snapshot = wabpSnapshot();
    for (const expiresAt of [
      "2026-09-01T10:30:00+01:00",
      "2026-09-01T09:30:00Z",
      "not-an-instant",
    ]) {
      const invalid = {
        ...snapshot,
        authorizations: snapshot.authorizations.map((authorization, index) =>
          index === 0 ? { ...authorization, expiresAt } : authorization
        ),
      };
      expect(WabpIdentitySourceSnapshotV1Schema.safeParse(invalid).success).toBe(false);
    }
  });
});

describe("Keycloak enrollment evidence snapshot v1 contract", () => {
  it("accepts the exact canonical migration-tools snapshot", () => {
    const snapshot = keycloakSnapshot();

    expect(KeycloakEnrollmentEvidenceSnapshotV1Schema.parse(snapshot)).toEqual(snapshot);
  });

  it("rejects profile fields, nonlocal state, namespace drift, and noncanonical fact sets", () => {
    const snapshot = keycloakSnapshot();
    const invalidSnapshots = [
      {
        ...snapshot,
        subjects: snapshot.subjects.map((subject, index) =>
          index === 0
            ? { ...subject, username: "private-user", email: "private@example.test" }
            : subject
        ),
      },
      {
        ...snapshot,
        subjects: snapshot.subjects.map((subject) => ({
          ...subject,
          platformOperatorBootstrap: false,
        })),
      },
      {
        ...snapshot,
        subjects: snapshot.subjects.map((subject) => ({
          ...subject,
          platformOperatorBootstrap: true,
        })),
      },
      {
        ...snapshot,
        subjects: snapshot.subjects.map((subject, index) =>
          index === 0 ? { ...subject, localAccount: false } : subject
        ),
      },
      {
        ...snapshot,
        providerNamespace: "https://accounts.topomare.test/realms/other",
      },
      { ...snapshot, subjects: [...snapshot.subjects].reverse() },
      {
        ...snapshot,
        subjects: snapshot.subjects.map((subject, index) =>
          index === 1
            ? { ...subject, requiredActions: [...subject.requiredActions].reverse() }
            : subject
        ),
      },
      {
        ...snapshot,
        subjects: snapshot.subjects.map((subject, index) =>
          index === 1
            ? { ...subject, credentialTypes: ["password", "password"] }
            : subject
        ),
      },
      {
        ...snapshot,
        subjects: snapshot.subjects.map((subject, index) =>
          index === 0 ? { ...subject, requiredActions: [" UPDATE_PASSWORD"] } : subject
        ),
      },
      { ...snapshot, subjects: [] },
    ];

    for (const invalid of invalidSnapshots) {
      expect(KeycloakEnrollmentEvidenceSnapshotV1Schema.safeParse(invalid).success).toBe(false);
    }
  });
});

function wabpSnapshot() {
  return {
    schemaVersion: 1,
    source: "WABP",
    captureEpochSha256,
    providerNamespace: "wabp-production-eu-west",
    joinToken: {
      algorithm: "HMAC-SHA-256",
      domain: WABP_PIWIGO_JOIN_TOKEN_DOMAIN,
    },
    identities: [
      { identityId: identityOne },
      { identityId: identityTwo },
    ],
    scopes: [
      {
        accountId: "account-alpha",
        scopeId: rootScope,
        parentScopeId: null,
        kind: "GLOBAL",
      },
      {
        accountId: "account-alpha",
        scopeId: childScope,
        parentScopeId: rootScope,
        kind: "SINGLE_GROUP",
      },
    ],
    ownership: [
      {
        kind: "ACCOUNT_OWNER",
        accountId: "account-alpha",
        identityId: identityOne,
        scopeIds: [rootScope, childScope],
      },
      {
        kind: "SUBOWNER",
        accountId: "account-alpha",
        identityId: identityTwo,
        scopeIds: [rootScope, childScope],
        status: "ACTIVE",
      },
    ],
    authorizations: [
      {
        kind: "PERMISSION_OVERRIDE",
        identityId: identityOne,
        scopeId: childScope,
        permissionKey: "gallery.upload",
        effect: "DENY",
        expiresAt: "2026-09-01T09:30:00.000Z",
      },
      {
        kind: "ROLE_ASSIGNMENT",
        identityId: identityTwo,
        scopeId: childScope,
        roleKey: "scope_editor",
        expiresAt: null,
        revokedAt: null,
      },
    ],
    piwigoScopeAliases: [
      {
        identityId: identityOne,
        scopeId: childScope,
        piwigoJoinToken: "a".repeat(64),
        provenance: [
          {
            kind: "ACTIVE_IDENTITY_ACCESS_RECORD",
            plane: "GROUP_ADMIN",
            sourceKind: "PERMISSION_OVERRIDE",
          },
          { kind: "PIWIGO_GALLERY_IDENTITY_CONFIG" },
        ],
      },
      {
        identityId: identityTwo,
        scopeId: childScope,
        piwigoJoinToken: "b".repeat(64),
        provenance: [{ kind: "PIWIGO_GALLERY_UPLOAD" }],
      },
    ],
  };
}

function keycloakSnapshot() {
  const issuer = "https://accounts.topomare.test/realms/topomare";
  return {
    schemaVersion: 1,
    source: "KEYCLOAK",
    captureEpochSha256,
    issuer,
    providerNamespace: issuer,
    authorityIsolation: {
      externalUserFederation: "ABSENT",
      legacyIdentityProviders: "ABSENT",
      registrationAllowed: false,
    },
    subjects: [
      {
        subject: "keycloak-subject-alpha",
        enabled: true,
        emailVerified: false,
        localAccount: true,
        platformOperatorBootstrap: true,
        requiredActions: [],
        credentialTypes: ["otp"],
      },
      {
        subject: "keycloak-subject-zeta",
        enabled: false,
        emailVerified: true,
        localAccount: true,
        platformOperatorBootstrap: false,
        requiredActions: ["UPDATE_PASSWORD", "VERIFY_EMAIL"],
        credentialTypes: ["password", "webauthn"],
      },
    ],
  };
}
