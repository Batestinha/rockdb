import { createHash } from "node:crypto";
import { Pool } from "pg";
import { describe, expect, it } from "vitest";
import { postgresJsonbText } from "../src/identity.js";
import { provisionFixture, routeFixture } from "./fixtures.js";

const databaseUrl = process.env.TOPOMARE_DRAWPILE_AGENT_TEST_DATABASE_URL;
const describePostgres = databaseUrl ? describe : describe.skip;

describePostgres("PostgreSQL jsonb command digest parity", () => {
  it("matches exact jsonb::text and SHA-256 for both immutable payloads", async () => {
    const pool = new Pool({ connectionString: databaseUrl, max: 1 });
    try {
      const provision = await provisionFixture();
      const route = routeFixture();
      for (const value of [provision.request.bootstrapContract, provision.outboxPayload, route.outboxPayload]) {
        const result = await pool.query<{ text: string; sha256: string }>(
          `SELECT $1::jsonb::text AS text,
                  encode(digest(convert_to($1::jsonb::text, 'UTF8'), 'sha256'), 'hex') AS sha256`,
          [JSON.stringify(value)],
        );
        const expectedText = postgresJsonbText(value);
        expect(result.rows[0]?.text).toBe(expectedText);
        expect(result.rows[0]?.sha256).toBe(
          createHash("sha256").update(expectedText).digest("hex"),
        );
      }
    } finally {
      await pool.end();
    }
  });
});
