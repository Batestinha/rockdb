import { z } from "zod";
import { UuidSchema } from "./common.js";

export const CLIMBING_INGEST_APPLICATION_KEY = "climbing-ingest" as const;
export const CLIMBING_INGEST_SUBMIT_PERMISSION_KEY = "climbing_ingest.submit" as const;
export const CLIMBING_INGEST_SUBMISSION_AUTHORIZATION_DENIED_ERROR =
  "climbing_ingest_submission_authorization_denied" as const;

export const ClimbingIngestSubmissionAuthorizationV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    authorized: z.literal(true),
    applicationKey: z.literal(CLIMBING_INGEST_APPLICATION_KEY),
    permissionKey: z.literal(CLIMBING_INGEST_SUBMIT_PERMISSION_KEY),
    topomareUserId: UuidSchema,
    accountStatus: z.literal("ACTIVE"),
  })
  .strict();
export type ClimbingIngestSubmissionAuthorizationV1 = z.infer<
  typeof ClimbingIngestSubmissionAuthorizationV1Schema
>;

export const ClimbingIngestSubmissionAuthorizationDeniedSchema = z
  .object({
    error: z.literal(CLIMBING_INGEST_SUBMISSION_AUTHORIZATION_DENIED_ERROR),
  })
  .strict();
export type ClimbingIngestSubmissionAuthorizationDenied = z.infer<
  typeof ClimbingIngestSubmissionAuthorizationDeniedSchema
>;
