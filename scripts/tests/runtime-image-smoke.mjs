import assert from "node:assert/strict";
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
  assert.equal(migrations.length, 26);
  assert.equal(migrations.at(-1).version, "026_approved_source_fact_intake.sql");
  const wrapper = await readFile("/app/operator/migrate-and-verify.mjs", "utf8");
  assert.match(wrapper, /await import\("\/app\/operator\/migrate\.js"\)/u);
  assert.match(wrapper, /await import\("\/app\/operator\/verify-migrations\.js"\)/u);
}
process.stdout.write(`RockDB ${role} runtime smoke passed.\n`);
