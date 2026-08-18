import { describe, expect, it, vi } from "vitest";
import {
  PiwigoSubjectAuthorizationError,
  PiwigoSubjectAuthorizationService,
} from "../src/piwigo-subject-authorization-service.js";
import { createServer } from "../src/server.js";

const userId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a";
const otherUserId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2b";
const wabpProviderNamespace = "wabp-production";
const piwigoProviderNamespace = "piwigo-production";

const request = {
  schemaVersion: 1,
  topomareUserId: userId,
  wabpProviderNamespace,
  wabpIdentityId: "identity-42",
  requiredPermission: "gallery.upload",
} as const;

function fixture(input: {
  wabpRows?: unknown[];
  piwigoRows?: unknown[];
  decisions?: Partial<Record<string, boolean>>;
} = {}) {
  const query = vi.fn(async (sql: string) => {
    if (sql.includes("iam.wabp_identity_links")) {
      return {
        rows: input.wabpRows ?? [{ user_id: userId, status: "ACTIVE" }],
      };
    }
    if (sql.includes("iam.piwigo_user_links")) {
      return {
        rows: input.piwigoRows ?? [{
          provider_namespace: piwigoProviderNamespace,
          provider_subject: "42",
          status: "ACTIVE",
        }],
      };
    }
    throw new Error("unexpected query");
  });
  const check = vi.fn(async ({ permissionKey }: { permissionKey: string }) => ({
    allowed: input.decisions?.[permissionKey] ?? true,
    reason: input.decisions?.[permissionKey] === false ? "DEFAULT_DENY" : "ALLOWED",
    matchingGrantIds: [],
  }));
  return {
    service: new PiwigoSubjectAuthorizationService(
      { query } as never,
      { check } as never,
      { wabpProviderNamespace, piwigoProviderNamespace },
    ),
    query,
    check,
  };
}

