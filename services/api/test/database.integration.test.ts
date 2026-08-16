import { createHash, randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AccessService } from "../src/access-service.js";
import { CatalogProposalService, ProposalConflictError } from "../src/catalog-proposal-service.js";
import { createServer } from "../src/server.js";
import { CatalogReadService } from "../src/catalog-read-service.js";
import { WebAuthService } from "../src/web-auth-service.js";

const { Pool } = pg;
const databaseUrl = process.env.TOPOMARE_TEST_DATABASE_URL;

if (!databaseUrl) {
  throw new Error("TOPOMARE_TEST_DATABASE_URL is required for integration tests");
}

const pool = new Pool({ connectionString: databaseUrl });
const userId = randomUUID();
const otherUserId = randomUUID();
const externalIdentityId = randomUUID();
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

async function createUser(id: string, displayName: string): Promise<void> {
  await pool.query("INSERT INTO iam.principals (id, kind) VALUES ($1, 'USER')", [id]);
  await pool.query(
    "INSERT INTO iam.users (id, status, display_name) VALUES ($1, 'ACTIVE', $2)",
    [id, displayName],
  );
}

beforeAll(async () => {
  await createUser(userId, "Integration Curator");
  await createUser(otherUserId, "Integration Contributor");
  await pool.query(
    `
      INSERT INTO iam.external_identities (
        id, user_id, provider, provider_namespace, provider_subject, verified_at
      ) VALUES ($1, $2, 'keycloak', 'https://accounts.test.invalid/realms/topomare', 'subject-one', clock_timestamp())
    `,
    [externalIdentityId, userId],
  );
  await pool.query(
    `
      UPDATE iam.applications
      SET enabled = true,
          launch_url = CASE key
            WHEN 'rockdev' THEN 'https://rockdev.test.invalid'
            WHEN 'catalog' THEN 'https://catalog.test.invalid'
            ELSE 'https://' || key || '.test.invalid'
          END
    `,
  );
  await pool.query(
    `
      INSERT INTO iam.role_grants (principal_id, role_id, source, created_by)
      SELECT $1, roles.id, 'integration-test', $1
      FROM iam.roles AS roles
      WHERE (roles.application_key, roles.key) IN (
        ('rockdev', 'curator'),
        ('catalog', 'curator')
      )
    `,
    [userId],
  );
});

afterAll(async () => {
  await pool.end();
});

describe("effective access", () => {
  it("defaults to deny and lets an explicit deny override a role grant", async () => {
    const access = new AccessService(pool);
    expect(
      await access.check({
        userId: otherUserId,
        applicationKey: "rockdev",
        permissionKey: "rockdev.view",
      }),
    ).toMatchObject({ allowed: false, reason: "DEFAULT_DENY" });

    expect(
      await access.check({
        userId,
        applicationKey: "rockdev",
        permissionKey: "rockdev.view",
      }),
    ).toMatchObject({ allowed: true, reason: "ALLOWED" });

    await pool.query(
      `
        INSERT INTO iam.permission_overrides (
          principal_id, application_key, permission_key, effect, source, created_by
        ) VALUES ($1, 'rockdev', 'rockdev.view', 'DENY', 'integration-test', $1)
      `,
      [userId],
    );

    expect(
      await access.check({
        userId,
        applicationKey: "rockdev",
        permissionKey: "rockdev.view",
      }),
    ).toMatchObject({ allowed: false, reason: "EXPLICIT_DENY" });
  });
});

describe("catalog proposals", () => {
  it("is idempotent and rejects key reuse with a different payload", async () => {
    const service = new CatalogProposalService(pool);
    const recordId = randomUUID();
    const envelope = {
      schemaVersion: 1 as const,
      sourceSystem: "ROCKDEV" as const,
      sourceRecordId: recordId,
      sourceVersion: "mergin:1",
      idempotencyKey: `rockdev:${recordId}:1`,
      submittedByUserId: userId,
      changes: [
        {
          entityKind: "PLACE" as const,
          localRef: recordId,
          placeKind: "AREA" as const,
          name: "Integration Area",
          aliases: [],
          visibility: "MEMBERS" as const,
        },
      ],
      provenance: [{ kind: "FIELD_OBSERVATION" as const, reference: "mergin:test:1" }],
    };

    const created = await service.submit(envelope);
    const replayed = await service.submit(envelope);
    expect(created.created).toBe(true);
    expect(replayed).toMatchObject({ id: created.id, created: false });

    await expect(
      service.submit({
        ...envelope,
        changes: [{ ...envelope.changes[0], name: "Different Area" }],
      }),
    ).rejects.toBeInstanceOf(ProposalConflictError);
  });
});

