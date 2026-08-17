import { createHash, createHmac } from "node:crypto";
import { canonicalJson, NonEmptyIdentifierSchema, Sha256Schema } from "@topomare/contracts";
import { z } from "zod";

export const PIWIGO_SOURCE_SNAPSHOT_VERSION = 1 as const;
export const PIWIGO_WABP_JOIN_TOKEN_DOMAIN =
  "topomare.identity-migration.wabp-piwigo-join.v1" as const;
export const PIWIGO_WABP_JOIN_TOKEN_ALGORITHM = "HMAC-SHA-256" as const;
export const PIWIGO_COMMUNITY_EFFECTIVE_RIGHTS_CONTRACT =
  "PIWIGO_COMMUNITY_16_F_EFFECTIVE_RIGHTS_V1" as const;
export const PIWIGO_COLLISION_NORMALIZATION = "UNICODE_NFKC_TRIM_LOWER_V1" as const;
export const PIWIGO_MEDIA_ID_SET_DIGEST_CONTRACT =
  "SHA256_DOMAIN_SEPARATED_CANONICAL_PIWIGO_IMAGE_ID_SET_V1" as const;

const MAX_SOURCE_ROWS = 1_000_000;
const COMMUNITY_PLUGIN_ID = "community";
const COMMUNITY_PINNED_VERSION = "16.f";
const PositiveSafeIntegerSchema = z.number().int().positive().safe();
const NullableUtcSecondSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u)
  .refine(isExactUtcSecond, "invalid UTC date-time")
  .nullable();
const UtcSecondSchema = NullableUtcSecondSchema.unwrap();
function exactSourceIdentifierSchema(maximum: number) {
  return z
    .string()
    .min(1)
    .max(maximum)
    .refine((value) => value === value.trim(), "identifier must already be trimmed")
    .refine(
      (value) => !/[\u0000-\u001f\u007f]/u.test(value),
      "identifier contains control characters",
    );
}

const ExactSourceIdentifierSchema = exactSourceIdentifierSchema(255);
const WabpCanonicalJidSchema = exactSourceIdentifierSchema(191).refine(
  (value) => /^\d{7,15}@c\.us$/u.test(value) || /^\d{1,30}@lid$/u.test(value),
  "expected an exact canonical private-user WABP JID",
);

const UserRowSchema = z
  .object({
    id: PositiveSafeIntegerSchema,
    username: z
      .string()
      .min(1)
      .max(100)
      .refine((value) => value.trim().length > 0, "username must contain visible text")
      .refine((value) => !/[\u0000-\u001f\u007f]/u.test(value), "username contains control characters"),
    mailAddress: z
      .string()
      .max(255)
      .refine((value) => !/[\u0000-\u001f\u007f]/u.test(value), "email contains control characters")
      .nullable(),
  })
  .strict();

const UserInfoRowSchema = z
  .object({
    userId: PositiveSafeIntegerSchema,
    status: z.enum(["webmaster", "admin", "normal", "generic", "guest"]),
    registrationDate: NullableUtcSecondSchema,
    level: z.number().int().min(0).max(255),
  })
  .strict();

const GroupRowSchema = z
  .object({
    id: PositiveSafeIntegerSchema,
    name: z.string().min(1).max(255),
    isDefault: z.boolean(),
  })
  .strict();

const UserGroupRowSchema = z
  .object({ userId: PositiveSafeIntegerSchema, groupId: PositiveSafeIntegerSchema })
  .strict();
const UserCategoryAccessRowSchema = z
  .object({ userId: PositiveSafeIntegerSchema, categoryId: PositiveSafeIntegerSchema })
  .strict();
const GroupCategoryAccessRowSchema = z
  .object({ groupId: PositiveSafeIntegerSchema, categoryId: PositiveSafeIntegerSchema })
  .strict();

const CategoryRowSchema = z
  .object({
    id: PositiveSafeIntegerSchema,
    parentId: PositiveSafeIntegerSchema.nullable(),
    upperCategoryIds: z.array(PositiveSafeIntegerSchema).min(1).max(MAX_SOURCE_ROWS),
    status: z.enum(["public", "private"]),
    visible: z.boolean(),
    communityOwnerUserId: PositiveSafeIntegerSchema.nullable(),
  })
  .strict();

const CommunityConfigurationRowSchema = z
  .object({
    userAlbumsEnabled: z.boolean(),
    userAlbumsParentCategoryId: PositiveSafeIntegerSchema.nullable(),
  })
  .strict();

const CommunityPermissionTypeSchema = z.enum([
  "any_visitor",
  "any_registered_user",
  "user",
  "group",
]);
const CommunityQuotaSourceValueSchema = z.number().int().min(-1).safe().nullable();
const CommunityPermissionSourceRowSchema = z
  .object({
    id: PositiveSafeIntegerSchema,
    type: CommunityPermissionTypeSchema,
    groupId: PositiveSafeIntegerSchema.nullable(),
    userId: PositiveSafeIntegerSchema.nullable(),
    categoryId: PositiveSafeIntegerSchema.nullable(),
    userAlbum: z.boolean(),
    recursive: z.boolean(),
    createSubcategories: z.boolean(),
    moderated: z.boolean(),
    nbPhotos: CommunityQuotaSourceValueSchema,
    storageMegabytes: CommunityQuotaSourceValueSchema,
  })
  .strict();

const CommunityQuotaEvidenceSchema = z
  .object({
    sourceValue: CommunityQuotaSourceValueSchema,
    mode: z.enum(["UNLIMITED", "LIMITED"]),
    limit: PositiveSafeIntegerSchema.nullable(),
  })
  .strict();

const CommunityPermissionEvidenceSchema = CommunityPermissionSourceRowSchema.omit({
  nbPhotos: true,
  storageMegabytes: true,
})
  .extend({
    photoQuota: CommunityQuotaEvidenceSchema,
    storageQuotaMegabytes: CommunityQuotaEvidenceSchema,
  })
  .strict();

const CommunityDeleteGrantRowSchema = z
  .object({
    ownerUserId: PositiveSafeIntegerSchema,
    granteeUserId: PositiveSafeIntegerSchema,
    grantedOn: UtcSecondSchema,
    acceptedOn: NullableUtcSecondSchema,
  })
  .strict();

const MediaItemAuthorizationSourceRowSchema = z
  .object({
    imageId: PositiveSafeIntegerSchema,
    addedByUserId: PositiveSafeIntegerSchema,
    storageCategoryId: PositiveSafeIntegerSchema.nullable(),
    privacyLevel: z.number().int().min(0).max(255),
  })
  .strict();

