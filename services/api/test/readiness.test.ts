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
  it("reports ready only after a real database/schema query succeeds", async () => {
    const query = vi.fn(async () => ({
      rows: [{ hub_registered: true, catalog_ready: true, rockdev_ready: true }],
    }));
    const server = createServer({
      pool: { query } as unknown as DatabasePool,
      identityVerifier,
    });
    servers.push(server);

    const response = await server.inject({ method: "GET", url: "/ready" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ready" });
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(query).toHaveBeenCalledOnce();
  });

  it.each([
    [{ hub_registered: false, catalog_ready: true, rockdev_ready: true }],
    [{ hub_registered: true, catalog_ready: false, rockdev_ready: true }],
    [{ hub_registered: true, catalog_ready: true, rockdev_ready: false }],
  ])("fails closed when required schema state is absent", async (row) => {
    const server = createServer({
      pool: { query: vi.fn(async () => ({ rows: [row] })) } as unknown as DatabasePool,
      identityVerifier,
    });
    servers.push(server);

    const response = await server.inject({ method: "GET", url: "/ready" });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ status: "not_ready" });
  });

  it("fails closed when the database cannot be reached", async () => {
    const server = createServer({
      pool: {
        query: vi.fn(async () => {
          throw new Error("secret-bearing connection failure");
        }),
      } as unknown as DatabasePool,
      identityVerifier,
    });
    servers.push(server);

    const response = await server.inject({ method: "GET", url: "/ready" });

    expect(response.statusCode).toBe(503);
    expect(response.body).not.toContain("secret-bearing");
  });
});
