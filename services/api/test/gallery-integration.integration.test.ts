import { createHash, randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer } from "../src/server.js";

const { Pool } = pg;
const databaseUrl = process.env.TOPOMARE_TEST_DATABASE_URL;
if (!databaseUrl) throw new Error("TOPOMARE_TEST_DATABASE_URL is required");

const pool = new Pool({ connectionString: databaseUrl });
const issuer = "https://accounts.gallery-integration.test.invalid/realms/topomare";
const galleryOrigin = "https://gallery.gallery-integration.test.invalid";
const hubOrigin = "https://hub.gallery-integration.test.invalid";
const providerNamespace = `piwigo-gallery-${randomUUID()}`;
const sha256 = (value: string): string =>
  createHash("sha256").update(value, "utf8").digest("hex");

interface BrowserFixture {
  userId: string;
  externalIdentityId: string;
  subject: string;
  sessionToken: string;
  headers: { host: string; cookie: string };
}

async function createBrowserFixture(input: {
  displayName: string;
  piwigoUserId?: number;
  linkNamespace?: string;
  role?: "viewer" | "contributor";
  roleViaGroup?: boolean;
  roleExpired?: boolean;
  denyView?: boolean;
}): Promise<BrowserFixture> {
  const userId = randomUUID();
  const externalIdentityId = randomUUID();
  const subject = `gallery-subject-${randomUUID()}`;
  const sessionToken = `gallery-session-${randomUUID()}`;
  await pool.query("INSERT INTO iam.principals (id, kind) VALUES ($1, 'USER')", [userId]);
  await pool.query(
    "INSERT INTO iam.users (id, status, display_name) VALUES ($1, 'ACTIVE', $2)",
    [userId, input.displayName],
  );
  await pool.query(
    `
      INSERT INTO iam.external_identities (
        id, user_id, provider, provider_namespace, provider_subject, verified_at
      ) VALUES ($1, $2, 'keycloak', $3, $4, clock_timestamp())
    `,
    [externalIdentityId, userId, issuer, subject],
  );
  await pool.query(
    `
      INSERT INTO iam.web_sessions (
        session_sha256, csrf_sha256, user_id, external_identity_id,
        application_key, request_origin, idle_expires_at, absolute_expires_at
      ) VALUES (
        $1, $2, $3, $4, 'gallery', $5,
        clock_timestamp() + interval '30 minutes',
        clock_timestamp() + interval '12 hours'
      )
    `,
    [sha256(sessionToken), sha256(`csrf-${sessionToken}`), userId, externalIdentityId, galleryOrigin],
  );

  if (input.piwigoUserId !== undefined) {
    const audit = await pool.query<{ id: string }>(
      `
        INSERT INTO audit.events (
          actor_service, action, target_type, target_id, detail
        ) VALUES (
          'gallery-integration-test', 'iam.piwigo_link.verified',
          'iam.piwigo_user_link', $1, '{}'::jsonb
        )
        RETURNING id::text AS id
      `,
      [`${input.linkNamespace ?? providerNamespace}:${input.piwigoUserId}`],
    );
    await pool.query(
      `
        INSERT INTO iam.piwigo_user_links (
          provider_namespace, provider_subject, user_id, provenance,
          ledger_content_sha256, created_audit_event_id
        ) VALUES ($1, $2, $3, 'VERIFIED', NULL, $4::bigint)
      `,
      [
        input.linkNamespace ?? providerNamespace,
        input.piwigoUserId,
        userId,
        audit.rows[0]!.id,
      ],
    );
  }

  if (input.role) {
    let principalId = userId;
    if (input.roleViaGroup) {
      principalId = randomUUID();
      await pool.query("INSERT INTO iam.principals (id, kind) VALUES ($1, 'GROUP')", [principalId]);
      await pool.query(
        "INSERT INTO iam.groups (id, key, label) VALUES ($1, $2, $3)",
        [principalId, `gallery-test-${randomUUID()}`, "Gallery integration group"],
      );
      await pool.query(
        "INSERT INTO iam.group_memberships (group_id, user_id) VALUES ($1, $2)",
        [principalId, userId],
      );
    }
    await pool.query(
      `
        INSERT INTO iam.role_grants (
          principal_id, role_id, source, expires_at, created_by
        )
        SELECT $1, roles.id, $2,
               CASE WHEN $3::boolean THEN clock_timestamp() - interval '1 second' ELSE NULL END,
               $4
        FROM iam.roles AS roles
        WHERE roles.application_key = 'gallery' AND roles.key = $5
      `,
      [principalId, `gallery-test-${randomUUID()}`, input.roleExpired ?? false, userId, input.role],
    );
  }
  if (input.denyView) {
    await pool.query(
      `
        INSERT INTO iam.permission_overrides (
          principal_id, application_key, permission_key, effect, source, created_by
        ) VALUES ($1, 'gallery', 'gallery.view', 'DENY', $2, $1)
      `,
      [userId, `gallery-test-deny-${randomUUID()}`],
    );
  }

  return {
    userId,
    externalIdentityId,
    subject,
    sessionToken,
    headers: {
      host: new URL(galleryOrigin).host,
      cookie: `__Host-topomare-session=${sessionToken}`,
    },
  };
}

