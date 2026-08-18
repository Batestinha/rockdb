import { createHash, generateKeyPairSync, randomUUID } from "node:crypto";
import { SignJWT, createLocalJWKSet, exportJWK, type JWTPayload } from "jose";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OidcServiceIdentityVerifier } from "../src/auth.js";
import { createServer } from "../src/server.js";

const { Pool } = pg;
const databaseUrl = process.env.TOPOMARE_TEST_DATABASE_URL;
if (!databaseUrl) throw new Error("TOPOMARE_TEST_DATABASE_URL is required");

const pool = new Pool({ connectionString: databaseUrl });
const issuer = "https://accounts.piwigo-service.test.invalid/realms/topomare";
const audience = "topomare-api";
const serviceClientId = "topomare-wabp-gallery-service";
const wabpProviderNamespace = `wabp-service-${randomUUID()}`;
const piwigoProviderNamespace = `piwigo-service-${randomUUID()}`;
const galleryOrigin = "https://gallery.piwigo-service.test.invalid";
const keyPair = generateKeyPairSync("rsa", { modulusLength: 2048 });
const sha256 = (value: string): string =>
  createHash("sha256").update(value, "utf8").digest("hex");

interface SubjectFixture {
  userId: string;
  wabpIdentityId: string;
  piwigoUserId?: number;
}

let serviceVerifier: OidcServiceIdentityVerifier;
let serviceToken: string;
let allowed: SubjectFixture;
let viewer: SubjectFixture;
let noLaunch: SubjectFixture;
let inactive: SubjectFixture;
let missingPiwigo: SubjectFixture;
let explicitlyDenied: SubjectFixture;
let expiredViewer: SubjectFixture;
let browserSessionCookie: string;

async function token(
  claims: JWTPayload,
  input: { tokenIssuer?: string; tokenAudience?: string | string[] } = {},
): Promise<string> {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "RS256", kid: "piwigo-service-test" })
    .setIssuer(input.tokenIssuer ?? issuer)
    .setAudience(input.tokenAudience ?? audience)
    .setSubject("opaque-keycloak-service-account-subject")
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(keyPair.privateKey);
}

async function identityAudit(targetId: string): Promise<string> {
  const result = await pool.query<{ id: string }>(
    `
      INSERT INTO audit.events (actor_service, action, target_type, target_id, detail)
      VALUES (
        'piwigo-subject-authorization-integration-test',
        'iam.identity_link.verified',
        'iam.identity_link',
        $1,
        '{}'::jsonb
      )
      RETURNING id::text AS id
    `,
    [targetId],
  );
  return result.rows[0]!.id;
}

async function createSubject(input: {
  label: string;
  role?: "viewer" | "contributor";
  piwigoUserId?: number;
  status?: "ACTIVE" | "SUSPENDED";
}): Promise<SubjectFixture> {
  const userId = randomUUID();
  const wabpIdentityId = `identity-${randomUUID()}`;
  await pool.query("INSERT INTO iam.principals (id, kind) VALUES ($1, 'USER')", [userId]);
  await pool.query(
    "INSERT INTO iam.users (id, status, display_name) VALUES ($1, 'ACTIVE', $2)",
    [userId, input.label],
  );

  const wabpAudit = await identityAudit(`${wabpProviderNamespace}:${wabpIdentityId}`);
  await pool.query(
    `
      INSERT INTO iam.wabp_identity_links (
        provider_namespace, provider_subject, user_id, provenance,
        ledger_content_sha256, created_audit_event_id
      ) VALUES ($1, $2, $3, 'VERIFIED', NULL, $4::bigint)
    `,
    [wabpProviderNamespace, wabpIdentityId, userId, wabpAudit],
  );
  if (input.piwigoUserId !== undefined) {
    const piwigoAudit = await identityAudit(
      `${piwigoProviderNamespace}:${input.piwigoUserId}`,
    );
    await pool.query(
      `
        INSERT INTO iam.piwigo_user_links (
          provider_namespace, provider_subject, user_id, provenance,
          ledger_content_sha256, created_audit_event_id
        ) VALUES ($1, $2, $3, 'VERIFIED', NULL, $4::bigint)
      `,
      [piwigoProviderNamespace, input.piwigoUserId, userId, piwigoAudit],
    );
  }
  if (input.role) {
    await pool.query(
      `
        INSERT INTO iam.role_grants (principal_id, role_id, source, created_by)
        SELECT $1, roles.id, $2, $1
        FROM iam.roles AS roles
        WHERE roles.application_key = 'gallery' AND roles.key = $3
      `,
      [userId, `piwigo-service-test-${randomUUID()}`, input.role],
    );
  }
  if (input.status === "SUSPENDED") {
    await pool.query("UPDATE iam.users SET status = 'SUSPENDED' WHERE id = $1", [userId]);
  }
  return { userId, wabpIdentityId, ...(input.piwigoUserId ? { piwigoUserId: input.piwigoUserId } : {}) };
}

