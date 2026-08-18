import { describe, expect, it, vi } from "vitest";
import {
  PiwigoActiveUsersFilterError,
  PiwigoActiveUsersFilterService,
} from "../src/piwigo-active-users-filter-service.js";
import { createServer } from "../src/server.js";

const piwigoProviderNamespace = "piwigo-production";
const firstUserId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d21";
const secondUserId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d22";
const thirdUserId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d23";
const fourthUserId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d24";

const request = {
  schemaVersion: 1,
  piwigoProviderNamespace,
  piwigoUserIds: [10, 20, 30, 40, 50],
} as const;

function row(
  providerSubject: number | string,
  userId: string,
  status: "UNCLAIMED" | "PENDING" | "ACTIVE" | "SUSPENDED" = "ACTIVE",
) {
  return {
    provider_namespace: piwigoProviderNamespace,
    provider_subject: String(providerSubject),
    user_id: userId,
    status,
  };
}

function fixture(input: {
  rows?: unknown[];
  decisions?: Record<string, Partial<Record<"app.launch" | "gallery.view", boolean>>>;
} = {}) {
  const query = vi.fn(async () => ({ rows: input.rows ?? [] }));
  const check = vi.fn(
    async ({ userId, permissionKey }: { userId: string; permissionKey: string }) => {
      const allowed =
        input.decisions?.[userId]?.[
          permissionKey as "app.launch" | "gallery.view"
        ] ?? true;
      return {
        allowed,
        reason: allowed ? "ALLOWED" : "DEFAULT_DENY",
        matchingGrantIds: [],
      };
    },
  );
  return {
    service: new PiwigoActiveUsersFilterService(
      { query } as never,
      { check } as never,
      piwigoProviderNamespace,
    ),
    query,
    check,
  };
}

describe("Piwigo active-user filter service", () => {
  it("returns only ACTIVE users with both launch and view, sorted and without reasons", async () => {
    const { service, query, check } = fixture({
      rows: [
        row(40, fourthUserId),
        row(20, secondUserId, "SUSPENDED"),
        row(10, firstUserId),
        row(30, thirdUserId),
      ],
      decisions: {
        [thirdUserId]: { "gallery.view": false },
        [fourthUserId]: { "app.launch": false },
      },
    });

    await expect(service.filter(request)).resolves.toEqual({
      schemaVersion: 1,
      piwigoProviderNamespace,
      activePiwigoUserIds: [10],
    });
    expect(query).toHaveBeenCalledWith(expect.stringContaining("ANY($2::bigint[])"), [
      piwigoProviderNamespace,
      request.piwigoUserIds,
    ]);
    expect(check.mock.calls.map(([input]) => input)).toEqual([
      { userId: fourthUserId, applicationKey: "gallery", permissionKey: "app.launch" },
      { userId: firstUserId, applicationKey: "gallery", permissionKey: "app.launch" },
      { userId: firstUserId, applicationKey: "gallery", permissionKey: "gallery.view" },
      { userId: thirdUserId, applicationKey: "gallery", permissionKey: "app.launch" },
      { userId: thirdUserId, applicationKey: "gallery", permissionKey: "gallery.view" },
    ]);
  });

  it("accepts an empty batch without touching the database or access service", async () => {
    const { service, query, check } = fixture();
    await expect(service.filter({
      schemaVersion: 1,
      piwigoProviderNamespace,
      piwigoUserIds: [],
    })).resolves.toEqual({
      schemaVersion: 1,
      piwigoProviderNamespace,
      activePiwigoUserIds: [],
    });
    expect(query).not.toHaveBeenCalled();
    expect(check).not.toHaveBeenCalled();
  });

  it("rejects a non-authoritative namespace before lookup", async () => {
    const { service, query } = fixture();
    await expect(service.filter({
      ...request,
      piwigoProviderNamespace: "piwigo-other",
    })).rejects.toMatchObject<Partial<PiwigoActiveUsersFilterError>>({
      code: "piwigo_namespace_mismatch",
    });
    expect(query).not.toHaveBeenCalled();
  });

  it("fails closed on malformed, unexpected, or ambiguous stored projections", async () => {
    const invalidCases: Array<{ rows: unknown[]; code: string }> = [
      {
        rows: [{ ...row(10, firstUserId), provider_namespace: "piwigo-other" }],
        code: "stored_projection_invalid",
      },
      { rows: [row(Number.MAX_SAFE_INTEGER + 1, firstUserId)], code: "stored_projection_invalid" },
      { rows: [row(99, firstUserId)], code: "stored_projection_invalid" },
      { rows: [row(10, "not-a-uuid")], code: "stored_projection_invalid" },
      {
        rows: [row(10, firstUserId), row(10, secondUserId)],
        code: "stored_projection_ambiguous",
      },
      {
        rows: [row(10, firstUserId), row(20, firstUserId)],
        code: "stored_projection_ambiguous",
      },
      {
        rows: [
          row(10, firstUserId),
          row(20, secondUserId),
          row(30, thirdUserId),
          row(40, fourthUserId),
          row(50, "018fd3dd-7f55-7c33-b2c7-66c6f7f14d25"),
          row(10, "018fd3dd-7f55-7c33-b2c7-66c6f7f14d26"),
        ],
        code: "stored_projection_ambiguous",
      },
    ];

    for (const testCase of invalidCases) {
      await expect(fixture({ rows: testCase.rows }).service.filter(request))
        .rejects.toMatchObject({ code: testCase.code });
    }
  });

  it("propagates database and access failures so the HTTP boundary can fail closed", async () => {
    const databaseFailure = fixture();
    databaseFailure.query.mockRejectedValueOnce(new Error("database unavailable"));
    await expect(databaseFailure.service.filter(request)).rejects.toThrow(
      "database unavailable",
    );

    const accessFailure = fixture({ rows: [row(10, firstUserId)] });
    accessFailure.check.mockRejectedValueOnce(new Error("access unavailable"));
    await expect(accessFailure.service.filter(request)).rejects.toThrow(
      "access unavailable",
    );
  });

  it("returns one generic no-store HTTP error for database and access uncertainty", async () => {
    const pool = {
      query: vi.fn(async () => {
        throw new Error("database unavailable");
      }),
    };
    const server = createServer({
      pool: pool as never,
      catalogPool: pool as never,
      identityVerifier: {
        verify: vi.fn(async () => ({ issuer: "human", subject: "human" })),
      },
      galleryServiceIdentityVerifier: {
        verify: vi.fn(async (token: string) => {
          if (token !== "service-token") throw new Error("wrong service");
          return { issuer: "service", clientId: "topomare-wabp-gallery-service" };
        }),
      },
      wabpProviderNamespace: "wabp-production",
      piwigoProviderNamespace,
    });
    try {
      const response = await server.inject({
        method: "POST",
        url: "/v1/integrations/piwigo/filter-active-users",
        headers: { authorization: "Bearer service-token" },
        payload: request,
      });
      expect(response.statusCode).toBe(503);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.json()).toEqual({
        error: "gallery_active_users_filter_unavailable",
      });
    } finally {
      await server.close();
    }
  });
});