describe("catalog hierarchy and search", () => {
  it("returns the same published place through tree and fuzzy search", async () => {
    const entityId = randomUUID();
    await pool.query(
      `
        INSERT INTO catalog.entities (id, kind, visibility, current_version)
        VALUES ($1, 'PLACE', 'MEMBERS', 1)
      `,
      [entityId],
    );
    await pool.query(
      `
        INSERT INTO catalog.places (entity_id, place_kind, canonical_name, aliases)
        VALUES ($1, 'AREA', 'Integration Granite', ARRAY['Test Granite'])
      `,
      [entityId],
    );

    const catalog = new CatalogReadService(pool);
    expect(await catalog.tree()).toContainEqual(
      expect.objectContaining({ id: entityId, name: "Integration Granite", placeKind: "AREA" }),
    );
    expect(await catalog.search({ query: "Integraton Granit", limit: 10 })).toContainEqual(
      expect.objectContaining({ id: entityId, name: "Integration Granite", entityKind: "PLACE" }),
    );
  });
});

describe("protected photo policy", () => {
  it("allows uploader deletion before freeze and only admin deletion after Start topo", async () => {
    const batchId = randomUUID();
    const siteId = randomUUID();
    const boulderId = randomUUID();

    await pool.query(
      `
        INSERT INTO rockdev.intake_batches (
          id, project_id, project_version, changeset_sha256, mergin_author, actor_user_id, payload
        ) VALUES ($1, 'rockdev-field', 1, $2, 'integration-user', $3, '{}')
      `,
      [batchId, "a".repeat(64), userId],
    );
    await pool.query(
      `
        INSERT INTO rockdev.development_sites (
          id, name, location, current_state, current_version, source_feature_id,
          current_source_version, created_by
        ) VALUES (
          $1, 'Integration Site', ST_SetSRID(ST_Point(-9.14, 38.72), 4326),
          'SCOUTED', 1, $1, 1, $2
        )
      `,
      [siteId, userId],
    );
    await pool.query(
      `
        INSERT INTO rockdev.site_state_events (
          site_id, event_version, to_state, potential, actor_user_id, intake_batch_id, occurred_at
        ) VALUES ($1, 1, 'SCOUTED', 2, $2, $3, clock_timestamp())
      `,
      [siteId, userId, batchId],
    );
    await pool.query(
      `
        INSERT INTO rockdev.boulders (
          id, site_id, name, source_feature_id, current_source_version, created_by
        ) VALUES ($1, $2, 'Integration Boulder', $1, 1, $3)
      `,
      [boulderId, siteId, userId],
    );

    const createPhoto = async (version: number, shaCharacter: string) => {
      const submissionId = randomUUID();
      const photoId = randomUUID();
      const sha256 = shaCharacter.repeat(64);
      await pool.query(
        `
          INSERT INTO rockdev.photo_submissions (
            id, boulder_id, relative_path, submitted_sha256, uploader_user_id,
            source_feature_id, source_version, captured_at
          ) VALUES ($1, $2, $3, $4, $5, $1, $6, clock_timestamp())
        `,
        [submissionId, boulderId, `photos/${submissionId}.jpg`, sha256, otherUserId, version],
      );
      await pool.query(
        `
          INSERT INTO rockdev.protected_photos (
            id, submission_id, object_key, sha256, byte_size, mime_type,
            width, height, uploader_user_id
          ) VALUES ($1, $2, $3, $4, 100, 'image/jpeg', 10, 10, $5)
        `,
        [photoId, submissionId, `sha256/${sha256}`, sha256, otherUserId],
      );
      return { photoId, sha256 };
    };

    const unfrozen = await createPhoto(1, "b");
    await pool.query("SELECT rockdev.soft_delete_protected_photo($1, $2, false, 'uploader cleanup')", [
      unfrozen.photoId,
      otherUserId,
    ]);
    expect(
      (await pool.query<{ deleted: boolean }>(
        "SELECT deleted_at IS NOT NULL AS deleted FROM rockdev.protected_photos WHERE id = $1",
        [unfrozen.photoId],
      )).rows[0]?.deleted,
    ).toBe(true);

    const frozen = await createPhoto(2, "c");
    const document = await pool.query<{ id: string }>("SELECT rockdev.start_topo($1, $2, $3) AS id", [
      frozen.photoId,
      userId,
      frozen.sha256,
    ]);
    expect(document.rows[0]?.id).toMatch(/^[a-f0-9-]{36}$/u);

    await expect(
      pool.query("SELECT rockdev.soft_delete_protected_photo($1, $2, false, 'uploader cleanup')", [
        frozen.photoId,
        otherUserId,
      ]),
    ).rejects.toThrow(/not permitted/u);

    await pool.query("SELECT rockdev.soft_delete_protected_photo($1, $2, true, 'admin removal')", [
      frozen.photoId,
      userId,
    ]);
    expect(
      (await pool.query<{ deleted: boolean }>(
        "SELECT deleted_at IS NOT NULL AS deleted FROM rockdev.protected_photos WHERE id = $1",
        [frozen.photoId],
      )).rows[0]?.deleted,
    ).toBe(true);
  });
});