function subjectRequest(
  subject: SubjectFixture,
  permission: "gallery.view" | "gallery.upload",
) {
  return {
    schemaVersion: 1,
    topomareUserId: subject.userId,
    wabpProviderNamespace,
    wabpIdentityId: subject.wabpIdentityId,
    requiredPermission: permission,
  } as const;
}

function configuredServer() {
  return createServer({
    pool,
    catalogPool: pool,
    identityVerifier: {
      verify: async () => ({ issuer, subject: "ordinary-human-subject" }),
    },
    galleryServiceIdentityVerifier: serviceVerifier,
    oidcIssuer: issuer,
    wabpProviderNamespace,
    piwigoProviderNamespace,
    webApplications: [{
      applicationKey: "gallery",
      origin: galleryOrigin,
      oidcClientId: "topomare-gallery",
      oidcClientSecret: "not-used-in-this-test",
    }],
  });
}

beforeAll(async () => {
  const publicJwk = await exportJWK(keyPair.publicKey);
  publicJwk.kid = "piwigo-service-test";
  publicJwk.alg = "RS256";
  serviceVerifier = new OidcServiceIdentityVerifier(
    issuer,
    serviceClientId,
    createLocalJWKSet({ keys: [publicJwk] }),
  );
  serviceToken = await token({ azp: serviceClientId });
  await pool.query("UPDATE iam.applications SET enabled = true WHERE key = 'gallery'");
  allowed = await createSubject({
    label: "Service-authorized contributor",
    role: "contributor",
    piwigoUserId: 820001,
  });
  viewer = await createSubject({
    label: "View-only service subject",
    role: "viewer",
    piwigoUserId: 820002,
  });
  noLaunch = await createSubject({
    label: "No-launch service subject",
    piwigoUserId: 820003,
  });
  inactive = await createSubject({
    label: "Inactive service subject",
    role: "contributor",
    piwigoUserId: 820004,
    status: "SUSPENDED",
  });
  missingPiwigo = await createSubject({
    label: "Missing Piwigo projection",
    role: "viewer",
  });
  explicitlyDenied = await createSubject({
    label: "Explicitly denied Gallery viewer",
    role: "viewer",
    piwigoUserId: 820005,
  });
  await pool.query(
    `
      INSERT INTO iam.permission_overrides (
        principal_id, application_key, permission_key, effect, source, created_by
      ) VALUES ($1, 'gallery', 'gallery.view', 'DENY', $2, $1)
    `,
    [explicitlyDenied.userId, `piwigo-service-test-${randomUUID()}`],
  );
  expiredViewer = await createSubject({
    label: "Expired Gallery viewer",
    role: "viewer",
    piwigoUserId: 820006,
  });
  await pool.query(
    `
      UPDATE iam.role_grants
      SET expires_at = clock_timestamp() - interval '1 minute'
      WHERE principal_id = $1
    `,
    [expiredViewer.userId],
  );

  const externalIdentityId = randomUUID();
  const sessionToken = `browser-session-${randomUUID()}`;
  await pool.query(
    `
      INSERT INTO iam.external_identities (
        id, user_id, provider, provider_namespace, provider_subject, verified_at
      ) VALUES ($1, $2, 'keycloak', $3, $4, clock_timestamp())
    `,
    [externalIdentityId, allowed.userId, issuer, `human-${randomUUID()}`],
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
    [sha256(sessionToken), sha256(`csrf-${sessionToken}`), allowed.userId, externalIdentityId, galleryOrigin],
  );
  browserSessionCookie = `__Host-topomare-session=${sessionToken}`;
});

afterAll(async () => {
  await pool.end();
});