describe("Piwigo subject authorization service", () => {
  it("binds the exact WABP identity and permission to one Piwigo projection", async () => {
    const { service, query, check } = fixture();
    await expect(service.authorize(request)).resolves.toEqual({
      schemaVersion: 1,
      topomareUserId: userId,
      wabpProviderNamespace,
      wabpIdentityId: "identity-42",
      piwigoProviderNamespace,
      piwigoUserId: 42,
      requiredPermission: "gallery.upload",
      authorized: true,
    });
    expect(query.mock.calls.map(([, parameters]) => parameters)).toEqual([
      [wabpProviderNamespace, "identity-42"],
      [piwigoProviderNamespace, userId],
    ]);
    expect(check.mock.calls.map(([input]) => input)).toEqual([
      { userId, applicationKey: "gallery", permissionKey: "app.launch" },
      { userId, applicationKey: "gallery", permissionKey: "gallery.upload" },
    ]);
  });

  it("rejects the wrong namespace, missing identity, another user's identity, and inactivity", async () => {
    const wrongNamespace = fixture();
    await expect(
      wrongNamespace.service.authorize({ ...request, wabpProviderNamespace: "wabp-other" }),
    ).rejects.toMatchObject<Partial<PiwigoSubjectAuthorizationError>>({
      code: "wabp_namespace_mismatch",
    });
    expect(wrongNamespace.query).not.toHaveBeenCalled();

    const cases: Array<{ wabpRows: unknown[]; code: string }> = [
      { wabpRows: [], code: "wabp_identity_missing" },
      { wabpRows: [{ user_id: otherUserId, status: "ACTIVE" }], code: "wabp_identity_mismatch" },
      { wabpRows: [{ user_id: userId, status: "SUSPENDED" }], code: "account_inactive" },
      { wabpRows: [{ user_id: "not-a-uuid", status: "ACTIVE" }], code: "wabp_identity_invalid" },
    ];
    for (const testCase of cases) {
      await expect(fixture({ wabpRows: testCase.wabpRows }).service.authorize(request))
        .rejects.toMatchObject({ code: testCase.code });
    }
  });

  it("requires launch and the exact requested permission before Piwigo lookup", async () => {
    for (const permission of ["app.launch", "gallery.upload"] as const) {
      const { service, query } = fixture({ decisions: { [permission]: false } });
      await expect(service.authorize(request)).rejects.toMatchObject<
        Partial<PiwigoSubjectAuthorizationError>
      >({ code: "access_denied", permission, accessReason: "DEFAULT_DENY" });
      expect(query).toHaveBeenCalledTimes(1);
    }
  });

  it("fails closed for missing, ambiguous, and malformed Piwigo projections", async () => {
    const cases: Array<{ piwigoRows: unknown[]; code: string }> = [
      { piwigoRows: [], code: "projection_missing" },
      {
        piwigoRows: [{
          provider_namespace: piwigoProviderNamespace,
          provider_subject: "42",
          status: "SUSPENDED",
        }],
        code: "account_inactive",
      },
      {
        piwigoRows: [
          {
            provider_namespace: piwigoProviderNamespace,
            provider_subject: "42",
            status: "ACTIVE",
          },
          {
            provider_namespace: piwigoProviderNamespace,
            provider_subject: "43",
            status: "ACTIVE",
          },
        ],
        code: "projection_ambiguous",
      },
      {
        piwigoRows: [{
          provider_namespace: "wrong namespace",
          provider_subject: "42",
          status: "ACTIVE",
        }],
        code: "projection_invalid",
      },
      {
        piwigoRows: [{
          provider_namespace: piwigoProviderNamespace,
          provider_subject: "9007199254740992",
          status: "ACTIVE",
        }],
        code: "projection_invalid",
      },
    ];
    for (const testCase of cases) {
      await expect(fixture({ piwigoRows: testCase.piwigoRows }).service.authorize(request))
        .rejects.toMatchObject({ code: testCase.code });
    }
  });

  it("keeps both service routes no-store and turns upstream errors into non-affirmative responses", async () => {
    const pool = {
      query: vi.fn(async () => {
        throw new Error("database unavailable");
      }),
    };
    const server = createServer({
      pool: pool as never,
      catalogPool: pool as never,
      identityVerifier: { verify: vi.fn(async () => ({ issuer: "human", subject: "human" })) },
      galleryServiceIdentityVerifier: {
        verify: vi.fn(async (token: string) => {
          if (token !== "service-token") throw new Error("wrong service");
          return { issuer: "service", clientId: "topomare-wabp-gallery-service" };
        }),
      },
      wabpProviderNamespace,
      piwigoProviderNamespace,
    });
    try {
      const unavailable = await server.inject({
        method: "POST",
        url: "/v1/integrations/piwigo/authorize-subject",
        headers: { authorization: "Bearer service-token" },
        payload: request,
      });
      expect(unavailable.statusCode).toBe(503);
      expect(unavailable.headers["cache-control"]).toBe("no-store");
      expect(unavailable.json()).toEqual({
        error: "gallery_subject_authorization_unavailable",
      });

      const operation = await server.inject({
        method: "POST",
        url: "/v1/integrations/piwigo/authorize-service-operation",
        headers: { authorization: "Bearer service-token" },
        payload: { schemaVersion: 1, operation: "INTEGRATION_STATUS" },
      });
      expect(operation.statusCode).toBe(200);
      expect(operation.headers["cache-control"]).toBe("no-store");
      expect(operation.json()).toEqual({
        schemaVersion: 1,
        operation: "INTEGRATION_STATUS",
        authorized: true,
      });

      const humanBearer = await server.inject({
        method: "POST",
        url: "/v1/integrations/piwigo/authorize-service-operation",
        headers: { authorization: "Bearer human-token" },
        payload: { schemaVersion: 1, operation: "INTEGRATION_STATUS" },
      });
      expect(humanBearer.statusCode).toBe(401);
      expect(humanBearer.headers["cache-control"]).toBe("no-store");

      const sessionOnly = await server.inject({
        method: "POST",
        url: "/v1/integrations/piwigo/authorize-service-operation",
        headers: { cookie: "__Host-topomare-session=browser-session" },
        payload: { schemaVersion: 1, operation: "INTEGRATION_STATUS" },
      });
      expect(sessionOnly.statusCode).toBe(401);
      expect(sessionOnly.json()).toEqual({ error: "service_authentication_required" });

      const unknownOperation = await server.inject({
        method: "POST",
        url: "/v1/integrations/piwigo/authorize-service-operation",
        headers: { authorization: "Bearer service-token" },
        payload: { schemaVersion: 1, operation: "DOWNLOAD_FOR_BOT" },
      });
      expect(unknownOperation.statusCode).toBe(400);
      expect(unknownOperation.headers["cache-control"]).toBe("no-store");
    } finally {
      await server.close();
    }
  });
});
