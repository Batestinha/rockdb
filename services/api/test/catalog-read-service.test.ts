import { describe, expect, it, vi } from "vitest";
import { CatalogReadService } from "../src/catalog-read-service.js";
import type { DatabasePool } from "../src/database.js";

describe("catalog search SQL regression", () => {
  it("closes the outer topo rank CASE and preserves parameterized visibility", async () => {
    const query = vi.fn(async () => ({ rows: [] }));
    const service = new CatalogReadService({ query } as unknown as DatabasePool);
    const result = await service.search({
      query: "  synthetic  ", sort: "RELEVANCE", direction: "DESC", limit: 50, offset: 0,
    }, ["PUBLIC"]);
    expect(query).toHaveBeenCalledOnce();
    const [sql, parameters] = query.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).toMatch(/\)::float8 END\s+FROM catalog\.topos AS topos/u);
    expect(parameters).toEqual([
      "synthetic", null, null, null, null, "RELEVANCE", "DESC", 50, 0, ["PUBLIC"], "[]",
    ]);
    expect(result).toEqual({ results: [], total: 0, limit: 50, offset: 0 });
  });
});
