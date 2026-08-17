import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  NativeProbeEnvelopeSchema,
  NativeProvisionEnvelopeSchema,
  NativeRouteLayerEnvelopeSchema,
} from "../src/native-contract.js";
import { createNativeContractKnownAnswer } from "../src/native-known-answer.js";

const fixturePath = fileURLToPath(
  new URL("./fixtures/native-contract-known-answer.json", import.meta.url),
);

describe("native private contract known answer", () => {
  it("is generated from the exact central JSONB identities and opaque decoder", async () => {
    const actual = await createNativeContractKnownAnswer();
    const fixture = JSON.parse(await readFile(fixturePath, "utf8")) as unknown;
    expect(actual).toEqual(fixture);
    expect(NativeProbeEnvelopeSchema.parse(JSON.parse(actual.probe.fd3Utf8))).toBeTruthy();
    expect(NativeProvisionEnvelopeSchema.parse(JSON.parse(actual.provision.fd3Utf8))).toBeTruthy();
    expect(NativeRouteLayerEnvelopeSchema.parse(JSON.parse(actual.routeLayer.fd3Utf8))).toBeTruthy();
    expect(actual.provision.fd3Utf8).not.toContain("backgroundReadAuthorization");
    expect(actual.provision.fd3Utf8).not.toContain("media.invalid");
  });

  it("can bind the route fixture to identifiers returned by a live provision", async () => {
    const actual = await createNativeContractKnownAnswer({
      drawpileSessionUlid: "01k5a7b8c9d0e1f2g3h4jkmnpq",
      photoLayerId: 17,
      routeLayerId: 19,
    });
    const route = NativeRouteLayerEnvelopeSchema.parse(JSON.parse(actual.routeLayer.fd3Utf8));
    expect(route.request.drawpileSessionUlid).toBe("01k5a7b8c9d0e1f2g3h4jkmnpq");
    expect(route.provisionEvidence.photoLayerId).toBe(17);
    expect(JSON.parse(actual.routeLayer.exampleNativeSuccessUtf8)).toMatchObject({
      drawpileLayerId: 19,
    });
  });
});
