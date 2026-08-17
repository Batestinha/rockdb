import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { canonicalJson } from "@topomare/contracts";
import { describe, expect, it } from "vitest";
import {
  composeIdentityMigrationLedgerV2,
  IdentityLedgerCompositionError,
  type CanonicalCompositionArtifactInput,
  type IdentityLedgerComposerInput,
} from "../src/identity-ledger-composer.js";

interface ComposerFixture {
  oidcEnrollment: Record<string, unknown> & {
    subjects: Array<Record<string, unknown>>;
  };
  piwigo: Record<string, unknown> & {
    humanAccounts: Array<Record<string, unknown>>;
    communityPermissions: Array<Record<string, unknown>>;
    effectiveCommunityRights: Array<Record<string, unknown>>;
    mediaOwnershipEvidence: Array<Record<string, unknown>>;
    finalizedWabpLinks: Array<Record<string, unknown>>;
  };
  wabp: Record<string, unknown> & {
    identities: Array<Record<string, unknown>>;
    ownership: Array<Record<string, unknown>>;
    piwigoScopeAliases: Array<Record<string, unknown>>;
  };
  operatorMapping: Record<string, unknown> & {
    operatorConsoleOwnerTopomareUserId: string;
    users: Array<Record<string, unknown>>;
    unresolvedWabpAliasDecisions: Array<Record<string, unknown>>;
  };
}

const fixtureUrl = new URL("fixtures/identity-ledger-composer-v1.json", import.meta.url);

async function loadFixture(): Promise<ComposerFixture> {
  return JSON.parse(await readFile(fixtureUrl, "utf8")) as ComposerFixture;
}

function artifact(value: unknown): CanonicalCompositionArtifactInput {
  const canonicalPayload = canonicalJson(value);
  return { canonicalPayload, sha256: digest(canonicalPayload) };
}

function inputFor(fixture: ComposerFixture): IdentityLedgerComposerInput {
  return {
    oidcEnrollment: artifact(fixture.oidcEnrollment),
    piwigo: artifact(fixture.piwigo),
    wabp: artifact(fixture.wabp),
    operatorMapping: artifact(fixture.operatorMapping),
  };
}

