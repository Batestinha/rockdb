import { describe, expect, it, vi } from "vitest";
import type { WebApplicationConfig } from "../src/config.js";
import type { DatabasePool } from "../src/database.js";

const oidcFixture = vi.hoisted(() => ({
  issuer: "https://accounts.console-unit.test.invalid/realms/topomare",
  subject: "console-owner-subject",
  discoveryInputs: [] as unknown[][],
  clientAuthSecrets: [] as string[],
  authorizationParameters: [] as Record<string, unknown>[],
}));

vi.mock("openid-client", () => ({
  randomState: () => "state-unit-test",
  randomNonce: () => "nonce-unit-test",
  randomPKCECodeVerifier: () => "v".repeat(43),
  calculatePKCECodeChallenge: async () => "challenge-unit-test",
  buildAuthorizationUrl: (_configuration: unknown, parameters: Record<string, unknown>) => {
    oidcFixture.authorizationParameters.push(parameters);
    return new URL("https://accounts.console-unit.test.invalid/authorize");
  },
  discovery: async (...inputs: unknown[]) => {
    oidcFixture.discoveryInputs.push(inputs);
    return { unit: "configuration" };
  },
  ClientSecretPost: (secret: string) => {
    oidcFixture.clientAuthSecrets.push(secret);
    return { unit: "client-auth" };
  },
  authorizationCodeGrant: async () => ({
    access_token: "oidc-access-token-must-remain-server-side",
    id_token: "oidc-id-token-must-remain-server-side",
    refresh_token: "oidc-refresh-token-must-remain-server-side",
    claims: () => ({ iss: oidcFixture.issuer, sub: oidcFixture.subject, sid: "oidc-session" }),
  }),
}));

import { WebAuthService } from "../src/web-auth-service.js";

const ownerUserId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a";
const identityId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2b";
const policy = {
  exactUserId: ownerUserId,
  requiredPermissions: ["app.launch", "operator_console.full"],
} as const;
const applications: WebApplicationConfig[] = [
  {
    applicationKey: "operator-console",
    origin: "https://wabp.topomare.de",
    oidcClientId: "topomare-operator-console",
    oidcClientSecret: "unit-test-secret",
    sessionAuthorization: policy,
  },
  {
    applicationKey: "operator-console",
    origin: "https://wa-bot-operator-console.example.ts.net",
    oidcClientId: "topomare-operator-console",
    oidcClientSecret: "unit-test-secret",
    sessionAuthorization: policy,
  },
];

function compactSql(value: unknown): string {
  if (typeof value !== "string") throw new TypeError("expected SQL text");
  return value.replace(/\s+/gu, " ").trim();
}

function fixture(input: {
  status?: string;
  exactUserAuthorized?: boolean;
  permissionsAuthorized?: boolean;
}) {
  const transactionQuery = vi.fn(async (sqlValue: unknown) => {
    const sql = compactSql(sqlValue);
    if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [] };
    if (sql.startsWith("SELECT users.id")) {
      return {
        rows: [
          {
            id: ownerUserId,
            status: input.status ?? "ACTIVE",
            identity_id: identityId,
            exact_user_authorized: input.exactUserAuthorized ?? true,
            permissions_authorized: input.permissionsAuthorized ?? true,
          },
        ],
      };
    }
    if (sql.startsWith("INSERT INTO iam.web_sessions")) return { rows: [], rowCount: 1 };
    if (sql.startsWith("INSERT INTO audit.events")) return { rows: [], rowCount: 1 };
    throw new Error(`unexpected transaction SQL: ${sql}`);
  });
  const release = vi.fn();
  const poolQuery = vi.fn(async (sqlValue: unknown) => {
    const sql = compactSql(sqlValue);
    if (sql.startsWith("DELETE FROM iam.oidc_login_transactions")) {
      return {
        rows: [
          {
            application_key: "operator-console",
            request_origin: "https://wabp.topomare.de",
            code_verifier: "v".repeat(43),
            nonce: "nonce-unit-test",
            return_to: "/operations",
          },
        ],
      };
    }
    throw new Error(`unexpected pool SQL: ${sql}`);
  });
  const connect = vi.fn(async () => ({ query: transactionQuery, release }));
  const pool = { query: poolQuery, connect } as unknown as DatabasePool;
  return { pool, transactionQuery, poolQuery, release };
}

