import { link, mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  DrawpileDocumentProvisionAgentRequest,
  DrawpileDocumentProvisionAgentResponse,
  DrawpileRouteLayerAgentRequest,
  DrawpileRouteLayerAgentResponse,
} from "@topomare/contracts";
import { canonicalJson } from "@topomare/contracts";
import type { DecodedCanonicalImage } from "@topomare/pixel-decoder";
import { afterEach, describe, expect, it } from "vitest";
import type { BackgroundReader } from "../src/background.js";
import { postgresJsonbText, sha256Hex } from "../src/identity.js";
import type {
  DrawpileNativeRunner,
} from "../src/native-runner.js";
import {
  CommandExecutionUnavailableError,
  CommandServiceBusyError,
  DrawpileCommandProcessor,
  IdempotencyConflictError,
} from "../src/processor.js";
import { DurableCommandStore, type ProvisionEvidence } from "../src/store.js";
import {
  drawingDocumentId,
  provisionFixture,
  routeFixture,
} from "./fixtures.js";

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((path) => rm(path, { recursive: true })));
});

class FakeBackgroundReader implements BackgroundReader {
  calls = 0;

  constructor(private readonly source: DecodedCanonicalImage) {}

  async read(_request: DrawpileDocumentProvisionAgentRequest): Promise<DecodedCanonicalImage> {
    this.calls += 1;
    return { ...this.source, pixels: Buffer.from(this.source.pixels) };
  }
}

class FakeRunner implements DrawpileNativeRunner {
  provisionCalls = 0;
  routeCalls = 0;
  lastEvidence?: ProvisionEvidence;
  activeRouteCalls = 0;
  maximumActiveRouteCalls = 0;

  constructor(
    private readonly provisionResponse: DrawpileDocumentProvisionAgentResponse,
    private readonly routeResponse: DrawpileRouteLayerAgentResponse,
    private readonly delayMs = 0,
  ) {}

  async provision(
    _request: DrawpileDocumentProvisionAgentRequest,
    _background: DecodedCanonicalImage,
  ): Promise<DrawpileDocumentProvisionAgentResponse> {
    this.provisionCalls += 1;
    if (this.delayMs) await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    return this.provisionResponse;
  }

  async createRouteLayer(
    request: DrawpileRouteLayerAgentRequest,
    evidence: ProvisionEvidence,
  ): Promise<DrawpileRouteLayerAgentResponse> {
    this.routeCalls += 1;
    this.lastEvidence = evidence;
    this.activeRouteCalls += 1;
    this.maximumActiveRouteCalls = Math.max(
      this.maximumActiveRouteCalls,
      this.activeRouteCalls,
    );
    try {
      if (this.delayMs) await new Promise((resolve) => setTimeout(resolve, this.delayMs));
      return {
        ...this.routeResponse,
        idempotencyKey: request.idempotencyKey,
        payloadSha256: request.payloadSha256,
        drawingDocumentId: request.drawingDocumentId,
        drawpileSessionUlid: request.drawpileSessionUlid,
        lineId: request.lineId,
        semanticLayerId: request.semanticLayerId,
        stableCode: request.stableCode,
        layerName: request.layerName,
        drawpileLayerId: this.routeResponse.drawpileLayerId + this.routeCalls - 1,
      };
    } finally {
      this.activeRouteCalls -= 1;
    }
  }
}

