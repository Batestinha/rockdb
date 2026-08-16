import { z } from "zod";
import { NonEmptyIdentifierSchema, UuidSchema } from "./common.js";

export const AccountStatusSchema = z.enum([
  "UNCLAIMED",
  "PENDING",
  "ACTIVE",
  "SUSPENDED",
]);
export type AccountStatus = z.infer<typeof AccountStatusSchema>;

export const PrincipalKindSchema = z.enum(["USER", "GROUP", "SERVICE"]);
export const GrantEffectSchema = z.enum(["ALLOW", "DENY"]);

export const AccessResourceSchema = z
  .object({
    type: NonEmptyIdentifierSchema,
    id: NonEmptyIdentifierSchema,
  })
  .strict();

export const AccessCheckSchema = z
  .object({
    userId: UuidSchema,
    serviceKey: NonEmptyIdentifierSchema,
    permissionKey: NonEmptyIdentifierSchema,
    resource: AccessResourceSchema.optional(),
  })
  .strict();
export type AccessCheck = z.infer<typeof AccessCheckSchema>;

export const AccessDecisionSchema = z
  .object({
    allowed: z.boolean(),
    reason: z.enum([
      "ALLOWED",
      "DEFAULT_DENY",
      "EXPLICIT_DENY",
      "ACCOUNT_INACTIVE",
      "SERVICE_DISABLED",
    ]),
    matchingGrantIds: z.array(UuidSchema),
  })
  .strict();
export type AccessDecision = z.infer<typeof AccessDecisionSchema>;

export const LaunchableApplicationSchema = z
  .object({
    key: NonEmptyIdentifierSchema,
    label: z.string().min(1).max(120),
    launchUrl: z.string().url(),
    sortOrder: z.number().int(),
    autoRedirectEligible: z.boolean(),
  })
  .strict();
export type LaunchableApplication = z.infer<typeof LaunchableApplicationSchema>;