let allowed: BrowserFixture;
let denied: BrowserFixture;
let expired: BrowserFixture;
let missing: BrowserFixture;
let wrongNamespace: BrowserFixture;
let wrongApplicationHeaders: { host: string; cookie: string };

beforeAll(async () => {
  await pool.query("UPDATE iam.applications SET enabled = true WHERE key = 'gallery'");
  allowed = await createBrowserFixture({
    displayName: "Gallery Group Contributor",
    piwigoUserId: 810001,
    role: "contributor",
    roleViaGroup: true,
  });
  const hubSessionToken = `hub-session-${randomUUID()}`;
  await pool.query(
    `
      INSERT INTO iam.web_sessions (
        session_sha256, csrf_sha256, user_id, external_identity_id,
        application_key, request_origin, idle_expires_at, absolute_expires_at
      ) VALUES (
        $1, $2, $3, $4, 'hub', $5,
        clock_timestamp() + interval '30 minutes',
        clock_timestamp() + interval '12 hours'
      )
    `,
    [
      sha256(hubSessionToken),
      sha256(`csrf-${hubSessionToken}`),
      allowed.userId,
      allowed.externalIdentityId,
      hubOrigin,
    ],
  );
  wrongApplicationHeaders = {
    host: new URL(hubOrigin).host,
    cookie: `__Host-topomare-session=${hubSessionToken}`,
  };
  denied = await createBrowserFixture({
    displayName: "Explicitly Denied Viewer",
    piwigoUserId: 810002,
    role: "viewer",
    denyView: true,
  });
  expired = await createBrowserFixture({
    displayName: "Expired Viewer",
    piwigoUserId: 810003,
    role: "viewer",
    roleExpired: true,
  });
  missing = await createBrowserFixture({
    displayName: "Missing Projection Viewer",
    role: "viewer",
  });
  wrongNamespace = await createBrowserFixture({
    displayName: "Wrong Namespace Viewer",
    piwigoUserId: 810004,
    linkNamespace: `${providerNamespace}-other`,
    role: "viewer",
  });
});

afterAll(async () => {
  await pool.end();
});

function configuredServer() {
  return createServer({
    pool,
    catalogPool: pool,
    identityVerifier: {
      verify: async (token) => {
        if (token === allowed.subject) return { issuer, subject: allowed.subject };
        throw new Error("invalid bearer token");
      },
    },
    oidcIssuer: issuer,
    piwigoProviderNamespace: providerNamespace,
    webApplications: [
      {
        applicationKey: "gallery",
        origin: galleryOrigin,
        oidcClientId: "topomare-gallery",
        oidcClientSecret: "not-used-in-this-test",
      },
      {
        applicationKey: "hub",
        origin: hubOrigin,
        oidcClientId: "topomare-hub",
        oidcClientSecret: "not-used-in-this-test",
      },
    ],
  });
}

