import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createDatabasePool, type DatabasePool } from "../src/database.js";
import { createServer } from "../src/server.js";
import type { PlatformAuthorizationProvider } from "../src/platform-authorization-provider.js";
import type { RockdevEvidenceProvider } from "../src/rockdev-evidence-provider.js";
import type { CatalogMediaObjectImporter } from "../src/catalog-media-import-service.js";
import { verifyCatalogV2Publication } from "./fixtures/catalog-v2-publication.js";

const databaseUrl = process.env.ROCKDB_TEST_DATABASE_URL;

describe.skipIf(!databaseUrl)("migrated RockDB API boundary", () => {
  let readPool: DatabasePool;
  let writePool: DatabasePool;
  let server: ReturnType<typeof createServer>;

  beforeAll(async () => {
    const readUrl = new URL(databaseUrl!);
    readUrl.username = "rockdb_development_read";
    readUrl.password = "rockdb-development-read-only";
    const writeUrl = new URL(databaseUrl!);
    writeUrl.username = "rockdb_development_write";
    writeUrl.password = "rockdb-development-write-only";
    readPool = createDatabasePool(readUrl.toString());
    writePool = createDatabasePool(writeUrl.toString());
    const platformAuthorization: PlatformAuthorizationProvider = {
      authorize: async () => {
        throw new Error("authorization provider must not be called by readiness");
      },
    };
    const rockdevEvidence: RockdevEvidenceProvider = {
      load: async () => {
        throw new Error("Rockdev evidence provider must not be called by readiness");
      },
    };
    const catalogMediaObjectImporter: CatalogMediaObjectImporter = {
      copy: async () => {
        throw new Error("catalog media importer must not be called by readiness");
      },
    };
    server = createServer({
      readPool,
      writePool,
      platformAuthorization,
      rockdevEvidence,
      catalogMediaObjectImporter,
    });
    await server.ready();
  });

  afterAll(async () => {
    await server.close();
    await Promise.all([readPool.end(), writePool.end()]);
  });

  test("reports ready only against the RockDB catalog schema", async () => {
    const response = await server.inject({ method: "GET", url: "/health/ready" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ready" });

    const boundary = await readPool.query<{
      publication_proposals: string | null;
      actor_snapshots: string | null;
      forbidden_schema_count: string;
    }>(`
      SELECT
        to_regclass('catalog.publication_proposals')::text AS publication_proposals,
        to_regclass('catalog.actor_snapshots')::text AS actor_snapshots,
        count(*) FILTER (WHERE nspname IN ('iam', 'rockdev'))::text AS forbidden_schema_count
      FROM pg_namespace
    `);
    expect(boundary.rows[0]).toEqual({
      publication_proposals: "catalog.publication_proposals",
      actor_snapshots: "catalog.actor_snapshots",
      forbidden_schema_count: "0",
    });
  });

  test("publishes current wall, route and pitch proposals with exact human requests and atomic recovery", async () => {
    await verifyCatalogV2Publication(readPool, writePool);
  }, 30_000);
});
