import { describe, expect, it } from "vitest";
import { readMigrationFiles } from "../migration-files.js";
import { sqlForRunnerTransaction } from "../migration-transaction.js";

const legacyVersions = new Set([
  "009_drawpile_authenticated_layer_policy.sql",
  "010_drawpile_identity_aliases.sql",
  "012_drawpile_native_session_identifiers.sql",
  "013_audit_event_immutability.sql",
  "017_rockdev_direct_site_workflow.sql",
  "018_rockdev_media_and_topo_lifecycle.sql",
  "019_rockdev_promotion_snapshot_sealing.sql",
]);

describe("migration transaction ownership", () => {
  it("strips only the exact historical wrappers without changing file digests", async () => {
    const migrations = await readMigrationFiles();

    for (const migration of migrations) {
      const runnerSql = sqlForRunnerTransaction(migration.version, migration.sql);
      expect(runnerSql).not.toMatch(/^\s*(?:BEGIN|COMMIT|ROLLBACK)(?:\s+TRANSACTION)?\s*;/imu);
      if (legacyVersions.has(migration.version)) {
        expect(runnerSql).not.toBe(migration.sql);
        expect(migration.sql).toMatch(/^\s*BEGIN\s*;/iu);
        expect(migration.sql).toMatch(/COMMIT\s*;\s*$/iu);
      } else {
        expect(runnerSql).toBe(migration.sql);
      }
      expect(migration.sha256).toMatch(/^[a-f0-9]{64}$/u);
    }
  });

  it("rejects transaction control in new migrations", () => {
    expect(() =>
      sqlForRunnerTransaction("021_example.sql", "BEGIN;\nSELECT 1;\nCOMMIT;\n"),
    ).toThrow(/contains transaction control/u);
    expect(() => sqlForRunnerTransaction("021_example.sql", "SELECT 1;\nCOMMIT;\n")).toThrow(
      /contains transaction control/u,
    );
    expect(() => sqlForRunnerTransaction("021_example.sql", "ROLLBACK;\n")).toThrow(
      /contains transaction control/u,
    );
    expect(() =>
      sqlForRunnerTransaction("021_example.sql", "START TRANSACTION;\nSELECT 1;"),
    ).toThrow(/contains transaction control/u);
    expect(() =>
      sqlForRunnerTransaction("021_example.sql", "SAVEPOINT migration_owned;\nSELECT 1;"),
    ).toThrow(/contains transaction control/u);
  });

  it("fails if a pinned historical wrapper is changed or nested", () => {
    expect(() =>
      sqlForRunnerTransaction(
        "009_drawpile_authenticated_layer_policy.sql",
        "SELECT 1;",
      ),
    ).toThrow(/no longer has its exact transaction wrapper/u);
    expect(() =>
      sqlForRunnerTransaction(
        "009_drawpile_authenticated_layer_policy.sql",
        "BEGIN;\nCOMMIT;\nCOMMIT;",
      ),
    ).toThrow(/contains nested transaction control/u);
  });
});
