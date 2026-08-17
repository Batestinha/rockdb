import { describe, expect, it } from "vitest";
import {
  PIWIGO_ACTIVE_USERS_FILTER_MAX_IDS,
  PIWIGO_ALBUM_UPLOAD_OBSERVED_ACTION,
  PiwigoAlbumObservedCallbackReceiptV1Schema,
  PiwigoAlbumObservedCallbackRequestV1Schema,
  PiwigoAlbumUploadObservedPayloadV3Schema,
  PiwigoActiveUsersFilterRequestV1Schema,
  PiwigoActiveUsersFilterResponseV1Schema,
  PiwigoSessionProjectionV1Schema,
  PiwigoServiceOperationAuthorizationRequestV1Schema,
  PiwigoServiceOperationAuthorizationResponseV1Schema,
  PiwigoSubjectAuthorizationRequestV1Schema,
  PiwigoSubjectAuthorizationResponseV1Schema,
} from "../src/gallery.js";

const userId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a";

describe("Piwigo integration contracts", () => {
  it("pins the exact durable Piwigo-to-WABP callback and receipt", () => {
    const payload = {
      eventId: `piwigo-image:${"a".repeat(64)}`,
      scopeId: "scope-a",
      albumId: 7,
      albumName: "Coast",
      siteLabel: "Topomare",
      userDisplayName: "Uploader",
      observedAt: "2026-08-17T12:00:00Z",
      files: [{
        imageId: 91,
        filename: "boulder.jpg",
        mimeType: "image/jpeg",
        sha256: "b".repeat(64),
      }],
    };
    expect(PiwigoAlbumUploadObservedPayloadV3Schema.parse(payload)).toEqual(payload);

    const request = {
      schemaVersion: 1,
      eventId: payload.eventId,
      action: PIWIGO_ALBUM_UPLOAD_OBSERVED_ACTION,
      payloadVersion: 3,
      payloadSha256: "c".repeat(64),
      payloadJson: JSON.stringify(payload),
    } as const;
    const receipt = {
      schemaVersion: 1,
      eventId: payload.eventId,
      payloadSha256: request.payloadSha256,
      processed: true,
    } as const;
    expect(PiwigoAlbumObservedCallbackRequestV1Schema.parse(request)).toEqual(request);
    expect(PiwigoAlbumObservedCallbackReceiptV1Schema.parse(receipt)).toEqual(receipt);

    for (const invalid of [
      { ...request, action: "wabp.piwigo.albumUploadObserved" },
      { ...request, payloadVersion: 2 },
      { ...request, payloadSha256: "C".repeat(64) },
      { ...request, leaseToken: "must-stay-inside-piwigo" },
      { ...request, botSecret: "legacy-secret" },
      { ...request, whatsappJid: "351000000000@s.whatsapp.net" },
    ]) {
      expect(PiwigoAlbumObservedCallbackRequestV1Schema.safeParse(invalid).success).toBe(false);
    }
    expect(PiwigoAlbumObservedCallbackReceiptV1Schema.safeParse({
      ...receipt,
      processed: false,
    }).success).toBe(false);
    expect(PiwigoAlbumUploadObservedPayloadV3Schema.safeParse({
      ...payload,
      files: [...payload.files, payload.files[0]],
    }).success).toBe(false);
    expect(PiwigoAlbumUploadObservedPayloadV3Schema.safeParse({
      ...payload,
      observedAt: undefined,
    }).success).toBe(false);
    expect(PiwigoAlbumUploadObservedPayloadV3Schema.safeParse({
      ...payload,
      observedAt: "2026-02-30T12:00:00Z",
    }).success).toBe(false);
    expect(PiwigoAlbumUploadObservedPayloadV3Schema.safeParse({
      ...payload,
      observedAt: "2026-08-17T12:00:00.000Z",
    }).success).toBe(false);
  });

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

  it("accepts only bounded, strictly sorted, duplicate-free Piwigo ID filters", () => {
    const request = {
      schemaVersion: 1,
      piwigoProviderNamespace: "piwigo-production",
      piwigoUserIds: [1, 42, Number.MAX_SAFE_INTEGER],
    } as const;
    const response = {
      schemaVersion: 1,
      piwigoProviderNamespace: "piwigo-production",
      activePiwigoUserIds: [1, Number.MAX_SAFE_INTEGER],
    } as const;

    expect(PiwigoActiveUsersFilterRequestV1Schema.parse(request)).toEqual(request);
    expect(PiwigoActiveUsersFilterResponseV1Schema.parse(response)).toEqual(response);
    expect(PiwigoActiveUsersFilterRequestV1Schema.parse({
      ...request,
      piwigoUserIds: [],
    }).piwigoUserIds).toEqual([]);
    expect(PiwigoActiveUsersFilterRequestV1Schema.parse({
      ...request,
      piwigoUserIds: Array.from(
        { length: PIWIGO_ACTIVE_USERS_FILTER_MAX_IDS },
        (_, index) => index + 1,
      ),
    }).piwigoUserIds).toHaveLength(PIWIGO_ACTIVE_USERS_FILTER_MAX_IDS);
    expect(PiwigoActiveUsersFilterRequestV1Schema.safeParse({
      ...request,
      piwigoUserIds: Array.from(
        { length: PIWIGO_ACTIVE_USERS_FILTER_MAX_IDS + 1 },
        (_, index) => index + 1,
      ),
    }).success).toBe(false);

    for (const piwigoUserIds of [
      [1, 1],
      [42, 1],
      [0],
      [-1],
      [1.5],
      [Number.MAX_SAFE_INTEGER + 1],
    ]) {
      expect(PiwigoActiveUsersFilterRequestV1Schema.safeParse({
        ...request,
        piwigoUserIds,
      }).success).toBe(false);
      expect(PiwigoActiveUsersFilterResponseV1Schema.safeParse({
        ...response,
        activePiwigoUserIds: piwigoUserIds,
      }).success).toBe(false);
    }
  });

  it("rejects identity inputs and extra fields from the active-user filter", () => {
    const request = {
      schemaVersion: 1,
      piwigoProviderNamespace: "piwigo-production",
      piwigoUserIds: [42],
    } as const;

    for (const identityField of [
      { topomareUserId: userId },
      { whatsappJid: "351000000000@s.whatsapp.net" },
      { phone: "+351000000000" },
      { email: "person@example.invalid" },
      { username: "legacy-gallery-user" },
    ]) {
      expect(PiwigoActiveUsersFilterRequestV1Schema.safeParse({
        ...request,
        ...identityField,
      }).success).toBe(false);
    }
    expect(PiwigoActiveUsersFilterRequestV1Schema.safeParse({
      schemaVersion: 1,
      piwigoUserIds: [42],
    }).success).toBe(false);
    expect(PiwigoActiveUsersFilterResponseV1Schema.safeParse({
      schemaVersion: 1,
      piwigoProviderNamespace: "piwigo-production",
      activePiwigoUserIds: [42],
      deniedPiwigoUserIds: [43],
    }).success).toBe(false);
  });
});
