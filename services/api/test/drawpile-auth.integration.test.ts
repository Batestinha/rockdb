import { createHash, generateKeyPairSync, randomUUID, verify } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  DrawpileExternalAuthError,
  DrawpileExternalAuthService,
  DrawpileTokenSigner,
} from "../src/drawpile-auth-service.js";
import { DrawpileIdentityProvisioningService } from "../src/drawpile-identity-provisioning-service.js";
import { createServer } from "../src/server.js";
import type { DatabasePool } from "../src/database.js";

const { Pool } = pg;
const databaseUrl = process.env.TOPOMARE_TEST_DATABASE_URL;
if (!databaseUrl) {
  throw new Error("TOPOMARE_TEST_DATABASE_URL is required for integration tests");
}

const pool = new Pool({ connectionString: databaseUrl });
const allowedUserId = randomUUID();
const allowedExternalIdentityId = randomUUID();
const deniedUserId = randomUUID();
const inactiveUserId = randomUUID();
const unprovisionedUserId = randomUUID();
let allowedAlias = "";
let deniedAlias = "";
let inactiveAlias = "";
const runId = randomUUID();
const allowedSubject = `drawpile-allowed-${runId}`;
const deniedSubject = `drawpile-denied-${runId}`;
const inactiveSubject = `drawpile-inactive-${runId}`;
const unprovisionedSubject = `drawpile-unprovisioned-${runId}`;
const issuer = "https://accounts.drawpile-auth.test.invalid/realms/topomare";
const group = "topomare-rockdev";
const rockdevOrigin = "https://rockdev.topomare.de";
const externalAuthOrigin = "https://rockdevdraw.topomare.de";
const nonce = "c0ffee";
const issuedAtMs = 1_786_846_400_000;
const keyPair = generateKeyPairSync("ed25519");
const signer = new DrawpileTokenSigner(keyPair.privateKey, "drawpile-test-key-1");
const publicJwk = keyPair.publicKey.export({ format: "jwk" });
if (typeof publicJwk.x !== "string") throw new Error("test Ed25519 key has no public x value");
const expectedPublicKeySha256 = createHash("sha256")
  .update(Buffer.from(publicJwk.x, "base64url"))
  .digest("hex");
const auth = new DrawpileExternalAuthService(
  pool,
  signer,
  { group, origin: externalAuthOrigin },
  () => issuedAtMs,
);

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

async function createUser(
  id: string,
  status: "ACTIVE" | "SUSPENDED",
  subject: string,
  externalIdentityId = randomUUID(),
) {
  await pool.query("INSERT INTO iam.principals (id, kind) VALUES ($1, 'USER')", [id]);
  await pool.query(
    "INSERT INTO iam.users (id, status, display_name) VALUES ($1, $2, $3)",
    [id, status, `Drawpile ${subject}`],
  );
  await pool.query(
    `
      INSERT INTO iam.external_identities (
        id, user_id, provider, provider_namespace, provider_subject, verified_at
      ) VALUES ($1, $2, 'keycloak', $3, $4, clock_timestamp())
    `,
    [externalIdentityId, id, issuer, subject],
  );
}

