import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  canonicalizeWabpPrivateUserJidV1,
  WABP_PRIVATE_USER_JID_CANONICALIZATION_CONTRACT,
  WABP_PRIVATE_USER_JID_CANONICALIZATION_VERSION,
  WabpJidCanonicalizationError,
} from "../src/wabp-jid-canonicalizer.js";

interface GoldenVectors {
  contract: string;
  accepted: Array<{ input: string; output: string }>;
  rejected: string[];
}

const fixtureUrl = new URL(
  "./fixtures/wabp-private-user-jid-canonicalization-v1.json",
  import.meta.url,
);

async function goldenVectors(): Promise<GoldenVectors> {
  return JSON.parse(await readFile(fixtureUrl, "utf8")) as GoldenVectors;
}

describe("WABP private-user JID canonicalization v1", () => {
  it("publishes an explicit immutable contract identifier", () => {
    expect(WABP_PRIVATE_USER_JID_CANONICALIZATION_VERSION).toBe(1);
    expect(WABP_PRIVATE_USER_JID_CANONICALIZATION_CONTRACT).toBe(
      "topomare.identity-migration.wabp-private-user-jid-canonicalization.v1",
    );
  });

  it("matches every normative accepted golden vector and is idempotent", async () => {
    const vectors = await goldenVectors();
    expect(vectors.contract).toBe(WABP_PRIVATE_USER_JID_CANONICALIZATION_CONTRACT);
    expect(vectors.accepted.length).toBeGreaterThan(0);

    for (const vector of vectors.accepted) {
      const canonical = canonicalizeWabpPrivateUserJidV1(vector.input);
      expect(canonical).toBe(vector.output);
      expect(canonicalizeWabpPrivateUserJidV1(canonical)).toBe(canonical);
    }
  });

  it("fails closed for every normative rejected golden vector", async () => {
    const vectors = await goldenVectors();
    expect(vectors.rejected.length).toBeGreaterThan(0);

    for (const value of vectors.rejected) {
      expect(() => canonicalizeWabpPrivateUserJidV1(value)).toThrowError(
        expect.objectContaining({
          name: "WabpJidCanonicalizationError",
          code: "INVALID_WABP_PRIVATE_USER_JID",
        }),
      );
    }
  });

  it("rejects non-string values without echoing identity material", () => {
    for (const value of [undefined, null, 351962326736, {}, []]) {
      expect(() => canonicalizeWabpPrivateUserJidV1(value)).toThrow(
        WabpJidCanonicalizationError,
      );
    }

    const sensitive = "not-a-jid-351962326736";
    expect(() => canonicalizeWabpPrivateUserJidV1(sensitive)).toThrowError(
      expect.not.objectContaining({ message: expect.stringContaining(sensitive) }),
    );
  });
});
