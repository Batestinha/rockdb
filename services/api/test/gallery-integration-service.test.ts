import { describe, expect, it, vi } from "vitest";
import {
  GalleryIntegrationError,
  GalleryIntegrationService,
} from "../src/gallery-integration-service.js";

const userId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a";

function fixture(input: {
  rows?: unknown[];
  decisions?: Partial<Record<string, boolean>>;
} = {}) {
  const query = vi.fn(async () => ({
    rows: input.rows ?? [{
      provider_namespace: "piwigo-production",
      provider_subject: "42",
      display_name: "Mapped Climber",
      status: "ACTIVE",
    }],
  }));
  const check = vi.fn(async ({ permissionKey }: { permissionKey: string }) => ({
    allowed: input.decisions?.[permissionKey] ?? true,
    reason: input.decisions?.[permissionKey] === false ? "DEFAULT_DENY" : "ALLOWED",
    matchingGrantIds: [],
  }));
  return {
    service: new GalleryIntegrationService(
      { query } as never,
      { check } as never,
      "piwigo-production",
    ),
    query,
    check,
  };
}

describe("Gallery integration service", () => {
  it("projects one exact immutable link and hardcoded permission set", async () => {
    const { service, query, check } = fixture({
      decisions: { "gallery.admin": false },
    });

    await expect(service.projectBrowserSession(userId)).resolves.toEqual({
      schemaVersion: 1,
      topomareUserId: userId,
      displayName: "Mapped Climber",
      piwigoProviderNamespace: "piwigo-production",
      piwigoUserId: 42,
      accountStatus: "ACTIVE",
      permissions: { launch: true, view: true, upload: true, admin: false },
    });
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("FROM iam.piwigo_user_links AS links"),
      ["piwigo-production", userId],
    );
    expect(check.mock.calls.map(([input]) => input)).toEqual([
      { userId, applicationKey: "gallery", permissionKey: "app.launch" },
      { userId, applicationKey: "gallery", permissionKey: "gallery.view" },
      { userId, applicationKey: "gallery", permissionKey: "gallery.upload" },
      { userId, applicationKey: "gallery", permissionKey: "gallery.admin" },
    ]);
  });

  it("fails before projection lookup when launch or view is denied", async () => {
    for (const permission of ["app.launch", "gallery.view"] as const) {
      const { service, query } = fixture({ decisions: { [permission]: false } });
      await expect(service.projectBrowserSession(userId)).rejects.toMatchObject<
        Partial<GalleryIntegrationError>
      >({ code: "access_denied", permission, accessReason: "DEFAULT_DENY" });
      expect(query).not.toHaveBeenCalled();
    }
  });

  it("fails closed on missing, ambiguous, inactive, or malformed projections", async () => {
    const cases: Array<{ rows: unknown[]; code: string }> = [
      { rows: [], code: "projection_missing" },
      {
        rows: [
          {
            provider_namespace: "piwigo-production",
            provider_subject: "42",
            display_name: "One",
            status: "ACTIVE",
          },
          {
            provider_namespace: "piwigo-production",
            provider_subject: "43",
            display_name: "Two",
            status: "ACTIVE",
          },
        ],
        code: "projection_ambiguous",
      },
      {
        rows: [{
          provider_namespace: "piwigo-production",
          provider_subject: "42",
          display_name: "Inactive",
          status: "SUSPENDED",
        }],
        code: "account_inactive",
      },
      {
        rows: [{
          provider_namespace: "wrong namespace",
          provider_subject: "42",
          display_name: "Malformed",
          status: "ACTIVE",
        }],
        code: "projection_invalid",
      },
    ];

    for (const testCase of cases) {
      await expect(fixture({ rows: testCase.rows }).service.projectBrowserSession(userId))
        .rejects.toMatchObject({ code: testCase.code });
    }
  });
});
