import { createHash, randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { WebApplicationConfig } from "../src/config.js";
import { createServer } from "../src/server.js";
import { WebAuthService } from "../src/web-auth-service.js";

const { Pool } = pg;
const databaseUrl = process.env.TOPOMARE_TEST_DATABASE_URL;

if (!databaseUrl) {
  throw new Error("TOPOMARE_TEST_DATABASE_URL is required for integration tests");
}

const issuer = "https://accounts.operator-console.test.invalid/realms/topomare";
const canonicalOrigin = "https://wabpconsole.topomare.de";
const tailscaleOrigin = "https://wa-bot-operator-console.example.ts.net";
const ownerUserId = randomUUID();
const otherUserId = randomUUID();
const ownerIdentityId = randomUUID();
const otherIdentityId = randomUUID();
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

const policy = {
  exactUserId: ownerUserId,
  requiredPermissions: ["app.launch", "operator_console.full"],
} as const;

const webApplications: WebApplicationConfig[] = [
  {
    applicationKey: "operator-console",
    origin: canonicalOrigin,
    oidcClientId: "topomare-operator-console",
    oidcClientSecret: "operator-console-test-secret",
    sessionAuthorization: policy,
  },
  {
    applicationKey: "operator-console",
    origin: tailscaleOrigin,
    oidcClientId: "topomare-operator-console",
    oidcClientSecret: "operator-console-test-secret",
    sessionAuthorization: policy,
  },
];

const pool = new Pool({ connectionString: databaseUrl });
const server = createServer({
  pool,
  catalogPool: pool,
  identityVerifier: {
    verify: async (token) => {
      if (token !== "owner-bearer") throw new Error("invalid test bearer");
      return { issuer, subject: "owner-subject" };
    },
  },
  oidcIssuer: issuer,
  webApplications,
});

async function createUser(input: {
  userId: string;
  identityId: string;
  subject: string;
  displayName: string;
}): Promise<void> {
  await pool.query("INSERT INTO iam.principals (id, kind) VALUES ($1, 'USER')", [input.userId]);
  await pool.query(
    "INSERT INTO iam.users (id, status, display_name) VALUES ($1, 'ACTIVE', $2)",
    [input.userId, input.displayName],
  );
  await pool.query(
    `
      INSERT INTO iam.external_identities (
        id, user_id, provider, provider_namespace, provider_subject, verified_at
      ) VALUES ($1, $2, 'keycloak', $3, $4, clock_timestamp())
    `,
    [input.identityId, input.userId, issuer, input.subject],
  );
}

async function createSession(input: {
  token: string;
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
        $1, $2, $3, $4, 'operator-console', $5,
        clock_timestamp() + interval '30 minutes',
        clock_timestamp() + interval '12 hours'
      )
    `,
    [
      hash(input.token),
      hash(`csrf:${input.token}`),
      input.userId ?? ownerUserId,
      input.identityId ?? ownerIdentityId,
      input.origin ?? canonicalOrigin,
    ],
  );
}

async function sessionRequest(host: string, token: string) {
  return server.inject({
    method: "GET",
    url: "/v1/integrations/operator-console/session",
    headers: {
      host,
      cookie: `__Host-topomare-session=${token}`,
    },
  });
}

beforeAll(async () => {
  await createUser({
    userId: ownerUserId,
    identityId: ownerIdentityId,
    subject: "owner-subject",
    displayName: "Exact Console Owner",
  });
  await createUser({
    userId: otherUserId,
    identityId: otherIdentityId,
    subject: "other-subject",
    displayName: "Not The Console Owner",
  });
  await pool.query(
    `
      UPDATE iam.applications
      SET enabled = true, launch_url = $1
      WHERE key = 'operator-console'
    `,
    [canonicalOrigin],
  );
  await pool.query(
    `
      INSERT INTO iam.role_grants (principal_id, role_id, source, created_by)
      SELECT subject.id, roles.id, 'operator-console-auth-integration', $1
      FROM unnest($2::uuid[]) AS subject(id)
      CROSS JOIN iam.roles AS roles
      WHERE roles.application_key = 'operator-console'
        AND roles.key = 'platform-operator'
    `,
    [ownerUserId, [ownerUserId, otherUserId]],
  );
});

afterAll(async () => {
  await server.close();
  await pool.end();
});

describe("single-owner operator-console session boundary", () => {
  it("projects the exact v1 owner session independently on both host-only origins", async () => {
    const canonicalToken = `console-canonical-${randomUUID()}`;
    const tailscaleToken = `console-tailscale-${randomUUID()}`;
    await createSession({ token: canonicalToken });
    await createSession({ token: tailscaleToken, origin: tailscaleOrigin });

    const canonical = await sessionRequest("wabpconsole.topomare.de", canonicalToken);
    expect(canonical.statusCode).toBe(200);
    expect(canonical.headers["cache-control"]).toBe("no-store");
    expect(canonical.json()).toEqual({
      schemaVersion: 1,
      applicationKey: "operator-console",
      origin: canonicalOrigin,
      topomareUserId: ownerUserId,
      accountStatus: "ACTIVE",
      permissions: { launch: true, full: true },
    });

    const crossOriginReplay = await sessionRequest(
      "wa-bot-operator-console.example.ts.net",
      canonicalToken,
    );
    expect(crossOriginReplay.statusCode).toBe(401);
    expect(
      (
        await pool.query<{ revoked: boolean }>(
          "SELECT revoked_at IS NOT NULL AS revoked FROM iam.web_sessions WHERE session_sha256 = $1",
          [hash(canonicalToken)],
        )
      ).rows[0]?.revoked,
    ).toBe(false);

    const tailscale = await sessionRequest(
      "wa-bot-operator-console.example.ts.net",
      tailscaleToken,
    );
    expect(tailscale.statusCode).toBe(200);
    expect(tailscale.json()).toMatchObject({
      origin: tailscaleOrigin,
      topomareUserId: ownerUserId,
    });

    expect(
      (await sessionRequest("wabpconsole.topomare.de.evil.example", canonicalToken)).statusCode,
    ).toBe(401);
  });

  it("rejects and permanently revokes a fully granted session owned by any other UUID", async () => {
    const token = `console-wrong-owner-${randomUUID()}`;
    await createSession({ token, userId: otherUserId, identityId: otherIdentityId });

    expect((await sessionRequest("wabpconsole.topomare.de", token)).statusCode).toBe(401);
    expect(
      (
        await pool.query<{ reason: string | null }>(
          "SELECT revocation_reason AS reason FROM iam.web_sessions WHERE session_sha256 = $1",
          [hash(token)],
        )
      ).rows[0]?.reason,
    ).toBe("application_authorization_revoked");
    expect(
      (
        await pool.query<{ detail: { applicationKey: string; origin: string; reason: string } }>(
          `
            SELECT detail
            FROM audit.events
            WHERE action = 'iam.session.revoked' AND target_id = $1
          `,
          [hash(token)],
        )
      ).rows[0]?.detail,
    ).toEqual({
      applicationKey: "operator-console",
      origin: canonicalOrigin,
      reason: "application_authorization_revoked",
    });
  });

  it.each(["app.launch", "operator_console.full"])(
    "fails closed and keeps the session revoked after %s access is restored",
    async (permissionKey) => {
      const token = `console-permission-${permissionKey}-${randomUUID()}`;
      await createSession({ token });
      const denied = await pool.query<{ id: string }>(
        `
          INSERT INTO iam.permission_overrides (
            principal_id, application_key, permission_key, effect, source, created_by
          ) VALUES ($1, 'operator-console', $2, 'DENY', $3, $1)
          RETURNING id
        `,
        [ownerUserId, permissionKey, `operator-console-revocation-${permissionKey}-${token}`],
      );

      expect((await sessionRequest("wabpconsole.topomare.de", token)).statusCode).toBe(401);
      await pool.query("DELETE FROM iam.permission_overrides WHERE id = $1", [denied.rows[0]?.id]);
      expect((await sessionRequest("wabpconsole.topomare.de", token)).statusCode).toBe(401);
      expect(
        (
          await pool.query<{ reason: string | null }>(
            "SELECT revocation_reason AS reason FROM iam.web_sessions WHERE session_sha256 = $1",
            [hash(token)],
          )
        ).rows[0]?.reason,
      ).toBe("application_authorization_revoked");
    },
  );

  it("fails closed and keeps the session revoked after account reactivation", async () => {
    const token = `console-suspended-${randomUUID()}`;
    await createSession({ token });
    await pool.query("UPDATE iam.users SET status = 'SUSPENDED' WHERE id = $1", [ownerUserId]);

    expect((await sessionRequest("wabpconsole.topomare.de", token)).statusCode).toBe(401);
    expect(
      (
        await pool.query<{ reason: string | null }>(
          "SELECT revocation_reason AS reason FROM iam.web_sessions WHERE session_sha256 = $1",
          [hash(token)],
        )
      ).rows[0]?.reason,
    ).toBe("application_authorization_revoked");
    await pool.query("UPDATE iam.users SET status = 'ACTIVE' WHERE id = $1", [ownerUserId]);
    expect((await sessionRequest("wabpconsole.topomare.de", token)).statusCode).toBe(401);
    expect(
      (
        await pool.query<{ count: string }>(
          `
            SELECT count(*)::text AS count
            FROM audit.events
            WHERE action = 'iam.session.revoked' AND target_id = $1
          `,
          [hash(token)],
        )
      ).rows[0]?.count,
    ).toBe("1");
  });

  it("requires the host-bound browser session and never accepts a bearer fallback", async () => {
    const response = await server.inject({
      method: "GET",
      url: "/v1/integrations/operator-console/session",
      headers: {
        host: "wabpconsole.topomare.de",
        authorization: "Bearer owner-bearer",
      },
    });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({ error: "browser_session_required" });
  });

  it("rejects any incomplete, extra, or divergent operator-console endpoint set", () => {
    expect(
      () => new WebAuthService(pool, issuer, [webApplications[0]!], 1_800, 43_200),
    ).toThrow(/exactly two browser origins/u);
    expect(
      () =>
        new WebAuthService(
          pool,
          issuer,
          [
            webApplications[0]!,
            { ...webApplications[1]!, origin: "https://console.example.invalid" },
          ],
          1_800,
          43_200,
        ),
    ).toThrow(/canonical and Tailscale origins/u);
    expect(
      () =>
        new WebAuthService(
          pool,
          issuer,
          [
            webApplications[0]!,
            {
              ...webApplications[1]!,
              sessionAuthorization: {
                exactUserId: otherUserId,
                requiredPermissions: ["app.launch", "operator_console.full"],
              },
            },
          ],
          1_800,
          43_200,
        ),
    ).toThrow(/same exact owner UUID/u);
    expect(
      () =>
        new WebAuthService(
          pool,
          issuer,
          [
            webApplications[0]!,
            {
              ...webApplications[1]!,
              sessionAuthorization: {
                exactUserId: ownerUserId,
                requiredPermissions: ["app.launch"],
              },
            },
          ],
          1_800,
          43_200,
        ),
    ).toThrow(/app\.launch, and operator_console\.full/u);
  });
});
