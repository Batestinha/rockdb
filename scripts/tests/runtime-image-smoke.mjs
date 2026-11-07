import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, readFile, readdir } from "node:fs/promises";

const role = process.env.ROCKDB_SMOKE_ROLE;
const users = { api: 62006, media: 62011, operator: 62012 };
assert.ok(Object.hasOwn(users, role), "unknown runtime image role");
assert.equal(process.getuid(), users[role]);
assert.equal(process.getgid(), users[role]);
assert.equal(process.versions.node, "22.23.2");
await access("/usr/local/share/rockdb-runtime-packages.tsv");
for (const path of [
  "/usr/local/lib/node_modules/npm", "/usr/local/lib/node_modules/corepack",
  ...["npm", "npx", "corepack", "yarn", "yarnpkg"].map(name => `/usr/local/bin/${name}`),
]) await assert.rejects(access(path), { code: "ENOENT" });
assert.equal((await readdir("/opt")).some(name => name.startsWith("yarn-")), false);
await import("/app/packages/contracts/dist/index.js");
const { stageLearningEvidence } = await import("/app/node_modules/@topomare/rockexplorer/dist/climbing/learning.js");
assert.equal(stageLearningEvidence("DEVELOPMENT_ADVANCED", "PRESENT", null), false);
assert.equal(stageLearningEvidence("DEVELOPMENT_ADVANCED", "PRESENT", 2), true);

if (role === "api") {
  const { createServer } = await import("/app/services/api/dist/server.js");
  const unavailable = async () => { throw new Error("smoke request unexpectedly used an external dependency"); };
  const pool = { query: unavailable, connect: unavailable };
  const server = createServer({ readPool: pool, writePool: pool,
    platformAuthorization: { authorize: unavailable },
    rockdevEvidence: { getEvidence: unavailable }, catalogMediaObjectImporter: { import: unavailable } });
  try {
    const live = await server.inject({ method: "GET", url: "/health/live" });
    assert.equal(live.statusCode, 200);
    assert.deepEqual(live.json(), { status: "ok" });
    const denied = await server.inject({ method: "GET", url: "/v2/catalog/capabilities" });
    assert.equal(denied.statusCode, 401);
    assert.equal(denied.json().error, "permission_denied");
  } finally { await server.close(); }
} else if (role === "media") {
  const decoder = await import("/app/packages/pixel-decoder/dist/index.js");
  await decoder.verifyPixelDecoderKnownAnswer();
  assert.match(decoder.pixelDecoderSha256(), /^[a-f0-9]{64}$/u);
  process.stdout.write(`pixelDecoderSha256=${decoder.pixelDecoderSha256()}\n`);
} else {
  const { readMigrationFiles } = await import("/app/operator/migration-files.js");
  const migrations = await readMigrationFiles();
  const expected = (await readdir("/smoke-migrations")).filter(name => name.endsWith(".sql")).sort();
  assert.ok(expected.length > 0);
  assert.deepEqual(migrations.map(migration => migration.version), expected);
  for (const migration of migrations) {
    const bytes = await readFile(`/smoke-migrations/${migration.version}`);
    assert.equal(migration.sha256, createHash("sha256").update(bytes).digest("hex"));
  }
  const wrapper = await readFile("/app/operator/migrate-and-verify.mjs", "utf8");
  assert.match(wrapper, /await import\("\/app\/operator\/migrate\.js"\)/u);
  assert.match(wrapper, /await import\("\/app\/operator\/verify-migrations\.js"\)/u);
}
process.stdout.write(`RockDB ${role} runtime smoke passed.\n`);
