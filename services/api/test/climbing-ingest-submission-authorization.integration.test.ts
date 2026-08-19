import { createHash, randomUUID } from "node:crypto";
import {
  ClimbingIngestSubmissionAuthorizationV1Schema,
} from "@topomare/contracts";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer } from "../src/server.js";
import type { WebApplicationConfig } from "../src/config.js";

const { Pool } = pg;
const databaseUrl = process.env.TOPOMARE_TEST_DATABASE_URL;
if (!databaseUrl) {
  throw new Error("TOPOMARE_TEST_DATABASE_URL is required for integration tests");
}

const pool = new Pool({ connectionString: databaseUrl });
const issuer = "https://accounts.climbing-ingest-auth.test.invalid/realms/topomare";
const runId = randomUUID();
const allowedUserId = randomUUID();
const deniedUserId = randomUUID();
const ungrantedUserId = randomUUID();
const inactiveUserId = randomUUID();
const allowedIdentityId = randomUUID();
const deniedIdentityId = randomUUID();
const ungrantedIdentityId = randomUUID();
const inactiveIdentityId = randomUUID();
const allowedSubject = `allowed-${runId}`;
const deniedSubject = `denied-${runId}`;
const ungrantedSubject = `ungranted-${runId}`;
const inactiveSubject = `inactive-${runId}`;
let applicationWasEnabled = false;
const canonicalOrigin = "https://rockingest.topomare.de";
const tailscaleOrigin = "https://climbing-ingest.example.ts.net";
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const sessionAuthorization = {
  requiredPermissions: ["climbing_ingest.submit"],
} as const;
const webApplications: WebApplicationConfig[] = [
  {
    applicationKey: "climbing-ingest",
    origin: canonicalOrigin,
    oidcClientId: "topomare-climbing-ingest",
    oidcClientSecret: "climbing-ingest-integration-secret",
    sessionAuthorization,
  },
  {
    applicationKey: "climbing-ingest",
    origin: tailscaleOrigin,
    oidcClientId: "topomare-climbing-ingest",
    oidcClientSecret: "climbing-ingest-integration-secret",
    sessionAuthorization,
  },
];

const server = createServer({
  pool,
  catalogPool: pool,
  identityVerifier: {
    verify: async (token) => {
      switch (token) {
        case "allowed-token":
          return { issuer, subject: allowedSubject };
        case "denied-token":
          return { issuer, subject: deniedSubject };
        case "ungranted-token":
          return { issuer, subject: ungrantedSubject };
        case "inactive-token":
          return { issuer, subject: inactiveSubject };
        case "unlinked-token":
          return { issuer, subject: `unlinked-${runId}` };
        case "wrong-issuer-token":
          return {
            issuer: "https://wrong-issuer.test.invalid/realms/topomare",
            subject: allowedSubject,
          };
        default:
          throw new Error("invalid, expired, or wrong-audience test token");
      }
    },
  },
  oidcIssuer: issuer,
  webApplications,
});

async function createUser(input: {
  id: string;
  identityId: string;
  status: "ACTIVE" | "SUSPENDED";
  subject: string;
}): Promise<void> {
  await pool.query("INSERT INTO iam.principals (id, kind) VALUES ($1, 'USER')", [input.id]);
  await pool.query(
    "INSERT INTO iam.users (id, status, display_name) VALUES ($1, $2, $3)",
    [input.id, input.status, `Climbing ingest ${input.subject}`],
  );
  await pool.query(
    `
      INSERT INTO iam.external_identities (
        id, user_id, provider, provider_namespace, provider_subject, verified_at
      ) VALUES ($1, $2, 'keycloak', $3, $4, clock_timestamp())
    `,
    [input.identityId, input.id, issuer, input.subject],
  );
}

async function createSession(input: {
  token: string;
  csrfToken?: string;
  userId?: string;
  identityId?: string;
  origin?: string;
}): Promise<void> {
  await pool.query(
    `
      INSERT INTO iam.web_sessions (
        session_sha256, csrf_sha256, user_id, external_identity_id,
        application_key, request_origin, idle_expires_at, absolute_expires_at
      ) VALUES (
        $1, $2, $3, $4, 'climbing-ingest', $5,
        clock_timestamp() + interval '30 minutes',
        clock_timestamp() + interval '12 hours'
      )
    `,
    [
      hash(input.token),
      hash(input.csrfToken ?? `csrf:${input.token}`),
      input.userId ?? allowedUserId,
      input.identityId ?? allowedIdentityId,
      input.origin ?? canonicalOrigin,
    ],
  );
}