async function complete(input: ReturnType<typeof fixture>) {
  const service = new WebAuthService(input.pool, oidcFixture.issuer, applications, 1_800, 43_200);
  return service.completeLogin(
    applications[0]!,
    new URL(
      "https://wabp.topomare.de/api/v1/auth/callback?state=state-unit-test&code=code-unit-test",
    ),
    "state-unit-test",
    "browser-nonce-unit-test",
  );
}

describe("operator-console session issuance", () => {
  it("issues only after the exact owner and both current permissions are affirmed", async () => {
    const input = fixture({});
    const completed = await complete(input);
    expect(completed).toMatchObject({ returnTo: "/operations" });
    expect(Object.keys(completed).sort()).toEqual([
      "csrfToken",
      "returnTo",
      "sessionToken",
    ]);
    expect(JSON.stringify(completed)).not.toContain("oidc-access-token");
    expect(JSON.stringify(completed)).not.toContain("oidc-id-token");
    expect(JSON.stringify(completed)).not.toContain("oidc-refresh-token");

    const statements = input.transactionQuery.mock.calls.map(([sql]) => compactSql(sql));
    expect(statements).toEqual([
      "BEGIN",
      expect.stringMatching(/^SELECT users\.id/u),
      expect.stringMatching(/^INSERT INTO iam\.web_sessions/u),
      expect.stringMatching(/^INSERT INTO audit\.events/u),
      "COMMIT",
    ]);
    expect(input.transactionQuery.mock.calls[1]?.[1]).toEqual([
      oidcFixture.issuer,
      oidcFixture.subject,
      ownerUserId,
      ["app.launch", "operator_console.full"],
      "operator-console",
    ]);
  });

  it.each([
    { label: "inactive account", input: { status: "SUSPENDED" } },
    { label: "different UUID", input: { exactUserAuthorized: false } },
    { label: "missing permission", input: { permissionsAuthorized: false } },
  ])("rolls back without a session for $label", async ({ input: deniedInput }) => {
    const input = fixture(deniedInput);
    await expect(complete(input)).rejects.toThrow();
    expect(input.transactionQuery.mock.calls.map(([sql]) => compactSql(sql))).toEqual([
      "BEGIN",
      expect.stringMatching(/^SELECT users\.id/u),
      "ROLLBACK",
    ]);
    expect(
      input.transactionQuery.mock.calls.some(([sql]) =>
        compactSql(sql).startsWith("INSERT INTO iam.web_sessions"),
      ),
    ).toBe(false);
  });
});

