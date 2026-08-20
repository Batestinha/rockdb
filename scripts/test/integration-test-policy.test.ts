import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

const integrationTestUrl = new URL("../integration-test.sh", import.meta.url);
const reconciliationComposeUrl = new URL("../../ops/catalog-media-reconciliation/compose.yaml", import.meta.url);
const reconciliationLauncherUrl = new URL("../../ops/catalog-media-reconciliation/attest-and-run.mjs", import.meta.url);
const reconciliationClosureUrl = new URL("../../ops/catalog-media-reconciliation/engine-closure.mjs", import.meta.url);
const reconciliationMountinfoPolicyUrl = new URL("../../ops/catalog-media-reconciliation/mountinfo-policy.mjs", import.meta.url);
const reconciliationEnvironmentUrl = new URL("../../ops/catalog-media-reconciliation/.env.example", import.meta.url);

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

  it("runs the source-locator and reconciliation fixtures in migration order", async () => {
    const script = await readFile(integrationTestUrl, "utf8");
    const migration027 = script.indexOf("db/tests/027_drawpile_png_object_key.sql");
    const migration028 = script.indexOf("db/tests/028_catalog_media_source_locator.sql");
    const migration029 = script.indexOf("db/tests/029_catalog_media_reconciliation.sql");

    expect(migration027).toBeGreaterThan(-1);
    expect(migration028).toBeGreaterThan(migration027);
    expect(migration029).toBeGreaterThan(migration028);
  });

  it("runs reconciliation only as the media owner in one inspected private container", async () => {
    const [compose, launcher, closure, mountinfoPolicy, environment] = await Promise.all([
      readFile(reconciliationComposeUrl, "utf8"),
      readFile(reconciliationLauncherUrl, "utf8"),
      readFile(reconciliationClosureUrl, "utf8"),
      readFile(reconciliationMountinfoPolicyUrl, "utf8"),
      readFile(reconciliationEnvironmentUrl, "utf8"),
    ]);
    expect(compose).toContain('user: "10002:10002"');
    expect(compose).toContain("read_only: true");
    expect(compose).toContain("cap_drop: [ALL]");
    expect(compose).toContain('security_opt: ["no-new-privileges:true"]');
    expect(compose).toContain("networks: [database]");
    expect(compose).not.toMatch(/\begress\b/u);
    for (const service of ["plan", "apply", "capture-empty", "verify-restore"]) {
      expect(compose).toContain(`catalog-media-reconciliation-${service}:`);
    }
    expect(compose.match(/TOPOMARE_RECONCILIATION_APPLY_RECEIPT_DIR/gu)).toHaveLength(4);
    expect(compose).toContain("/var/lib/topomare/catalog-media-reconciliation-apply-receipts");
    expect(launcher).toContain('"create", "--no-build", "--pull", "never", service');
    expect(launcher).toContain('["container", "inspect", containerId]');
    expect(launcher).toContain("fsConstants.O_EXCL");
    expect(launcher).toContain('["start", "--attach", containerId]');
    expect(launcher).toContain("canonical(mounts) !== canonical(expectedMounts)");
    expect(launcher).toContain('applyReceiptMount.RW !== (operation === "APPLY")');
    expect(launcher).toContain("assertDisjointPrivateDirectoryMounts");
    expect(mountinfoPolicy).toContain('readFile("/proc/self/mountinfo", "utf8")');
    expect(launcher).toContain("assertMountAwarePathsDisjoint");
    expect(launcher).toContain('from "./mountinfo-policy.mjs"');
    expect(launcher).toContain("manifest.mountinfoPolicyFileSha256");
    expect(mountinfoPolicy).toContain("namespaceAliases");
    expect(environment).toContain("TOPOMARE_RECONCILIATION_CONFIG_FILE=/srv/topomare/reconciliation/operation-config.json");
    expect(environment).toContain("TOPOMARE_RECONCILIATION_ORIGINAL_CONFIG_FILE=/srv/topomare/reconciliation/original-plan-config.json");
    expect(launcher).toContain("canonical(networkEvidence) !== canonical(config.expectedDatabaseNetwork)");
    expect(launcher).toContain('inspected.Config.User !== "10002:10002"');
    expect(launcher).toContain("inspectEngineClosure(config, [containerId])");
    expect(closure).toContain('"container", "ls", "--all", "--quiet", "--no-trunc"');
    expect(closure).toContain("a running unreviewed container overlaps protected reconciliation");
    expect(closure).toContain("database network has an unexpected or missing active endpoint");
  });
});
