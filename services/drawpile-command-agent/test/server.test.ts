import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CommandProcessor } from "../src/processor.js";
import {
  DRAWPILE_COMMAND_AGENT_CONTRACT,
  createDrawpileCommandAgentServer,
} from "../src/server.js";
import { provisionFixture } from "./fixtures.js";

const serviceToken = "fake-service-token-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx";
const openServers: Array<ReturnType<typeof createDrawpileCommandAgentServer>> = [];

afterEach(async () => {
  await Promise.all(openServers.splice(0).map((server) => server.close()));
});

describe("Drawpile command-agent HTTPS boundary", () => {
  it("authenticates the exact contract and command path without exposing bearer data", async () => {
    const fixture = await provisionFixture();
    const process = vi.fn<CommandProcessor["process"]>().mockResolvedValue({
      statusCode: 200,
      body: fixture.response,
    });
    const server = await createServer({ process });

    const health = await server.inject({ method: "GET", url: "/healthz" });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toEqual({
      status: "ready",
      serverCapability: "topomare-durable-sync-v1",
    });

    const unauthorized = await server.inject({ method: "GET", url: "/v1/contract" });
    expect(unauthorized.statusCode).toBe(401);
    expect(unauthorized.headers["www-authenticate"]).toBe("Bearer");
    expect(unauthorized.body).not.toContain(serviceToken);

    const contract = await server.inject({
      method: "GET",
      url: "/v1/contract",
      headers: { authorization: `Bearer ${serviceToken}` },
    });
    expect(contract.statusCode).toBe(200);
    expect(contract.json()).toEqual(DRAWPILE_COMMAND_AGENT_CONTRACT);

    const command = await server.inject({
      method: "PUT",
      url: `/v1/commands/${encodeURIComponent(fixture.request.idempotencyKey)}`,
      headers: {
        authorization: `Bearer ${serviceToken}`,
        "content-type": "application/json",
        "idempotency-key": fixture.request.idempotencyKey,
      },
      payload: fixture.request,
    });
    expect(command.statusCode).toBe(200);
    expect(command.json()).toEqual(fixture.response);
    expect(command.headers["cache-control"]).toBe("no-store");
    expect(process).toHaveBeenCalledWith(fixture.request);
  });

  it("rejects header/path drift, unsupported bodies, and oversized JSON before execution", async () => {
    const fixture = await provisionFixture();
    const process = vi.fn<CommandProcessor["process"]>();
    const server = await createServer({ process });
    const base = {
      method: "PUT" as const,
      url: `/v1/commands/${encodeURIComponent(fixture.request.idempotencyKey)}`,
      headers: {
        authorization: `Bearer ${serviceToken}`,
        "content-type": "application/json",
        "idempotency-key": `drawpile-layer:018fd3dd-7f55-7c33-b2c7-66c6f7f14d23`,
      },
      payload: fixture.request,
    };
    expect((await server.inject(base)).statusCode).toBe(400);
    expect(
      (
        await server.inject({
          ...base,
          headers: { ...base.headers, "content-type": "text/plain" },
          payload: JSON.stringify(fixture.request),
        })
      ).statusCode,
    ).toBe(415);
    expect(
      (
        await server.inject({
          ...base,
          headers: {
            ...base.headers,
            "idempotency-key": fixture.request.idempotencyKey,
          },
          payload: { padding: "x".repeat(70_000) },
        })
      ).statusCode,
    ).toBe(413);
    const unknownMedia = await server.inject({
      ...base,
      headers: {
        ...base.headers,
        "content-type": "application/octet-stream",
        "idempotency-key": fixture.request.idempotencyKey,
      },
      payload: Buffer.from("not-json"),
    });
    expect(unknownMedia.statusCode).toBe(415);
    expect(unknownMedia.json()).toEqual({ error: "unsupported_media_type" });
    const malformedJson = await server.inject({
      ...base,
      headers: {
        ...base.headers,
        "content-type": "application/json",
        "idempotency-key": fixture.request.idempotencyKey,
      },
      payload: "{\"incomplete\":",
    });
    expect(malformedJson.statusCode).toBe(400);
    expect(malformedJson.json()).toEqual({ error: "invalid_request" });
    expect(process).not.toHaveBeenCalled();
  });

  it("does not use a handler-killing socket timeout and bounds application execution", async () => {
    const fixture = await provisionFixture();
    const process = vi.fn<CommandProcessor["process"]>().mockImplementation(
      async () => await new Promise((resolve) => {
        setTimeout(() => resolve({ statusCode: 200, body: fixture.response }), 100);
      }),
    );
    const server = await createServer({ process }, 20);
    expect(server.server.timeout).toBe(0);
    const command = await server.inject({
      method: "PUT",
      url: `/v1/commands/${encodeURIComponent(fixture.request.idempotencyKey)}`,
      headers: {
        authorization: `Bearer ${serviceToken}`,
        "content-type": "application/json",
        "idempotency-key": fixture.request.idempotencyKey,
      },
      payload: fixture.request,
    });
    expect(command.statusCode).toBe(503);
    expect(command.json()).toEqual({ error: "unavailable" });
    expect(command.headers["retry-after"]).toBe("1");
  });

  it("reports not ready when the live pinned server lacks durable-sync proof", async () => {
    const readinessProbe = vi.fn().mockRejectedValue(new Error("unavailable"));
    const server = await createServer(
      { process: vi.fn<CommandProcessor["process"]>() },
      5_000,
      readinessProbe,
    );
    const health = await server.inject({ method: "GET", url: "/healthz" });
    expect(health.statusCode).toBe(503);
    expect(health.json()).toEqual({
      status: "not_ready",
      requiredServerCapability: "topomare-durable-sync-v1",
    });
    expect(readinessProbe).toHaveBeenCalledOnce();
  });

  it("coalesces simultaneous live readiness checks into one native probe", async () => {
    let resolveProbe: ((value: "topomare-durable-sync-v1") => void) | undefined;
    const readinessProbe = vi.fn(
      async () =>
        await new Promise<"topomare-durable-sync-v1">((resolve) => {
          resolveProbe = resolve;
        }),
    );
    const server = await createServer(
      { process: vi.fn<CommandProcessor["process"]>() },
      5_000,
      readinessProbe,
    );
    const first = server.inject({ method: "GET", url: "/healthz" });
    const second = server.inject({ method: "GET", url: "/healthz" });
    await vi.waitFor(() => expect(readinessProbe).toHaveBeenCalledOnce());
    resolveProbe?.("topomare-durable-sync-v1");
    const responses = await Promise.all([first, second]);
    expect(responses.map((response) => response.statusCode)).toEqual([200, 200]);
    expect(readinessProbe).toHaveBeenCalledOnce();
  });
});

async function createServer(
  processor: CommandProcessor,
  requestTimeoutMs = 5_000,
  readinessProbe = async () => "topomare-durable-sync-v1" as const,
) {
  const [tlsKey, tlsCertificate] = await Promise.all([
    readFile(fileURLToPath(new URL("./fixtures/test-tls-key.pem", import.meta.url))),
    readFile(fileURLToPath(new URL("./fixtures/test-tls-certificate.pem", import.meta.url))),
  ]);
  const server = createDrawpileCommandAgentServer({
    config: {
      serviceToken,
      tlsKey,
      tlsCertificate,
      maximumConnections: 8,
      requestTimeoutMs,
    },
    processor,
    readinessProbe,
  });
  openServers.push(server);
  return server;
}