function digest(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function expectCompositionCode(
  operation: () => unknown,
  code: string,
): IdentityLedgerCompositionError {
  try {
    operation();
    expect.unreachable("composition should have failed");
  } catch (error) {
    expect(error).toBeInstanceOf(IdentityLedgerCompositionError);
    expect(error).toMatchObject({ code });
    return error as IdentityLedgerCompositionError;
  }
}

describe("central identity ledger v2 composer", () => {
  it("deterministically joins exact evidence while keeping console ownership explicit", async () => {
    const fixture = await loadFixture();
    const first = composeIdentityMigrationLedgerV2(inputFor(fixture));
    const second = composeIdentityMigrationLedgerV2(inputFor(structuredClone(fixture)));

    expect(second).toEqual(first);
    expect(first.ledgerSha256).toBe(digest(first.ledgerCanonicalPayload));
    expect(first.reconciliationReportSha256).toBe(
      digest(first.reconciliationReportCanonicalPayload),
    );
    expect(first.ledger.composition).toEqual({
      captureEpochSha256: "9".repeat(64),
      operatorMappingSha256: first.operatorMappingSha256,
      reconciliationReportSha256: first.reconciliationReportSha256,
      joinToken: {
        algorithm: "HMAC-SHA-256",
        domain: "topomare.identity-migration.wabp-piwigo-join.v1",
      },
    });
    expect(first.ledger.evidenceDigests).toEqual(first.evidenceDigests);

    const contributor = first.ledger.rows.find(
      (row) => row.piwigoIdentity.providerSubject === 11,
    );
    const demotedAdmin = first.ledger.rows.find(
      (row) => row.piwigoIdentity.providerSubject === 12,
    );
    expect(contributor).toMatchObject({
      topomareUserId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a",
      displayName: "Mapped Eleven",
      oidcIdentity: { providerSubject: "keycloak-subject-11" },
      wabpIdentities: [{ providerSubject: "identity-linked" }],
      wabpScopeLinks: [{
        wabpProviderSubject: "identity-linked",
        scopeId: "scope-a",
        piwigoProviderSubject: 11,
      }],
      grants: [
        { applicationKey: "gallery", roleKey: "contributor" },
        { applicationKey: "operator-console", roleKey: "platform-operator" },
      ],
    });
    expect(demotedAdmin).toMatchObject({
      topomareUserId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2b",
      wabpIdentities: [{ providerSubject: "identity-owner" }],
      wabpScopeLinks: [],
      grants: [{ applicationKey: "gallery", roleKey: "contributor" }],
    });

    expect(first.reconciliationReport.users).toEqual([
      expect.objectContaining({
        piwigoUserId: 11,
        galleryRoleDerivation: expect.objectContaining({
          piwigoStatus: "normal",
          effectiveUpload: true,
          derivedRole: "contributor",
          selectedRole: "contributor",
          decision: { kind: "PRESERVE" },
        }),
        accountLifecycleDerivation: {
          pendingApproval: false,
          activeEnrollmentComplete: true,
          selectedState: "ACTIVE",
          decision: { kind: "PRESERVE" },
        },
        resolvedFinalizedLinks: [{
          identityId: "identity-linked",
          scopeId: "scope-a",
          piwigoJoinToken: "a".repeat(64),
        }],
      }),
      expect.objectContaining({
        piwigoUserId: 12,
        galleryRoleDerivation: expect.objectContaining({
          piwigoStatus: "webmaster",
          derivedRole: "admin",
          selectedRole: "contributor",
          decision: expect.objectContaining({ kind: "DEMOTE" }),
        }),
      }),
    ]);
    expect(first.reconciliationReport.retainedPiwigoCategoryOwners).toEqual([{
      categoryId: 41,
      piwigoUserId: 11,
      topomareUserId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a",
    }]);
    expect(first.reconciliationReport.retainedPiwigoMediaOwners).toEqual([
      expect.objectContaining({ piwigoUserId: 11, mediaCount: 2 }),
    ]);
    expect(first.reconciliationReport.retainedWabpOwnership).toEqual([
      expect.objectContaining({
        kind: "ACCOUNT_OWNER",
        identityId: "identity-owner",
        topomareUserId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2b",
      }),
    ]);
    expect(first.ledger.operatorConsoleOwnerTopomareUserId).not.toBe(
      first.reconciliationReport.retainedWabpOwnership[0]?.topomareUserId,
    );
    expect(first.ledger.rows.flatMap((row) => row.grants).filter(
      (grant) => grant.applicationKey === "operator-console",
    )).toHaveLength(1);
    expect(first.reconciliationReport.coverage).toMatchObject({
      wabpAliasCount: 1,
      resolvedWabpAliasCount: 1,
      accountedUnresolvedWabpAliasCount: 0,
    });

    for (const serialized of [
      first.ledgerCanonicalPayload,
      first.reconciliationReportCanonicalPayload,
    ]) {
      expect(serialized).not.toMatch(
        /private-source-name|private-eleven@example|private-twelve@example/u,
      );
    }
  });

  it("recomputes every declared digest and rejects non-canonical artifact bytes", async () => {
    const fixture = await loadFixture();
    const mismatched = inputFor(fixture);
    mismatched.piwigo = { ...mismatched.piwigo, sha256: "0".repeat(64) };
    expectCompositionCode(
      () => composeIdentityMigrationLedgerV2(mismatched),
      "DIGEST_MISMATCH",
    );

    const nonCanonical = inputFor(fixture);
    const prettyMapping = JSON.stringify(fixture.operatorMapping, null, 2);
    nonCanonical.operatorMapping = {
      canonicalPayload: prettyMapping,
      sha256: digest(prettyMapping),
    };
    expectCompositionCode(
      () => composeIdentityMigrationLedgerV2(nonCanonical),
      "NON_CANONICAL_INPUT",
    );
  });

  it("rejects undeclared compatibility inputs instead of accepting a join shim", async () => {
    const mappingShim = await loadFixture();
    mappingShim.operatorMapping.legacyEmailJoin = true;
    expectCompositionCode(
      () => composeIdentityMigrationLedgerV2(inputFor(mappingShim)),
      "INVALID_OPERATOR_MAPPING",
    );

    const fixture = await loadFixture();
    const envelopeShim = {
      ...inputFor(fixture),
      compatibilityIdentityMap: {},
    } as IdentityLedgerComposerInput;
    expectCompositionCode(
      () => composeIdentityMigrationLedgerV2(envelopeShim),
      "INVALID_INPUT",
    );
  });

  it("requires both Piwigo registration paths to be frozen closed", async () => {
    for (const registrationPolicy of [
      { allowUserRegistration: true, localAdminApprovalRegistrationOpen: false },
      { allowUserRegistration: false, localAdminApprovalRegistrationOpen: true },
    ]) {
      const fixture = await loadFixture();
      fixture.piwigo.registrationPolicy = registrationPolicy;
      expectCompositionCode(
        () => composeIdentityMigrationLedgerV2(inputFor(fixture)),
        "SOURCE_NOT_FROZEN",
      );
    }

    const keycloakRegistrationOpen = await loadFixture();
    keycloakRegistrationOpen.oidcEnrollment.authorityIsolation = {
      externalUserFederation: "ABSENT",
      legacyIdentityProviders: "ABSENT",
      registrationAllowed: true,
    };
    expectCompositionCode(
      () => composeIdentityMigrationLedgerV2(inputFor(keycloakRegistrationOpen)),
      "SOURCE_NOT_FROZEN",
    );
  });

  it("rejects incomplete and colliding explicit mappings", async () => {
    const incompleteFixture = await loadFixture();
    incompleteFixture.operatorMapping.users = incompleteFixture.operatorMapping.users.slice(0, 1);
    expectCompositionCode(
      () => composeIdentityMigrationLedgerV2(inputFor(incompleteFixture)),
      "INCOMPLETE_MAPPING",
    );

    const topomareCollision = await loadFixture();
    topomareCollision.operatorMapping.users[1] = {
      ...topomareCollision.operatorMapping.users[1],
      topomareUserId: topomareCollision.operatorMapping.users[0]?.topomareUserId,
    };
    expectCompositionCode(
      () => composeIdentityMigrationLedgerV2(inputFor(topomareCollision)),
      "MAPPING_COLLISION",
    );

    const wabpCollision = await loadFixture();
    wabpCollision.operatorMapping.users[1] = {
      ...wabpCollision.operatorMapping.users[1],
      wabpIdentityIds: ["identity-linked", "identity-owner"],
    };
    expectCompositionCode(
      () => composeIdentityMigrationLedgerV2(inputFor(wabpCollision)),
      "MAPPING_COLLISION",
    );
  });

  it("requires each finalized Piwigo link to match the exact WABP scope and HMAC token", async () => {
    const unmatched = await loadFixture();
    unmatched.wabp.piwigoScopeAliases[0] = {
      ...unmatched.wabp.piwigoScopeAliases[0],
      piwigoJoinToken: "b".repeat(64),
    };
    expectCompositionCode(
      () => composeIdentityMigrationLedgerV2(inputFor(unmatched)),
      "UNMATCHED_FINALIZED_LINK",
    );

    const crossAssigned = await loadFixture();
    crossAssigned.operatorMapping.users[0] = {
      ...crossAssigned.operatorMapping.users[0],
      wabpIdentityIds: [],
    };
    crossAssigned.operatorMapping.users[1] = {
      ...crossAssigned.operatorMapping.users[1],
      wabpIdentityIds: ["identity-linked", "identity-owner"],
    };
    expectCompositionCode(
      () => composeIdentityMigrationLedgerV2(inputFor(crossAssigned)),
      "MAPPING_COLLISION",
    );
  });

  it("rejects an ACTIVE row without a complete active Keycloak enrollment", async () => {
    const fixture = await loadFixture();
    fixture.oidcEnrollment.subjects[0] = {
      ...fixture.oidcEnrollment.subjects[0],
      emailVerified: false,
    };

    expectCompositionCode(
      () => composeIdentityMigrationLedgerV2(inputFor(fixture)),
      "INVALID_ACTIVE_ENROLLMENT",
    );
  });

  it("derives lifecycle from pending evidence and requires explicit recovery or suspension", async () => {
    const drift = await loadFixture();
    drift.operatorMapping.users[1] = {
      ...drift.operatorMapping.users[1],
      accountState: "PENDING",
    };
    expectCompositionCode(
      () => composeIdentityMigrationLedgerV2(inputFor(drift)),
      "INVALID_ACCOUNT_LIFECYCLE_DECISION",
    );

    const pending = await loadFixture();
    pending.piwigo.humanAccounts[1] = {
      ...pending.piwigo.humanAccounts[1],
      pendingApproval: true,
    };
    pending.operatorMapping.users[1] = {
      ...pending.operatorMapping.users[1],
      accountState: "PENDING",
    };
    const preservedPending = composeIdentityMigrationLedgerV2(inputFor(pending));
    expect(preservedPending.ledger.rows[1]?.accountState).toBe("PENDING");
    expect(
      preservedPending.reconciliationReport.users[1]?.accountLifecycleDerivation,
    ).toEqual({
      pendingApproval: true,
      activeEnrollmentComplete: true,
      selectedState: "PENDING",
      decision: { kind: "PRESERVE" },
    });

    const unclaimed = await loadFixture();
    unclaimed.oidcEnrollment.subjects[1] = {
      ...unclaimed.oidcEnrollment.subjects[1],
      credentialTypes: [],
    };
    unclaimed.operatorMapping.users[1] = {
      ...unclaimed.operatorMapping.users[1],
      accountState: "UNCLAIMED",
      accountLifecycleDecision: {
        kind: "UNCLAIMED_RECOVERY",
        reason: "Legacy human must complete new central credential recovery",
      },
    };
    expect(
      composeIdentityMigrationLedgerV2(inputFor(unclaimed)).ledger.rows[1]?.accountState,
    ).toBe("UNCLAIMED");

    const unjustifiedUnclaimed = await loadFixture();
    unjustifiedUnclaimed.operatorMapping.users[1] = {
      ...unjustifiedUnclaimed.operatorMapping.users[1],
      accountState: "UNCLAIMED",
      accountLifecycleDecision: {
        kind: "UNCLAIMED_RECOVERY",
        reason: "This subject actually has a complete active enrollment",
      },
    };
    expectCompositionCode(
      () => composeIdentityMigrationLedgerV2(inputFor(unjustifiedUnclaimed)),
      "INVALID_ACCOUNT_LIFECYCLE_DECISION",
    );

    const credentialedButIncomplete = await loadFixture();
    credentialedButIncomplete.oidcEnrollment.subjects[1] = {
      ...credentialedButIncomplete.oidcEnrollment.subjects[1],
      emailVerified: false,
    };
    credentialedButIncomplete.operatorMapping.users[1] = {
      ...credentialedButIncomplete.operatorMapping.users[1],
      accountState: "UNCLAIMED",
      accountLifecycleDecision: {
        kind: "UNCLAIMED_RECOVERY",
        reason: "Verification is incomplete but a central credential already exists",
      },
    };
    expectCompositionCode(
      () => composeIdentityMigrationLedgerV2(inputFor(credentialedButIncomplete)),
      "INVALID_ACCOUNT_LIFECYCLE_DECISION",
    );

    const suspended = await loadFixture();
    suspended.operatorMapping.users[1] = {
      ...suspended.operatorMapping.users[1],
      accountState: "SUSPENDED",
      accountLifecycleDecision: {
        kind: "SUSPEND",
        reason: "Explicit source-to-central suspension decision",
      },
    };
    expect(
      composeIdentityMigrationLedgerV2(inputFor(suspended)).ledger.rows[1]?.accountState,
    ).toBe("SUSPENDED");
  });

  it("rejects gallery elevation or implicit demotion but accepts explicit retirement", async () => {
    const noEffectiveUpload = await loadFixture();
    noEffectiveUpload.piwigo.communityPermissions[0] = {
      ...noEffectiveUpload.piwigo.communityPermissions[0],
      type: "any_visitor",
      userId: null,
      categoryId: null,
      userAlbum: true,
      createSubcategories: true,
    };
    noEffectiveUpload.piwigo.effectiveCommunityRights[0] = {
      ...noEffectiveUpload.piwigo.effectiveCommunityRights[0],
      communityEnabled: true,
      hasEffectiveUpload: false,
      uploadWholeGallery: false,
      createWholeGallery: true,
      userAlbum: false,
      uploadCategoryIds: [],
      createCategoryIds: [1, 41],
    };
    noEffectiveUpload.operatorMapping.users[0] = {
      ...noEffectiveUpload.operatorMapping.users[0],
      galleryRole: "viewer",
      galleryDecision: { kind: "PRESERVE" },
    };
    const viewer = composeIdentityMigrationLedgerV2(inputFor(noEffectiveUpload));
    expect(viewer.ledger.rows[0]?.grants[0]).toEqual({
      applicationKey: "gallery",
      roleKey: "viewer",
    });
    expect(viewer.reconciliationReport.users[0]).toMatchObject({
      effectiveCommunityRights: {
        communityEnabled: true,
        hasEffectiveUpload: false,
      },
      galleryRoleDerivation: {
        effectiveUpload: false,
        derivedRole: "viewer",
      },
    });

    const elevation = await loadFixture();
    elevation.operatorMapping.users[0] = {
      ...elevation.operatorMapping.users[0],
      galleryRole: "admin",
    };
    expectCompositionCode(
      () => composeIdentityMigrationLedgerV2(inputFor(elevation)),
      "ROLE_ELEVATION",
    );

    const implicitDemotion = await loadFixture();
    implicitDemotion.operatorMapping.users[1] = {
      ...implicitDemotion.operatorMapping.users[1],
      galleryRole: "viewer",
      galleryDecision: { kind: "PRESERVE" },
    };
    expectCompositionCode(
      () => composeIdentityMigrationLedgerV2(inputFor(implicitDemotion)),
      "INVALID_ROLE_DECISION",
    );

    const retirement = await loadFixture();
    retirement.operatorMapping.users[1] = {
      ...retirement.operatorMapping.users[1],
      accountState: "SUSPENDED",
      accountLifecycleDecision: {
        kind: "SUSPEND",
        reason: "Central lifecycle retirement suspension",
      },
      galleryRole: "viewer",
      galleryDecision: {
        kind: "RETIRE",
        reason: "Explicitly retired while retaining source identity evidence",
      },
    };
    const retired = composeIdentityMigrationLedgerV2(inputFor(retirement));
    expect(retired.ledger.rows[1]).toMatchObject({
      accountState: "SUSPENDED",
      grants: [{ applicationKey: "gallery", roleKey: "viewer" }],
    });
  });

  it("requires every extra WABP Piwigo alias to have one exact closure decision", async () => {
    const unaccounted = await loadFixture();
    unaccounted.wabp.piwigoScopeAliases.push({
      identityId: "identity-owner",
      scopeId: "scope-z",
      piwigoJoinToken: "b".repeat(64),
      provenance: [{ kind: "PIWIGO_GALLERY_UPLOAD" }],
    });
    expectCompositionCode(
      () => composeIdentityMigrationLedgerV2(inputFor(unaccounted)),
      "UNACCOUNTED_WABP_ALIAS",
    );

    const retained = await loadFixture();
    retained.wabp.piwigoScopeAliases.push({
      identityId: "identity-owner",
      scopeId: "scope-z",
      piwigoJoinToken: "b".repeat(64),
      provenance: [{ kind: "PIWIGO_GALLERY_UPLOAD" }],
    });
    retained.operatorMapping.unresolvedWabpAliasDecisions = [{
      identityId: "identity-owner",
      scopeId: "scope-z",
      piwigoJoinToken: "b".repeat(64),
      decision: {
        kind: "RETAIN",
        reason: "Retain the mapped alias pending a future finalized Piwigo link",
      },
    }];
    const composed = composeIdentityMigrationLedgerV2(inputFor(retained));
    expect(composed.reconciliationReport.accountedUnresolvedWabpAliases).toEqual([
      expect.objectContaining({
        identityId: "identity-owner",
        scopeId: "scope-z",
        topomareUserId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2b",
        decision: expect.objectContaining({ kind: "RETAIN" }),
      }),
    ]);
    expect(composed.reconciliationReport.coverage).toMatchObject({
      wabpAliasCount: 2,
      resolvedWabpAliasCount: 1,
      accountedUnresolvedWabpAliasCount: 1,
    });

    const extraneous = await loadFixture();
    extraneous.operatorMapping.unresolvedWabpAliasDecisions = [{
      identityId: "identity-linked",
      scopeId: "scope-a",
      piwigoJoinToken: "a".repeat(64),
      decision: {
        kind: "RETAIN",
        reason: "This alias is already exactly resolved and needs no exception",
      },
    }];
    expectCompositionCode(
      () => composeIdentityMigrationLedgerV2(inputFor(extraneous)),
      "INVALID_ALIAS_DECISION",
    );
  });

  it("fails closed when a WABP ownership-bearing identity would be omitted", async () => {
    const fixture = await loadFixture();
    fixture.operatorMapping.users[1] = {
      ...fixture.operatorMapping.users[1],
      wabpIdentityIds: [],
    };

    expectCompositionCode(
      () => composeIdentityMigrationLedgerV2(inputFor(fixture)),
      "OWNERSHIP_OMISSION",
    );
  });

  it("requires the chosen console owner itself to be mapped and active", async () => {
    const fixture = await loadFixture();
    fixture.operatorMapping.operatorConsoleOwnerTopomareUserId =
      "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2c";

    expectCompositionCode(
      () => composeIdentityMigrationLedgerV2(inputFor(fixture)),
      "INVALID_CONSOLE_OWNER",
    );

    const inactiveOwner = await loadFixture();
    inactiveOwner.operatorMapping.users[0] = {
      ...inactiveOwner.operatorMapping.users[0],
      accountState: "SUSPENDED",
      accountLifecycleDecision: {
        kind: "SUSPEND",
        reason: "The bootstrap subject is deliberately suspended",
      },
    };
    expectCompositionCode(
      () => composeIdentityMigrationLedgerV2(inputFor(inactiveOwner)),
      "INVALID_CONSOLE_OWNER",
    );

    const wrongBootstrapOwner = await loadFixture();
    wrongBootstrapOwner.operatorMapping.operatorConsoleOwnerTopomareUserId =
      "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2b";
    expectCompositionCode(
      () => composeIdentityMigrationLedgerV2(inputFor(wrongBootstrapOwner)),
      "INVALID_CONSOLE_OWNER",
    );

    const transposedSubjects = await loadFixture();
    transposedSubjects.operatorMapping.users[0] = {
      ...transposedSubjects.operatorMapping.users[0],
      keycloakSubject: "keycloak-subject-12",
    };
    transposedSubjects.operatorMapping.users[1] = {
      ...transposedSubjects.operatorMapping.users[1],
      keycloakSubject: "keycloak-subject-11",
    };
    expectCompositionCode(
      () => composeIdentityMigrationLedgerV2(inputFor(transposedSubjects)),
      "INVALID_CONSOLE_OWNER",
    );
  });
});
