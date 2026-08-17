import { z } from "zod";
import { NonEmptyIdentifierSchema, UuidSchema } from "./common.js";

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