const MediaCategoryMembershipSourceRowSchema = z
  .object({
    imageId: PositiveSafeIntegerSchema,
    categoryId: PositiveSafeIntegerSchema,
  })
  .strict();

const MediaIdSetEvidenceSchema = z
  .object({
    mediaCount: z.number().int().positive().safe(),
    mediaIdSetSha256: Sha256Schema,
  })
  .strict();

const MediaPrivacyLevelEvidenceSchema = MediaIdSetEvidenceSchema.extend({
  privacyLevel: z.number().int().min(0).max(255),
}).strict();

const MediaOwnershipEvidenceSchema = MediaIdSetEvidenceSchema.extend({
  piwigoUserId: PositiveSafeIntegerSchema,
  privacyLevels: z.array(MediaPrivacyLevelEvidenceSchema).min(1),
}).strict();

const CategoryMediaOwnershipEvidenceSchema = MediaIdSetEvidenceSchema.extend({
  categoryId: PositiveSafeIntegerSchema,
  piwigoUserId: PositiveSafeIntegerSchema,
  storage: MediaIdSetEvidenceSchema.nullable(),
  association: MediaIdSetEvidenceSchema.nullable(),
  privacyLevels: z.array(MediaPrivacyLevelEvidenceSchema).min(1),
}).strict();

const FinalizedWabpLinkSourceRowSchema = z
  .object({
    userId: PositiveSafeIntegerSchema,
    scopeId: exactSourceIdentifierSchema(191),
    whatsappJid: exactSourceIdentifierSchema(191),
    linkedOn: UtcSecondSchema,
    lastUsedOn: NullableUtcSecondSchema,
  })
  .strict();

const WabpAccountMarkerRowSchema = z
  .object({
    userId: PositiveSafeIntegerSchema,
    createdOn: UtcSecondSchema,
    passwordSetupOn: NullableUtcSecondSchema,
  })
  .strict();

const PluginRowSchema = z
  .object({
    id: exactSourceIdentifierSchema(64),
    state: z.enum(["inactive", "active"]),
    version: z.string().min(1).max(64),
  })
  .strict();

const RegistrationPolicyRowSchema = z
  .object({
    allowUserRegistration: z.boolean(),
    localAdminApprovalRegistrationOpen: z.boolean(),
  })
  .strict();

const rows = <T extends z.ZodTypeAny>(schema: T) => z.array(schema).max(MAX_SOURCE_ROWS);

const FrozenPiwigoSourceRowsSchema = z
  .object({
    users: rows(UserRowSchema),
    userInfos: rows(UserInfoRowSchema),
    groups: rows(GroupRowSchema),
    userGroups: rows(UserGroupRowSchema),
    userCategoryAccess: rows(UserCategoryAccessRowSchema),
    groupCategoryAccess: rows(GroupCategoryAccessRowSchema),
    categories: rows(CategoryRowSchema),
    communityConfiguration: CommunityConfigurationRowSchema,
    communityPermissions: rows(CommunityPermissionSourceRowSchema),
    communityDeleteGrants: rows(CommunityDeleteGrantRowSchema),
    mediaItems: rows(MediaItemAuthorizationSourceRowSchema),
    mediaCategoryMemberships: rows(MediaCategoryMembershipSourceRowSchema),
    finalizedWabpLinks: rows(FinalizedWabpLinkSourceRowSchema),
    wabpAccountMarkers: rows(WabpAccountMarkerRowSchema),
    plugins: rows(PluginRowSchema),
    registrationPolicy: RegistrationPolicyRowSchema,
  })
  .strict();

const PiwigoAccountEvidenceSchema = z
  .object({
    piwigoUserId: PositiveSafeIntegerSchema,
    username: UserRowSchema.shape.username,
    mailAddress: UserRowSchema.shape.mailAddress,
    status: z.enum(["webmaster", "admin", "normal"]),
    registrationDate: NullableUtcSecondSchema,
    level: z.number().int().min(0).max(255),
    pendingApproval: z.boolean(),
  })
  .strict();

const PiwigoSystemPrincipalSchema = PiwigoAccountEvidenceSchema.omit({ status: true }).extend({
  status: z.enum(["generic", "guest"]),
}).strict();

const CollisionSchema = z
  .object({
    normalizedValue: z.string().min(1),
    piwigoUserIds: z.array(PositiveSafeIntegerSchema).min(2),
  })
  .strict();

const FinalizedWabpLinkEvidenceSchema = z
  .object({
    piwigoUserId: PositiveSafeIntegerSchema,
    scopeId: exactSourceIdentifierSchema(191),
    wabpJoinToken: Sha256Schema,
    linkedOn: UtcSecondSchema,
    lastUsedOn: NullableUtcSecondSchema,
  })
  .strict();

const WabpJoinTokenMetadataSchema = z
  .object({
    algorithm: z.literal(PIWIGO_WABP_JOIN_TOKEN_ALGORITHM),
    domain: z.literal(PIWIGO_WABP_JOIN_TOKEN_DOMAIN),
  })
  .strict();

const CommunityEffectiveRightsSchema = z
  .object({
    piwigoUserId: PositiveSafeIntegerSchema,
    communityEnabled: z.boolean(),
    hasEffectiveUpload: z.boolean(),
    uploadWholeGallery: z.boolean(),
    createWholeGallery: z.boolean(),
    userAlbum: z.boolean(),
    uploadCategoryIds: z.array(PositiveSafeIntegerSchema),
    createCategoryIds: z.array(PositiveSafeIntegerSchema),
    permissionIds: z.array(PositiveSafeIntegerSchema),
  })
  .strict()
  .superRefine((rights, context) => {
    if (
      rights.hasEffectiveUpload !==
      (rights.uploadWholeGallery ||
        rights.userAlbum ||
        rights.uploadCategoryIds.length > 0)
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["hasEffectiveUpload"],
        message: "hasEffectiveUpload must exactly match the pinned effective upload facts",
      });
    }
  });

