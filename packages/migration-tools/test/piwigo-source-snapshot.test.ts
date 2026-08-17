import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  PIWIGO_COMMUNITY_EFFECTIVE_RIGHTS_CONTRACT,
  PIWIGO_WABP_JOIN_TOKEN_ALGORITHM,
  PIWIGO_WABP_JOIN_TOKEN_DOMAIN,
  PiwigoSourceSnapshotV1Schema,
  buildPiwigoSourceSnapshot,
  createHmacWabpJoinTokenFactory,
  type PiwigoSourceSnapshotReader,
} from "../src/piwigo-source-snapshot.js";

interface SourceRows {
  users: unknown;
  userInfos: unknown;
  groups: unknown;
  userGroups: unknown;
  userCategoryAccess: unknown;
  groupCategoryAccess: unknown;
  categories: unknown;
  communityConfiguration: unknown;
  communityPermissions: unknown;
  communityDeleteGrants: unknown;
  mediaItems: unknown;
  mediaCategoryMemberships: unknown;
  finalizedWabpLinks: unknown;
  wabpAccountMarkers: unknown;
  plugins: unknown;
  registrationPolicy: unknown;
}

const fixtureUrl = new URL("fixtures/piwigo-source-rows-v1.json", import.meta.url);
const hmacKey = new Uint8Array(32).fill(0x11);
const captureEpochSha256 = "9".repeat(64);

async function sourceRows(): Promise<SourceRows> {
  return JSON.parse(await readFile(fixtureUrl, "utf8")) as SourceRows;
}

function reader(source: SourceRows): PiwigoSourceSnapshotReader {
  return {
    async readFrozenSourceRows() {
      return source;
    },
  };
}

const hmacOptions = {
  captureEpochSha256,
  providerNamespace: "piwigo-production",
  hmacKey,
  canonicalizeWabpJid(value: string) {
    return value.replace(/@s\.whatsapp\.net$/u, "@c.us");
  },
} as const;