async function requestAuthorization(authorization?: string) {
  return server.inject({
    method: "GET",
    url: "/v1/integrations/climbing-ingest/submission-authorization",
    ...(authorization ? { headers: { authorization } } : {}),
  });
}

async function requestSessionAuthorization(host: string, token: string) {
  return server.inject({
    method: "GET",
    url: "/v1/integrations/climbing-ingest/submission-authorization",
    headers: {
      host,
      cookie: `__Host-topomare-session=${token}`,
    },
  });
}

beforeAll(async () => {
  const application = await pool.query<{ enabled: boolean }>(
    "SELECT enabled FROM iam.applications WHERE key = 'climbing-ingest'",
  );
  if (!application.rows[0]) throw new Error("climbing-ingest application fixture is missing");
  applicationWasEnabled = application.rows[0].enabled;

  await createUser({
    id: allowedUserId,
    identityId: allowedIdentityId,
    status: "ACTIVE",
    subject: allowedSubject,
  });
  await createUser({
    id: deniedUserId,
    identityId: deniedIdentityId,
    status: "ACTIVE",
    subject: deniedSubject,
  });
  await createUser({
    id: ungrantedUserId,
    identityId: ungrantedIdentityId,
    status: "ACTIVE",
    subject: ungrantedSubject,
  });
  await createUser({
    id: inactiveUserId,
    identityId: inactiveIdentityId,
    status: "SUSPENDED",
    subject: inactiveSubject,
  });
  await pool.query("UPDATE iam.applications SET enabled = true WHERE key = 'climbing-ingest'");
  await pool.query(
    `
      INSERT INTO iam.role_grants (principal_id, role_id, source, created_by)
      SELECT requested.user_id, roles.id, $1, $2
      FROM unnest($3::uuid[]) AS requested(user_id)
      CROSS JOIN iam.roles AS roles
      WHERE roles.application_key = 'climbing-ingest'
        AND roles.key = 'publisher'
    `,
    [
      `climbing-ingest-submission-authorization-${runId}`,
      allowedUserId,
      [allowedUserId, deniedUserId, inactiveUserId],
    ],
  );
  await pool.query(
    `
      INSERT INTO iam.permission_overrides (
        principal_id, application_key, permission_key, effect, source, created_by
      ) VALUES (
        $1, 'climbing-ingest', 'climbing_ingest.submit', 'DENY', $2, $3
      )
    `,
    [deniedUserId, `climbing-ingest-submission-deny-${runId}`, allowedUserId],
  );
});

afterAll(async () => {
  await server.close();
  await pool.query("UPDATE iam.applications SET enabled = $1 WHERE key = 'climbing-ingest'", [
    applicationWasEnabled,
  ]);
  await pool.end();
});