export const PiwigoSourceSnapshotV1Schema = z
  .object({
    schemaVersion: z.literal(PIWIGO_SOURCE_SNAPSHOT_VERSION),
    sourceSystem: z.literal("PIWIGO"),
    captureEpochSha256: Sha256Schema,
    providerNamespace: NonEmptyIdentifierSchema,
    collisionNormalization: z.literal(PIWIGO_COLLISION_NORMALIZATION),
    mediaIdSetDigestContract: z.literal(PIWIGO_MEDIA_ID_SET_DIGEST_CONTRACT),
    wabpJoinTokenMetadata: WabpJoinTokenMetadataSchema,
    communityEffectiveRightsContract: z.literal(
      PIWIGO_COMMUNITY_EFFECTIVE_RIGHTS_CONTRACT,
    ),
    registrationPolicy: RegistrationPolicyRowSchema,
    pendingApprovalGroupId: PositiveSafeIntegerSchema.nullable(),
    humanAccounts: z.array(PiwigoAccountEvidenceSchema),
    systemPrincipals: z.array(PiwigoSystemPrincipalSchema),
    groups: z.array(GroupRowSchema),
    groupMemberships: z.array(UserGroupRowSchema),
    userCategoryAccess: z.array(UserCategoryAccessRowSchema),
    groupCategoryAccess: z.array(GroupCategoryAccessRowSchema),
    categories: z.array(CategoryRowSchema),
    communityConfiguration: CommunityConfigurationRowSchema,
    communityPermissions: z.array(CommunityPermissionEvidenceSchema),
    effectiveCommunityRights: z.array(CommunityEffectiveRightsSchema),
    communityDeleteGrants: z.array(CommunityDeleteGrantRowSchema),
    mediaOwnershipEvidence: z.array(MediaOwnershipEvidenceSchema),
    categoryMediaOwnershipEvidence: z.array(CategoryMediaOwnershipEvidenceSchema),
    finalizedWabpLinks: z.array(FinalizedWabpLinkEvidenceSchema),
    wabpAccountMarkers: z.array(WabpAccountMarkerRowSchema),
    plugins: z.array(PluginRowSchema),
    collisionReport: z
      .object({
        usernames: z.array(CollisionSchema),
        mailAddresses: z.array(CollisionSchema),
      })
      .strict(),
    inventory: z
      .object({
        humanAccountCount: z.number().int().nonnegative(),
        systemPrincipalCount: z.number().int().nonnegative(),
        guestPrincipalCount: z.number().int().nonnegative(),
        genericPrincipalCount: z.number().int().nonnegative(),
        missingHumanMailAddressCount: z.number().int().nonnegative(),
        missingSystemMailAddressCount: z.number().int().nonnegative(),
        groupCount: z.number().int().nonnegative(),
        groupMembershipCount: z.number().int().nonnegative(),
        userCategoryAccessCount: z.number().int().nonnegative(),
        groupCategoryAccessCount: z.number().int().nonnegative(),
        categoryCount: z.number().int().nonnegative(),
        communityPermissionCount: z.number().int().nonnegative(),
        communityDeleteGrantCount: z.number().int().nonnegative(),
        acceptedCommunityDeleteGrantCount: z.number().int().nonnegative(),
        pendingCommunityDeleteGrantCount: z.number().int().nonnegative(),
        mediaItemCount: z.number().int().nonnegative(),
        mediaCategoryMembershipCount: z.number().int().nonnegative(),
        mediaOwnerCount: z.number().int().nonnegative(),
        categoryMediaOwnerCount: z.number().int().nonnegative(),
        finalizedWabpLinkCount: z.number().int().nonnegative(),
        wabpAccountMarkerCount: z.number().int().nonnegative(),
        pluginCount: z.number().int().nonnegative(),
      })
      .strict(),
  })
  .strict();

export type PiwigoSourceSnapshotV1 = z.infer<typeof PiwigoSourceSnapshotV1Schema>;

export interface PiwigoSourceSnapshotArtifact {
  snapshot: PiwigoSourceSnapshotV1;
  canonicalPayload: string;
  snapshotSha256: string;
}

export interface PiwigoSourceSnapshotReader {
  readFrozenSourceRows(): Promise<unknown>;
}

export interface WabpJoinTokenInput {
  scopeId: string;
  whatsappJid: string;
}

export type WabpJoinTokenFactory = (
  input: WabpJoinTokenInput,
) => string | Promise<string>;

export type WabpJidCanonicalizer = (whatsappJid: string) => unknown;

export type PiwigoWabpJoinOptions =
  | {
      hmacKey: Uint8Array;
      canonicalizeWabpJid: WabpJidCanonicalizer;
      createWabpJoinToken?: never;
    }
  | {
      createWabpJoinToken: WabpJoinTokenFactory;
      hmacKey?: never;
      canonicalizeWabpJid?: never;
    };

export type PiwigoSourceSnapshotOptions = PiwigoWabpJoinOptions & {
  captureEpochSha256: string;
  providerNamespace: string;
};

export class PiwigoSourceSnapshotError extends Error {
  override readonly name = "PiwigoSourceSnapshotError";

  constructor(readonly code: string, message: string) {
    super(message);
  }
}

export function createHmacWabpJoinTokenFactory(input: {
  hmacKey: Uint8Array;
  canonicalizeWabpJid: WabpJidCanonicalizer;
}): WabpJoinTokenFactory {
  if (!(input.hmacKey instanceof Uint8Array) || input.hmacKey.byteLength < 32) {
    throw new PiwigoSourceSnapshotError(
      "invalid_wabp_join_key",
      "the WABP reconciliation HMAC key must contain at least 32 bytes",
    );
  }
  if (typeof input.canonicalizeWabpJid !== "function") {
    throw new PiwigoSourceSnapshotError(
      "invalid_wabp_canonicalizer",
      "a WABP JID canonicalizer is required",
    );
  }
  const key = Buffer.from(input.hmacKey);

  return ({ scopeId, whatsappJid }) => {
    const parsedScopeId = exactSourceIdentifierSchema(191).safeParse(scopeId);
    if (!parsedScopeId.success) {
      throw new PiwigoSourceSnapshotError(
        "invalid_wabp_join_input",
        "the WABP join scope is invalid",
      );
    }
    let firstCanonicalValue: unknown;
    try {
      firstCanonicalValue = input.canonicalizeWabpJid(whatsappJid);
    } catch {
      throw new PiwigoSourceSnapshotError(
        "invalid_wabp_canonicalizer",
        "the WABP JID canonicalizer failed",
      );
    }
    const first = WabpCanonicalJidSchema.safeParse(firstCanonicalValue);
    if (!first.success) {
      throw new PiwigoSourceSnapshotError(
        "invalid_wabp_canonicalizer",
        "the WABP JID canonicalizer returned an invalid value",
      );
    }
    let secondCanonicalValue: unknown;
    try {
      secondCanonicalValue = input.canonicalizeWabpJid(first.data);
    } catch {
      throw new PiwigoSourceSnapshotError(
        "invalid_wabp_canonicalizer",
        "the WABP JID canonicalizer failed",
      );
    }
    const second = WabpCanonicalJidSchema.safeParse(secondCanonicalValue);
    if (!second.success || second.data !== first.data) {
      throw new PiwigoSourceSnapshotError(
        "invalid_wabp_canonicalizer",
        "the WABP JID canonicalizer is not idempotent",
      );
    }
    const preimage = `${PIWIGO_WABP_JOIN_TOKEN_DOMAIN}\n${canonicalJson({
      scopeId: parsedScopeId.data,
      wabpCanonicalJid: first.data,
    })}`;
    return createHmac("sha256", key).update(preimage, "utf8").digest("hex");
  };
}