describe("Piwigo source snapshot", () => {
  it("builds a deterministic, permission-complete snapshot without serializing a raw JID", async () => {
    const source = await sourceRows();
    const first = await buildPiwigoSourceSnapshot(reader(source), hmacOptions);
    const reversed = Object.fromEntries(
      Object.entries(source).map(([key, value]) => [
        key,
        Array.isArray(value) ? [...value].reverse() : value,
      ]),
    ) as unknown as SourceRows;
    const second = await buildPiwigoSourceSnapshot(reader(reversed), hmacOptions);

    expect(first.canonicalPayload).toBe(second.canonicalPayload);
    expect(first.snapshotSha256).toBe(second.snapshotSha256);
    expect(first.snapshot).toMatchObject({
      captureEpochSha256,
      providerNamespace: "piwigo-production",
      wabpJoinTokenMetadata: {
        algorithm: "HMAC-SHA-256",
        domain: "topomare.identity-migration.wabp-piwigo-join.v1",
      },
      communityEffectiveRightsContract: "PIWIGO_COMMUNITY_16_F_EFFECTIVE_RIGHTS_V1",
      pendingApprovalGroupId: 7,
      registrationPolicy: {
        allowUserRegistration: true,
        localAdminApprovalRegistrationOpen: true,
      },
      inventory: {
        humanAccountCount: 2,
        systemPrincipalCount: 1,
        guestPrincipalCount: 1,
        genericPrincipalCount: 0,
        missingHumanMailAddressCount: 0,
        missingSystemMailAddressCount: 1,
        groupMembershipCount: 2,
        userCategoryAccessCount: 1,
        groupCategoryAccessCount: 1,
        categoryCount: 3,
        communityPermissionCount: 3,
        communityDeleteGrantCount: 1,
        acceptedCommunityDeleteGrantCount: 1,
        pendingCommunityDeleteGrantCount: 0,
        mediaItemCount: 3,
        mediaCategoryMembershipCount: 4,
        mediaOwnerCount: 2,
        categoryMediaOwnerCount: 3,
        finalizedWabpLinkCount: 1,
        pluginCount: 3,
      },
    });
    expect(first.snapshot.humanAccounts.map((row) => row.piwigoUserId)).toEqual([11, 12]);
    expect(first.snapshot.systemPrincipals).toMatchObject([
      { piwigoUserId: 2, status: "guest", mailAddress: null, registrationDate: null },
    ]);
    expect(first.snapshot.humanAccounts[0]).toMatchObject({ pendingApproval: true });
    expect(first.snapshot.categories.map((row) => row.id)).toEqual([1, 41, 42]);
    expect(first.snapshot.categories.filter((row) => row.communityOwnerUserId !== null)).toEqual([
      expect.objectContaining({ id: 41, communityOwnerUserId: 11 }),
      expect.objectContaining({ id: 42, communityOwnerUserId: 12 }),
    ]);
    expect(first.snapshot.communityPermissions.map((row) => row.id)).toEqual([1, 2, 3]);
    expect(first.snapshot.communityPermissions).toEqual([
      expect.objectContaining({
        id: 1,
        type: "any_registered_user",
        categoryId: 1,
        recursive: true,
        createSubcategories: true,
        moderated: false,
        photoQuota: { sourceValue: null, mode: "UNLIMITED", limit: null },
        storageQuotaMegabytes: { sourceValue: null, mode: "UNLIMITED", limit: null },
      }),
      expect.objectContaining({
        id: 2,
        type: "user",
        userId: 11,
        photoQuota: { sourceValue: 25, mode: "LIMITED", limit: 25 },
        storageQuotaMegabytes: { sourceValue: 512, mode: "LIMITED", limit: 512 },
      }),
      expect.objectContaining({
        id: 3,
        type: "group",
        groupId: 3,
        photoQuota: { sourceValue: 0, mode: "UNLIMITED", limit: null },
        storageQuotaMegabytes: { sourceValue: -1, mode: "UNLIMITED", limit: null },
      }),
    ]);
    expect(first.snapshot.effectiveCommunityRights).toEqual([
      {
        piwigoUserId: 11,
        communityEnabled: true,
        hasEffectiveUpload: true,
        uploadWholeGallery: false,
        createWholeGallery: false,
        userAlbum: false,
        uploadCategoryIds: [1],
        createCategoryIds: [1],
        permissionIds: [1, 2],
      },
      {
        piwigoUserId: 12,
        communityEnabled: true,
        hasEffectiveUpload: true,
        uploadWholeGallery: true,
        createWholeGallery: true,
        userAlbum: false,
        uploadCategoryIds: [1, 41, 42],
        createCategoryIds: [1, 41, 42],
        permissionIds: [1, 3],
      },
    ]);
    expect(first.snapshot.communityDeleteGrants).toEqual([
      expect.objectContaining({ ownerUserId: 11, granteeUserId: 12 }),
    ]);
    expect(first.snapshot.mediaOwnershipEvidence).toHaveLength(2);
    expect(first.snapshot.mediaOwnershipEvidence[0]).toMatchObject({
      piwigoUserId: 11,
      mediaCount: 2,
      privacyLevels: [
        { privacyLevel: 0, mediaCount: 1 },
        { privacyLevel: 8, mediaCount: 1 },
      ],
    });
    expect(first.snapshot.categoryMediaOwnershipEvidence).toHaveLength(3);
    expect(first.snapshot.categoryMediaOwnershipEvidence[1]).toMatchObject({
      categoryId: 42,
      piwigoUserId: 11,
      mediaCount: 1,
      storage: null,
      association: { mediaCount: 1 },
    });
    for (const evidence of [
      ...first.snapshot.mediaOwnershipEvidence,
      ...first.snapshot.categoryMediaOwnershipEvidence,
    ]) {
      expect(evidence.mediaIdSetSha256).toMatch(/^[a-f0-9]{64}$/u);
    }
    expect(first.snapshot.collisionReport).toEqual({
      usernames: [{ normalizedValue: "alice", piwigoUserIds: [11, 12] }],
      mailAddresses: [{ normalizedValue: "alice@example.test", piwigoUserIds: [11, 12] }],
    });
    expect(first.snapshot.finalizedWabpLinks[0]?.wabpJoinToken).toMatch(/^[a-f0-9]{64}$/u);
    expect(first.canonicalPayload).not.toContain("123456789@c.us");
    expect(JSON.stringify(first.snapshot)).not.toContain("whatsappJid");
    expect(first.canonicalPayload).not.toContain('"imageId":');
    expect(first.canonicalPayload).not.toContain('"piwigoImageIds":');
    expect(first.snapshot).not.toHaveProperty("generatedAt");
  });

  it("normalizes direct, group, any-registered, and recursive Community rights", async () => {
    const source = await sourceRows();
    const userInfos = source.userInfos as Array<Record<string, unknown>>;
    const categories = source.categories as Array<Record<string, unknown>>;
    const permission = {
      groupId: null,
      userId: null,
      categoryId: null,
      userAlbum: false,
      recursive: false,
      createSubcategories: false,
      moderated: false,
      nbPhotos: null,
      storageMegabytes: null,
    };
    const artifact = await buildPiwigoSourceSnapshot(
      reader({
        ...source,
        userInfos: userInfos.map((row) =>
          row.userId === 12 ? { ...row, status: "normal" } : row,
        ),
        categories: [
          ...categories.map((category) => ({
            ...category,
            status: "public",
            visible: true,
          })),
          {
            id: 43,
            parentId: 41,
            upperCategoryIds: [1, 41, 43],
            status: "public",
            visible: true,
            communityOwnerUserId: null,
          },
        ],
        communityPermissions: [
          {
            ...permission,
            id: 11,
            type: "user",
            userId: 11,
            categoryId: 41,
            recursive: true,
            createSubcategories: true,
          },
          {
            ...permission,
            id: 12,
            type: "group",
            groupId: 3,
            categoryId: 42,
          },
          {
            ...permission,
            id: 13,
            type: "any_registered_user",
            categoryId: 1,
          },
        ],
      }),
      hmacOptions,
    );

    expect(artifact.snapshot.effectiveCommunityRights).toEqual([
      expect.objectContaining({
        piwigoUserId: 11,
        uploadCategoryIds: [1, 41, 43],
        createCategoryIds: [41, 43],
        permissionIds: [11, 13],
      }),
      expect.objectContaining({
        piwigoUserId: 12,
        uploadCategoryIds: [1, 42],
        createCategoryIds: [],
        permissionIds: [12, 13],
      }),
    ]);
  });

  it("pins user-album, disabled-plugin, and view-only Community behavior", async () => {
    const userAlbumSource = await sourceRows();
    const userAlbum = await buildPiwigoSourceSnapshot(
      reader({
        ...userAlbumSource,
        communityConfiguration: {
          userAlbumsEnabled: true,
          userAlbumsParentCategoryId: 1,
        },
        communityPermissions: [
          {
            id: 21,
            type: "user",
            groupId: null,
            userId: 11,
            categoryId: null,
            userAlbum: true,
            recursive: false,
            createSubcategories: false,
            moderated: true,
            nbPhotos: null,
            storageMegabytes: null,
          },
        ],
      }),
      hmacOptions,
    );
    expect(userAlbum.snapshot.effectiveCommunityRights[0]).toEqual({
      piwigoUserId: 11,
      communityEnabled: true,
      hasEffectiveUpload: true,
      uploadWholeGallery: false,
      createWholeGallery: false,
      userAlbum: true,
      uploadCategoryIds: [],
      createCategoryIds: [],
      permissionIds: [21],
    });

    const disabledSource = await sourceRows();
    const plugins = disabledSource.plugins as Array<Record<string, unknown>>;
    const disabled = await buildPiwigoSourceSnapshot(
      reader({
        ...disabledSource,
        plugins: plugins.map((plugin) =>
          plugin.id === "community" ? { ...plugin, state: "inactive" } : plugin,
        ),
      }),
      hmacOptions,
    );
    expect(disabled.snapshot.effectiveCommunityRights).toEqual([
      expect.objectContaining({
        piwigoUserId: 11,
        communityEnabled: false,
        hasEffectiveUpload: false,
        uploadCategoryIds: [],
        permissionIds: [],
      }),
      expect.objectContaining({
        piwigoUserId: 12,
        communityEnabled: false,
        hasEffectiveUpload: false,
        uploadWholeGallery: false,
        createWholeGallery: false,
        uploadCategoryIds: [],
        permissionIds: [],
      }),
    ]);

    const viewOnlySource = await sourceRows();
    const viewOnly = await buildPiwigoSourceSnapshot(
      reader({
        ...viewOnlySource,
        communityPermissions: [],
        userCategoryAccess: [{ userId: 11, categoryId: 41 }],
      }),
      hmacOptions,
    );
    expect(viewOnly.snapshot.effectiveCommunityRights[0]).toMatchObject({
      piwigoUserId: 11,
      communityEnabled: false,
      hasEffectiveUpload: false,
      uploadCategoryIds: [],
      createCategoryIds: [],
      permissionIds: [],
    });
  });

  it("rejects an effective-upload attestation that disagrees with its signed facts", async () => {
    const artifact = await buildPiwigoSourceSnapshot(reader(await sourceRows()), hmacOptions);
    const tampered = structuredClone(artifact.snapshot);
    tampered.effectiveCommunityRights[0]!.hasEffectiveUpload = false;

    expect(PiwigoSourceSnapshotV1Schema.safeParse(tampered).success).toBe(false);
  });

  it("fails closed when the active Community plugin is outside the pinned semantics", async () => {
    const source = await sourceRows();
    const plugins = source.plugins as Array<Record<string, unknown>>;

    await expect(
      buildPiwigoSourceSnapshot(
        reader({
          ...source,
          plugins: plugins.map((plugin) =>
            plugin.id === "community" ? { ...plugin, version: "17.0" } : plugin,
          ),
        }),
        hmacOptions,
      ),
    ).rejects.toMatchObject({ code: "inconsistent_source_rows" });
  });

  it("reads one coherent frozen source object exactly once", async () => {
    const source = await sourceRows();
    let readCount = 0;
    const frozenReader: PiwigoSourceSnapshotReader = {
      async readFrozenSourceRows() {
        readCount += 1;
        return source;
      },
    };

    await buildPiwigoSourceSnapshot(frozenReader, hmacOptions);

    expect(readCount).toBe(1);
    expect(Object.keys(frozenReader)).toEqual(["readFrozenSourceRows"]);
  });

  it("pins the cross-export HMAC contract and maps an explicit provider alias", () => {
    const token = createHmacWabpJoinTokenFactory({
      hmacKey,
      canonicalizeWabpJid: (value) => value.replace(/@s\.whatsapp\.net$/u, "@c.us"),
    })({ scopeId: "scope-alpha", whatsappJid: "123456789@s.whatsapp.net" });

    expect(PIWIGO_WABP_JOIN_TOKEN_DOMAIN).toBe(
      "topomare.identity-migration.wabp-piwigo-join.v1",
    );
    expect(PIWIGO_WABP_JOIN_TOKEN_ALGORITHM).toBe("HMAC-SHA-256");
    expect(PIWIGO_COMMUNITY_EFFECTIVE_RIGHTS_CONTRACT).toBe(
      "PIWIGO_COMMUNITY_16_F_EFFECTIVE_RIGHTS_V1",
    );
    expect(token).toBe("4f5ce6171d0bb804ab9c58a47a7a5f34e4f1c3152550bc31e8fb682b6063a4f0");
  });

  it("rejects short keys and invalid or non-idempotent JID canonicalizers", () => {
    expect(() =>
      createHmacWabpJoinTokenFactory({
        hmacKey: new Uint8Array(31),
        canonicalizeWabpJid: (value) => value,
      }),
    ).toThrowError(expect.objectContaining({ code: "invalid_wabp_join_key" }));

    const invalid = createHmacWabpJoinTokenFactory({
      hmacKey,
      canonicalizeWabpJid: () => "",
    });
    expect(() => invalid({ scopeId: "scope-alpha", whatsappJid: "source" })).toThrowError(
      expect.objectContaining({ code: "invalid_wabp_canonicalizer" }),
    );

    const nonIdempotent = createHmacWabpJoinTokenFactory({
      hmacKey,
      canonicalizeWabpJid: (value) =>
        value === "123456789@c.us" ? "123456789@lid" : "123456789@c.us",
    });
    expect(() =>
      nonIdempotent({ scopeId: "scope-alpha", whatsappJid: "source" }),
    ).toThrowError(expect.objectContaining({ code: "invalid_wabp_canonicalizer" }));

    const unsupported = createHmacWabpJoinTokenFactory({
      hmacKey,
      canonicalizeWabpJid: () => "123456789@s.whatsapp.net",
    });
    expect(() => unsupported({ scopeId: "scope-alpha", whatsappJid: "source" })).toThrowError(
      expect.objectContaining({ code: "invalid_wabp_canonicalizer" }),
    );

    const rawJid = "123456789@s.whatsapp.net";
    const throwingCanonicalizer = createHmacWabpJoinTokenFactory({
      hmacKey,
      canonicalizeWabpJid: () => {
        throw new Error(`source adapter leaked ${rawJid}`);
      },
    });
    let firstError: unknown;
    try {
      throwingCanonicalizer({ scopeId: "scope-alpha", whatsappJid: rawJid });
    } catch (error) {
      firstError = error;
    }
    expect(firstError).toMatchObject({
      code: "invalid_wabp_canonicalizer",
      message: "the WABP JID canonicalizer failed",
    });
    expect(String(firstError)).not.toContain(rawJid);

    const throwingOnIdempotenceCheck = createHmacWabpJoinTokenFactory({
      hmacKey,
      canonicalizeWabpJid: (value) => {
        if (value.endsWith("@c.us")) throw new Error(`canonical adapter leaked ${value}`);
        return rawJid.replace(/@s\.whatsapp\.net$/u, "@c.us");
      },
    });
    let secondError: unknown;
    try {
      throwingOnIdempotenceCheck({ scopeId: "scope-alpha", whatsappJid: rawJid });
    } catch (error) {
      secondError = error;
    }
    expect(secondError).toMatchObject({
      code: "invalid_wabp_canonicalizer",
      message: "the WABP JID canonicalizer failed",
    });
    expect(String(secondError)).not.toContain("123456789@c.us");
  });

  it("sanitizes custom join-token factory failures", async () => {
    const source = await sourceRows();
    const rawJid = "123456789@c.us";
    let thrown: unknown;
    try {
      await buildPiwigoSourceSnapshot(reader(source), {
        captureEpochSha256,
        providerNamespace: "piwigo-production",
        createWabpJoinToken: ({ whatsappJid }) => {
          throw new Error(`join adapter leaked ${whatsappJid}`);
        },
      });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toMatchObject({
      code: "wabp_join_token_failed",
      message: "the WABP join-token function failed",
    });
    expect(String(thrown)).not.toContain(rawJid);
  });

  it("rejects a secret-bearing row at the strict source boundary", async () => {
    const source = await sourceRows();
    const users = source.users as Array<Record<string, unknown>>;
    const withPassword: SourceRows = {
      ...source,
      users: users.map((user, index) =>
        index === 0 ? { ...user, password: "must-never-cross-this-boundary" } : user,
      ),
    };

    await expect(
      buildPiwigoSourceSnapshot(reader(withPassword), hmacOptions),
    ).rejects.toMatchObject({ code: "invalid_source_rows" });

    const mediaItems = source.mediaItems as Array<Record<string, unknown>>;
    await expect(
      buildPiwigoSourceSnapshot(
        reader({
          ...source,
          mediaItems: mediaItems.map((item, index) =>
            index === 0 ? { ...item, file: "must-not-enter-the-snapshot" } : item,
          ),
        }),
        hmacOptions,
      ),
    ).rejects.toMatchObject({ code: "invalid_source_rows" });
  });

  it("fails closed for orphaned permission evidence and missing approval semantics", async () => {
    const source = await sourceRows();
    await expect(
      buildPiwigoSourceSnapshot(
        reader({ ...source, userCategoryAccess: [{ userId: 999, categoryId: 42 }] }),
        hmacOptions,
      ),
    ).rejects.toMatchObject({ code: "inconsistent_source_rows" });

    const groups = source.groups as Array<Record<string, unknown>>;
    await expect(
      buildPiwigoSourceSnapshot(
        reader({
          ...source,
          groups: groups.map((group) =>
            group.name === "Pending Approval" ? { ...group, name: "pending approval" } : group,
          ),
        }),
        hmacOptions,
      ),
    ).rejects.toMatchObject({ code: "inconsistent_source_rows" });
  });

  it("fails closed for inconsistent Community, category, and media authorization evidence", async () => {
    const source = await sourceRows();
    const permissions = source.communityPermissions as Array<Record<string, unknown>>;
    await expect(
      buildPiwigoSourceSnapshot(
        reader({
          ...source,
          communityPermissions: permissions.map((permission) =>
            permission.id === 2 ? { ...permission, groupId: 3 } : permission,
          ),
        }),
        hmacOptions,
      ),
    ).rejects.toMatchObject({ code: "inconsistent_source_rows" });

    const categories = source.categories as Array<Record<string, unknown>>;
    await expect(
      buildPiwigoSourceSnapshot(
        reader({
          ...source,
          categories: categories.map((category) =>
            category.id === 41 ? { ...category, communityOwnerUserId: 999 } : category,
          ),
        }),
        hmacOptions,
      ),
    ).rejects.toMatchObject({ code: "inconsistent_source_rows" });

    const mediaItems = source.mediaItems as Array<Record<string, unknown>>;
    await expect(
      buildPiwigoSourceSnapshot(
        reader({
          ...source,
          mediaItems: mediaItems.map((item) =>
            item.imageId === 101 ? { ...item, addedByUserId: 999 } : item,
          ),
        }),
        hmacOptions,
      ),
    ).rejects.toMatchObject({ code: "inconsistent_source_rows" });

    await expect(
      buildPiwigoSourceSnapshot(
        reader({
          ...source,
          mediaCategoryMemberships: [{ imageId: 999, categoryId: 41 }],
        }),
        hmacOptions,
      ),
    ).rejects.toMatchObject({ code: "inconsistent_source_rows" });

    await expect(
      buildPiwigoSourceSnapshot(
        reader({
          ...source,
          categories: categories.map((category) =>
            category.id === 42 ? { ...category, upperCategoryIds: [42] } : category,
          ),
        }),
        hmacOptions,
      ),
    ).rejects.toMatchObject({ code: "inconsistent_source_rows" });

    await expect(
      buildPiwigoSourceSnapshot(
        reader({
          ...source,
          communityPermissions: permissions.map((permission) =>
            permission.id === 1 ? { ...permission, nbPhotos: -2 } : permission,
          ),
        }),
        hmacOptions,
      ),
    ).rejects.toMatchObject({ code: "invalid_source_rows" });
  });

  it("rejects impossible dates, reversed link timestamps, and ambiguous Community locations", async () => {
    const source = await sourceRows();
    const userInfos = source.userInfos as Array<Record<string, unknown>>;
    await expect(
      buildPiwigoSourceSnapshot(
        reader({
          ...source,
          userInfos: userInfos.map((row) =>
            row.userId === 11 ? { ...row, registrationDate: "2026-02-30T09:00:00Z" } : row,
          ),
        }),
        hmacOptions,
      ),
    ).rejects.toMatchObject({ code: "invalid_source_rows" });

    const links = source.finalizedWabpLinks as Array<Record<string, unknown>>;
    await expect(
      buildPiwigoSourceSnapshot(
        reader({
          ...source,
          finalizedWabpLinks: links.map((row) => ({
            ...row,
            lastUsedOn: "2026-08-14T09:04:59Z",
          })),
        }),
        hmacOptions,
      ),
    ).rejects.toMatchObject({ code: "inconsistent_source_rows" });

    const markers = source.wabpAccountMarkers as Array<Record<string, unknown>>;
    await expect(
      buildPiwigoSourceSnapshot(
        reader({
          ...source,
          wabpAccountMarkers: markers.map((row) => ({
            ...row,
            passwordSetupOn: "2026-08-14T09:00:59Z",
          })),
        }),
        hmacOptions,
      ),
    ).rejects.toMatchObject({ code: "inconsistent_source_rows" });

    const permissions = source.communityPermissions as Array<Record<string, unknown>>;
    await expect(
      buildPiwigoSourceSnapshot(
        reader({
          ...source,
          communityPermissions: [
            ...permissions,
            { ...permissions[0], id: 99, moderated: false },
          ],
        }),
        hmacOptions,
      ),
    ).rejects.toMatchObject({ code: "inconsistent_source_rows" });

    await expect(
      buildPiwigoSourceSnapshot(
        reader({
          ...source,
          communityPermissions: permissions.map((row) =>
            row.id === 2
              ? {
                  ...row,
                  categoryId: null,
                  userAlbum: true,
                  recursive: true,
                }
              : row,
          ),
        }),
        hmacOptions,
      ),
    ).rejects.toMatchObject({ code: "inconsistent_source_rows" });
  });

  it("requires registration policy evidence and binds the provider namespace into the digest", async () => {
    const source = await sourceRows();
    await expect(
      buildPiwigoSourceSnapshot(
        reader({ ...source, registrationPolicy: { allowUserRegistration: true } }),
        hmacOptions,
      ),
    ).rejects.toMatchObject({ code: "invalid_source_rows" });

    const first = await buildPiwigoSourceSnapshot(reader(source), hmacOptions);
    const second = await buildPiwigoSourceSnapshot(reader(source), {
      ...hmacOptions,
      providerNamespace: "piwigo-replacement",
    });
    expect(second.snapshotSha256).not.toBe(first.snapshotSha256);
    expect(second.canonicalPayload).toContain("piwigo-replacement");
  });

  it("rejects canonical WABP joins that collapse onto one scope token", async () => {
    const source = await sourceRows();
    const links = source.finalizedWabpLinks as Array<Record<string, unknown>>;
    await expect(
      buildPiwigoSourceSnapshot(
        reader({
          ...source,
          finalizedWabpLinks: [
            ...links,
            {
              userId: 12,
              scopeId: "scope-alpha",
              whatsappJid: "987654321@c.us",
              linkedOn: "2026-08-15T10:31:00Z",
              lastUsedOn: null,
            },
          ],
        }),
        {
          captureEpochSha256,
          providerNamespace: "piwigo-production",
          createWabpJoinToken: () => "a".repeat(64),
        },
      ),
    ).rejects.toMatchObject({ code: "inconsistent_source_rows" });
  });
});
