import { describe, expect, it, vi } from "vitest";
import type { WebApplicationConfig } from "../src/config.js";
import type { DatabasePool } from "../src/database.js";

const oidcFixture = vi.hoisted(() => ({
  issuer: "https://accounts.console-unit.test.invalid/realms/topomare",
  subject: "console-owner-subject",
}));

vi.mock("openid-client", () => ({
  randomState: () => "state-unit-test",
  randomNonce: () => "nonce-unit-test",
  randomPKCECodeVerifier: () => "v".repeat(43),
  calculatePKCECodeChallenge: async () => "challenge-unit-test",
  buildAuthorizationUrl: () => new URL("https://accounts.console-unit.test.invalid/authorize"),
  discovery: async () => ({ unit: "configuration" }),
  ClientSecretPost: () => ({ unit: "client-auth" }),
  authorizationCodeGrant: async () => ({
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
    origin: "https://wabpconsole.topomare.de",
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
            request_origin: "https://wabpconsole.topomare.de",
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
      "https://wabpconsole.topomare.de/api/v1/auth/callback?state=state-unit-test&code=code-unit-test",
    ),
    "state-unit-test",
    "browser-nonce-unit-test",
  );
}

describe("operator-console session issuance", () => {
  it("issues only after the exact owner and both current permissions are affirmed", async () => {
    const input = fixture({});
    await expect(complete(input)).resolves.toMatchObject({ returnTo: "/operations" });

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
