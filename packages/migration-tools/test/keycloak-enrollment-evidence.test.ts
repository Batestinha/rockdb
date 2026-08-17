import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import {
  buildKeycloakEnrollmentEvidenceSnapshot as buildSnapshotWithEpoch,
  exportKeycloakEnrollmentEvidence as exportEvidenceWithEpoch,
  KeycloakEnrollmentEvidenceError,
  type KeycloakEnrollmentEvidenceReadAdapter,
} from "../src/keycloak-enrollment-evidence.js";

const issuer = "https://accounts.topomare.test/realms/topomare";
const providerNamespace = issuer;
const alphaSubject = "keycloak-subject-alpha";
const zetaSubject = "keycloak-subject-zeta";
const captureEpochSha256 = "9".repeat(64);
const captureOptions = { captureEpochSha256 } as const;
const fixtureUrl = new URL("./fixtures/keycloak-enrollment-evidence-v1.json", import.meta.url);

function sourceRows() {
  return {
    issuer,
    providerNamespace,
    externalUserFederationPresent: false,
    legacyIdentityProviderPresent: false,
    registrationAllowed: false,
    subjects: [
      {
        subject: zetaSubject,
        enabled: false,
        emailVerified: true,
        localAccount: true,
        platformOperatorBootstrap: false,
        requiredActions: ["VERIFY_EMAIL", "UPDATE_PASSWORD"],
        credentialTypes: ["webauthn", "password"],
      },
      {
        subject: alphaSubject,
        enabled: true,
        emailVerified: false,
        localAccount: true,
        platformOperatorBootstrap: true,
        requiredActions: [],
        credentialTypes: ["otp"],
      },
    ],
  };
}

function reader(value: unknown): KeycloakEnrollmentEvidenceReadAdapter {
  return {
    readFrozenEnrollmentEvidence: vi.fn(async () => value),
  };
}

function buildKeycloakEnrollmentEvidenceSnapshot(source: unknown) {
  return buildSnapshotWithEpoch(source, captureOptions);
}

function exportKeycloakEnrollmentEvidence(
  sourceReader: KeycloakEnrollmentEvidenceReadAdapter,
) {
  return exportEvidenceWithEpoch(sourceReader, captureOptions);
}

function expectCode(operation: () => unknown, code: string): KeycloakEnrollmentEvidenceError {
  try {
    operation();
    expect.unreachable("evidence construction should have failed");
  } catch (error) {
    expect(error).toBeInstanceOf(KeycloakEnrollmentEvidenceError);
    expect((error as KeycloakEnrollmentEvidenceError).code).toBe(code);
    return error as KeycloakEnrollmentEvidenceError;
  }
}