export async function buildPiwigoSourceSnapshot(
  reader: PiwigoSourceSnapshotReader,
  options: PiwigoSourceSnapshotOptions,
): Promise<PiwigoSourceSnapshotArtifact> {
  const captureEpochSha256 = Sha256Schema.safeParse(options.captureEpochSha256);
  if (!captureEpochSha256.success) {
    throw new PiwigoSourceSnapshotError(
      "invalid_capture_epoch",
      "an exact coordinated-freeze manifest SHA-256 digest is required",
    );
  }
  const providerNamespace = NonEmptyIdentifierSchema.safeParse(options.providerNamespace);
  if (!providerNamespace.success) {
    throw new PiwigoSourceSnapshotError(
      "invalid_provider_namespace",
      "an explicit valid Piwigo provider namespace is required",
    );
  }
  const joinToken = resolveJoinTokenFactory(options);
  const source = await readAndValidateSource(reader);
  validateSourceRelations(source);
  const communityPermissions = source.communityPermissions
    .map(toCommunityPermissionEvidence)
    .sort((left, right) => left.id - right.id);
  const { mediaOwnershipEvidence, categoryMediaOwnershipEvidence } =
    buildMediaOwnershipEvidence(source);

  const pendingGroups = source.groups.filter((group) => group.name === "Pending Approval");
  if (pendingGroups.length > 1) {
    throw inconsistentSource("more than one exact Pending Approval group exists");
  }
  const pendingApprovalGroupId = pendingGroups[0]?.id ?? null;
  const approvalPluginActive = source.plugins.some(
    (plugin) => plugin.id === "local_admin_approval" && plugin.state === "active",
  );
  if (approvalPluginActive && pendingApprovalGroupId === null) {
    throw inconsistentSource("the active approval plugin has no exact Pending Approval group");
  }

  const pendingUsers = new Set(
    pendingApprovalGroupId === null
      ? []
      : source.userGroups
          .filter((membership) => membership.groupId === pendingApprovalGroupId)
          .map((membership) => membership.userId),
  );
  const infoByUser = new Map(source.userInfos.map((info) => [info.userId, info]));
  const humanAccounts: PiwigoSourceSnapshotV1["humanAccounts"] = [];
  const systemPrincipals: PiwigoSourceSnapshotV1["systemPrincipals"] = [];
  for (const user of source.users) {
    const info = infoByUser.get(user.id)!;
    const common = {
      piwigoUserId: user.id,
      username: user.username,
      mailAddress: user.mailAddress,
      registrationDate: info.registrationDate,
      level: info.level,
      pendingApproval: pendingUsers.has(user.id),
    };
    if (info.status === "generic" || info.status === "guest") {
      systemPrincipals.push({ ...common, status: info.status });
    } else {
      humanAccounts.push({ ...common, status: info.status });
    }
  }
  const effectiveCommunityRights = buildEffectiveCommunityRights(source, infoByUser);

  const finalizedWabpLinks: PiwigoSourceSnapshotV1["finalizedWabpLinks"] = [];
  for (const link of source.finalizedWabpLinks) {
    let rawToken: unknown;
    try {
      rawToken = await joinToken({ scopeId: link.scopeId, whatsappJid: link.whatsappJid });
    } catch {
      throw new PiwigoSourceSnapshotError(
        "wabp_join_token_failed",
        "the WABP join-token function failed",
      );
    }
    const token = Sha256Schema.safeParse(rawToken);
    if (!token.success) {
      throw new PiwigoSourceSnapshotError(
        "invalid_wabp_join_token",
        "the WABP join-token function returned an invalid token",
      );
    }
    finalizedWabpLinks.push({
      piwigoUserId: link.userId,
      scopeId: link.scopeId,
      wabpJoinToken: token.data,
      linkedOn: link.linkedOn,
      lastUsedOn: link.lastUsedOn,
    });
  }
  assertUnique(
    finalizedWabpLinks,
    (link) => `${link.scopeId}\u0000${link.wabpJoinToken}`,
    "canonical WABP scope/JID join",
  );

  const allUsers = [...source.users].sort((left, right) => left.id - right.id);
  const snapshot = PiwigoSourceSnapshotV1Schema.parse({
    schemaVersion: PIWIGO_SOURCE_SNAPSHOT_VERSION,
    sourceSystem: "PIWIGO",
    captureEpochSha256: captureEpochSha256.data,
    providerNamespace: providerNamespace.data,
    collisionNormalization: PIWIGO_COLLISION_NORMALIZATION,
    mediaIdSetDigestContract: PIWIGO_MEDIA_ID_SET_DIGEST_CONTRACT,
    wabpJoinTokenMetadata: {
      algorithm: PIWIGO_WABP_JOIN_TOKEN_ALGORITHM,
      domain: PIWIGO_WABP_JOIN_TOKEN_DOMAIN,
    },
    communityEffectiveRightsContract: PIWIGO_COMMUNITY_EFFECTIVE_RIGHTS_CONTRACT,
    registrationPolicy: source.registrationPolicy,
    pendingApprovalGroupId,
    humanAccounts: humanAccounts.sort((left, right) => left.piwigoUserId - right.piwigoUserId),
    systemPrincipals: systemPrincipals.sort(
      (left, right) => left.piwigoUserId - right.piwigoUserId,
    ),
    groups: [...source.groups].sort((left, right) => left.id - right.id),
    groupMemberships: [...source.userGroups].sort(compareUserGroup),
    userCategoryAccess: [...source.userCategoryAccess].sort(compareUserCategoryAccess),
    groupCategoryAccess: [...source.groupCategoryAccess].sort(compareGroupCategoryAccess),
    categories: [...source.categories].sort((left, right) => left.id - right.id),
    communityConfiguration: source.communityConfiguration,
    communityPermissions,
    effectiveCommunityRights,
    communityDeleteGrants: [...source.communityDeleteGrants].sort(
      compareCommunityDeleteGrant,
    ),
    mediaOwnershipEvidence,
    categoryMediaOwnershipEvidence,
    finalizedWabpLinks: finalizedWabpLinks.sort(compareFinalizedWabpLink),
    wabpAccountMarkers: [...source.wabpAccountMarkers].sort(
      (left, right) => left.userId - right.userId,
    ),
    plugins: [...source.plugins].sort((left, right) => compareText(left.id, right.id)),
    collisionReport: {
      usernames: collisions(allUsers.map((user) => [user.id, user.username])),
      mailAddresses: collisions(
        allUsers.flatMap((user) =>
          user.mailAddress === null || user.mailAddress.trim() === ""
            ? []
            : [[user.id, user.mailAddress] as const],
        ),
      ),
    },
    inventory: {
      humanAccountCount: humanAccounts.length,
      systemPrincipalCount: systemPrincipals.length,
      guestPrincipalCount: systemPrincipals.filter((user) => user.status === "guest").length,
      genericPrincipalCount: systemPrincipals.filter((user) => user.status === "generic").length,
      missingHumanMailAddressCount: humanAccounts.filter(
        (user) => user.mailAddress === null || user.mailAddress.trim() === "",
      ).length,
      missingSystemMailAddressCount: systemPrincipals.filter(
        (user) => user.mailAddress === null || user.mailAddress.trim() === "",
      ).length,
      groupCount: source.groups.length,
      groupMembershipCount: source.userGroups.length,
      userCategoryAccessCount: source.userCategoryAccess.length,
      groupCategoryAccessCount: source.groupCategoryAccess.length,
      categoryCount: source.categories.length,
      communityPermissionCount: source.communityPermissions.length,
      communityDeleteGrantCount: source.communityDeleteGrants.length,
      acceptedCommunityDeleteGrantCount: source.communityDeleteGrants.filter(
        (grant) => grant.acceptedOn !== null,
      ).length,
      pendingCommunityDeleteGrantCount: source.communityDeleteGrants.filter(
        (grant) => grant.acceptedOn === null,
      ).length,
      mediaItemCount: source.mediaItems.length,
      mediaCategoryMembershipCount: source.mediaCategoryMemberships.length,
      mediaOwnerCount: mediaOwnershipEvidence.length,
      categoryMediaOwnerCount: categoryMediaOwnershipEvidence.length,
      finalizedWabpLinkCount: finalizedWabpLinks.length,
      wabpAccountMarkerCount: source.wabpAccountMarkers.length,
      pluginCount: source.plugins.length,
    },
  });
  const canonicalPayload = canonicalJson(snapshot);
  return {
    snapshot,
    canonicalPayload,
    snapshotSha256: createHash("sha256").update(canonicalPayload, "utf8").digest("hex"),
  };
}

