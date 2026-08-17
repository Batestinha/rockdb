import { afterEach, describe, expect, it, vi } from "vitest";
import { exportKeycloakEnrollmentEvidence } from "../src/keycloak-enrollment-evidence.js";
import {
  createFetchKeycloakAdminJsonTransport,
  createKeycloakAdminEnrollmentReader,
  KeycloakAdminEnrollmentReaderError,
  type FrozenKeycloakEnrollmentEvidence,
  type KeycloakAdminJsonTransport,
} from "../src/keycloak-admin-enrollment-reader.js";

const issuer = "https://accounts.topomare.test/realms/topomare";
const adminBaseUrl = "https://isolated-keycloak.topomare.test";
const bearerToken = "header.payload.signature";
const captureEpochSha256 = "9".repeat(64);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Keycloak Admin enrollment reader", () => {
  it("projects only frozen enrollment facts and fetches credential types separately", async () => {
    let countReads = 0;
    const transport = fakeTransport(async (url) => {
      if (url.pathname.endsWith("/.well-known/openid-configuration")) {
        return { issuer, profileCanary: "discovery-profile-secret" };
      }
      if (isRealmRepresentationRequest(url)) return { registrationAllowed: false };
      if (url.pathname.endsWith("/components")) {
        return [];
      }
      if (url.pathname.endsWith("/identity-provider/instances")) {
        return [];
      }
      if (url.pathname.endsWith("/users/count")) {
        countReads += 1;
        return 2;
      }
      if (url.pathname.endsWith("/users")) {
        return [
          {
            id: "subject-zeta",
            enabled: false,
            emailVerified: true,
            requiredActions: ["VERIFY_EMAIL"],
            username: "private-zeta-username",
            email: "private-zeta@example.test",
            firstName: "Private Zeta",
            attributes: { internalNote: ["profile-secret"] },
          },
          {
            id: "subject-alpha",
            enabled: true,
            emailVerified: false,
            requiredActions: [],
            federationLink: "external-storage-id",
            username: "private-alpha-username",
            email: "private-alpha@example.test",
          },
        ];
      }
      if (url.pathname.endsWith("/users/subject-zeta/credentials")) {
        return [
          {
            type: "password",
            secretData: "credential-secret-data",
            credentialData: "credential-metadata-secret",
            userLabel: "private credential label",
          },
          { type: "password", secretData: "second-secret" },
          { type: "otp", secretData: "otp-seed-secret" },
        ];
      }
      if (url.pathname.endsWith("/users/subject-alpha/credentials")) {
        return [];
      }
      if (url.pathname.endsWith("/users/subject-zeta/role-mappings/realm")) {
        return [
          { name: "platform-operator-bootstrap", privateRoleField: "must-not-leak" },
        ];
      }
      if (url.pathname.endsWith("/users/subject-alpha/role-mappings/realm")) {
        return [];
      }
      throw new Error("unexpected fake request");
    });

    const source = await readSource(transport);

    expect(countReads).toBe(3);
    expect(source).toEqual({
      issuer,
      providerNamespace: issuer,
      externalUserFederationPresent: false,
      legacyIdentityProviderPresent: false,
      registrationAllowed: false,
      subjects: [
        {
          subject: "subject-alpha",
          enabled: true,
          emailVerified: false,
          localAccount: false,
          platformOperatorBootstrap: false,
          requiredActions: [],
          credentialTypes: [],
        },
        {
          subject: "subject-zeta",
          enabled: false,
          emailVerified: true,
          localAccount: true,
          platformOperatorBootstrap: true,
          requiredActions: ["VERIFY_EMAIL"],
          credentialTypes: ["otp", "password"],
        },
      ],
    });

    const serializedSource = JSON.stringify(source);
    for (const forbidden of [
      "private-zeta-username",
      "private-zeta@example.test",
      "Private Zeta",
      "profile-secret",
      "credential-secret-data",
      "credential-metadata-secret",
      "private credential label",
      "otp-seed-secret",
      "must-not-leak",
    ]) {
      expect(serializedSource).not.toContain(forbidden);
    }
    const artifact = await exportKeycloakEnrollmentEvidence({
      readFrozenEnrollmentEvidence: async () => ({
        ...source,
        subjects: source.subjects.filter((subject) => subject.localAccount),
      }),
    }, { captureEpochSha256 });
    expect(artifact.canonicalPayload).not.toMatch(
      /private-zeta|profile-secret|credential-secret|otp-seed/u,
    );

    const calls = vi.mocked(transport.getJson).mock.calls;
    expect(calls[0]?.[0].toString()).toBe(
      "https://isolated-keycloak.topomare.test/realms/topomare/.well-known/openid-configuration",
    );
    expect(calls[0]?.[1]).toBeNull();
    expect(calls.slice(1).every((call) => call[1] === bearerToken)).toBe(true);
    expect(calls.filter((call) => isRealmRepresentationRequest(call[0]))).toHaveLength(2);
    const componentRequest = calls.find((call) => call[0].pathname.endsWith("/components"));
    expect(componentRequest?.[0].searchParams.get("type")).toBe(
      "org.keycloak.storage.UserStorageProvider",
    );
    expect(calls.some((call) => call[0].pathname.endsWith("/subject-alpha/credentials")))
      .toBe(false);
  });

  it("short-circuits user enumeration when federation or legacy identity providers exist", async () => {
    const transport = fakeTransport(async (url) => {
      if (url.pathname.endsWith("/.well-known/openid-configuration")) {
        return { issuer };
      }
      if (isRealmRepresentationRequest(url)) return { registrationAllowed: false };
      if (url.pathname.endsWith("/components")) {
        return [{ name: "private-ldap-name", config: { bindCredential: ["ldap-secret"] } }];
      }
      if (url.pathname.endsWith("/identity-provider/instances")) {
        return [{ alias: "legacy-private-alias", config: { clientSecret: "idp-secret" } }];
      }
      throw new Error("user enumeration must not occur");
    });

    const source = await readSource(transport);

    expect(source).toEqual({
      issuer,
      providerNamespace: issuer,
      externalUserFederationPresent: true,
      legacyIdentityProviderPresent: true,
      registrationAllowed: false,
      subjects: [],
    });
    expect(vi.mocked(transport.getJson)).toHaveBeenCalledTimes(5);
    expect(JSON.stringify(source)).not.toMatch(/private-ldap|ldap-secret|legacy-private|idp-secret/u);
  });

  it("uses stable pages and rejects a count change during the frozen read", async () => {
    let countReads = 0;
    const transport = fakeTransport(async (url) => {
      if (url.pathname.endsWith("/.well-known/openid-configuration")) return { issuer };
      if (isRealmRepresentationRequest(url)) return { registrationAllowed: false };
      if (url.pathname.endsWith("/components")) return [];
      if (url.pathname.endsWith("/identity-provider/instances")) return [];
      if (url.pathname.endsWith("/users/count")) {
        countReads += 1;
        return countReads === 1 ? 1 : 2;
      }
      if (url.pathname.endsWith("/users")) {
        return [userRepresentation("source-change-private-subject")];
      }
      if (url.pathname.endsWith("/credentials")) return [];
      if (url.pathname.endsWith("/role-mappings/realm")) return [];
      throw new Error("unexpected fake request");
    });

    const caught = await captureReaderError(transport);

    expect(caught.code).toBe("SOURCE_CHANGED");
    expect(caught.message).not.toContain("source-change-private-subject");
  });

  it("rejects same-count credential or bootstrap drift across repeated reads", async () => {
    let credentialReads = 0;
    const transport = fakeTransport(async (url) => {
      if (url.pathname.endsWith("/.well-known/openid-configuration")) return { issuer };
      if (isRealmRepresentationRequest(url)) return { registrationAllowed: false };
      if (url.pathname.endsWith("/components")) return [];
      if (url.pathname.endsWith("/identity-provider/instances")) return [];
      if (url.pathname.endsWith("/users/count")) return 1;
      if (url.pathname.endsWith("/users")) return [userRepresentation("stable-subject")];
      if (url.pathname.endsWith("/credentials")) {
        credentialReads += 1;
        return [{ type: credentialReads === 1 ? "password" : "otp" }];
      }
      if (url.pathname.endsWith("/role-mappings/realm")) {
        return [{ name: "platform-operator-bootstrap" }];
      }
      throw new Error("unexpected fake request");
    });

    const caught = await captureReaderError(transport);

    expect(caught.code).toBe("SOURCE_CHANGED");
    expect(credentialReads).toBe(2);
  });

  it("rejects self-registration drift across the two frozen realm reads", async () => {
    let registrationReads = 0;
    const transport = fakeTransport(async (url) => {
      if (url.pathname.endsWith("/.well-known/openid-configuration")) return { issuer };
      if (isRealmRepresentationRequest(url)) {
        registrationReads += 1;
        return { registrationAllowed: registrationReads === 2 };
      }
      if (url.pathname.endsWith("/components")) return [];
      if (url.pathname.endsWith("/identity-provider/instances")) return [];
      if (url.pathname.endsWith("/users/count")) return 0;
      throw new Error("unexpected fake request");
    });

    const caught = await captureReaderError(transport);

    expect(caught.code).toBe("SOURCE_CHANGED");
    expect(registrationReads).toBe(2);
  });

  it("paginates a bounded realm with explicit first and max parameters", async () => {
    const users = Array.from({ length: 101 }, (_, index) =>
      userRepresentation(`subject-${String(index + 1).padStart(3, "0")}`),
    );
    const transport = fakeTransport(async (url) => {
      if (url.pathname.endsWith("/.well-known/openid-configuration")) return { issuer };
      if (isRealmRepresentationRequest(url)) return { registrationAllowed: false };
      if (url.pathname.endsWith("/components")) return [];
      if (url.pathname.endsWith("/identity-provider/instances")) return [];
      if (url.pathname.endsWith("/users/count")) return users.length;
      if (url.pathname.endsWith("/users")) {
        const first = Number(url.searchParams.get("first"));
        return users.slice(first, first + 100);
      }
      if (url.pathname.endsWith("/credentials")) return [];
      if (url.pathname.endsWith("/role-mappings/realm")) return [];
      throw new Error("unexpected fake request");
    });

    const source = await readSource(transport);

    expect(source.subjects).toHaveLength(101);
    const userRequests = vi
      .mocked(transport.getJson)
      .mock.calls.map((call) => call[0])
      .filter((url) => url.pathname.endsWith("/users"));
    expect(userRequests.map((url) => url.searchParams.get("first"))).toEqual([
      "0",
      "100",
      "0",
      "100",
    ]);
    expect(userRequests.every((url) => url.searchParams.get("max") === "100")).toBe(true);
    expect(userRequests.every((url) => url.searchParams.get("briefRepresentation") === "false"))
      .toBe(true);
  });

  it("sanitizes transport failures and invalid profile responses", async () => {
    const transportSecret = "https://admin:secret@private-upstream.test/user@example.test";
    const failedTransport = fakeTransport(async () => {
      throw new Error(transportSecret);
    });
    const transportError = await captureReaderError(failedTransport);
    expect(transportError.code).toBe("SOURCE_READ_FAILED");
    expect(transportError.message).not.toContain(transportSecret);

    const invalidProfileTransport = fakeTransport(async (url) => {
      if (url.pathname.endsWith("/.well-known/openid-configuration")) return { issuer };
      if (isRealmRepresentationRequest(url)) return { registrationAllowed: false };
      if (url.pathname.endsWith("/components")) return [];
      if (url.pathname.endsWith("/identity-provider/instances")) return [];
      if (url.pathname.endsWith("/users/count")) return 1;
      if (url.pathname.endsWith("/users")) {
        return [{
          id: "subject-alpha",
          enabled: true,
          requiredActions: [],
          email: "invalid-profile-private@example.test",
        }];
      }
      throw new Error("credentials must not be requested");
    });
    const invalidProfileError = await captureReaderError(invalidProfileTransport);
    expect(invalidProfileError.code).toBe("INVALID_SOURCE_RESPONSE");
    expect(invalidProfileError.message).not.toContain("invalid-profile-private@example.test");
  });

  it("rejects unsafe configuration while allowing loopback HTTP for an isolated clone", () => {
    const transport = fakeTransport(async () => ({ issuer }));
    for (const options of [
      { issuer: "http://accounts.topomare.test/realms/topomare", adminBaseUrl, bearerToken },
      { issuer, adminBaseUrl: "http://remote-keycloak.topomare.test", bearerToken },
      { issuer, adminBaseUrl: "https://admin:secret@keycloak.topomare.test", bearerToken },
      { issuer, adminBaseUrl, bearerToken: " token-with-whitespace " },
    ]) {
      expect(() => createKeycloakAdminEnrollmentReader({ ...options, transport })).toThrow(
        KeycloakAdminEnrollmentReaderError,
      );
    }
    expect(() => createKeycloakAdminEnrollmentReader({
      issuer,
      adminBaseUrl: "http://127.0.0.1:18080",
      bearerToken,
      transport,
    })).not.toThrow();
  });

  it("sanitizes default HTTP transport status bodies, URLs, and bearer tokens", async () => {
    const upstreamBody = "private upstream response body";
    const privateUrl = "https://keycloak.topomare.test/admin/private-user";
    const privateToken = "private.bearer.token";
    vi.stubGlobal("fetch", vi.fn(async () => new Response(upstreamBody, {
      status: 500,
      headers: { "content-type": "text/plain" },
    })));

    let caught: unknown;
    try {
      await createFetchKeycloakAdminJsonTransport().getJson(new URL(privateUrl), privateToken);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(KeycloakAdminEnrollmentReaderError);
    expect(caught).toMatchObject({ code: "SOURCE_READ_FAILED" });
    expect((caught as Error).message).not.toContain(upstreamBody);
    expect((caught as Error).message).not.toContain(privateUrl);
    expect((caught as Error).message).not.toContain(privateToken);
  });
});