describe("climbing-ingest submission authorization", () => {
  it.each([
    [undefined, 401, "authentication_required"],
    ["Basic not-a-bearer", 401, "authentication_required"],
    ["Bearer invalid-token", 401, "invalid_token"],
    ["Bearer expired-token", 401, "invalid_token"],
    ["Bearer wrong-audience-token", 401, "invalid_token"],
    ["Bearer unlinked-token", 403, "identity_not_linked"],
    ["Bearer wrong-issuer-token", 403, "identity_not_linked"],
  ])(
    "never returns an affirmative projection for rejected authorization %s",
    async (authorization, statusCode, error) => {
      const response = await requestAuthorization(authorization);
      expect(response.statusCode).toBe(statusCode);
      expect(response.json()).toEqual({ error });
      expect(response.json()).not.toHaveProperty("authorized");
      expect(response.json()).not.toHaveProperty("topomareUserId");
    },
  );

  it.each(["Bearer allowed-token", "Bearer denied-token", "Bearer ungranted-token"])(
    "rejects the legacy bearer bridge even for a linked identity (%s)",
    async (authorization) => {
      const response = await requestAuthorization(authorization);
      expect(response.statusCode).toBe(403);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.json()).toEqual({ error: "browser_session_required" });
      expect(response.json()).not.toHaveProperty("authorized");
      expect(response.json()).not.toHaveProperty("topomareUserId");
    },
  );

  it("uses independent host-bound opaque sessions on the canonical and exact Tailscale origins", async () => {
    const canonicalToken = `climbing-ingest-canonical-${randomUUID()}`;
    const tailscaleToken = `climbing-ingest-tailscale-${randomUUID()}`;
    await createSession({ token: canonicalToken });
    await createSession({ token: tailscaleToken, origin: tailscaleOrigin });

    const canonical = await requestSessionAuthorization("rockingest.topomare.de", canonicalToken);
    expect(canonical.statusCode).toBe(200);
    expect(canonical.headers["cache-control"]).toBe("no-store");
    expect(canonical.json()).toEqual({
      schemaVersion: 1,
      authorized: true,
      applicationKey: "climbing-ingest",
      permissionKey: "climbing_ingest.submit",
      topomareUserId: allowedUserId,
      accountStatus: "ACTIVE",
    });
    expect(ClimbingIngestSubmissionAuthorizationV1Schema.parse(canonical.json())).toEqual(
      canonical.json(),
    );

    expect(
      (
        await requestSessionAuthorization(
          "climbing-ingest.example.ts.net",
          canonicalToken,
        )
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await requestSessionAuthorization(
          "rockingest.topomare.de.evil.example",
          canonicalToken,
        )
      ).statusCode,
    ).toBe(401);

    const tailscale = await requestSessionAuthorization(
      "climbing-ingest.example.ts.net",
      tailscaleToken,
    );
    expect(tailscale.statusCode).toBe(200);
    expect(tailscale.json()).toMatchObject({ topomareUserId: allowedUserId });
  });

  it("keeps every browser-auth boundary non-cacheable without reflecting secrets or tokens", async () => {
    for (const request of [
      { method: "GET" as const, url: "/v1/auth/session" },
      { method: "GET" as const, url: "/v1/auth/callback" },
      { method: "POST" as const, url: "/v1/auth/logout" },
    ]) {
      const response = await server.inject({
        ...request,
        headers: { host: "rockingest.topomare.de" },
      });
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.body).not.toContain("climbing-ingest-integration-secret");
      expect(response.body).not.toMatch(/access[_-]?token|id[_-]?token|refresh[_-]?token/iu);
    }

    const untrustedLogin = await server.inject({
      method: "GET",
      url: "/v1/auth/login",
      headers: { host: "rockingest.topomare.de.evil.example" },
    });
    expect(untrustedLogin.statusCode).toBe(400);
    expect(untrustedLogin.headers["cache-control"]).toBe("no-store");
    expect(untrustedLogin.json()).toEqual({ error: "untrusted_host" });
  });

  it("rejects bearer fallback on climbing-ingest Host for Catalog reads and submission", async () => {
    for (const request of [
      { method: "GET" as const, url: "/v1/catalog/search?q=granite" },
      { method: "GET" as const, url: "/v1/catalog/tree" },
      { method: "POST" as const, url: "/v1/catalog/proposals", payload: {} },
    ]) {
      const response = await server.inject({
        ...request,
        headers: {
          host: "rockingest.topomare.de",
          authorization: "Bearer allowed-token",
        },
      });
      expect(response.statusCode).toBe(403);
      expect(response.json()).toEqual({ error: "browser_session_required" });
    }
  });

  it("requires the exact session origin and double-submit CSRF value for mutations", async () => {
    const token = `climbing-ingest-csrf-${randomUUID()}`;
    const csrfToken = `csrf:${token}`;
    await createSession({ token, csrfToken });
    const cookies =
      `__Host-topomare-session=${token}; ` +
      `__Host-topomare-csrf=${csrfToken}`;

    const missingOrigin = await server.inject({
      method: "POST",
      url: "/v1/catalog/proposals",
      headers: { host: "rockingest.topomare.de", cookie: cookies },
      payload: {},
    });
    expect(missingOrigin.statusCode).toBe(403);
    expect(missingOrigin.json()).toEqual({ error: "origin_validation_failed" });

    const wrongOrigin = await server.inject({
      method: "POST",
      url: "/v1/catalog/proposals",
      headers: {
        host: "rockingest.topomare.de",
        origin: tailscaleOrigin,
        cookie: cookies,
        "x-topomare-csrf": csrfToken,
      },
      payload: {},
    });
    expect(wrongOrigin.statusCode).toBe(403);
    expect(wrongOrigin.json()).toEqual({ error: "origin_validation_failed" });

    const missingCsrf = await server.inject({
      method: "POST",
      url: "/v1/catalog/proposals",
      headers: { host: "rockingest.topomare.de", origin: canonicalOrigin, cookie: cookies },
      payload: {},
    });
    expect(missingCsrf.statusCode).toBe(403);
    expect(missingCsrf.json()).toEqual({ error: "csrf_validation_failed" });

    const exactBoundary = await server.inject({
      method: "POST",
      url: "/v1/catalog/proposals",
      headers: {
        host: "rockingest.topomare.de",
        origin: canonicalOrigin,
        cookie: cookies,
        "x-topomare-csrf": csrfToken,
      },
      payload: {},
    });
    expect(exactBoundary.statusCode).toBe(400);
    expect(exactBoundary.json()).toMatchObject({ error: "invalid_proposal" });
  });

  it("revokes an opaque session permanently when deny-wins submit access is lost", async () => {
    const token = `climbing-ingest-revocation-${randomUUID()}`;
    await createSession({ token });
    const denied = await pool.query<{ id: string }>(
      `
        INSERT INTO iam.permission_overrides (
          principal_id, application_key, permission_key, effect, source, created_by
        ) VALUES ($1, 'climbing-ingest', 'climbing_ingest.submit', 'DENY', $2, $1)
        RETURNING id
      `,
      [allowedUserId, `climbing-ingest-session-revocation-${runId}`],
    );
    try {
      expect((await requestSessionAuthorization("rockingest.topomare.de", token)).statusCode).toBe(401);
    } finally {
      await pool.query("DELETE FROM iam.permission_overrides WHERE id = $1", [denied.rows[0]?.id]);
    }
    expect((await requestSessionAuthorization("rockingest.topomare.de", token)).statusCode).toBe(401);
    expect(
      (
        await pool.query<{ reason: string | null }>(
          "SELECT revocation_reason AS reason FROM iam.web_sessions WHERE session_sha256 = $1",
          [hash(token)],
        )
      ).rows[0]?.reason,
    ).toBe("application_authorization_revoked");
  });

  it("fails closed before projection for inactive, ungranted, denied, and disabled-app sessions", async () => {
    const deniedToken = `climbing-ingest-denied-session-${randomUUID()}`;
    const ungrantedToken = `climbing-ingest-ungranted-session-${randomUUID()}`;
    const inactiveToken = `climbing-ingest-inactive-session-${randomUUID()}`;
    const disabledToken = `climbing-ingest-disabled-session-${randomUUID()}`;
    await createSession({
      token: deniedToken,
      userId: deniedUserId,
      identityId: deniedIdentityId,
    });
    await createSession({
      token: inactiveToken,
      userId: inactiveUserId,
      identityId: inactiveIdentityId,
    });
    await createSession({
      token: ungrantedToken,
      userId: ungrantedUserId,
      identityId: ungrantedIdentityId,
    });
    await createSession({ token: disabledToken });

    expect((await requestSessionAuthorization("rockingest.topomare.de", deniedToken)).statusCode).toBe(401);
    expect((await requestSessionAuthorization("rockingest.topomare.de", ungrantedToken)).statusCode).toBe(401);
    expect((await requestSessionAuthorization("rockingest.topomare.de", inactiveToken)).statusCode).toBe(401);
    await pool.query("UPDATE iam.applications SET enabled = false WHERE key = 'climbing-ingest'");
    try {
      expect((await requestSessionAuthorization("rockingest.topomare.de", disabledToken)).statusCode).toBe(401);
    } finally {
      await pool.query("UPDATE iam.applications SET enabled = true WHERE key = 'climbing-ingest'");
    }
    expect((await requestSessionAuthorization("rockingest.topomare.de", disabledToken)).statusCode).toBe(401);
  });

  it("fails closed before projection for an inactive linked user", async () => {
    const response = await requestAuthorization("Bearer inactive-token");
    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({ error: "account_inactive" });
    expect(response.json()).not.toHaveProperty("authorized");
  });

});