describe("Piwigo browser session projection", () => {
  it("projects group-derived launch/view/upload with an exact immutable link", async () => {
    const server = configuredServer();
    try {
      const response = await server.inject({
        method: "GET",
        url: "/v1/integrations/piwigo/session-projection",
        headers: allowed.headers,
      });
      expect(response.statusCode).toBe(200);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.json()).toEqual({
        schemaVersion: 1,
        topomareUserId: allowed.userId,
        displayName: "Gallery Group Contributor",
        piwigoProviderNamespace: providerNamespace,
        piwigoUserId: 810001,
        accountStatus: "ACTIVE",
        permissions: { launch: true, view: true, upload: true, admin: false },
      });
    } finally {
      await server.close();
    }
  });

  it("honors explicit deny and expiry through AccessService", async () => {
    const server = configuredServer();
    try {
      const explicitlyDenied = await server.inject({
        method: "GET",
        url: "/v1/integrations/piwigo/session-projection",
        headers: denied.headers,
      });
      expect(explicitlyDenied.statusCode).toBe(403);
      expect(explicitlyDenied.headers["cache-control"]).toBe("no-store");
      expect(explicitlyDenied.json()).toEqual({
        error: "gallery_access_denied",
        requiredPermission: "gallery.view",
        reason: "EXPLICIT_DENY",
      });

      const expiredGrant = await server.inject({
        method: "GET",
        url: "/v1/integrations/piwigo/session-projection",
        headers: expired.headers,
      });
      expect(expiredGrant.statusCode).toBe(403);
      expect(expiredGrant.json()).toEqual({
        error: "gallery_access_denied",
        requiredPermission: "app.launch",
        reason: "DEFAULT_DENY",
      });
    } finally {
      await server.close();
    }
  });

  it("fails closed for missing/wrong-namespace links and non-gallery authentication", async () => {
    const server = configuredServer();
    try {
      for (const fixture of [missing, wrongNamespace]) {
        const response = await server.inject({
          method: "GET",
          url: "/v1/integrations/piwigo/session-projection",
          headers: fixture.headers,
        });
        expect(response.statusCode).toBe(409);
        expect(response.json()).toEqual({ error: "piwigo_projection_unavailable" });
      }

      const absentSession = await server.inject({
        method: "GET",
        url: "/v1/integrations/piwigo/session-projection",
        headers: { host: new URL(galleryOrigin).host },
      });
      expect(absentSession.statusCode).toBe(401);
      expect(absentSession.headers["cache-control"]).toBe("no-store");

      const wrongHost = await server.inject({
        method: "GET",
        url: "/v1/integrations/piwigo/session-projection",
        headers: {
          host: "gallery.gallery-integration.test.invalid.evil.example",
          cookie: allowed.headers.cookie,
        },
      });
      expect(wrongHost.statusCode).toBe(401);

      const bearer = await server.inject({
        method: "GET",
        url: "/v1/integrations/piwigo/session-projection",
        headers: {
          host: new URL(galleryOrigin).host,
          authorization: `Bearer ${allowed.subject}`,
        },
      });
      expect(bearer.statusCode).toBe(403);
      expect(bearer.json()).toEqual({ error: "browser_session_required" });

      const wrongApplication = await server.inject({
        method: "GET",
        url: "/v1/integrations/piwigo/session-projection",
        headers: wrongApplicationHeaders,
      });
      expect(wrongApplication.statusCode).toBe(403);
      expect(wrongApplication.headers["cache-control"]).toBe("no-store");
      expect(wrongApplication.json()).toEqual({ error: "gallery_session_required" });

      const unavailableServiceAuthorization = await server.inject({
        method: "POST",
        url: "/v1/integrations/piwigo/authorize-subject",
      });
      expect(unavailableServiceAuthorization.statusCode).toBe(404);
    } finally {
      await server.close();
    }
  });

  it("keeps the route absent without the paired gallery configuration", async () => {
    expect(() => createServer({
      pool,
      catalogPool: pool,
      identityVerifier: { verify: async () => Promise.reject(new Error("unused")) },
      piwigoProviderNamespace: providerNamespace,
    })).toThrow(/requires a Gallery browser or service integration/u);

    const server = createServer({
      pool,
      catalogPool: pool,
      identityVerifier: { verify: async () => Promise.reject(new Error("unused")) },
    });
    try {
      const response = await server.inject({
        method: "GET",
        url: "/v1/integrations/piwigo/session-projection",
      });
      expect(response.statusCode).toBe(404);
    } finally {
      await server.close();
    }
  });
});
