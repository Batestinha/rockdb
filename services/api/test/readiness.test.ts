import { afterEach, describe, expect, it, vi } from "vitest";
import type { IdentityVerifier } from "../src/auth.js";
import type { DatabasePool } from "../src/database.js";
import { createServer } from "../src/server.js";

const identityVerifier: IdentityVerifier = {
  verify: vi.fn(async () => {
    throw new Error("unused");
  }),
};

const servers: ReturnType<typeof createServer>[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

describe("database readiness", () => {
  it("reports ready only after both authority pools pass their database/schema probes", async () => {
    const runtimeQuery = vi.fn(async () => ({
      rows: [{
        runtime_authority_ready: true,
        hub_registered: true,
        catalog_ready: true,
        rockdev_ready: true,
      }],
    }));
    const catalogQuery = vi.fn(async () => ({
      rows: [{ catalog_authority_ready: true }],
    }));
    const server = createServer({
      pool: { query: runtimeQuery } as unknown as DatabasePool,
      catalogPool: { query: catalogQuery } as unknown as DatabasePool,
      identityVerifier,
    });
    servers.push(server);

    const response = await server.inject({ method: "GET", url: "/ready" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ready" });
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(runtimeQuery).toHaveBeenCalledOnce();
    expect(catalogQuery).toHaveBeenCalledOnce();
  });

  it.each([
    [{ runtime_authority_ready: false, hub_registered: true, catalog_ready: true, rockdev_ready: true }],
    [{ runtime_authority_ready: true, hub_registered: false, catalog_ready: true, rockdev_ready: true }],
    [{ runtime_authority_ready: true, hub_registered: true, catalog_ready: false, rockdev_ready: true }],
    [{ runtime_authority_ready: true, hub_registered: true, catalog_ready: true, rockdev_ready: false }],
  ])("fails closed when runtime authority or required schema state is absent", async (row) => {
    const server = createServer({
      pool: { query: vi.fn(async () => ({ rows: [row] })) } as unknown as DatabasePool,
      catalogPool: {
        query: vi.fn(async () => ({ rows: [{ catalog_authority_ready: true }] })),
      } as unknown as DatabasePool,
      identityVerifier,
    });
    servers.push(server);

    const response = await server.inject({ method: "GET", url: "/ready" });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ status: "not_ready" });
  });

  it("fails closed and redacts errors when the runtime database cannot be reached", async () => {
    const runtimePool = {
      query: vi.fn(async () => {
        throw new Error("secret-bearing connection failure");
      }),
    } as unknown as DatabasePool;
    const server = createServer({
      pool: runtimePool,
      catalogPool: {
        query: vi.fn(async () => ({ rows: [{ catalog_authority_ready: true }] })),
      } as unknown as DatabasePool,
      identityVerifier,
    });
    servers.push(server);

    const response = await server.inject({ method: "GET", url: "/ready" });

    expect(response.statusCode).toBe(503);
    expect(response.body).not.toContain("secret-bearing");
  });

  it("fails closed and redacts errors when the Catalog publisher pool is unavailable", async () => {
    const server = createServer({
      pool: {
        query: vi.fn(async () => ({
          rows: [{
            runtime_authority_ready: true,
            hub_registered: true,
            catalog_ready: true,
            rockdev_ready: true,
          }],
        })),
      } as unknown as DatabasePool,
      catalogPool: {
        query: vi.fn(async () => {
          throw new Error("catalog-publisher-password-leak");
        }),
      } as unknown as DatabasePool,
      identityVerifier,
    });
    servers.push(server);

    const response = await server.inject({ method: "GET", url: "/ready" });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ status: "not_ready" });
    expect(response.body).not.toContain("catalog-publisher-password-leak");
  });

  it("fails closed when the Catalog pool is bound to the wrong role", async () => {
    const server = createServer({
      pool: {
        query: vi.fn(async () => ({
          rows: [{
            runtime_authority_ready: true,
            hub_registered: true,
            catalog_ready: true,
            rockdev_ready: true,
          }],
        })),
      } as unknown as DatabasePool,
      catalogPool: {
        query: vi.fn(async () => ({ rows: [{ catalog_authority_ready: false }] })),
      } as unknown as DatabasePool,
      identityVerifier,
    });
    servers.push(server);

    const response = await server.inject({ method: "GET", url: "/ready" });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ status: "not_ready" });
  });
});
