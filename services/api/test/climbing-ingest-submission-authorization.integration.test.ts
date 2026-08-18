import { randomUUID } from "node:crypto";
import {
  CLIMBING_INGEST_SUBMISSION_AUTHORIZATION_DENIED_ERROR,
  ClimbingIngestSubmissionAuthorizationV1Schema,
} from "@topomare/contracts";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer } from "../src/server.js";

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
const allowedSubject = `allowed-${runId}`;
const deniedSubject = `denied-${runId}`;
const ungrantedSubject = `ungranted-${runId}`;
const inactiveSubject = `inactive-${runId}`;
let applicationWasEnabled = false;

const server = createServer({
  pool,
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
});

async function createUser(input: {
  id: string;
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
    [randomUUID(), input.id, issuer, input.subject],
  );
}

async function requestAuthorization(authorization?: string) {
  return server.inject({
    method: "GET",
    url: "/v1/integrations/climbing-ingest/submission-authorization",
    ...(authorization ? { headers: { authorization } } : {}),
  });
}

beforeAll(async () => {
  const application = await pool.query<{ enabled: boolean }>(
    "SELECT enabled FROM iam.applications WHERE key = 'climbing-ingest'",
  );
  if (!application.rows[0]) throw new Error("climbing-ingest application fixture is missing");
  applicationWasEnabled = application.rows[0].enabled;

  await createUser({ id: allowedUserId, status: "ACTIVE", subject: allowedSubject });
  await createUser({ id: deniedUserId, status: "ACTIVE", subject: deniedSubject });
  await createUser({ id: ungrantedUserId, status: "ACTIVE", subject: ungrantedSubject });
  await createUser({ id: inactiveUserId, status: "SUSPENDED", subject: inactiveSubject });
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

  it("returns the strict projection for the exact ACTIVE linked user without CSRF state", async () => {
    const response = await requestAuthorization("Bearer allowed-token");
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.json()).toEqual({
      schemaVersion: 1,
      authorized: true,
      applicationKey: "climbing-ingest",
      permissionKey: "climbing_ingest.submit",
      topomareUserId: allowedUserId,
      accountStatus: "ACTIVE",
    });
    expect(ClimbingIngestSubmissionAuthorizationV1Schema.parse(response.json())).toEqual(
      response.json(),
    );
  });

  it.each(["Bearer ungranted-token", "Bearer denied-token"])(
    "returns one stable 403 body for default-denied and explicit deny-wins access",
    async (authorization) => {
      const response = await requestAuthorization(authorization);
      expect(response.statusCode).toBe(403);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.json()).toEqual({
        error: CLIMBING_INGEST_SUBMISSION_AUTHORIZATION_DENIED_ERROR,
      });
    },
  );

  it("fails closed before projection for an inactive linked user", async () => {
    const response = await requestAuthorization("Bearer inactive-token");
    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({ error: "account_inactive" });
    expect(response.json()).not.toHaveProperty("authorized");
  });

  it("returns the stable 403 authorization denial while the application is disabled", async () => {
    await pool.query("UPDATE iam.applications SET enabled = false WHERE key = 'climbing-ingest'");
    try {
      const response = await requestAuthorization("Bearer allowed-token");
      expect(response.statusCode).toBe(403);
      expect(response.json()).toEqual({
        error: CLIMBING_INGEST_SUBMISSION_AUTHORIZATION_DENIED_ERROR,
      });
    } finally {
      await pool.query("UPDATE iam.applications SET enabled = true WHERE key = 'climbing-ingest'");
    }
  });
});
