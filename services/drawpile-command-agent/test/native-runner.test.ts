import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  NativeRunnerUnavailableError,
  SubprocessNativeRunner,
} from "../src/native-runner.js";
import {
  buildNativeProvisionEnvelope,
  buildNativeRouteLayerEnvelope,
} from "../src/native-contract.js";
import { provisionFixture, routeFixture } from "./fixtures.js";

const fakeExecutable = fileURLToPath(
  new URL("./fixtures/fake-native-companion.mjs", import.meta.url),
);
const descendantExecutable = fileURLToPath(
  new URL("./fixtures/fake-native-descendant.mjs", import.meta.url),
);

describe("native Drawpile subprocess boundary", () => {
  it("probes the exact durable-sync greeting without credential fds", async () => {
    await expect(createRunner().probeServerCapability()).resolves.toBe(
      "topomare-durable-sync-v1",
    );
  });

  it("uses operation-only argv and anonymous fd3-fd7 provision inputs", async () => {
    const fixture = await provisionFixture();
    const runner = createRunner();
    await expect(runner.provision(fixture.request, fixture.decoded)).resolves.toEqual(
      fixture.response,
    );
  });

  it("passes strict route request and persisted provision evidence without fd6 data", async () => {
    const provision = await provisionFixture();
    const route = routeFixture();
    const runner = createRunner();
    await expect(
      runner.createRouteLayer(route.request, {
        sessionAlias: provision.response.sessionAlias,
        photoLayerId: provision.response.photoLayerId,
        backgroundPixelSha256: provision.response.backgroundPixelSha256,
        adminDescriptionSha256: provision.response.adminDescriptionSha256,
        bootstrapContractSha256: provision.response.bootstrapContractSha256,
      }),
    ).resolves.toEqual(route.response);
  });

  it("enforces its deadline when a descendant inherits native output pipes", async () => {
    const fixture = await provisionFixture();
    const runner = createRunner(descendantExecutable, 100);
    const started = Date.now();
    await expect(runner.provision(fixture.request, fixture.decoded)).rejects.toBeInstanceOf(
      NativeRunnerUnavailableError,
    );
    expect(Date.now() - started).toBeLessThan(1_000);
    await expect(waitForNativeDescendantExit()).resolves.toBeUndefined();
  });

  it("refuses tampered alias and payload claims before constructing native fd3", async () => {
    const provision = await provisionFixture();
    expect(() => buildNativeProvisionEnvelope({
      ...provision.request,
      bootstrapContract: {
        ...provision.request.bootstrapContract,
        sessionAlias: "topo-0000000000000000002",
      },
    }, provision.decoded)).toThrow();

    const route = routeFixture();
    expect(() => buildNativeRouteLayerEnvelope({
      ...route.request,
      payloadSha256: "f".repeat(64),
    }, {
      sessionAlias: provision.response.sessionAlias,
      photoLayerId: provision.response.photoLayerId,
      backgroundPixelSha256: provision.response.backgroundPixelSha256,
      adminDescriptionSha256: provision.response.adminDescriptionSha256,
      bootstrapContractSha256: provision.response.bootstrapContractSha256,
    })).toThrow();
  });
});

function createRunner(executablePath = fakeExecutable, timeoutMs = 2_000): SubprocessNativeRunner {
  return new SubprocessNativeRunner({
    executablePath,
    accountPassword: Buffer.from("fake-account-password-12345"),
    operatorRootSecret: Buffer.from("fake-operator-root-12345678901234567890"),
    serverCertificate: Buffer.from(
      "-----BEGIN CERTIFICATE-----\nFAKE-SERVER-CERT\n-----END CERTIFICATE-----\n",
    ),
    timeoutMs,
    readinessTimeoutMs: timeoutMs,
  });
}

async function waitForNativeDescendantExit(): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (!(await nativeDescendantExists())) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("native descendant process group was not reaped");
}

async function nativeDescendantExists(): Promise<boolean> {
  const entries = await readdir("/proc", { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^[0-9]+$/u.test(entry.name)) continue;
    try {
      if ((await readFile(`/proc/${entry.name}/comm`, "utf8")).trim() === "tm-native-child") {
        return true;
      }
    } catch {
      // A process may exit between directory enumeration and inspection.
    }
  }
  return false;
}
