import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

const dynamicSequencePrivilegeScans = [
  new URL("../lib/mergin-provisioning.ts", import.meta.url),
  new URL("../../services/api/src/rockdev/drawpile-worker-database-contract.ts", import.meta.url),
  new URL("../../db/migrations/026_mergin_attachment_import.sql", import.meta.url),
  new URL("../../ops/mergin-attachment-worker/revoke-database-access.sql", import.meta.url),
  new URL(
    "../../ops/mergin-attachment-worker/scripts/tests/database-role-test.sh",
    import.meta.url,
  ),
] as const;

describe("database privilege scan policy", () => {
  it("guards sequence-only privilege probes from non-sequence catalog rows", async () => {
    const sources = await Promise.all(
      dynamicSequencePrivilegeScans.map(async (url) => [url, await readFile(url, "utf8")] as const),
    );

    for (const [url, source] of sources) {
      expect(source, url.pathname).toMatch(
        /CASE WHEN sequence\.relkind = 'S' THEN\s+(?:pg_catalog\.)?has_sequence_privilege\(/u,
      );
      expect(source, url.pathname).not.toMatch(
        /sequence\.relkind = 'S'\s+AND\s+(?:pg_catalog\.)?has_sequence_privilege\(/u,
      );
    }
  });
});