describe("host-only browser sessions", () => {
  it("authenticates the exact app host and requires CSRF for logout", async () => {
    const sessionToken = "session-token-for-integration";
    const csrfToken = "csrf-token-for-integration";
    await pool.query(
      `
        INSERT INTO iam.web_sessions (
          session_sha256, csrf_sha256, user_id, external_identity_id,
          application_key, request_origin, idle_expires_at, absolute_expires_at
        ) VALUES (
          $1, $2, $3, $4, 'hub', 'http://hub.test.invalid',
          clock_timestamp() + interval '30 minutes',
          clock_timestamp() + interval '12 hours'
        )
      `,
      [hash(sessionToken), hash(csrfToken), userId, externalIdentityId],
    );

    const server = createServer({
      pool,
      identityVerifier: { verify: async () => Promise.reject(new Error("unused")) },
      oidcIssuer: "https://accounts.test.invalid/realms/topomare",
      webApplications: [
        {
          applicationKey: "hub",
          origin: "http://hub.test.invalid",
          oidcClientId: "topomare-hub",
          oidcClientSecret: "not-used-in-this-test",
        },
      ],
    });

    try {
      const me = await server.inject({
        method: "GET",
        url: "/v1/me",
        headers: {
          host: "hub.test.invalid",
          cookie: `topomare_session=${sessionToken}`,
        },
      });
      expect(me.statusCode).toBe(200);
      expect(me.json()).toMatchObject({ id: userId });

      const noCsrf = await server.inject({
        method: "POST",
        url: "/v1/auth/logout",
        headers: {
          host: "hub.test.invalid",
          cookie: `topomare_session=${sessionToken}`,
        },
      });
      expect(noCsrf.statusCode).toBe(403);

      const wrongHost = await server.inject({
        method: "GET",
        url: "/v1/me",
        headers: {
          host: "hub.test.invalid.evil.example",
          cookie: `topomare_session=${sessionToken}`,
        },
      });
      expect(wrongHost.statusCode).toBe(401);

      const invalidParent = await server.inject({
        method: "GET",
        url: `/v1/catalog/tree?parentId=${"-".repeat(36)}`,
        headers: {
          host: "hub.test.invalid",
          cookie: `topomare_session=${sessionToken}`,
        },
      });
      expect(invalidParent.statusCode).toBe(400);

      const logout = await server.inject({
        method: "POST",
        url: "/v1/auth/logout",
        headers: {
          host: "hub.test.invalid",
          cookie: `topomare_session=${sessionToken}; topomare_csrf=${csrfToken}`,
          "x-topomare-csrf": csrfToken,
        },
      });
      expect(logout.statusCode).toBe(204);
      expect(
        (
          await pool.query<{ count: string }>(
            `
              SELECT count(*)::text AS count
              FROM audit.events
              WHERE action = 'iam.session.revoked' AND target_id = $1
            `,
            [hash(sessionToken)],
          )
        ).rows[0]?.count,
      ).toBe("1");
    } finally {
      await server.close();
    }
  });

  it("binds an OIDC transaction to its initiating browser nonce", async () => {
    const state = "state-bound-to-browser";
    const browserNonce = "browser-one-nonce";
    await pool.query(
      `
        INSERT INTO iam.oidc_login_transactions (
          state_sha256, browser_nonce_sha256, application_key, request_origin,
          code_verifier, nonce, return_to, expires_at
        ) VALUES (
          $1, $2, 'hub', 'http://hub.test.invalid', $3, $4, '/',
          clock_timestamp() + interval '10 minutes'
        )
      `,
      [hash(state), hash(browserNonce), "v".repeat(43), "nonce-long-enough"],
    );

    const service = new WebAuthService(
      pool,
      "https://accounts.test.invalid/realms/topomare",
      [
        {
          applicationKey: "hub",
          origin: "http://hub.test.invalid",
          oidcClientId: "topomare-hub",
          oidcClientSecret: "not-used-for-a-rejected-transaction",
        },
      ],
      1_800,
      43_200,
    );

    await expect(
      service.completeLogin(
        {
          applicationKey: "hub",
          origin: "http://hub.test.invalid",
          oidcClientId: "topomare-hub",
          oidcClientSecret: "not-used-for-a-rejected-transaction",
        },
        new URL(`http://hub.test.invalid/api/v1/auth/callback?state=${state}&code=unused`),
        state,
        "different-browser-nonce",
      ),
    ).rejects.toThrow(/invalid, expired, or already used/u);

    expect(
      (
        await pool.query<{ count: string }>(
          "SELECT count(*)::text AS count FROM iam.oidc_login_transactions WHERE state_sha256 = $1",
          [hash(state)],
        )
      ).rows[0]?.count,
    ).toBe("1");
  });

  it("rejects a session after its external identity is relinked", async () => {
    const sessionToken = "session-invalid-after-relink";
    await pool.query(
      `
        INSERT INTO iam.web_sessions (
          session_sha256, csrf_sha256, user_id, external_identity_id,
          application_key, request_origin, idle_expires_at, absolute_expires_at
        ) VALUES (
          $1, $2, $3, $4, 'hub', 'https://hub.test.invalid',
          clock_timestamp() + interval '30 minutes',
          clock_timestamp() + interval '12 hours'
        )
      `,
      [hash(sessionToken), hash("unused-csrf"), userId, externalIdentityId],
    );
    await pool.query("UPDATE iam.external_identities SET user_id = $1 WHERE id = $2", [
      otherUserId,
      externalIdentityId,
    ]);

    const server = createServer({
      pool,
      identityVerifier: { verify: async () => Promise.reject(new Error("unused")) },
      oidcIssuer: "https://accounts.test.invalid/realms/topomare",
      webApplications: [
        {
          applicationKey: "hub",
          origin: "https://hub.test.invalid",
          oidcClientId: "topomare-hub",
          oidcClientSecret: "not-used-in-this-test",
        },
      ],
    });

    try {
      const response = await server.inject({
        method: "GET",
        url: "/v1/me",
        headers: {
          host: "hub.test.invalid",
          cookie: `__Host-topomare-session=${sessionToken}`,
        },
      });
      expect(response.statusCode).toBe(401);
    } finally {
      await server.close();
      await pool.query("UPDATE iam.external_identities SET user_id = $1 WHERE id = $2", [
        userId,
        externalIdentityId,
      ]);
    }
  });

  it("clears HTTPS host cookies with their required Secure attributes", async () => {
    const sessionToken = "secure-session-for-logout";
    const csrfToken = "secure-csrf-for-logout";
    await pool.query(
      `
        INSERT INTO iam.web_sessions (
          session_sha256, csrf_sha256, user_id, external_identity_id,
          application_key, request_origin, idle_expires_at, absolute_expires_at
        ) VALUES (
          $1, $2, $3, $4, 'hub', 'https://hub.test.invalid',
          clock_timestamp() + interval '30 minutes',
          clock_timestamp() + interval '12 hours'
        )
      `,
      [hash(sessionToken), hash(csrfToken), userId, externalIdentityId],
    );
    const server = createServer({
      pool,
      identityVerifier: { verify: async () => Promise.reject(new Error("unused")) },
      oidcIssuer: "https://accounts.test.invalid/realms/topomare",
      webApplications: [
        {
          applicationKey: "hub",
          origin: "https://hub.test.invalid",
          oidcClientId: "topomare-hub",
          oidcClientSecret: "not-used-in-this-test",
        },
      ],
    });

    try {
      const response = await server.inject({
        method: "POST",
        url: "/v1/auth/logout",
        headers: {
          host: "hub.test.invalid",
          cookie:
            `__Host-topomare-session=${sessionToken}; ` +
            `__Host-topomare-csrf=${csrfToken}`,
          "x-topomare-csrf": csrfToken,
        },
      });
      expect(response.statusCode).toBe(204);
      const rawCookies = response.headers["set-cookie"];
      const cookies = Array.isArray(rawCookies) ? rawCookies : rawCookies ? [rawCookies] : [];
      expect(cookies).toHaveLength(2);
      for (const cleared of cookies) {
        expect(cleared).toContain("Path=/");
        expect(cleared).toContain("Secure");
        expect(cleared).toContain("SameSite=Lax");
      }
    } finally {
      await server.close();
    }
  });
});
