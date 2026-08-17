import { z } from "zod";
import { NonEmptyIdentifierSchema, Sha256Schema, UuidSchema } from "./common.js";

export const PIWIGO_ALBUM_UPLOAD_OBSERVED_ACTION = "piwigo.albumUploadObserved";

const PiwigoAlbumObservedEventIdSchema = z
  .string()
  .regex(/^piwigo-image:[a-f0-9]{64}$/u, "invalid Piwigo album-observed event ID");
const CallbackTextSchema = (maximum: number) =>
  z
    .string()
    .min(1)
    .max(maximum)
    .refine((value) => value === value.trim(), "callback text must not have surrounding whitespace")
    .refine((value) => !/[\u0000-\u001f\u007f]/u.test(value), "callback text contains control characters");
const PiwigoObservedAtSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u, "expected exact UTC-second timestamp")
  .refine(
    (value) => new Date(value).toISOString() === value.replace(/Z$/u, ".000Z"),
    "invalid UTC timestamp",
  );

export const PiwigoAlbumUploadObservedPayloadV3Schema = z
  .object({
    eventId: PiwigoAlbumObservedEventIdSchema,
    scopeId: NonEmptyIdentifierSchema.max(191),
    albumId: z.number().int().positive().safe(),
    albumName: CallbackTextSchema(200),
    siteLabel: CallbackTextSchema(120),
    userDisplayName: CallbackTextSchema(120),
    observedAt: PiwigoObservedAtSchema,
    files: z
      .array(
        z
          .object({
            imageId: z.number().int().positive().safe(),
            filename: CallbackTextSchema(255),
            mimeType: CallbackTextSchema(120),
            sha256: Sha256Schema,
          })
          .strict(),
      )
      .length(1),
  })
  .strict();
export type PiwigoAlbumUploadObservedPayloadV3 = z.infer<
  typeof PiwigoAlbumUploadObservedPayloadV3Schema
>;

export const PiwigoAlbumObservedCallbackRequestV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    eventId: PiwigoAlbumObservedEventIdSchema,
    action: z.literal(PIWIGO_ALBUM_UPLOAD_OBSERVED_ACTION),
    payloadVersion: z.literal(3),
    payloadSha256: Sha256Schema,
    payloadJson: z.string().min(2).max(65_536),
  })
  .strict();
export type PiwigoAlbumObservedCallbackRequestV1 = z.infer<
  typeof PiwigoAlbumObservedCallbackRequestV1Schema
>;

export const PiwigoAlbumObservedCallbackReceiptV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    eventId: PiwigoAlbumObservedEventIdSchema,
    payloadSha256: Sha256Schema,
    processed: z.literal(true),
  })
  .strict();
export type PiwigoAlbumObservedCallbackReceiptV1 = z.infer<
  typeof PiwigoAlbumObservedCallbackReceiptV1Schema
>;

export const GalleryPermissionSchema = z.enum([
  "gallery.view",
  "gallery.upload",
  "gallery.admin",
]);
export type GalleryPermission = z.infer<typeof GalleryPermissionSchema>;

export const PiwigoServiceRequiredPermissionSchema = z.enum([
  "gallery.view",
  "gallery.upload",
]);
export type PiwigoServiceRequiredPermission = z.infer<
  typeof PiwigoServiceRequiredPermissionSchema
>;

export const PiwigoSubjectAuthorizationRequestV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    topomareUserId: UuidSchema,
    wabpProviderNamespace: NonEmptyIdentifierSchema,
    wabpIdentityId: NonEmptyIdentifierSchema,
    requiredPermission: PiwigoServiceRequiredPermissionSchema,
  })
  .strict();
export type PiwigoSubjectAuthorizationRequestV1 = z.infer<
  typeof PiwigoSubjectAuthorizationRequestV1Schema
>;

export const PiwigoSubjectAuthorizationResponseV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    topomareUserId: UuidSchema,
    wabpProviderNamespace: NonEmptyIdentifierSchema,
    wabpIdentityId: NonEmptyIdentifierSchema,
    piwigoProviderNamespace: NonEmptyIdentifierSchema,
    piwigoUserId: z.number().int().positive().safe(),
    requiredPermission: PiwigoServiceRequiredPermissionSchema,
    authorized: z.literal(true),
  })
  .strict();
export type PiwigoSubjectAuthorizationResponseV1 = z.infer<
  typeof PiwigoSubjectAuthorizationResponseV1Schema
>;

export const PiwigoServiceOperationSchema = z.enum([
  "INTEGRATION_STATUS",
  "ACCEPTED_MEDIA_TYPES",
  "DOWNLOAD_ANNOUNCEMENT_MEDIA",
]);
export type PiwigoServiceOperation = z.infer<typeof PiwigoServiceOperationSchema>;

export const PiwigoServiceOperationAuthorizationRequestV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    operation: PiwigoServiceOperationSchema,
  })
  .strict();
export type PiwigoServiceOperationAuthorizationRequestV1 = z.infer<
  typeof PiwigoServiceOperationAuthorizationRequestV1Schema
>;

export const PiwigoServiceOperationAuthorizationResponseV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    operation: PiwigoServiceOperationSchema,
    authorized: z.literal(true),
  })
  .strict();
export type PiwigoServiceOperationAuthorizationResponseV1 = z.infer<
  typeof PiwigoServiceOperationAuthorizationResponseV1Schema
>;

export const PIWIGO_ACTIVE_USERS_FILTER_MAX_IDS = 500;

const PiwigoUserIdSchema = z.number().int().positive().safe();
const SortedUniquePiwigoUserIdsSchema = z
  .array(PiwigoUserIdSchema)
  .max(PIWIGO_ACTIVE_USERS_FILTER_MAX_IDS)
  .superRefine((piwigoUserIds, context) => {
    for (let index = 1; index < piwigoUserIds.length; index += 1) {
      if (piwigoUserIds[index]! <= piwigoUserIds[index - 1]!) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Piwigo user IDs must be strictly ascending and duplicate-free",
          path: [index],
        });
        return;
      }
    }
  });

export const PiwigoActiveUsersFilterRequestV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    piwigoProviderNamespace: NonEmptyIdentifierSchema,
    piwigoUserIds: SortedUniquePiwigoUserIdsSchema,
  })
  .strict();
export type PiwigoActiveUsersFilterRequestV1 = z.infer<
  typeof PiwigoActiveUsersFilterRequestV1Schema
>;

export const PiwigoActiveUsersFilterResponseV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    piwigoProviderNamespace: NonEmptyIdentifierSchema,
    activePiwigoUserIds: SortedUniquePiwigoUserIdsSchema,
  })
  .strict();
export type PiwigoActiveUsersFilterResponseV1 = z.infer<
  typeof PiwigoActiveUsersFilterResponseV1Schema
>;

export const PiwigoSessionProjectionV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    topomareUserId: UuidSchema,
    displayName: z
      .string()
      .min(1)
      .max(240)
      .refine((value) => value === value.trim(), "displayName must not have surrounding whitespace"),
    piwigoProviderNamespace: NonEmptyIdentifierSchema,
    piwigoUserId: z.number().int().positive().safe(),
    accountStatus: z.literal("ACTIVE"),
    permissions: z
      .object({
        launch: z.literal(true),
        view: z.literal(true),
        upload: z.boolean(),
        admin: z.boolean(),
      })
      .strict(),
  })
  .strict();
export type PiwigoSessionProjectionV1 = z.infer<
  typeof PiwigoSessionProjectionV1Schema
>;