type ValidatedSource = Awaited<ReturnType<typeof readAndValidateSource>>;

async function readAndValidateSource(reader: PiwigoSourceSnapshotReader) {
  if (
    !reader ||
    typeof reader !== "object" ||
    typeof reader.readFrozenSourceRows !== "function"
  ) {
    throw new PiwigoSourceSnapshotError("invalid_source_reader", "a source reader is required");
  }
  let raw: unknown;
  try {
    raw = await reader.readFrozenSourceRows();
  } catch {
    throw new PiwigoSourceSnapshotError(
      "source_read_failed",
      "the isolated Piwigo source snapshot could not be read",
    );
  }
  return parseSourceValue(FrozenPiwigoSourceRowsSchema, raw);
}

function parseSourceValue<Schema extends z.ZodTypeAny>(
  schema: Schema,
  value: unknown,
): z.infer<Schema> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new PiwigoSourceSnapshotError(
      "invalid_source_rows",
      "the isolated Piwigo source rows failed strict schema validation",
    );
  }
  return parsed.data;
}

function validateSourceRelations(source: ValidatedSource): void {
  assertUnique(source.users, (row) => row.id, "Piwigo user ID");
  assertUnique(source.userInfos, (row) => row.userId, "Piwigo user-info ID");
  assertUnique(source.groups, (row) => row.id, "Piwigo group ID");
  assertUnique(source.groups, (row) => row.name, "Piwigo group name");
  assertUnique(source.categories, (row) => row.id, "Piwigo category ID");
  assertUnique(source.userGroups, (row) => `${row.userId}:${row.groupId}`, "user/group pair");
  assertUnique(
    source.userCategoryAccess,
    (row) => `${row.userId}:${row.categoryId}`,
    "user/category access pair",
  );
  assertUnique(
    source.groupCategoryAccess,
    (row) => `${row.groupId}:${row.categoryId}`,
    "group/category access pair",
  );
  assertUnique(source.communityPermissions, (row) => row.id, "Community permission ID");
  assertUnique(
    source.communityPermissions,
    (row) => [
      row.type,
      row.userId ?? "",
      row.groupId ?? "",
      row.categoryId ?? "",
      row.userAlbum ? "user-album" : "category",
    ].join("\u0000"),
    "Community permission subject/location",
  );
  assertUnique(
    source.communityDeleteGrants,
    (row) => `${row.ownerUserId}:${row.granteeUserId}`,
    "Community delete-grant pair",
  );
  assertUnique(source.mediaItems, (row) => row.imageId, "Piwigo media ID");
  assertUnique(
    source.mediaCategoryMemberships,
    (row) => `${row.imageId}:${row.categoryId}`,
    "media/category membership pair",
  );
  assertUnique(
    source.finalizedWabpLinks,
    (row) => `${row.userId}\u0000${row.scopeId}`,
    "Piwigo user/WABP scope pair",
  );
  assertUnique(source.wabpAccountMarkers, (row) => row.userId, "WABP account-marker user");
  assertUnique(source.plugins, (row) => row.id, "Piwigo plugin ID");

  const userIds = new Set(source.users.map((row) => row.id));
  const infoIds = new Set(source.userInfos.map((row) => row.userId));
  if (
    userIds.size !== infoIds.size ||
    [...userIds].some((id) => !infoIds.has(id)) ||
    [...infoIds].some((id) => !userIds.has(id))
  ) {
    throw inconsistentSource("users and user-info rows are not one-to-one");
  }
  const groupIds = new Set(source.groups.map((row) => row.id));
  const categoryIds = new Set(source.categories.map((row) => row.id));
  const categoryById = new Map(source.categories.map((row) => [row.id, row]));
  for (const category of source.categories) {
    if (
      category.communityOwnerUserId !== null &&
      !userIds.has(category.communityOwnerUserId)
    ) {
      throw inconsistentSource("a Community category owner is orphaned");
    }
    const pathIds = new Set(category.upperCategoryIds);
    if (
      pathIds.size !== category.upperCategoryIds.length ||
      category.upperCategoryIds.at(-1) !== category.id
    ) {
      throw inconsistentSource("a category ancestry path is invalid");
    }
    if (category.parentId === null) {
      if (category.upperCategoryIds.length !== 1) {
        throw inconsistentSource("a root category ancestry path is invalid");
      }
    } else {
      const parent = categoryById.get(category.parentId);
      if (
        !parent ||
        category.upperCategoryIds.length !== parent.upperCategoryIds.length + 1 ||
        parent.upperCategoryIds.some(
          (parentId, index) => category.upperCategoryIds[index] !== parentId,
        )
      ) {
        throw inconsistentSource("a category parent or ancestry path is inconsistent");
      }
    }
  }
  for (const row of source.userGroups) {
    if (!userIds.has(row.userId) || !groupIds.has(row.groupId)) {
      throw inconsistentSource("a user/group membership is orphaned");
    }
  }
  for (const row of source.userCategoryAccess) {
    if (!userIds.has(row.userId) || !categoryIds.has(row.categoryId)) {
      throw inconsistentSource("a user access row is orphaned");
    }
  }
  for (const row of source.groupCategoryAccess) {
    if (!groupIds.has(row.groupId) || !categoryIds.has(row.categoryId)) {
      throw inconsistentSource("a group access row is orphaned");
    }
  }
  const userAlbumsParentCategoryId =
    source.communityConfiguration.userAlbumsParentCategoryId;
  if (
    (source.communityConfiguration.userAlbumsEnabled &&
      userAlbumsParentCategoryId === null) ||
    (userAlbumsParentCategoryId !== null && !categoryIds.has(userAlbumsParentCategoryId))
  ) {
    throw inconsistentSource("the Community user-album configuration is inconsistent");
  }
  for (const row of source.communityPermissions) {
    if (row.categoryId !== null && !categoryIds.has(row.categoryId)) {
      throw inconsistentSource("a Community permission category is orphaned");
    }
    const hasExpectedSubject =
      (row.type === "user" &&
        row.userId !== null &&
        userIds.has(row.userId) &&
        row.groupId === null) ||
      (row.type === "group" &&
        row.groupId !== null &&
        groupIds.has(row.groupId) &&
        row.userId === null) ||
      ((row.type === "any_visitor" || row.type === "any_registered_user") &&
        row.userId === null &&
        row.groupId === null);
    if (!hasExpectedSubject) {
      throw inconsistentSource("a Community permission subject is inconsistent or orphaned");
    }
    if (
      (row.userAlbum && row.categoryId !== null) ||
      (row.userAlbum && row.type === "any_visitor") ||
      (row.userAlbum && (row.recursive || row.createSubcategories))
    ) {
      throw inconsistentSource("a Community permission location is inconsistent");
    }
  }
  for (const row of source.communityDeleteGrants) {
    if (!userIds.has(row.ownerUserId) || !userIds.has(row.granteeUserId)) {
      throw inconsistentSource("a Community delete grant is orphaned");
    }
    if (row.acceptedOn !== null && Date.parse(row.acceptedOn) < Date.parse(row.grantedOn)) {
      throw inconsistentSource("a Community delete grant predates its grant");
    }
  }
  const mediaIds = new Set(source.mediaItems.map((row) => row.imageId));
  for (const row of source.mediaItems) {
    if (
      !userIds.has(row.addedByUserId) ||
      (row.storageCategoryId !== null && !categoryIds.has(row.storageCategoryId))
    ) {
      throw inconsistentSource("a media ownership row is orphaned");
    }
  }
  for (const row of source.mediaCategoryMemberships) {
    if (!mediaIds.has(row.imageId) || !categoryIds.has(row.categoryId)) {
      throw inconsistentSource("a media/category membership is orphaned");
    }
  }
  for (const row of source.finalizedWabpLinks) {
    if (!userIds.has(row.userId)) throw inconsistentSource("a finalized WABP link is orphaned");
    if (row.lastUsedOn !== null && Date.parse(row.lastUsedOn) < Date.parse(row.linkedOn)) {
      throw inconsistentSource("a finalized WABP link was used before it was linked");
    }
  }
  for (const row of source.wabpAccountMarkers) {
    if (!userIds.has(row.userId)) throw inconsistentSource("a WABP account marker is orphaned");
    if (
      row.passwordSetupOn !== null &&
      Date.parse(row.passwordSetupOn) < Date.parse(row.createdOn)
    ) {
      throw inconsistentSource("a WABP password setup predates account creation");
    }
  }
}