describe("durable Drawpile command processing", () => {
  it("recovers PENDING work after restart and coalesces concurrent exact replay", async () => {
    const fixture = await provisionFixture("ephemeral-first");
    const root = await stateRoot();
    let store = await DurableCommandStore.open(root);
    await expect(DurableCommandStore.open(root)).rejects.toThrow(/another/u);
    const background = new FakeBackgroundReader(fixture.decoded);
    const runner = new FakeRunner(fixture.response, routeFixture().response, 20);
    let failAfterReceipt = true;
    const crashing = new DrawpileCommandProcessor(store, background, runner, 2, {
      afterReceipt: () => {
        if (failAfterReceipt) {
          failAfterReceipt = false;
          throw new Error("fault injection after receipt commit");
        }
      },
    });
    await expect(crashing.process(fixture.request)).rejects.toBeInstanceOf(
      CommandExecutionUnavailableError,
    );
    expect(runner.provisionCalls).toBe(0);
    store.close();

    store = await DurableCommandStore.open(root);
    const renewed = await provisionFixture("ephemeral-renewed");
    const processor = new DrawpileCommandProcessor(store, background, runner, 2);
    const [first, second] = await Promise.all([
      processor.process(renewed.request),
      processor.process(renewed.request),
    ]);
    expect(first).toEqual({ statusCode: 200, body: fixture.response });
    expect(second).toEqual(first);
    expect(runner.provisionCalls).toBe(1);
    expect(background.calls).toBe(1);
    store.close();

    for (const file of await readdir(root)) {
      const bytes = await readFile(join(root, file));
      expect(bytes.includes(Buffer.from("ephemeral-first"))).toBe(false);
      expect(bytes.includes(Buffer.from("ephemeral-renewed"))).toBe(false);
      expect(bytes.includes(Buffer.from("backgroundReadAuthorization"))).toBe(false);
    }
  });

  it("refuses a hardlinked state database across independently locked roots", async () => {
    const firstRoot = await stateRoot();
    const firstStore = await DurableCommandStore.open(firstRoot);
    firstStore.close();
    const secondRoot = await stateRoot();
    await link(
      join(firstRoot, "commands.sqlite"),
      join(secondRoot, "commands.sqlite"),
    );
    await expect(DurableCommandStore.open(secondRoot)).rejects.toThrow(
      /invalid state file/u,
    );
  });

  it("commits success before response, replays it after a fault, and conflicts on drift", async () => {
    const fixture = await provisionFixture();
    const root = await stateRoot();
    const store = await DurableCommandStore.open(root);
    const runner = new FakeRunner(fixture.response, routeFixture().response);
    let injectFault = true;
    const processor = new DrawpileCommandProcessor(
      store,
      new FakeBackgroundReader(fixture.decoded),
      runner,
      1,
      {
        afterCompletion: () => {
          if (injectFault) {
            injectFault = false;
            throw new Error("fault injection after completion commit");
          }
        },
      },
    );
    await expect(processor.process(fixture.request)).rejects.toBeInstanceOf(
      CommandExecutionUnavailableError,
    );
    await expect(processor.process(fixture.request)).resolves.toEqual({
      statusCode: 200,
      body: fixture.response,
    });
    expect(runner.provisionCalls).toBe(1);

    const changedBootstrap = {
      ...fixture.request.bootstrapContract,
      backgroundBlobId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d29",
    };
    const changedBootstrapSha256 = sha256Hex(postgresJsonbText(changedBootstrap));
    const changedPayload = {
      ...fixture.outboxPayload,
      backgroundBlobId: changedBootstrap.backgroundBlobId,
      bootstrapContract: changedBootstrap,
      bootstrapContractSha256: changedBootstrapSha256,
    };
    const changedRequest = {
      ...fixture.request,
      bootstrapContract: changedBootstrap,
      bootstrapContractSha256: changedBootstrapSha256,
      payloadSha256: sha256Hex(postgresJsonbText(changedPayload)),
    };
    await expect(processor.process(changedRequest)).rejects.toBeInstanceOf(
      IdempotencyConflictError,
    );
    store.close();
  });

  it("coalesces duplicate routes and serializes different routes for one document", async () => {
    const provision = await provisionFixture();
    const route = routeFixture();
    const root = await stateRoot();
    const store = await DurableCommandStore.open(root);
    const runner = new FakeRunner(provision.response, route.response, 30);
    const processor = new DrawpileCommandProcessor(
      store,
      new FakeBackgroundReader(provision.decoded),
      runner,
      3,
    );
    await processor.process(provision.request);

    const secondLineId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d27";
    const secondSemanticLayerId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d26";
    const secondPayload = {
      ...route.outboxPayload,
      lineId: secondLineId,
      semanticLayerId: secondSemanticLayerId,
      idempotencyKey: `drawpile-layer:${secondLineId}`,
    };
    const secondRequest = {
      ...route.request,
      lineId: secondLineId,
      semanticLayerId: secondSemanticLayerId,
      idempotencyKey: `drawpile-layer:${secondLineId}`,
      payloadSha256: sha256Hex(postgresJsonbText(secondPayload)),
    };
    const firstPromise = processor.process(route.request);
    const duplicatePromise = processor.process(route.request);
    const secondPromise = processor.process(secondRequest);
    const drainPromise = processor.drain();
    const [first, duplicate, second] = await Promise.all([
      firstPromise,
      duplicatePromise,
      secondPromise,
    ]);
    await drainPromise;
    expect(first).toEqual(duplicate);
    expect(second.body).toMatchObject({
      status: "succeeded",
      lineId: secondLineId,
      semanticLayerId: secondSemanticLayerId,
    });
    expect(runner.routeCalls).toBe(2);
    expect(runner.maximumActiveRouteCalls).toBe(1);
    await expect(processor.process(route.request)).rejects.toBeInstanceOf(
      CommandServiceBusyError,
    );
    store.close();
  });

  it("binds route execution to persisted provision evidence across restart", async () => {
    const provision = await provisionFixture();
    const route = routeFixture();
    const root = await stateRoot();
    let store = await DurableCommandStore.open(root);
    const runner = new FakeRunner(provision.response, route.response);
    const processor = new DrawpileCommandProcessor(
      store,
      new FakeBackgroundReader(provision.decoded),
      runner,
      2,
    );
    await processor.process(provision.request);
    await expect(processor.process(route.request)).resolves.toEqual({
      statusCode: 200,
      body: route.response,
    });
    expect(runner.lastEvidence).toEqual({
      sessionAlias: provision.response.sessionAlias,
      photoLayerId: provision.response.photoLayerId,
      backgroundPixelSha256: provision.response.backgroundPixelSha256,
      adminDescriptionSha256: provision.response.adminDescriptionSha256,
      bootstrapContractSha256: provision.response.bootstrapContractSha256,
    });
    store.close();

    store = await DurableCommandStore.open(root);
    const replayRunner = new FakeRunner(provision.response, route.response);
    const replayProcessor = new DrawpileCommandProcessor(
      store,
      new FakeBackgroundReader(provision.decoded),
      replayRunner,
      2,
    );
    await expect(replayProcessor.process(route.request)).resolves.toEqual({
      statusCode: 200,
      body: route.response,
    });
    expect(replayRunner.routeCalls).toBe(0);

    const missingLineId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d29";
    const missingPayload = {
      ...route.outboxPayload,
      lineId: missingLineId,
      idempotencyKey: `drawpile-layer:${missingLineId}`,
    };
    const missingRequest = {
      ...route.request,
      lineId: missingLineId,
      idempotencyKey: `drawpile-layer:${missingLineId}`,
      payloadSha256: sha256Hex(postgresJsonbText(missingPayload)),
      drawpileSessionUlid: "01j5a7b8c9d0e1f2g3h4jkmnpr",
    };
    const missing = await replayProcessor.process(missingRequest);
    expect(missing).toMatchObject({
      statusCode: 409,
      body: { status: "rejected", code: "document_unavailable" },
    });
    expect(replayRunner.routeCalls).toBe(0);

    store.close();
    const database = new DatabaseSync(join(root, "commands.sqlite"));
    database.prepare(
      "UPDATE commands SET result_json = ? WHERE idempotency_key = ?",
    ).run(
      JSON.stringify({
        ...provision.response,
        adminDescriptionSha256: "f".repeat(64),
      }),
      provision.request.idempotencyKey,
    );
    database.close();

    store = await DurableCommandStore.open(root);
    const mismatchLineId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d28";
    const mismatchPayload = {
      ...route.outboxPayload,
      lineId: mismatchLineId,
      idempotencyKey: `drawpile-layer:${mismatchLineId}`,
    };
    const mismatchRequest = {
      ...route.request,
      lineId: mismatchLineId,
      idempotencyKey: `drawpile-layer:${mismatchLineId}`,
      payloadSha256: sha256Hex(postgresJsonbText(mismatchPayload)),
    };
    const mismatchProcessor = new DrawpileCommandProcessor(
      store,
      new FakeBackgroundReader(provision.decoded),
      replayRunner,
      2,
    );
    await expect(mismatchProcessor.process(mismatchRequest)).rejects.toBeInstanceOf(
      CommandExecutionUnavailableError,
    );
    expect(replayRunner.routeCalls).toBe(0);

    store.close();
    const repairDatabase = new DatabaseSync(join(root, "commands.sqlite"));
    repairDatabase.prepare(
      "UPDATE commands SET result_json = ?, result_sha256 = ? WHERE idempotency_key = ?",
    ).run(
      canonicalJson(provision.response),
      sha256Hex(canonicalJson(provision.response)),
      provision.request.idempotencyKey,
    );
    repairDatabase.close();
    store = await DurableCommandStore.open(root);
    const repairedProcessor = new DrawpileCommandProcessor(
      store,
      new FakeBackgroundReader(provision.decoded),
      replayRunner,
      2,
    );
    await expect(repairedProcessor.process(mismatchRequest)).resolves.toMatchObject({
      statusCode: 200,
      body: { status: "succeeded", lineId: mismatchLineId },
    });
    expect(replayRunner.routeCalls).toBe(1);
    store.close();
  });
});

async function stateRoot(): Promise<string> {
  const parent = await mkdtemp(join(tmpdir(), "topomare-drawpile-agent-test-"));
  temporaryRoots.push(parent);
  const root = join(parent, "state");
  await mkdir(root, { mode: 0o700 });
  return root;
}
