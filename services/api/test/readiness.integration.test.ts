import pg from "pg";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { IdentityVerifier } from "../src/auth.js";
import { createServer } from "../src/server.js";

const { Pool } = pg;
const runtimeDatabaseUrl = process.env.TOPOMARE_RUNTIME_TEST_DATABASE_URL;
const catalogDatabaseUrl = process.env.TOPOMARE_CATALOG_TEST_DATABASE_URL;
const roleBoundaryAvailable = Boolean(runtimeDatabaseUrl && catalogDatabaseUrl);
const runtimePool = new Pool({
  connectionString: runtimeDatabaseUrl ?? "postgresql://unconfigured.invalid/skip",
});
const catalogPool = new Pool({
  connectionString: catalogDatabaseUrl ?? "postgresql://unconfigured.invalid/skip",
});
const identityVerifier: IdentityVerifier = {
  verify: vi.fn(async () => {
    throw new Error("unused");
  }),
};
const servers: ReturnType<typeof createServer>[] = [];

afterAll(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
  await Promise.all([runtimePool.end(), catalogPool.end()]);
});

(roleBoundaryAvailable ? describe : describe.skip)("database readiness role boundary", () => {
  it("accepts the exact runtime and Catalog publisher pools", async () => {
    const server = createServer({ pool: runtimePool, catalogPool, identityVerifier });
    servers.push(server);

    const response = await server.inject({ method: "GET", url: "/ready" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ready" });
  });

  it("rejects a Catalog pool collapsed onto the runtime role", async () => {
    const server = createServer({
      pool: runtimePool,
      catalogPool: runtimePool,
      identityVerifier,
    });
    servers.push(server);

    const response = await server.inject({ method: "GET", url: "/ready" });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ status: "not_ready" });
  });
});