function isExactUtcSecond(value: string): boolean {
  const milliseconds = Date.parse(value);
  return (
    Number.isFinite(milliseconds) &&
    new Date(milliseconds).toISOString() === value.replace(/Z$/u, ".000Z")
  );
}

function toCommunityPermissionEvidence(
  row: z.infer<typeof CommunityPermissionSourceRowSchema>,
): z.infer<typeof CommunityPermissionEvidenceSchema> {
  const { nbPhotos, storageMegabytes, ...permission } = row;
  return {
    ...permission,
    photoQuota: communityQuotaEvidence(nbPhotos),
    storageQuotaMegabytes: communityQuotaEvidence(storageMegabytes),
  };
}

function communityQuotaEvidence(
  sourceValue: z.infer<typeof CommunityQuotaSourceValueSchema>,
): z.infer<typeof CommunityQuotaEvidenceSchema> {
  return sourceValue !== null && sourceValue > 0
    ? { sourceValue, mode: "LIMITED", limit: sourceValue }
    : { sourceValue, mode: "UNLIMITED", limit: null };
}

function buildEffectiveCommunityRights(
  source: ValidatedSource,
  infoByUser: ReadonlyMap<number, z.infer<typeof UserInfoRowSchema>>,
): Array<z.infer<typeof CommunityEffectiveRightsSchema>> {
  const communityPlugin = source.plugins.find((plugin) => plugin.id === COMMUNITY_PLUGIN_ID);
  if (
    communityPlugin?.state === "active" &&
    communityPlugin.version !== COMMUNITY_PINNED_VERSION
  ) {
    throw inconsistentSource(
      `the active Community plugin version is not ${COMMUNITY_PINNED_VERSION}`,
    );
  }
  const pluginActive = communityPlugin?.state === "active";
  const categories = [...source.categories].sort((left, right) => left.id - right.id);
  const categoryIds = categories.map((category) => category.id);
  const categoryById = new Map(categories.map((category) => [category.id, category]));

  const groupIdsByUser = new Map<number, Set<number>>();
  for (const membership of source.userGroups) {
    const groupIds = groupIdsByUser.get(membership.userId) ?? new Set<number>();
    groupIds.add(membership.groupId);
    groupIdsByUser.set(membership.userId, groupIds);
  }
  const directCategoryAccessByUser = new Map<number, Set<number>>();
  for (const access of source.userCategoryAccess) {
    const categoryAccess =
      directCategoryAccessByUser.get(access.userId) ?? new Set<number>();
    categoryAccess.add(access.categoryId);
    directCategoryAccessByUser.set(access.userId, categoryAccess);
  }
  const categoryAccessByGroup = new Map<number, Set<number>>();
  for (const access of source.groupCategoryAccess) {
    const categoryAccess = categoryAccessByGroup.get(access.groupId) ?? new Set<number>();
    categoryAccess.add(access.categoryId);
    categoryAccessByGroup.set(access.groupId, categoryAccess);
  }

  const descendantsOf = (ancestorIds: ReadonlySet<number>): number[] =>
    categories
      .filter((category) =>
        category.upperCategoryIds.some((categoryId) => ancestorIds.has(categoryId)),
      )
      .map((category) => category.id);

  return [...source.users]
    .sort((left, right) => left.id - right.id)
    .flatMap((user) => {
      const info = infoByUser.get(user.id)!;
      if (info.status === "generic" || info.status === "guest") return [];

      const disabled = {
        piwigoUserId: user.id,
        communityEnabled: false,
        hasEffectiveUpload: false,
        uploadWholeGallery: false,
        createWholeGallery: false,
        userAlbum: false,
        uploadCategoryIds: [],
        createCategoryIds: [],
        permissionIds: [],
      } satisfies z.infer<typeof CommunityEffectiveRightsSchema>;
      if (!pluginActive) return [disabled];

      const groupIds = groupIdsByUser.get(user.id) ?? new Set<number>();
      const permissions = source.communityPermissions
        .filter(
          (permission) =>
            permission.type === "any_visitor" ||
            permission.type === "any_registered_user" ||
            (permission.type === "user" && permission.userId === user.id) ||
            (permission.type === "group" &&
              permission.groupId !== null &&
              groupIds.has(permission.groupId)),
        )
        .sort((left, right) => left.id - right.id);
      const isAdministrator = info.status === "webmaster" || info.status === "admin";
      let uploadWholeGallery = isAdministrator;
      let createWholeGallery = isAdministrator;
      const uploadCategoryIds = new Set<number>();
      const recursiveUploadCategoryIds = new Set<number>();
      const createCategoryIds = new Set<number>();

      for (const permission of permissions) {
        if (!permission.userAlbum) {
          if (permission.categoryId === null) {
            uploadWholeGallery = true;
          } else {
            uploadCategoryIds.add(permission.categoryId);
            if (permission.recursive) {
              recursiveUploadCategoryIds.add(permission.categoryId);
            }
          }
        }
        if (permission.createSubcategories) {
          if (permission.categoryId === null) {
            createWholeGallery = true;
          } else {
            createCategoryIds.add(permission.categoryId);
          }
        }
      }

      if (uploadWholeGallery) {
        for (const categoryId of categoryIds) uploadCategoryIds.add(categoryId);
      } else {
        for (const categoryId of descendantsOf(recursiveUploadCategoryIds)) {
          uploadCategoryIds.add(categoryId);
        }
      }
      if (createWholeGallery) {
        for (const categoryId of categoryIds) createCategoryIds.add(categoryId);
      } else {
        const expandedCreateCategoryIds = descendantsOf(createCategoryIds);
        createCategoryIds.clear();
        for (const categoryId of expandedCreateCategoryIds) createCategoryIds.add(categoryId);
      }

      const directCategoryAccess =
        directCategoryAccessByUser.get(user.id) ?? new Set<number>();
      const groupCategoryAccess = new Set<number>();
      for (const groupId of groupIds) {
        for (const categoryId of categoryAccessByGroup.get(groupId) ?? []) {
          groupCategoryAccess.add(categoryId);
        }
      }
      const categoryIsAllowed = (categoryId: number): boolean => {
        if (isAdministrator) return true;
        const category = categoryById.get(categoryId)!;
        if (!category.visible) return false;
        return (
          category.status === "public" ||
          directCategoryAccess.has(categoryId) ||
          groupCategoryAccess.has(categoryId)
        );
      };
      const effectiveUploadCategoryIds = [...uploadCategoryIds]
        .filter(categoryIsAllowed)
        .sort((left, right) => left - right);
      const effectiveCreateCategoryIds = [...createCategoryIds]
        .filter(categoryIsAllowed)
        .sort((left, right) => left - right);
      const userAlbum =
        source.communityConfiguration.userAlbumsEnabled &&
        permissions.some((permission) => permission.type !== "any_visitor");
      const hasEffectiveUpload =
        uploadWholeGallery || userAlbum || effectiveUploadCategoryIds.length > 0;

      return [
        {
          piwigoUserId: user.id,
          communityEnabled:
            effectiveUploadCategoryIds.length > 0 || createWholeGallery || userAlbum,
          hasEffectiveUpload,
          uploadWholeGallery,
          createWholeGallery,
          userAlbum,
          uploadCategoryIds: effectiveUploadCategoryIds,
          createCategoryIds: effectiveCreateCategoryIds,
          permissionIds: permissions.map((permission) => permission.id),
        },
      ];
    });
}