describe("climbing-ingest browser endpoint constraints", () => {
  const climbingPolicy = {
    requiredPermissions: ["climbing_ingest.submit"],
  } as const;
  const climbingApplications: WebApplicationConfig[] = [
    {
      applicationKey: "climbing-ingest",
      origin: "https://rockingest.topomare.de",
      oidcClientId: "topomare-climbing-ingest",
      oidcClientSecret: "climbing-ingest-unit-secret",
      sessionAuthorization: climbingPolicy,
    },
    {
      applicationKey: "climbing-ingest",
      origin: "https://climbing-ingest.example.ts.net",
      oidcClientId: "topomare-climbing-ingest",
      oidcClientSecret: "climbing-ingest-unit-secret",
      sessionAuthorization: climbingPolicy,
    },
  ];
  const unusedPool = {} as DatabasePool;

  it("maps only the two exact hosts and uses host-only secure cookies", () => {
    const service = new WebAuthService(
      unusedPool,
      oidcFixture.issuer,
      climbingApplications,
      1_800,
      43_200,
    );
    expect(service.applicationForHost("rockingest.topomare.de")).toBe(climbingApplications[0]);
    expect(service.applicationForHost("CLIMBING-INGEST.EXAMPLE.TS.NET")).toBe(
      climbingApplications[1],
    );
    expect(service.applicationForHost("rockingest.topomare.de.evil.example")).toBeUndefined();
    expect(service.applicationForHost(undefined)).toBeUndefined();
    expect(service.cookieNames(climbingApplications[0]!)).toEqual({
      session: "__Host-topomare-session",
      csrf: "__Host-topomare-csrf",
      login: "__Host-topomare-login",
      secure: true,
    });
  });

  it("starts a confidential PKCE flow bound to the exact initiating origin and client", async () => {
    const query = vi.fn(async (..._inputs: unknown[]) => ({ rows: [], rowCount: 1 }));
    const pool = {
      query,
    } as unknown as DatabasePool;
    const service = new WebAuthService(
      pool,
      oidcFixture.issuer,
      climbingApplications,
      1_800,
      43_200,
    );
    const begun = await service.beginLogin(climbingApplications[1]!, "/capture?review=1");

    expect(begun.authorizationUrl.href).toBe(
      "https://accounts.console-unit.test.invalid/authorize",
    );
    expect(begun).not.toHaveProperty("accessToken");
    expect(begun).not.toHaveProperty("clientSecret");
    expect(oidcFixture.clientAuthSecrets.at(-1)).toBe("climbing-ingest-unit-secret");
    expect(oidcFixture.discoveryInputs.at(-1)?.slice(0, 3)).toEqual([
      new URL(oidcFixture.issuer),
      "topomare-climbing-ingest",
      { client_secret: "climbing-ingest-unit-secret" },
    ]);
    expect(oidcFixture.authorizationParameters.at(-1)).toEqual({
      redirect_uri:
        "https://climbing-ingest.example.ts.net/api/v1/auth/callback",
      response_type: "code",
      scope: "openid",
      code_challenge: "challenge-unit-test",
      code_challenge_method: "S256",
      state: "state-unit-test",
      nonce: "nonce-unit-test",
    });
    expect(query.mock.calls[1]?.[1]).toEqual([
      expect.any(String),
      expect.any(String),
      "climbing-ingest",
      "https://climbing-ingest.example.ts.net",
      "v".repeat(43),
      "nonce-unit-test",
      "/capture?review=1",
    ]);
  });

  it("issues no-user-pinned sessions only after effective submit access is affirmed", async () => {
    const input = fixture({});
    const service = new WebAuthService(
      input.pool,
      oidcFixture.issuer,
      climbingApplications,
      1_800,
      43_200,
    );
    const completed = await service.completeLogin(
      climbingApplications[0]!,
      new URL(
        "https://rockingest.topomare.de/api/v1/auth/callback?state=state-unit-test&code=code-unit-test",
      ),
      "state-unit-test",
      "browser-nonce-unit-test",
    );
    expect(JSON.stringify(completed)).not.toContain("climbing-ingest-unit-secret");
    expect(input.transactionQuery.mock.calls[1]?.[1]).toEqual([
      oidcFixture.issuer,
      oidcFixture.subject,
      null,
      ["climbing_ingest.submit"],
      "climbing-ingest",
    ]);

    const denied = fixture({ permissionsAuthorized: false });
    const deniedService = new WebAuthService(
      denied.pool,
      oidcFixture.issuer,
      climbingApplications,
      1_800,
      43_200,
    );
    await expect(
      deniedService.completeLogin(
        climbingApplications[0]!,
        new URL(
          "https://rockingest.topomare.de/api/v1/auth/callback?state=state-unit-test&code=code-unit-test",
        ),
        "state-unit-test",
        "browser-nonce-unit-test",
      ),
    ).rejects.toThrow(/not authorized/u);
  });

  it.each([
    {
      label: "missing alternate",
      endpoints: [climbingApplications[0]!],
      error: /exactly two browser origins/u,
    },
    {
      label: "non-Tailscale alternate",
      endpoints: [
        climbingApplications[0]!,
        { ...climbingApplications[1]!, origin: "https://ingest-backdoor.example.invalid" },
      ],
      error: /canonical and Tailscale origins/u,
    },
    {
      label: "different client",
      endpoints: [
        climbingApplications[0]!,
        { ...climbingApplications[1]!, oidcClientId: "topomare-climbing-ingest-shadow" },
      ],
      error: /one exact OIDC client/u,
    },
    {
      label: "different secret",
      endpoints: [
        climbingApplications[0]!,
        { ...climbingApplications[1]!, oidcClientSecret: "different-secret" },
      ],
      error: /cannot be shared/u,
    },
    {
      label: "wrong permission",
      endpoints: [
        climbingApplications[0]!,
        {
          ...climbingApplications[1]!,
          sessionAuthorization: { requiredPermissions: ["climbing_ingest.review"] },
        },
      ],
      error: /climbing_ingest\.submit/u,
    },
    {
      label: "exact-user restriction",
      endpoints: [
        climbingApplications[0]!,
        {
          ...climbingApplications[1]!,
          sessionAuthorization: {
            exactUserId: ownerUserId,
            requiredPermissions: ["climbing_ingest.submit"],
          },
        },
      ],
      error: /climbing_ingest\.submit/u,
    },
  ])("rejects $label configuration", ({ endpoints, error }) => {
    expect(
      () => new WebAuthService(unusedPool, oidcFixture.issuer, endpoints, 1_800, 43_200),
    ).toThrow(error);
  });
});