describe("WABP service to Piwigo subject authorization", () => {
  it("authorizes valid view and upload with the exact immutable projections", async () => {
    const server = configuredServer();
    try {
      for (const permission of ["gallery.view", "gallery.upload"] as const) {
        const response = await server.inject({
          method: "POST",
          url: "/v1/integrations/piwigo/authorize-subject",
          headers: { authorization: `Bearer ${serviceToken}` },
          payload: subjectRequest(allowed, permission),
        });
        expect(response.statusCode).toBe(200);
        expect(response.headers["cache-control"]).toBe("no-store");
        expect(response.json()).toEqual({
          ...subjectRequest(allowed, permission),
          piwigoProviderNamespace,
          piwigoUserId: allowed.piwigoUserId,
          authorized: true,
        });
      }
    } finally {
      await server.close();
    }
  });

  it("rejects wrong issuer, audience, azp, missing azp, human bearer, and browser session", async () => {
    const server = configuredServer();
    try {
      const invalidTokens = [
        await token({ azp: serviceClientId }, {
          tokenIssuer: "https://wrong.test.invalid/realms/topomare",
        }),
        await token({ azp: serviceClientId }, { tokenAudience: "wrong-api" }),
        await token({ azp: "another-service" }),
        await token({}),
        await token({ azp: "topomare-gallery" }),
      ];
      for (const invalidToken of invalidTokens) {
        const response = await server.inject({
          method: "POST",
          url: "/v1/integrations/piwigo/authorize-subject",
          headers: { authorization: `Bearer ${invalidToken}` },
          payload: subjectRequest(allowed, "gallery.view"),
        });
        expect(response.statusCode).toBe(401);
        expect(response.headers["cache-control"]).toBe("no-store");
        expect(response.json()).toEqual({ error: "invalid_service_token" });
      }

      const session = await server.inject({
        method: "POST",
        url: "/v1/integrations/piwigo/authorize-subject",
        headers: { host: new URL(galleryOrigin).host, cookie: browserSessionCookie },
        payload: subjectRequest(allowed, "gallery.view"),
      });
      expect(session.statusCode).toBe(401);
      expect(session.json()).toEqual({ error: "service_authentication_required" });
    } finally {
      await server.close();
    }
  });

  it("denies namespace/user mismatch, inactivity, launch denial, and permission denial", async () => {
    const server = configuredServer();
    try {
      const deniedPayloads = [
        { ...subjectRequest(allowed, "gallery.view"), wabpProviderNamespace: "wabp-other" },
        {
          ...subjectRequest(allowed, "gallery.view"),
          wabpIdentityId: viewer.wabpIdentityId,
        },
        subjectRequest(inactive, "gallery.view"),
        subjectRequest(noLaunch, "gallery.view"),
        subjectRequest(viewer, "gallery.upload"),
      ];
      for (const payload of deniedPayloads) {
        const response = await server.inject({
          method: "POST",
          url: "/v1/integrations/piwigo/authorize-subject",
          headers: { authorization: `Bearer ${serviceToken}` },
          payload,
        });
        expect(response.statusCode).toBe(403);
        expect(response.headers["cache-control"]).toBe("no-store");
        expect(response.json()).toEqual({ error: "gallery_subject_authorization_denied" });
      }
    } finally {
      await server.close();
    }
  });

  it("fails closed for missing projection and proves the DB cannot store an ambiguous one", async () => {
    const server = configuredServer();
    try {
      const missing = await server.inject({
        method: "POST",
        url: "/v1/integrations/piwigo/authorize-subject",
        headers: { authorization: `Bearer ${serviceToken}` },
        payload: subjectRequest(missingPiwigo, "gallery.view"),
      });
      expect(missing.statusCode).toBe(409);
      expect(missing.headers["cache-control"]).toBe("no-store");
      expect(missing.json()).toEqual({ error: "piwigo_projection_unavailable" });

      const secondAudit = await identityAudit(`${piwigoProviderNamespace}:829999`);
      await expect(
        pool.query(
          `
            INSERT INTO iam.piwigo_user_links (
              provider_namespace, provider_subject, user_id, provenance,
              ledger_content_sha256, created_audit_event_id
            ) VALUES ($1, 829999, $2, 'VERIFIED', NULL, $3::bigint)
          `,
          [piwigoProviderNamespace, allowed.userId, secondAudit],
        ),
      ).rejects.toMatchObject({ code: "23505" });
    } finally {
      await server.close();
    }
  });

  it("authorizes only the exact three userless service operations", async () => {
    const server = configuredServer();
    try {
      for (const operation of [
        "INTEGRATION_STATUS",
        "ACCEPTED_MEDIA_TYPES",
        "DOWNLOAD_ANNOUNCEMENT_MEDIA",
      ] as const) {
        const response = await server.inject({
          method: "POST",
          url: "/v1/integrations/piwigo/authorize-service-operation",
          headers: { authorization: `Bearer ${serviceToken}` },
          payload: { schemaVersion: 1, operation },
        });
        expect(response.statusCode).toBe(200);
        expect(response.headers["cache-control"]).toBe("no-store");
        expect(response.json()).toEqual({ schemaVersion: 1, operation, authorized: true });
      }

      const extraField = await server.inject({
        method: "POST",
        url: "/v1/integrations/piwigo/authorize-service-operation",
        headers: { authorization: `Bearer ${serviceToken}` },
        payload: { schemaVersion: 1, operation: "INTEGRATION_STATUS", topomareUserId: allowed.userId },
      });
      expect(extraField.statusCode).toBe(400);
    } finally {
      await server.close();
    }
  });

  it("filters Piwigo IDs to ACTIVE users with current launch and view access", async () => {
    const server = configuredServer();
    try {
      const response = await server.inject({
        method: "POST",
        url: "/v1/integrations/piwigo/filter-active-users",
        headers: { authorization: `Bearer ${serviceToken}` },
        payload: {
          schemaVersion: 1,
          piwigoProviderNamespace,
          piwigoUserIds: [
            allowed.piwigoUserId,
            viewer.piwigoUserId,
            noLaunch.piwigoUserId,
            inactive.piwigoUserId,
            explicitlyDenied.piwigoUserId,
            expiredViewer.piwigoUserId,
            829999,
          ],
        },
      });
      expect(response.statusCode).toBe(200);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.json()).toEqual({
        schemaVersion: 1,
        piwigoProviderNamespace,
        activePiwigoUserIds: [allowed.piwigoUserId, viewer.piwigoUserId],
      });

      const empty = await server.inject({
        method: "POST",
        url: "/v1/integrations/piwigo/filter-active-users",
        headers: { authorization: `Bearer ${serviceToken}` },
        payload: { schemaVersion: 1, piwigoProviderNamespace, piwigoUserIds: [] },
      });
      expect(empty.statusCode).toBe(200);
      expect(empty.json()).toEqual({
        schemaVersion: 1,
        piwigoProviderNamespace,
        activePiwigoUserIds: [],
      });
    } finally {
      await server.close();
    }
  });

  it("keeps active-user filter validation and namespace denials generic", async () => {
    const server = configuredServer();
    try {
      for (const payload of [
        {
          schemaVersion: 1,
          piwigoProviderNamespace,
          piwigoUserIds: [viewer.piwigoUserId, allowed.piwigoUserId],
        },
        {
          schemaVersion: 1,
          piwigoProviderNamespace,
          piwigoUserIds: [allowed.piwigoUserId, allowed.piwigoUserId],
        },
        {
          schemaVersion: 1,
          piwigoProviderNamespace,
          piwigoUserIds: [allowed.piwigoUserId],
          topomareUserId: allowed.userId,
        },
      ]) {
        const response = await server.inject({
          method: "POST",
          url: "/v1/integrations/piwigo/filter-active-users",
          headers: { authorization: `Bearer ${serviceToken}` },
          payload,
        });
        expect(response.statusCode).toBe(400);
        expect(response.headers["cache-control"]).toBe("no-store");
        expect(response.json()).toEqual({
          error: "invalid_gallery_active_users_filter_request",
        });
      }

      const namespaceMismatch = await server.inject({
        method: "POST",
        url: "/v1/integrations/piwigo/filter-active-users",
        headers: { authorization: `Bearer ${serviceToken}` },
        payload: {
          schemaVersion: 1,
          piwigoProviderNamespace: "piwigo-other",
          piwigoUserIds: [allowed.piwigoUserId],
        },
      });
      expect(namespaceMismatch.statusCode).toBe(403);
      expect(namespaceMismatch.headers["cache-control"]).toBe("no-store");
      expect(namespaceMismatch.json()).toEqual({
        error: "gallery_active_users_filter_denied",
      });
    } finally {
      await server.close();
    }
  });

  it("allows only the exact service principal to reach the active-user filter", async () => {
    const server = configuredServer();
    const payload = {
      schemaVersion: 1,
      piwigoProviderNamespace,
      piwigoUserIds: [allowed.piwigoUserId],
    };
    try {
      for (const invalidToken of [
        await token({ azp: serviceClientId }, {
          tokenIssuer: "https://wrong.test.invalid/realms/topomare",
        }),
        await token({ azp: serviceClientId }, { tokenAudience: "wrong-api" }),
        await token({ azp: "another-service" }),
        await token({}),
        await token({ azp: "topomare-gallery" }),
      ]) {
        const response = await server.inject({
          method: "POST",
          url: "/v1/integrations/piwigo/filter-active-users",
          headers: { authorization: `Bearer ${invalidToken}` },
          payload,
        });
        expect(response.statusCode).toBe(401);
        expect(response.headers["cache-control"]).toBe("no-store");
        expect(response.json()).toEqual({ error: "invalid_service_token" });
      }

      const session = await server.inject({
        method: "POST",
        url: "/v1/integrations/piwigo/filter-active-users",
        headers: { host: new URL(galleryOrigin).host, cookie: browserSessionCookie },
        payload,
      });
      expect(session.statusCode).toBe(401);
      expect(session.headers["cache-control"]).toBe("no-store");
      expect(session.json()).toEqual({ error: "service_authentication_required" });
    } finally {
      await server.close();
    }
  });
});
