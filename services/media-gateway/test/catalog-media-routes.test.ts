import { randomUUID } from "node:crypto";
import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";
import { registerCatalogMediaRoutes } from "../src/catalog-media-routes.js";
import { GatewayHttpError } from "../src/http-error.js";
import { catalogCopyFixture } from "./fixtures/catalog-copy.js";

const token = "catalog-copy-token-at-least-thirty-two-bytes";

describe("catalog copy HTTP queue producer", () => {
  it("bounds live raster responses while health and completed replay remain available", async () => {
    const { request, source } = await catalogCopyFixture();
    let started!: () => void, complete!: (value: unknown) => void;
    const reading = new Promise<void>(resolve => { started = resolve; });
    const bytes = new Promise(resolve => { complete = resolve; });
    const store = { prepareRequest: vi.fn(), replayPrepared: vi.fn(), readLatestAttempt: vi.fn(), readRequest: vi.fn(),
      readReceipt: vi.fn(), assertReceiptMatchesRequest: vi.fn(), inspectObjectPresence: vi.fn(),
      inspectObject: vi.fn().mockImplementationOnce(async () => { started(); return bytes; })
        .mockResolvedValue({ state: "PRESENT", bytes: source.bytes }) };
    const server = Fastify(); server.get("/health/live", async () => ({ status: "ok" }));
    server.setErrorHandler((error, _request, reply) => reply.code(error instanceof GatewayHttpError ? error.statusCode : 500).send({ error: "bounded" }));
    await registerCatalogMediaRoutes({ server, catalogStore: store, config: { catalogCopyToken: token, catalogCopyVerifierId: "test" } });
    const options = { method: "GET" as const, url: `/v1/catalog-media/objects/${request.source.sha256}`, headers: { authorization: `Bearer ${token}` } };
    try {
      const first = server.inject(options).then(response => response); await reading;
      expect((await server.inject(options)).statusCode).toBe(429);
      expect((await server.inject("/health/live")).statusCode).toBe(200);
      complete({ state: "PRESENT", bytes: source.bytes });
      expect((await first).rawPayload).toEqual(source.bytes);
      expect((await server.inject(options)).statusCode).toBe(200);
      expect(store.inspectObject).toHaveBeenCalledTimes(2);
    } finally { await server.close(); }
  });
  it("accepts both parallel immutable requests, keeps health live, and replays completion", async () => {
    const { request } = await catalogCopyFixture();
    const second = { ...request, requestId: randomUUID() };
    const store = {
      prepareRequest: vi.fn().mockImplementation(async (value) => value),
      replayPrepared: vi.fn().mockResolvedValue(undefined),
      readLatestAttempt: vi.fn().mockResolvedValue(undefined),
      readRequest: vi.fn(), readReceipt: vi.fn(), assertReceiptMatchesRequest: vi.fn(), inspectObjectPresence: vi.fn(),
    };
    const server = Fastify();
    server.get("/health/live", async () => ({ status: "ok" }));
    server.setErrorHandler((error, _request, reply) => reply.code(
      error instanceof GatewayHttpError ? error.statusCode : 500,
    ).send({ error: error instanceof GatewayHttpError ? error.code : "unexpected" }));
    await registerCatalogMediaRoutes({ server, catalogStore: store,
      config: { catalogCopyToken: token, catalogCopyVerifierId: "test" } });
    try {
      const responses = await Promise.all([request, second].map((body) => server.inject({
        method: "POST", url: `/v1/catalog-media/copies/${body.requestId}`,
        headers: { authorization: `Bearer ${token}` }, payload: body,
      })));
      expect(responses.map((response) => response.statusCode)).toEqual([503, 503]);
      expect(responses.map((response) => response.json())).toEqual([
        { error: "catalog_copy_pending" }, { error: "catalog_copy_pending" },
      ]);
      expect(store.prepareRequest).toHaveBeenCalledTimes(2);
      expect((await server.inject("/health/live")).statusCode).toBe(200);
      const completedReceipt = { requestId: request.requestId, retained: true };
      store.replayPrepared.mockResolvedValue(completedReceipt);
      const replay = await server.inject({ method: "POST", url: `/v1/catalog-media/copies/${request.requestId}`,
        headers: { authorization: `Bearer ${token}` }, payload: request });
      expect(replay.statusCode).toBe(200);
      expect(replay.json()).toEqual(completedReceipt);
      expect((await server.inject({ method: "POST", url: `/v1/catalog-media/copies/${request.requestId}`,
        payload: request })).statusCode).toBe(401);
      expect(store.prepareRequest).toHaveBeenCalledTimes(3);
    } finally {
      await server.close();
    }
  });
});