describe("Rockdev Drawpile browser-origin isolation", () => {
  const rockdevApplications: WebApplicationConfig[] = [
    {
      applicationKey: "rockdev",
      origin: "https://rockdev.topomare.de",
      oidcClientId: "topomare-rockdev",
      oidcClientSecret: "rockdev-unit-secret",
    },
    {
      applicationKey: "rockdev",
      origin: "https://rockdevdraw.topomare.de",
      oidcClientId: "topomare-rockdev",
      oidcClientSecret: "rockdev-unit-secret",
    },
  ];

  it("uses one application/client while binding host-only sessions to each exact origin", async () => {
    const query = vi.fn(async (..._inputs: unknown[]) => ({ rows: [] }));
    const service = new WebAuthService(
      { query } as unknown as DatabasePool,
      oidcFixture.issuer,
      rockdevApplications,
      1_800,
      43_200,
    );

    expect(service.applicationForHost("rockdev.topomare.de")).toBe(rockdevApplications[0]);
    expect(service.applicationForHost("ROCKDEVDRAW.TOPOMARE.DE")).toBe(
      rockdevApplications[1],
    );
    expect(service.applicationForHost("rockdevdraw.topomare.de.evil.example")).toBeUndefined();
    expect(service.cookieNames(rockdevApplications[1]!)).toEqual({
      session: "__Host-topomare-session",
      csrf: "__Host-topomare-csrf",
      login: "__Host-topomare-login",
      secure: true,
    });

    await service.resolveSession("rockdevdraw.topomare.de", "same-browser-cookie");
    await service.resolveSession("rockdev.topomare.de", "same-browser-cookie");
    expect(query.mock.calls.map((call) => (call[1] as unknown[]).slice(1, 3))).toEqual([
      ["rockdev", "https://rockdevdraw.topomare.de"],
      ["rockdev", "https://rockdev.topomare.de"],
    ]);
  });

  it("starts the Drawpile login on its own exact callback and request origin", async () => {
    const query = vi.fn(async (..._inputs: unknown[]) => ({ rows: [], rowCount: 1 }));
    const service = new WebAuthService(
      { query } as unknown as DatabasePool,
      oidcFixture.issuer,
      rockdevApplications,
      1_800,
      43_200,
    );

    await service.beginLogin(rockdevApplications[1]!, "/drawpile-auth/");
    expect(oidcFixture.authorizationParameters.at(-1)?.redirect_uri).toBe(
      "https://rockdevdraw.topomare.de/api/v1/auth/callback",
    );
    expect(query.mock.calls[1]?.[1]).toEqual([
      expect.any(String),
      expect.any(String),
      "rockdev",
      "https://rockdevdraw.topomare.de",
      "v".repeat(43),
      "nonce-unit-test",
      "/drawpile-auth/",
    ]);
  });

  it("rejects an unreviewed third origin or a different OIDC client", () => {
    const unusedPool = {} as DatabasePool;
    expect(
      () => new WebAuthService(
        unusedPool,
        oidcFixture.issuer,
        [
          ...rockdevApplications,
          { ...rockdevApplications[1]!, origin: "https://legacy-rockdev.topomare.de" },
        ],
        1_800,
        43_200,
      ),
    ).toThrow(/primary and exact Drawpile origins/u);
    expect(
      () => new WebAuthService(
        unusedPool,
        oidcFixture.issuer,
        [
          rockdevApplications[0]!,
          { ...rockdevApplications[1]!, oidcClientId: "topomare-rockdev-shadow" },
        ],
        1_800,
        43_200,
      ),
    ).toThrow(/one OIDC client/u);
  });
});
