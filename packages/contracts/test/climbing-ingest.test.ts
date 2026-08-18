import { describe, expect, it } from "vitest";
import {
  CLIMBING_INGEST_SUBMISSION_AUTHORIZATION_DENIED_ERROR,
  ClimbingIngestSubmissionAuthorizationDeniedSchema,
  ClimbingIngestSubmissionAuthorizationV1Schema,
} from "../src/climbing-ingest.js";

const topomareUserId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a";

describe("climbing-ingest submission authorization contract", () => {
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
