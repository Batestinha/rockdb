import { z } from "zod";
import {
  TOPOMARE_BROWSER_CSRF_HEADER_NAME,
  TOPOMARE_SECURE_CSRF_COOKIE_NAME,
  TOPOMARE_SECURE_LOGIN_COOKIE_NAME,
  TOPOMARE_SECURE_SESSION_COOKIE_NAME,
} from "./browser-session.js";
import { UuidSchema } from "./common.js";

export const CLIMBING_INGEST_APPLICATION_KEY = "climbing-ingest" as const;
export const CLIMBING_INGEST_CANONICAL_ORIGIN = "https://rockingest.topomare.de" as const;
export const CLIMBING_INGEST_SUBMIT_PERMISSION_KEY = "climbing_ingest.submit" as const;
export const CLIMBING_INGEST_SESSION_REQUIRED_PERMISSIONS = [
  CLIMBING_INGEST_SUBMIT_PERMISSION_KEY,
] as const;
export const CLIMBING_INGEST_SUBMISSION_AUTHORIZATION_DENIED_ERROR =
  "climbing_ingest_submission_authorization_denied" as const;

export const ClimbingIngestOriginSchema = z.string().url().superRefine((value, context) => {
  const origin = new URL(value);
  if (
    origin.protocol !== "https:" ||
    origin.port ||
    origin.username ||
    origin.password ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash ||
    origin.origin !== value
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "climbing-ingest origin must be an exact canonical HTTPS origin",
    });
  }
});

export const CLIMBING_INGEST_BROWSER_SESSION_BOUNDARY_V1 = {
  schemaVersion: 1,
  requestBinding: {
    preserveExactHost: true,
    preserveOrigin: true,
    stripExternalApiPrefix: "/api",
    browserAuthorizationHeader: "FORBIDDEN",
  },
  credentials: {
    sessionCookieName: TOPOMARE_SECURE_SESSION_COOKIE_NAME,
    loginCookieName: TOPOMARE_SECURE_LOGIN_COOKIE_NAME,
    csrfCookieName: TOPOMARE_SECURE_CSRF_COOKIE_NAME,
    csrfHeaderName: TOPOMARE_BROWSER_CSRF_HEADER_NAME,
  },
  routes: {
    login: {
      method: "GET",
      externalPath: "/api/v1/auth/login",
      centralPath: "/v1/auth/login",
    },
    callback: {
      method: "GET",
      externalPath: "/api/v1/auth/callback",
      centralPath: "/v1/auth/callback",
    },
    session: {
      method: "GET",
      externalPath: "/api/v1/auth/session",
      centralPath: "/v1/auth/session",
    },
    logout: {
      method: "POST",
      externalPath: "/api/v1/auth/logout",
      centralPath: "/v1/auth/logout",
    },
    submissionAuthorization: {
      method: "GET",
      externalPath: "/api/v1/integrations/climbing-ingest/submission-authorization",
      centralPath: "/v1/integrations/climbing-ingest/submission-authorization",
    },
    catalogSearch: {
      method: "GET",
      externalPath: "/api/v1/catalog/search",
      centralPath: "/v1/catalog/search",
    },
    catalogTree: {
      method: "GET",
      externalPath: "/api/v1/catalog/tree",
      centralPath: "/v1/catalog/tree",
    },
    catalogProposal: {
      method: "POST",
      externalPath: "/api/v1/catalog/proposals",
      centralPath: "/v1/catalog/proposals",
    },
  },
} as const;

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