function buildMediaOwnershipEvidence(source: ValidatedSource): {
  mediaOwnershipEvidence: Array<z.infer<typeof MediaOwnershipEvidenceSchema>>;
  categoryMediaOwnershipEvidence: Array<
    z.infer<typeof CategoryMediaOwnershipEvidenceSchema>
  >;
} {
  const mediaById = new Map(source.mediaItems.map((item) => [item.imageId, item]));
  const mediaByOwner = new Map<
    number,
    Array<z.infer<typeof MediaItemAuthorizationSourceRowSchema>>
  >();
  for (const item of source.mediaItems) {
    const owned = mediaByOwner.get(item.addedByUserId) ?? [];
    owned.push(item);
    mediaByOwner.set(item.addedByUserId, owned);
  }

  const mediaOwnershipEvidence = [...mediaByOwner.entries()]
    .map(([piwigoUserId, items]) => ({
      piwigoUserId,
      ...mediaIdSetEvidence(items.map((item) => item.imageId)),
      privacyLevels: mediaPrivacyLevelEvidence(items),
    }))
    .sort((left, right) => left.piwigoUserId - right.piwigoUserId);

  type CategoryOwnerAccumulator = {
    categoryId: number;
    piwigoUserId: number;
    storage: Set<number>;
    association: Set<number>;
    effective: Set<number>;
  };
  const categoryOwnerSets = new Map<string, CategoryOwnerAccumulator>();
  const accumulatorFor = (
    categoryId: number,
    item: z.infer<typeof MediaItemAuthorizationSourceRowSchema>,
  ): CategoryOwnerAccumulator => {
    const key = `${categoryId}:${item.addedByUserId}`;
    const existing = categoryOwnerSets.get(key);
    if (existing) return existing;
    const created = {
      categoryId,
      piwigoUserId: item.addedByUserId,
      storage: new Set<number>(),
      association: new Set<number>(),
      effective: new Set<number>(),
    };
    categoryOwnerSets.set(key, created);
    return created;
  };

  for (const item of source.mediaItems) {
    if (item.storageCategoryId === null) continue;
    const accumulator = accumulatorFor(item.storageCategoryId, item);
    accumulator.storage.add(item.imageId);
    accumulator.effective.add(item.imageId);
  }
  for (const membership of source.mediaCategoryMemberships) {
    const item = mediaById.get(membership.imageId)!;
    const accumulator = accumulatorFor(membership.categoryId, item);
    accumulator.association.add(item.imageId);
    accumulator.effective.add(item.imageId);
  }

  const categoryMediaOwnershipEvidence = [...categoryOwnerSets.values()]
    .map((accumulator) => {
      const effectiveItems = [...accumulator.effective].map((imageId) => mediaById.get(imageId)!);
      return {
        categoryId: accumulator.categoryId,
        piwigoUserId: accumulator.piwigoUserId,
        ...mediaIdSetEvidence(accumulator.effective),
        storage:
          accumulator.storage.size === 0 ? null : mediaIdSetEvidence(accumulator.storage),
        association:
          accumulator.association.size === 0
            ? null
            : mediaIdSetEvidence(accumulator.association),
        privacyLevels: mediaPrivacyLevelEvidence(effectiveItems),
      };
    })
    .sort(
      (left, right) =>
        left.categoryId - right.categoryId || left.piwigoUserId - right.piwigoUserId,
    );

  return { mediaOwnershipEvidence, categoryMediaOwnershipEvidence };
}

