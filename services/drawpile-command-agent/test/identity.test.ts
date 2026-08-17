import { describe, expect, it } from "vitest";
import { postgresJsonbText, sha256Hex, verifyCommandIdentity } from "../src/identity.js";
import { provisionFixture, routeFixture } from "./fixtures.js";

describe("Drawpile command identity reconstruction", () => {
  it("reconstructs provision and route PostgreSQL payloads without ephemeral authorization", async () => {
    const first = await provisionFixture("first-capability");
    const second = await provisionFixture("renewed-capability");
    const firstIdentity = verifyCommandIdentity(first.request);
    const secondIdentity = verifyCommandIdentity(second.request);
    expect(firstIdentity.payloadJsonbText).toContain('"bootstrapContract": {');
    expect(firstIdentity.identitySha256).toBe(secondIdentity.identitySha256);
    expect(firstIdentity.identityJson).not.toContain("capability");
    expect(firstIdentity.identityJson).not.toContain("backgroundReadAuthorization");

    const route = routeFixture();
    expect(verifyCommandIdentity(route.request).payloadJsonbText).toContain(
      '"label": "North arête"',
    );
  });

  it("rejects claimed digest, bootstrap digest, cross-binding, and canonical-name drift", async () => {
    const provision = await provisionFixture();
    for (const invalid of [
      { ...provision.request, payloadSha256: "f".repeat(64) },
      { ...provision.request, bootstrapContractSha256: "f".repeat(64) },
      {
        ...provision.request,
        backgroundReadAuthorization: {
          ...provision.request.backgroundReadAuthorization,
          photoId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d29",
        },
      },
    ]) {
      expect(() => verifyCommandIdentity(invalid)).toThrow();
    }
    const driftAdminDescription = `${provision.request.bootstrapContract.adminDescription} drift`;
    const driftBootstrap = {
      ...provision.request.bootstrapContract,
      adminDescription: driftAdminDescription,
      adminDescriptionSha256: sha256Hex(driftAdminDescription),
    };
    const driftBootstrapSha256 = sha256Hex(postgresJsonbText(driftBootstrap));
    const driftOutbox = {
      ...provision.outboxPayload,
      bootstrapContract: driftBootstrap,
      bootstrapContractSha256: driftBootstrapSha256,
    };
    expect(() => verifyCommandIdentity({
      ...provision.request,
      bootstrapContract: driftBootstrap,
      bootstrapContractSha256: driftBootstrapSha256,
      payloadSha256: sha256Hex(postgresJsonbText(driftOutbox)),
    })).toThrow();
    const route = routeFixture();
    expect(() =>
      verifyCommandIdentity({ ...route.request, layerName: "R000001 drift" }),
    ).toThrow();
  });
});
