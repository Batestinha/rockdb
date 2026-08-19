import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

const integrationTestUrl = new URL("../integration-test.sh", import.meta.url);

describe("isolated integration image policy", () => {
  it("propagates the resolved PostGIS image to every disposable role fixture", async () => {
    const script = await readFile(integrationTestUrl, "utf8");

    expect(script).toContain(
      'drawpile_role_test_image="${TOPOMARE_DRAWPILE_ROLE_TEST_IMAGE:-${postgres_image}}"',
    );
    expect(script).toContain(
      'media_retention_role_test_image="${TOPOMARE_MEDIA_RETENTION_ROLE_TEST_IMAGE:-${postgres_image}}"',
    );
    expect(script).toContain(
      'mergin_attachment_role_test_image="${TOPOMARE_MERGIN_ATTACHMENT_ROLE_TEST_IMAGE:-${postgres_image}}"',
    );
    expect(script).toMatch(
      /TOPOMARE_DRAWPILE_ROLE_TEST_IMAGE="\$\{drawpile_role_test_image\}"\s+\\\s+\.\/ops\/drawpile-worker\/scripts\/tests\/database-role-test\.sh/u,
    );
    expect(script).toMatch(
      /TOPOMARE_MEDIA_RETENTION_ROLE_TEST_IMAGE="\$\{media_retention_role_test_image\}"\s+\\\s+\.\/ops\/media-retention-worker\/scripts\/tests\/database-role-test\.sh/u,
    );
    expect(script).toMatch(
      /TOPOMARE_MERGIN_ATTACHMENT_ROLE_TEST_IMAGE="\$\{mergin_attachment_role_test_image\}"\s+\\\s+\.\/ops\/mergin-attachment-worker\/scripts\/tests\/database-role-test\.sh/u,
    );
  });
});