function mediaPrivacyLevelEvidence(
  items: ReadonlyArray<z.infer<typeof MediaItemAuthorizationSourceRowSchema>>,
): Array<z.infer<typeof MediaPrivacyLevelEvidenceSchema>> {
  const idsByLevel = new Map<number, number[]>();
  for (const item of items) {
    const imageIds = idsByLevel.get(item.privacyLevel) ?? [];
    imageIds.push(item.imageId);
    idsByLevel.set(item.privacyLevel, imageIds);
  }
  return [...idsByLevel.entries()]
    .map(([privacyLevel, imageIds]) => ({
      privacyLevel,
      ...mediaIdSetEvidence(imageIds),
    }))
    .sort((left, right) => left.privacyLevel - right.privacyLevel);
}

function mediaIdSetEvidence(
  imageIds: Iterable<number>,
): z.infer<typeof MediaIdSetEvidenceSchema> {
  const sortedImageIds = [...new Set(imageIds)].sort((left, right) => left - right);
  if (sortedImageIds.length === 0) {
    throw inconsistentSource("an empty media ownership evidence set was requested");
  }
  const digestPayload = canonicalJson({
    contract: PIWIGO_MEDIA_ID_SET_DIGEST_CONTRACT,
    piwigoImageIds: sortedImageIds,
  });
  return {
    mediaCount: sortedImageIds.length,
    mediaIdSetSha256: createHash("sha256").update(digestPayload, "utf8").digest("hex"),
  };
}

function resolveJoinTokenFactory(options: PiwigoWabpJoinOptions): WabpJoinTokenFactory {
  if ("createWabpJoinToken" in options) {
    if (typeof options.createWabpJoinToken !== "function") {
      throw new PiwigoSourceSnapshotError(
        "invalid_wabp_join_token_factory",
        "a WABP join-token function is required",
      );
    }
    return options.createWabpJoinToken;
  }
  return createHmacWabpJoinTokenFactory(options);
}

function collisions(values: ReadonlyArray<readonly [number, string]>) {
  const grouped = new Map<string, number[]>();
  for (const [id, value] of values) {
    const normalized = normalizeCollisionValue(value);
    const ids = grouped.get(normalized) ?? [];
    ids.push(id);
    grouped.set(normalized, ids);
  }
  return [...grouped.entries()]
    .filter(([, ids]) => ids.length > 1)
    .map(([normalizedValue, piwigoUserIds]) => ({
      normalizedValue,
      piwigoUserIds: piwigoUserIds.sort((left, right) => left - right),
    }))
    .sort((left, right) => compareText(left.normalizedValue, right.normalizedValue));
}

function normalizeCollisionValue(value: string): string {
  return value.normalize("NFKC").trim().toLowerCase();
}

function assertUnique<T, Key extends string | number>(
  values: readonly T[],
  keyOf: (value: T) => Key,
  label: string,
): void {
  const seen = new Set<Key>();
  for (const value of values) {
    const key = keyOf(value);
    if (seen.has(key)) throw inconsistentSource(`duplicate ${label}`);
    seen.add(key);
  }
}

function inconsistentSource(detail: string): PiwigoSourceSnapshotError {
  return new PiwigoSourceSnapshotError(
    "inconsistent_source_rows",
    `the isolated Piwigo source is inconsistent: ${detail}`,
  );
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareUserGroup(
  left: z.infer<typeof UserGroupRowSchema>,
  right: z.infer<typeof UserGroupRowSchema>,
): number {
  return left.userId - right.userId || left.groupId - right.groupId;
}

function compareUserCategoryAccess(
  left: z.infer<typeof UserCategoryAccessRowSchema>,
  right: z.infer<typeof UserCategoryAccessRowSchema>,
): number {
  return left.userId - right.userId || left.categoryId - right.categoryId;
}

function compareGroupCategoryAccess(
  left: z.infer<typeof GroupCategoryAccessRowSchema>,
  right: z.infer<typeof GroupCategoryAccessRowSchema>,
): number {
  return left.groupId - right.groupId || left.categoryId - right.categoryId;
}

function compareCommunityDeleteGrant(
  left: z.infer<typeof CommunityDeleteGrantRowSchema>,
  right: z.infer<typeof CommunityDeleteGrantRowSchema>,
): number {
  return (
    left.ownerUserId - right.ownerUserId ||
    left.granteeUserId - right.granteeUserId
  );
}

function compareFinalizedWabpLink(
  left: z.infer<typeof FinalizedWabpLinkEvidenceSchema>,
  right: z.infer<typeof FinalizedWabpLinkEvidenceSchema>,
): number {
  return (
    left.piwigoUserId - right.piwigoUserId ||
    compareText(left.scopeId, right.scopeId) ||
    compareText(left.wabpJoinToken, right.wabpJoinToken)
  );
}
