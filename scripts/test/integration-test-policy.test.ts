import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

const integrationTestUrl = new URL("../integration-test.sh", import.meta.url);
const composeTestUrl = new URL("../../compose.test.yaml", import.meta.url);

describe("isolated RockDB integration policy", () => {
  it("uses an explicitly development-scoped database image and isolated RockDB names", async () => {
    const [script, compose] = await Promise.all([
      readFile(integrationTestUrl, "utf8"),
      readFile(composeTestUrl, "utf8"),
    ]);
    expect(script).toContain("ROCKDB_DEV_POSTGRES_IMAGE");
    expect(script).toContain("ROCKDB_TEST_COMPOSE_PROJECT");
    expect(script).toContain("rockdb_test");
    expect(compose).toContain("${ROCKDB_DEV_POSTGRES_IMAGE:?set ROCKDB_DEV_POSTGRES_IMAGE}");
    expect(`${script}\n${compose}`).not.toContain("TOPOMARE_");
  });

  it("migrates and verifies before running every RockDB SQL fixture and API integration test", async () => {
    const script = await readFile(integrationTestUrl, "utf8");
    const migrate = script.indexOf("npm run db:migrate");
    const verify = script.indexOf("npm run db:verify");
    const fixtures = script.indexOf("for fixture in db/tests/*.sql");
    const api = script.indexOf("npm run test:integration");
    expect(migrate).toBeGreaterThan(-1);
    expect(verify).toBeGreaterThan(migrate);
    expect(fixtures).toBeGreaterThan(verify);
    expect(api).toBeGreaterThan(fixtures);
  });

  it("never uses the development compose file as a production deployment", async () => {
    const [script, compose] = await Promise.all([
      readFile(integrationTestUrl, "utf8"),
      readFile(composeTestUrl, "utf8"),
    ]);
    expect(compose).toMatch(/^services:\s+database-test:/u);
    expect(compose).not.toMatch(/^\s{2}(?!database-test:)[a-z][a-z0-9-]*:/gmu);
    expect(`${script}\n${compose}`).not.toMatch(/NODE_ENV:\s*["']?production/iu);
    expect(script).not.toMatch(/systemctl|pm2|nohup/iu);
  });
});
