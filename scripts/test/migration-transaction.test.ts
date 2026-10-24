import { describe, expect, it } from "vitest";
import { readMigrationFiles } from "../migration-files.js";
import { sqlForRunnerTransaction } from "../migration-transaction.js";

describe("migration transaction ownership", () => {
  it("keeps every RockDB migration transaction-free for the runner", async () => {
    const migrations = await readMigrationFiles();
    expect(migrations.map((migration) => migration.version)).toEqual([
      "001_rockdb_foundation.sql",
      "002_catalog_core.sql",
      "003_catalog_media.sql",
      "004_catalog_media_reconciliation.sql",
      "005_database_roles.sql",
      "006_runtime_extension_schema_usage.sql",
      "007_catalog_routes_and_pitches.sql",
      "008_catalog_media_checkpoint_validation.sql",
      "009_rockingest_source_media.sql",
      "010_catalog_source_presentations.sql",
      "011_source_reads_and_explicit_v1_intake.sql",
      "012_restore_safe_digest_resolution.sql",
      "013_problem_safety.sql",
      "014_problem_safety_complete.sql",
      "015_characteristics_and_rockdev_access.sql",
      "016_retire_current_problem_safety.sql",
      "017_characteristic_star_filter_index.sql",
      "018_characteristic_numeric_filter_indexes.sql",
      "019_managed_rockdev_publication.sql",
      "020_managed_topo_media_evidence.sql",
      "021_managed_photo_replacements.sql",
      "022_shared_sector_approaches.sql",
      "023_shared_approach_retirement_and_endpoint_integrity.sql",
      "024_convert_historical_sector_approaches.sql",
      "025_unnamed_source_climbs.sql",
      "026_approved_source_fact_intake.sql",
      "027_entry_free_shared_access.sql",
      "028_reviewed_fact_ledger.sql",
      "029_optional_approach_names.sql",
  "030_rockdev_explorer_projection.sql",
      "031_rockdev_projection_v2_cutover.sql",
      "032_geographic_search_usage.sql",
      "033_account_collections.sql",
      "034_collection_retention.sql",
    ]);
    for (const migration of migrations) {
      expect(sqlForRunnerTransaction(migration.version, migration.sql)).toBe(migration.sql);
      expect(migration.sha256).toMatch(/^[a-f0-9]{64}$/u);
    }
  });

  it("rejects all transaction control in migration files", () => {
    for (const sql of [
      "BEGIN;\nSELECT 1;\nCOMMIT;\n",
      "SELECT 1;\nCOMMIT;\n",
      "ROLLBACK;\n",
      "START TRANSACTION;\nSELECT 1;",
      "SAVEPOINT migration_owned;\nSELECT 1;",
    ]) {
      expect(() => sqlForRunnerTransaction("006_example.sql", sql)).toThrow(
        /contains transaction control/u,
      );
    }
  });
});