beforeAll(async () => {
  await createUser(allowedUserId, "ACTIVE", allowedSubject, allowedExternalIdentityId);
  await createUser(deniedUserId, "ACTIVE", deniedSubject);
  await createUser(inactiveUserId, "SUSPENDED", inactiveSubject);
  await createUser(unprovisionedUserId, "ACTIVE", unprovisionedSubject);
  await pool.query("UPDATE iam.applications SET enabled = true WHERE key = 'rockdev'");
  await pool.query(
    `
      INSERT INTO iam.role_grants (principal_id, role_id, source, created_by)
      SELECT users.id, roles.id, 'drawpile-auth-integration', $1
      FROM iam.users AS users
      CROSS JOIN iam.roles AS roles
      WHERE users.id = ANY($2::uuid[])
        AND roles.application_key = 'rockdev'
        AND roles.key = 'contributor'
    `,
    [allowedUserId, [allowedUserId, deniedUserId, unprovisionedUserId]],
  );
  await pool.query(
    `
      INSERT INTO iam.role_grants (principal_id, role_id, source, created_by)
      SELECT $1, roles.id, 'drawpile-provisioning-integration', $1
      FROM iam.roles AS roles
      WHERE roles.application_key = 'rockdev' AND roles.key = 'admin'
    `,
    [allowedUserId],
  );
  const aliases = await pool.query<{ user_id: string; alias: string }>(
    `
      SELECT requested.user_id::text,
             rockdev.provision_drawpile_identity_alias(requested.user_id, $1::uuid) AS alias
      FROM unnest($2::uuid[]) WITH ORDINALITY AS requested(user_id, position)
      ORDER BY requested.position
    `,
    [allowedUserId, [allowedUserId, deniedUserId, inactiveUserId]],
  );
  const [allowedRow, deniedRow, inactiveRow] = aliases.rows;
  if (!allowedRow || !deniedRow || !inactiveRow) {
    throw new Error("Drawpile identity fixture provisioning returned no alias");
  }
  allowedAlias = allowedRow.alias;
  deniedAlias = deniedRow.alias;
  inactiveAlias = inactiveRow.alias;
  await pool.query(
    `
      INSERT INTO iam.permission_overrides (
        principal_id, application_key, permission_key, effect, source, created_by
      ) VALUES (
        $1, 'rockdev', 'rockdev.topo.draw', 'DENY', 'drawpile-auth-integration', $2
      )
    `,
    [deniedUserId, allowedUserId],
  );
});

afterAll(async () => {
  await pool.end();
});

