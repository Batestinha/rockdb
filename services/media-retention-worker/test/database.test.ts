import { describe, expect, it, vi } from "vitest";
import { MediaRetentionDatabase } from "../src/database.js";

describe("media retention database boundary", () => {
  it("requires the database-side dedicated-role self-check", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ result: true }] });
    const database = new MediaRetentionDatabase({ query } as never);

    await expect(database.assertAccessBoundary()).resolves.toBeUndefined();
    expect(query).toHaveBeenCalledWith(
      "SELECT rockdev.assert_media_retention_worker_access() AS result",
    );
  });

  it("fails closed when the self-check does not return exact success", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ result: false }] });
    const database = new MediaRetentionDatabase({ query } as never);

    await expect(database.assertAccessBoundary()).rejects.toThrow();
  });
});
