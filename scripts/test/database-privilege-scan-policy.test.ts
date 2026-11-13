import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { readMigrationFiles } from "../migration-files.js";

describe("RockDB database boundary and privilege policy", () => {
  it("contains no IAM or Rockdev schema implementation", async () => {
    for (const migration of await readMigrationFiles()) {
      expect(migration.sql.replace(/^\s*--.*$/gmu, ""), migration.version).not.toMatch(
        /(?<![A-Za-z0-9_.])(?:"(?:iam|rockdev)"|(?:iam|rockdev))\s*[.]/iu,
      );
      expect(migration.sql.replace(/^\s*--.*$/gmu, ""), migration.version).not.toMatch(
        /CREATE\s+SCHEMA\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:iam|rockdev)\b/iu,
      );
    }
  });

  it("declares separate read, write, and reconciliation roles without PUBLIC grants", async () => {
    const roles = await readFile(
      new URL("../../db/migrations/005_database_roles.sql", import.meta.url),
      "utf8",
    );
    for (const role of ["rockdb_api_read", "rockdb_api_write", "rockdb_reconciliation"]) {
      expect(roles).toContain(`'${role}'`);
    }
    expect(roles).toContain("database administrator must pre-provision NOLOGIN role");
    expect(roles).not.toMatch(/CREATE\s+ROLE/iu);
    expect(roles).toContain("REVOKE ALL ON SCHEMA rockdb, audit, catalog FROM PUBLIC");
    expect(roles).not.toMatch(/GRANT\s+[^;]+\s+TO\s+PUBLIC/iu);
    expect(roles).not.toMatch(/\bSUPERUSER\b/iu);
  });
});