describe("Drawpile external authentication", () => {
  it("issues a nonce-bound WEB-only Ed25519 token for an entitled user", async () => {
    expect(signer.publicKeySha256).toBe(expectedPublicKeySha256);
    const username = allowedAlias;
    const response = await auth.authenticate(allowedUserId, { username, nonce, group });
    expect(response.status).toBe("auth");
    if (response.status !== "auth") throw new Error("expected an auth response");

    const [version, encodedPayload, encodedSignature, extra] = response.token.split(".");
    expect(version).toBe("1");
    expect(extra).toBeUndefined();
    const payload = JSON.parse(Buffer.from(encodedPayload!, "base64").toString("utf8"));
    expect(payload).toEqual({
      flags: ["WEB"],
      group,
      iat: Math.floor(issuedAtMs / 1_000),
      nonce,
      uid: allowedUserId,
      username,
    });
    const signature = Buffer.from(encodedSignature!, "base64");
    expect(signature).toHaveLength(64);
    expect(
      verify(
        null,
        Buffer.from(`${version}.${encodedPayload}`, "utf8"),
        keyPair.publicKey,
        signature,
      ),
    ).toBe(true);

    const audit = await pool.query<{ detail: unknown }>(
      `
        SELECT detail
        FROM audit.events
        WHERE actor_user_id = $1 AND action = 'drawpile.external_auth.issued'
        ORDER BY id DESC
        LIMIT 1
      `,
      [allowedUserId],
    );
    expect(audit.rows[0]?.detail).toMatchObject({
      status: "auth",
      reason: "ALLOWED",
      group,
      keyId: "drawpile-test-key-1",
    });
    expect(JSON.stringify(audit.rows[0]?.detail)).not.toContain(nonce);
  });

  it("fails closed for identity mismatch, deny-wins, and inactive accounts", async () => {
    await expect(
      auth.authenticate(allowedUserId, {
        username: deniedAlias,
        nonce,
        group,
      }),
    ).rejects.toMatchObject<Partial<DrawpileExternalAuthError>>({ code: "invalid_request" });
    const invalidAudit = await pool.query<{ detail: { reason?: string } }>(
      `
        SELECT detail
        FROM audit.events
        WHERE actor_user_id = $1 AND action = 'drawpile.external_auth.denied'
        ORDER BY id DESC
        LIMIT 1
      `,
      [allowedUserId],
    );
    expect(invalidAudit.rows[0]?.detail.reason).toBe("IDENTITY_OR_GROUP_MISMATCH");

    expect(
      await auth.authenticate(deniedUserId, {
        username: deniedAlias,
        nonce,
        group,
      }),
    ).toEqual({ status: "outgroup", ingroup: group });
    expect(
      await auth.authenticate(inactiveUserId, {
        username: inactiveAlias,
        nonce,
        group,
      }),
    ).toEqual({ status: "banned" });
    await expect(auth.identity(unprovisionedUserId)).rejects.toMatchObject({
      code: "access_denied",
    });
    const identityAudit = await pool.query<{ action: string; detail: unknown }>(
      `
        SELECT action, detail
        FROM audit.events
        WHERE actor_user_id = $1 AND action = 'drawpile.identity.access_denied'
        ORDER BY id DESC
        LIMIT 1
      `,
      [unprovisionedUserId],
    );
    expect(identityAudit.rows[0]).toMatchObject({
      action: "drawpile.identity.access_denied",
      detail: {
        phase: "IDENTITY_PREFLIGHT",
        reason: "IDENTITY_ALIAS_MISSING",
        group,
      },
    });
  });

  it("exposes no route when disabled and rejects generic bearer authentication", async () => {
    expect(() =>
      createServer({
        pool,
        catalogPool: pool,
        drawpileExternalAuth: auth,
        identityVerifier: { verify: async () => ({ issuer, subject: allowedSubject }) },
        oidcIssuer: issuer,
        webApplications: [
          {
            applicationKey: "rockdev",
            origin: "https://wrong-rockdev-origin.test.invalid",
            oidcClientId: "wrong-origin-test",
            oidcClientSecret: "not-used-in-this-test",
          },
        ],
      }),
    ).toThrow("exact Rockdev Drawpile origin");

    const server = createServer({
      pool,
      catalogPool: pool,
      drawpileExternalAuth: auth,
      identityVerifier: {
        verify: async (token) => {
          if (token === allowedSubject) {
            return { issuer, subject: allowedSubject };
          }
          throw new Error("invalid token");
        },
      },
    });
    const unconfigured = createServer({
      pool,
      catalogPool: pool,
      identityVerifier: { verify: async () => ({ issuer, subject: allowedSubject }) },
    });
    try {
      const missingContract = await unconfigured.inject({
        method: "GET",
        url: "/v1/drawpile/auth/contract",
      });
      expect(missingContract.statusCode).toBe(404);
      const missingIdentity = await unconfigured.inject({
        method: "GET",
        url: "/v1/drawpile/identity",
        headers: { authorization: `Bearer ${allowedSubject}` },
      });
      expect(missingIdentity.statusCode).toBe(404);

      const contract = await server.inject({
        method: "GET",
        url: "/v1/drawpile/auth/contract",
      });
      expect(contract.statusCode).toBe(200);
      expect(contract.headers["cache-control"]).toBe("no-store");
      expect(contract.json()).toEqual({
        schemaVersion: 1,
        service: "topomare-drawpile-extauth",
        route: "/v1/drawpile/auth",
        origin: externalAuthOrigin,
        group,
        keyId: "drawpile-test-key-1",
        publicKeySha256: signer.publicKeySha256,
        credentialMode: "same-origin-session",
        csrfProtected: true,
        tokenVersion: 1,
        tokenFlags: ["WEB"],
        requestFields: ["username", "nonce", "group"],
      });

      const missing = await unconfigured.inject({
        method: "POST",
        url: "/v1/drawpile/auth",
        headers: { authorization: `Bearer ${allowedSubject}` },
        payload: {
          username: allowedAlias,
          nonce,
          group,
        },
      });
      expect(missing.statusCode).toBe(404);

      const bearerAttempt = await server.inject({
        method: "POST",
        url: "/v1/drawpile/auth",
        headers: { authorization: `Bearer ${allowedSubject}` },
        payload: {
          username: allowedAlias,
          nonce,
          group,
        },
      });
      expect(bearerAttempt.statusCode).toBe(403);
      expect(bearerAttempt.json()).toEqual({ error: "browser_session_required" });
      const bearerIdentityAttempt = await server.inject({
        method: "GET",
        url: "/v1/drawpile/identity",
        headers: { authorization: `Bearer ${allowedSubject}` },
      });
      expect(bearerIdentityAttempt.statusCode).toBe(403);
      expect(bearerIdentityAttempt.json()).toEqual({ error: "browser_session_required" });
      const bearerSessionAttempt = await server.inject({
        method: "GET",
        url: "/v1/auth/session",
        headers: { authorization: `Bearer ${allowedSubject}` },
      });
      expect(bearerSessionAttempt.statusCode).toBe(403);
      expect(bearerSessionAttempt.json()).toEqual({ error: "browser_session_required" });
    } finally {
      await server.close();
      await unconfigured.close();
    }
  });

  it("requires the Rockdev host, browser session, exact Origin, and CSRF proof", async () => {
    const sessionToken = `drawpile-session-${runId}`;
    const csrfToken = `drawpile-csrf-${runId}`;
    const catalogSessionToken = `drawpile-catalog-session-${runId}`;
    const catalogCsrfToken = `drawpile-catalog-csrf-${runId}`;
    const origin = externalAuthOrigin;
    const catalogOrigin = "https://catalog.drawpile-auth.test.invalid";
    await pool.query(
      `
        INSERT INTO iam.web_sessions (
          session_sha256, csrf_sha256, user_id, external_identity_id,
          application_key, request_origin, idle_expires_at, absolute_expires_at
        ) VALUES (
          $1, $2, $3, $4, 'rockdev', $5,
          clock_timestamp() + interval '30 minutes',
          clock_timestamp() + interval '12 hours'
        ), (
          $6, $7, $3, $4, 'catalog', $8,
          clock_timestamp() + interval '30 minutes',
          clock_timestamp() + interval '12 hours'
        )
      `,
      [
        sha256(sessionToken),
        sha256(csrfToken),
        allowedUserId,
        allowedExternalIdentityId,
        origin,
        sha256(catalogSessionToken),
        sha256(catalogCsrfToken),
        catalogOrigin,
      ],
    );
    const server = createServer({
      pool,
      catalogPool: pool,
      drawpileExternalAuth: auth,
      identityVerifier: { verify: async () => Promise.reject(new Error("unused")) },
      oidcIssuer: issuer,
      webApplications: [
        {
          applicationKey: "rockdev",
          origin: rockdevOrigin,
          oidcClientId: "topomare-rockdev",
          oidcClientSecret: "not-used-in-this-test",
        },
        {
          applicationKey: "rockdev",
          origin,
          oidcClientId: "topomare-rockdev",
          oidcClientSecret: "not-used-in-this-test",
        },
        {
          applicationKey: "catalog",
          origin: catalogOrigin,
          oidcClientId: "topomare-catalog",
          oidcClientSecret: "not-used-in-this-test",
        },
      ],
    });
    const payload = {
      username: allowedAlias,
      nonce,
      group,
    };
    const baseHeaders = {
      host: "rockdevdraw.topomare.de",
      cookie: `__Host-topomare-session=${sessionToken}; __Host-topomare-csrf=${csrfToken}`,
      "x-topomare-csrf": csrfToken,
    };
    const catalogHeaders = {
      host: "catalog.drawpile-auth.test.invalid",
      cookie: `__Host-topomare-session=${catalogSessionToken}; __Host-topomare-csrf=${catalogCsrfToken}`,
      "x-topomare-csrf": catalogCsrfToken,
      origin: catalogOrigin,
    };

    try {
      const identity = await server.inject({
        method: "GET",
        url: "/v1/drawpile/identity",
        headers: baseHeaders,
      });
      expect(identity.statusCode).toBe(200);
      expect(identity.headers["cache-control"]).toBe("no-store");
      expect(identity.json()).toEqual({ username: allowedAlias });

      const crossHostCookie = await server.inject({
        method: "GET",
        url: "/v1/drawpile/identity",
        headers: { ...baseHeaders, host: "rockdev.topomare.de" },
      });
      expect(crossHostCookie.statusCode).toBe(401);
      expect(crossHostCookie.json()).toEqual({ error: "authentication_required" });

      const catalogIdentity = await server.inject({
        method: "GET",
        url: "/v1/drawpile/identity",
        headers: catalogHeaders,
      });
      expect(catalogIdentity.statusCode).toBe(403);
      expect(catalogIdentity.headers["cache-control"]).toBe("no-store");
      expect(catalogIdentity.json()).toEqual({ error: "rockdev_session_required" });
      const catalogAuth = await server.inject({
        method: "POST",
        url: "/v1/drawpile/auth",
        headers: catalogHeaders,
        payload,
      });
      expect(catalogAuth.statusCode).toBe(403);
      expect(catalogAuth.headers["cache-control"]).toBe("no-store");
      expect(catalogAuth.json()).toEqual({ error: "rockdev_session_required" });

      const passwordFallback = await server.inject({
        method: "POST",
        url: "/v1/drawpile/auth",
        headers: { ...baseHeaders, origin },
        payload: { ...payload, password: "must-never-be-accepted" },
      });
      expect(passwordFallback.statusCode).toBe(400);
      expect(passwordFallback.headers["cache-control"]).toBe("no-store");
      expect(passwordFallback.json()).toEqual({ error: "invalid_request" });
      const invalidRequestAudit = await pool.query<{ detail: { reason?: string } }>(
        `
          SELECT detail
          FROM audit.events
          WHERE actor_user_id = $1 AND action = 'drawpile.external_auth.denied'
          ORDER BY id DESC
          LIMIT 1
        `,
        [allowedUserId],
      );
      expect(invalidRequestAudit.rows[0]?.detail.reason).toBe("INVALID_REQUEST_SCHEMA");

      const missingOrigin = await server.inject({
        method: "POST",
        url: "/v1/drawpile/auth",
        headers: baseHeaders,
        payload,
      });
      expect(missingOrigin.statusCode).toBe(403);
      expect(missingOrigin.headers["cache-control"]).toBe("no-store");
      expect(missingOrigin.json()).toEqual({ error: "origin_validation_failed" });

      const wrongHost = await server.inject({
        method: "POST",
        url: "/v1/drawpile/auth",
        headers: { ...baseHeaders, host: "catalog.drawpile-auth.test.invalid", origin },
        payload,
      });
      expect(wrongHost.statusCode).toBe(401);

      const issued = await server.inject({
        method: "POST",
        url: "/v1/drawpile/auth",
        headers: { ...baseHeaders, origin },
        payload,
      });
      expect(issued.statusCode).toBe(200);
      expect(issued.headers["cache-control"]).toBe("no-store");
      expect(issued.json()).toMatchObject({ status: "auth" });

      const launchDeny = await pool.query<{ id: string }>(
        `
          INSERT INTO iam.permission_overrides (
            principal_id, application_key, permission_key, effect, source, created_by
          ) VALUES (
            $1, 'rockdev', 'app.launch', 'DENY', 'drawpile-entry-test', $1
          )
          RETURNING id
        `,
        [allowedUserId],
      );
      try {
        const deniedEntry = await server.inject({
          method: "GET",
          url: "/v1/auth/session",
          headers: baseHeaders,
        });
        expect(deniedEntry.statusCode).toBe(403);
        expect(deniedEntry.json()).toEqual({
          error: "application_access_denied",
          reason: "EXPLICIT_DENY",
        });
        const entryAudit = await pool.query<{ action: string; detail: unknown }>(
          `
            SELECT action, detail
            FROM audit.events
            WHERE actor_user_id = $1
              AND action = 'iam.application.entry_denied'
              AND target_id = 'rockdev'
            ORDER BY id DESC
            LIMIT 1
          `,
          [allowedUserId],
        );
        expect(entryAudit.rows[0]).toMatchObject({
          action: "iam.application.entry_denied",
          detail: { reason: "EXPLICIT_DENY" },
        });
      } finally {
        await pool.query("DELETE FROM iam.permission_overrides WHERE id = $1", [
          launchDeny.rows[0]?.id,
        ]);
      }
    } finally {
      await server.close();
    }
  });

  it("audits a signing failure without persisting a token or nonce", async () => {
    const failingSigner = new DrawpileTokenSigner(keyPair.privateKey, "drawpile-failing-key");
    vi.spyOn(failingSigner, "sign").mockImplementation(() => {
      throw new Error("simulated signing failure");
    });
    const failingAuth = new DrawpileExternalAuthService(
      pool,
      failingSigner,
      { group, origin: externalAuthOrigin },
      () => issuedAtMs,
    );

    await expect(
      failingAuth.authenticate(allowedUserId, {
        username: allowedAlias,
        nonce,
        group,
      }),
    ).rejects.toMatchObject<Partial<DrawpileExternalAuthError>>({ code: "signing_failed" });
    const audit = await pool.query<{ detail: unknown }>(
      `
        SELECT detail
        FROM audit.events
        WHERE actor_user_id = $1 AND action = 'drawpile.external_auth.denied'
        ORDER BY id DESC
        LIMIT 1
      `,
      [allowedUserId],
    );
    expect(audit.rows[0]?.detail).toMatchObject({
      status: "signing_failed",
      reason: "SIGNING_FAILED",
      keyId: "drawpile-failing-key",
    });
    expect(JSON.stringify(audit.rows[0]?.detail)).not.toContain(nonce);
  });

  it("requires app launch and stops issuing after either deny-wins revocation", async () => {
    const launchOverride = await pool.query<{ id: string }>(
      `
        INSERT INTO iam.permission_overrides (
          principal_id, application_key, permission_key, effect, source, created_by
        ) VALUES (
          $1, 'rockdev', 'app.launch', 'DENY', 'drawpile-launch-revocation-test', $1
        )
        RETURNING id
      `,
      [allowedUserId],
    );
    try {
      await expect(
        auth.authenticate(allowedUserId, {
          username: allowedAlias,
          nonce,
          group,
        }),
      ).resolves.toEqual({ status: "outgroup", ingroup: group });
      await expect(auth.identity(allowedUserId)).rejects.toMatchObject({ code: "access_denied" });
    } finally {
      await pool.query("DELETE FROM iam.permission_overrides WHERE id = $1", [
        launchOverride.rows[0]?.id,
      ]);
    }

    const override = await pool.query<{ id: string }>(
      `
        INSERT INTO iam.permission_overrides (
          principal_id, application_key, permission_key, effect, source, created_by
        ) VALUES (
          $1, 'rockdev', 'rockdev.topo.draw', 'DENY', 'drawpile-revocation-test', $1
        )
        RETURNING id
      `,
      [allowedUserId],
    );
    try {
      await expect(
        auth.authenticate(allowedUserId, {
          username: allowedAlias,
          nonce,
          group,
        }),
      ).resolves.toEqual({ status: "outgroup", ingroup: group });
    } finally {
      await pool.query("DELETE FROM iam.permission_overrides WHERE id = $1", [
        override.rows[0]?.id,
      ]);
    }
  });

  it("provisions every eligible missing alias atomically and passes the completeness gate", async () => {
    const provisioning = new DrawpileIdentityProvisioningService(pool);
    const before = await provisioning.inspect();
    expect(before.missingUserIds).toContain(unprovisionedUserId);

    const isolatedClient = await pool.connect();
    try {
      await isolatedClient.query("BEGIN");
      await isolatedClient.query(
        "UPDATE iam.applications SET enabled = false WHERE key = 'rockdev'",
      );
      const isolatedPool = {
        query: isolatedClient.query.bind(isolatedClient),
      } as unknown as DatabasePool;
      await expect(
        new DrawpileIdentityProvisioningService(isolatedPool).inspect(),
      ).resolves.toMatchObject({
        eligibleCount: 0,
        missingUserIds: [],
      });
    } finally {
      await isolatedClient.query("ROLLBACK");
      isolatedClient.release();
    }

    await expect(provisioning.provisionEligible(deniedUserId)).rejects.toThrow(
      "lacks effective rockdev.admin permission",
    );

    const concurrent = await Promise.all([
      provisioning.provisionEligible(allowedUserId),
      provisioning.provisionEligible(allowedUserId),
    ]);
    expect(concurrent.every((report) => report.missingUserIds.length === 0)).toBe(true);
    expect(
      concurrent
        .flatMap((report) => report.created)
        .filter((identity) => identity.userId === unprovisionedUserId),
    ).toEqual([
      {
        userId: unprovisionedUserId,
        alias: expect.stringMatching(/^tm_[0-9a-f]{19}$/u),
      },
    ]);
    await expect(provisioning.assertComplete()).resolves.toMatchObject({
      missingUserIds: [],
    });

    const replay = await provisioning.provisionEligible(allowedUserId);
    expect(replay.created).toEqual([]);
    const perIdentityAudit = await pool.query<{ count: string }>(
      `
        SELECT count(*)::text AS count
        FROM audit.events
        WHERE action = 'drawpile.identity.provisioned'
          AND target_id = $1
      `,
      [unprovisionedUserId],
    );
    expect(perIdentityAudit.rows[0]?.count).toBe("1");
    const batchAudits = await pool.query<{ count: string }>(
      `
        SELECT count(*)::text AS count
        FROM audit.events
        WHERE actor_user_id = $1
          AND action = 'drawpile.identity.provisioning_batch'
      `,
      [allowedUserId],
    );
    expect(Number(batchAudits.rows[0]?.count)).toBeGreaterThanOrEqual(2);
  });
});