describe("Keycloak enrollment evidence snapshot", () => {
  it("matches a deterministic golden artifact without identity profile or secret fields", async () => {
    const first = await exportKeycloakEnrollmentEvidence(reader(sourceRows()));
    const rows = sourceRows();
    const reordered = await exportKeycloakEnrollmentEvidence(reader({
      ...rows,
      subjects: [...rows.subjects].reverse().map((subject) => ({
        ...subject,
        requiredActions: [...subject.requiredActions].reverse(),
        credentialTypes: [...subject.credentialTypes].reverse(),
      })),
    }));
    const fixture = JSON.parse(await readFile(fixtureUrl, "utf8")) as unknown;

    expect(reordered).toEqual(first);
    expect({
      snapshot: first.snapshot,
      sourceDigestSha256: first.sourceDigestSha256,
    }).toEqual(fixture);
    expect(first.canonicalPayload).not.toMatch(
      /(?:passwordMaterial|credentialId|resetToken|emailAddress|username|displayName)/u,
    );
    expect(first.canonicalPayload).not.toContain("generatedAt");
    expect(first.sourceDigestSha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(first.snapshot.captureEpochSha256).toBe(captureEpochSha256);
  });

  it("requires the operator-supplied coordinated capture epoch", () => {
    expectCode(
      () => buildSnapshotWithEpoch(sourceRows(), { captureEpochSha256: "invalid" }),
      "INVALID_CAPTURE_EPOCH",
    );
  });

  it("preserves disabled and unverified facts without inventing a readiness decision", () => {
    const snapshot = buildKeycloakEnrollmentEvidenceSnapshot(sourceRows());
    expect(snapshot.subjects).toContainEqual({
      subject: zetaSubject,
      enabled: false,
      emailVerified: true,
      localAccount: true,
      platformOperatorBootstrap: false,
      requiredActions: ["UPDATE_PASSWORD", "VERIFY_EMAIL"],
      credentialTypes: ["password", "webauthn"],
    });
    expect(snapshot.subjects).toContainEqual({
      subject: alphaSubject,
      enabled: true,
      emailVerified: false,
      localAccount: true,
      platformOperatorBootstrap: true,
      requiredActions: [],
      credentialTypes: ["otp"],
    });
    expect(snapshot).not.toHaveProperty("ready");
    expect(snapshot.subjects.every((subject) => !("ready" in subject))).toBe(true);
  });

  it("preserves the exact realm self-registration state for the composition freeze gate", () => {
    const snapshot = buildKeycloakEnrollmentEvidenceSnapshot({
      ...sourceRows(),
      registrationAllowed: true,
    });

    expect(snapshot.authorityIsolation.registrationAllowed).toBe(true);
  });

  it("fails closed on duplicate subjects, actions, and credential types", () => {
    const rows = sourceRows();
    expectCode(
      () => buildKeycloakEnrollmentEvidenceSnapshot({
        ...rows,
        subjects: [...rows.subjects, { ...rows.subjects[0] }],
      }),
      "SUBJECT_COLLISION",
    );
    expectCode(
      () => buildKeycloakEnrollmentEvidenceSnapshot({
        ...rows,
        subjects: [{
          ...rows.subjects[0],
          requiredActions: ["VERIFY_EMAIL", "VERIFY_EMAIL"],
        }],
      }),
      "REQUIRED_ACTION_COLLISION",
    );
    expectCode(
      () => buildKeycloakEnrollmentEvidenceSnapshot({
        ...rows,
        subjects: [{
          ...rows.subjects[0],
          credentialTypes: ["password", "password"],
        }],
      }),
      "CREDENTIAL_TYPE_COLLISION",
    );
  });

  it("requires exactly one explicit platform-operator bootstrap subject", () => {
    const rows = sourceRows();
    expectCode(
      () => buildKeycloakEnrollmentEvidenceSnapshot({
        ...rows,
        subjects: rows.subjects.map((subject) => ({
          ...subject,
          platformOperatorBootstrap: false,
        })),
      }),
      "INVALID_OPERATOR_BOOTSTRAP",
    );
    expectCode(
      () => buildKeycloakEnrollmentEvidenceSnapshot({
        ...rows,
        subjects: rows.subjects.map((subject) => ({
          ...subject,
          platformOperatorBootstrap: true,
        })),
      }),
      "INVALID_OPERATOR_BOOTSTRAP",
    );
  });

  it("rejects malformed stable subjects, required actions, and credential types", () => {
    const rows = sourceRows();
    expectCode(
      () => buildKeycloakEnrollmentEvidenceSnapshot({
        ...rows,
        subjects: [{ ...rows.subjects[0], subject: "person@example.test" }],
      }),
      "INVALID_SUBJECT",
    );
    expectCode(
      () => buildKeycloakEnrollmentEvidenceSnapshot({
        ...rows,
        subjects: [{ ...rows.subjects[0], requiredActions: [" VERIFY_EMAIL"] }],
      }),
      "INVALID_REQUIRED_ACTION",
    );
    expectCode(
      () => buildKeycloakEnrollmentEvidenceSnapshot({
        ...rows,
        subjects: [{ ...rows.subjects[0], credentialTypes: ["password material"] }],
      }),
      "INVALID_CREDENTIAL_TYPE",
    );
  });

  it("rejects external federation, legacy providers, and nonlocal subject ambiguity", () => {
    const rows = sourceRows();
    expectCode(
      () => buildKeycloakEnrollmentEvidenceSnapshot({
        ...rows,
        externalUserFederationPresent: true,
      }),
      "EXTERNAL_FEDERATION_PRESENT",
    );
    expectCode(
      () => buildKeycloakEnrollmentEvidenceSnapshot({
        ...rows,
        legacyIdentityProviderPresent: true,
      }),
      "LEGACY_IDENTITY_PROVIDER_PRESENT",
    );
    expectCode(
      () => buildKeycloakEnrollmentEvidenceSnapshot({
        ...rows,
        subjects: [{ ...rows.subjects[0], localAccount: false }],
      }),
      "NONLOCAL_SUBJECT",
    );
  });

  it("rejects missing state and any adapter attempt to pass sensitive profile fields", () => {
    const rows = sourceRows();
    expectCode(
      () => buildKeycloakEnrollmentEvidenceSnapshot({
        ...rows,
        subjects: [{
          subject: alphaSubject,
          emailVerified: true,
          localAccount: true,
          requiredActions: [],
          credentialTypes: [],
        }],
      }),
      "INVALID_SOURCE_SHAPE",
    );
    const rejected = expectCode(
      () => buildKeycloakEnrollmentEvidenceSnapshot({
        ...rows,
        subjects: [{
          ...rows.subjects[0],
          emailAddress: "must-not-leave-adapter@example.test",
        }],
      }),
      "INVALID_SOURCE_SHAPE",
    );
    expect(rejected.message).not.toContain("must-not-leave-adapter@example.test");
  });

  it("sanitizes frozen-reader failures", async () => {
    const secret = "https://admin:secret@accounts.topomare.test/private-user";
    let caught: unknown;
    try {
      await exportKeycloakEnrollmentEvidence({
        readFrozenEnrollmentEvidence: async () => {
          throw new Error(secret);
        },
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(KeycloakEnrollmentEvidenceError);
    expect((caught as KeycloakEnrollmentEvidenceError).code).toBe("SOURCE_READ_FAILED");
    expect((caught as Error).message).not.toContain(secret);
  });

  it("requires an exact HTTPS realm issuer, explicit namespace, and nonempty subject set", () => {
    const rows = sourceRows();
    for (const invalidIssuer of [
      "http://accounts.topomare.test/realms/topomare",
      "https://user@accounts.topomare.test/realms/topomare",
      "https://accounts.topomare.test/realms/topomare?legacy=1",
      "https://accounts.topomare.test/realms/topomare/",
    ]) {
      expectCode(
        () => buildKeycloakEnrollmentEvidenceSnapshot({ ...rows, issuer: invalidIssuer }),
        "INVALID_ISSUER",
      );
    }
    expectCode(
      () => buildKeycloakEnrollmentEvidenceSnapshot({
        ...rows,
        providerNamespace: ` ${issuer}`,
      }),
      "INVALID_PROVIDER_NAMESPACE",
    );
    expectCode(
      () => buildKeycloakEnrollmentEvidenceSnapshot({
        ...rows,
        providerNamespace: "https://accounts.topomare.test/realms/other",
      }),
      "INVALID_PROVIDER_NAMESPACE",
    );
    expectCode(
      () => buildKeycloakEnrollmentEvidenceSnapshot({ ...rows, subjects: [] }),
      "EMPTY_SUBJECT_SET",
    );
  });
});
