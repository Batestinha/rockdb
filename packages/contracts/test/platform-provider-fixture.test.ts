import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  PlatformAuthorizationRequestV1Schema,
  PlatformAuthorizationResponseV1Schema,
  canonicalJson,
} from "../src/index.js";

describe("Platform request-authorization v1 fixture", () => {
  it("pins the owner-published request, response, and canonical evidence", () => {
    const fixture = JSON.parse(
      readFileSync(
        new URL(
          "../fixtures/platform-request-authorization-v1.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ) as { request: unknown; response: unknown };
    const request = PlatformAuthorizationRequestV1Schema.parse(fixture.request);
    const response = PlatformAuthorizationResponseV1Schema.parse(
      fixture.response,
    );
    const preimage = canonicalJson({
      request,
      response: {
        ...response,
        evidence: { ...response.evidence, decisionSha256: undefined },
      },
    });
    expect(createHash("sha256").update(preimage).digest("hex")).toBe(
      response.evidence.decisionSha256,
    );
  });
});
