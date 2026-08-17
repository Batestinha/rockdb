import { describe, expect, it } from "vitest";
import {
  PiwigoSessionProjectionV1Schema,
  PiwigoServiceOperationAuthorizationRequestV1Schema,
  PiwigoServiceOperationAuthorizationResponseV1Schema,
  PiwigoSubjectAuthorizationRequestV1Schema,
  PiwigoSubjectAuthorizationResponseV1Schema,
} from "../src/gallery.js";

const userId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a";

describe("Piwigo integration contracts", () => {
  it("accepts only the exact successful browser projection", () => {
    const projection = {
      schemaVersion: 1,
      topomareUserId: userId,
      displayName: "Mapped Climber",
      piwigoProviderNamespace: "piwigo-production",
      piwigoUserId: 42,
      accountStatus: "ACTIVE",
      permissions: {
        launch: true,
        view: true,
        upload: true,
        admin: false,
      },
    };

    expect(PiwigoSessionProjectionV1Schema.parse(projection)).toEqual(projection);
    expect(PiwigoSessionProjectionV1Schema.safeParse({
      ...projection,
      whatsappJid: "must-not-be-an-identity-input",
    }).success).toBe(false);
    expect(PiwigoSessionProjectionV1Schema.safeParse({
      ...projection,
      permissions: { ...projection.permissions, launch: false },
    }).success).toBe(false);
    expect(PiwigoSessionProjectionV1Schema.safeParse({
      ...projection,
      piwigoUserId: Number.MAX_SAFE_INTEGER + 1,
    }).success).toBe(false);
    expect(PiwigoSessionProjectionV1Schema.safeParse({
      ...projection,
      displayName: " Mapped Climber ",
    }).success).toBe(false);
  });

  it("binds service authorization to exact central and WABP identities", () => {
    const request = {
      schemaVersion: 1,
      topomareUserId: userId,
      wabpProviderNamespace: "wabp-production",
      wabpIdentityId: "identity-42",
      requiredPermission: "gallery.upload",
    } as const;

    expect(PiwigoSubjectAuthorizationRequestV1Schema.parse(request)).toEqual(request);

    for (const invalid of [
      { ...request, topomareUserId: "42" },
      { ...request, wabpProviderNamespace: "" },
      { ...request, wabpIdentityId: "identity with spaces" },
      { ...request, requiredPermission: "gallery.admin" },
      { ...request, requiredPermission: "app.launch" },
      {
        schemaVersion: 1,
        topomareUserId: userId,
        requiredPermission: "gallery.view",
      },
      {
        ...request,
        scopeId: "group-from-an-untrusted-payload",
      },
      { ...request, whatsappJid: "351000000000@s.whatsapp.net" },
      { ...request, phone: "+351000000000" },
      { ...request, username: "legacy-gallery-user" },
      { ...request, piwigoUserId: 42 },
    ]) {
      expect(PiwigoSubjectAuthorizationRequestV1Schema.safeParse(invalid).success).toBe(false);
    }
  });

  it("returns an exact affirmative authorization bound to both projections", () => {
    const response = {
      schemaVersion: 1,
      topomareUserId: userId,
      wabpProviderNamespace: "wabp-production",
      wabpIdentityId: "identity-42",
      piwigoProviderNamespace: "piwigo-production",
      piwigoUserId: 42,
      requiredPermission: "gallery.view",
      authorized: true,
    } as const;

    expect(PiwigoSubjectAuthorizationResponseV1Schema.parse(response)).toEqual(response);
    expect(PiwigoSubjectAuthorizationResponseV1Schema.safeParse({
      ...response,
      authorized: false,
    }).success).toBe(false);
    expect(PiwigoSubjectAuthorizationResponseV1Schema.safeParse({
      ...response,
      piwigoUserId: Number.MAX_SAFE_INTEGER + 1,
    }).success).toBe(false);
    expect(PiwigoSubjectAuthorizationResponseV1Schema.safeParse({
      ...response,
      whatsappJid: "must-not-be-an-identity-input",
    }).success).toBe(false);
  });

  it("authorizes only the three exact userless WABP Gallery operations", () => {
    for (const operation of [
      "INTEGRATION_STATUS",
      "ACCEPTED_MEDIA_TYPES",
      "DOWNLOAD_ANNOUNCEMENT_MEDIA",
    ] as const) {
      const request = { schemaVersion: 1, operation } as const;
      const response = { ...request, authorized: true } as const;
      expect(PiwigoServiceOperationAuthorizationRequestV1Schema.parse(request)).toEqual(request);
      expect(PiwigoServiceOperationAuthorizationResponseV1Schema.parse(response)).toEqual(response);
    }

    for (const invalid of [
      { schemaVersion: 1, operation: "DOWNLOAD_FOR_BOT" },
      { schemaVersion: 1, operation: "INTEGRATION_STATUS", topomareUserId: userId },
      { schemaVersion: 1 },
    ]) {
      expect(
        PiwigoServiceOperationAuthorizationRequestV1Schema.safeParse(invalid).success,
      ).toBe(false);
    }
    expect(
      PiwigoServiceOperationAuthorizationResponseV1Schema.safeParse({
        schemaVersion: 1,
        operation: "INTEGRATION_STATUS",
        authorized: false,
      }).success,
    ).toBe(false);
  });
});
