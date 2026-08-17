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
