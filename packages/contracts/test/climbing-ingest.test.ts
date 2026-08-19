import { describe, expect, it } from "vitest";
import {
  CLIMBING_INGEST_BROWSER_SESSION_BOUNDARY_V1,
  CLIMBING_INGEST_CANONICAL_ORIGIN,
  CLIMBING_INGEST_SUBMISSION_AUTHORIZATION_DENIED_ERROR,
  ClimbingIngestOriginSchema,
  ClimbingIngestSubmissionAuthorizationDeniedSchema,
  ClimbingIngestSubmissionAuthorizationV1Schema,
} from "../src/climbing-ingest.js";

const topomareUserId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a";

describe("climbing-ingest submission authorization contract", () => {
  it("publishes one exact no-bearer same-origin forwarding contract", () => {
    expect(CLIMBING_INGEST_BROWSER_SESSION_BOUNDARY_V1).toEqual({
      schemaVersion: 1,
      requestBinding: {
        preserveExactHost: true,
        preserveOrigin: true,
        stripExternalApiPrefix: "/api",
        browserAuthorizationHeader: "FORBIDDEN",
      },
      credentials: {
        sessionCookieName: "__Host-topomare-session",
        loginCookieName: "__Host-topomare-login",
        csrfCookieName: "__Host-topomare-csrf",
        csrfHeaderName: "x-topomare-csrf",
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
    });
    expect(JSON.stringify(CLIMBING_INGEST_BROWSER_SESSION_BOUNDARY_V1)).not.toContain("*");
  });

  it("accepts only exact credential-free HTTPS browser origins", () => {
    expect(ClimbingIngestOriginSchema.parse(CLIMBING_INGEST_CANONICAL_ORIGIN)).toBe(
      "https://rockingest.topomare.de",
    );
    expect(
      ClimbingIngestOriginSchema.parse("https://climbing-ingest.example.ts.net"),
    ).toBe("https://climbing-ingest.example.ts.net");
    for (const invalid of [
      "http://rockingest.topomare.de",
      "https://rockingest.topomare.de/",
      "https://rockingest.topomare.de/auth",
      "https://rockingest.topomare.de:8443",
      "https://user@rockingest.topomare.de",
    ]) {
      expect(ClimbingIngestOriginSchema.safeParse(invalid).success).toBe(false);
    }
  });

  it("accepts only the exact affirmative ACTIVE-user projection", () => {
    const projection = {
      schemaVersion: 1,
      authorized: true,
      applicationKey: "climbing-ingest",
      permissionKey: "climbing_ingest.submit",
      topomareUserId,
      accountStatus: "ACTIVE",
    } as const;

    expect(ClimbingIngestSubmissionAuthorizationV1Schema.parse(projection)).toEqual(projection);
    for (const invalid of [
      { ...projection, schemaVersion: 2 },
      { ...projection, authorized: false },
      { ...projection, applicationKey: "catalog" },
      { ...projection, permissionKey: "climbing_ingest.review" },
      { ...projection, topomareUserId: "subject-one" },
      { ...projection, accountStatus: "SUSPENDED" },
      { ...projection, accessReason: "ALLOWED" },
      { ...projection, bearerToken: "must-not-cross-the-contract" },
    ]) {
      expect(ClimbingIngestSubmissionAuthorizationV1Schema.safeParse(invalid).success).toBe(false);
    }
  });

  it("keeps the authorization denial body exact and non-affirmative", () => {
    const denied = { error: CLIMBING_INGEST_SUBMISSION_AUTHORIZATION_DENIED_ERROR } as const;
    expect(ClimbingIngestSubmissionAuthorizationDeniedSchema.parse(denied)).toEqual(denied);
    expect(
      ClimbingIngestSubmissionAuthorizationDeniedSchema.safeParse({
        ...denied,
        authorized: false,
      }).success,
    ).toBe(false);
  });
});