function fakeTransport(
  handler: (url: URL, bearerToken: string | null) => Promise<unknown>,
): KeycloakAdminJsonTransport {
  return { getJson: vi.fn(handler) };
}

function isRealmRepresentationRequest(url: URL): boolean {
  return url.pathname === "/admin/realms/topomare";
}

async function readSource(
  transport: KeycloakAdminJsonTransport,
): Promise<FrozenKeycloakEnrollmentEvidence> {
  return await createKeycloakAdminEnrollmentReader({
    issuer,
    adminBaseUrl,
    bearerToken,
    transport,
  }).readFrozenEnrollmentEvidence() as FrozenKeycloakEnrollmentEvidence;
}

async function captureReaderError(
  transport: KeycloakAdminJsonTransport,
): Promise<KeycloakAdminEnrollmentReaderError> {
  try {
    await readSource(transport);
    expect.unreachable("the frozen Keycloak read should have failed");
  } catch (error) {
    expect(error).toBeInstanceOf(KeycloakAdminEnrollmentReaderError);
    return error as KeycloakAdminEnrollmentReaderError;
  }
}

function userRepresentation(id: string) {
  return {
    id,
    enabled: true,
    emailVerified: true,
    requiredActions: [],
    username: `private-${id}`,
    email: `${id}@private.example.test`,
  };
}
