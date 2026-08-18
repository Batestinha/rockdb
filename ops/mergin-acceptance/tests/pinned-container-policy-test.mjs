import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const expectedImages = Object.freeze({
  backend:
    "lutraconsulting/merginmaps-backend:2025.7.3@sha256:1d2982f32e14665814b254cc45caa467ef11b81f66368d0335279878c5263e40",
  db: "postgres:14.18@sha256:90da0743e4ed7939b08e2945e0451401b4d7abd792530c7d3cc2da82ed534f08",
  redis:
    "redis:6.2.17@sha256:3a2bd6da7a0ad2a1786539c1d340ff9bd8ba6c3214f41d585e29a905e0281909",
});

const envFile = process.argv[2];
assert.ok(envFile, "usage: pinned-container-policy-test.mjs ENV_FILE");

const testDir = path.dirname(fileURLToPath(import.meta.url));
const composeFile = path.resolve(testDir, "../compose.yaml");
const rendered = execFileSync(
  "docker",
  ["compose", "--env-file", envFile, "--file", composeFile, "config", "--format", "json"],
  { encoding: "utf8" },
);
const model = JSON.parse(rendered);
const services = model.services;

assert.match(model.name, /^topomare-mergin-acceptance-[a-z0-9]+$/u);
assert.equal(services.db.image, expectedImages.db);
assert.equal(services.redis.image, expectedImages.redis);
assert.deepEqual(services.redis.command, [
  "redis-server",
  "--save",
  "",
  "--appendonly",
  "yes",
  "--appendfsync",
  "always",
]);
assert.deepEqual(services.redis.volumes, [
  { type: "volume", source: "redis_data", target: "/data" },
]);
assert.equal(model.volumes.redis_data.labels["topomare.test"], "mergin-ce-acceptance");
assert.deepEqual(services.db.healthcheck.test, [
  "CMD-SHELL",
  'pg_isready -h 127.0.0.1 -U "$${POSTGRES_USER}" -d "$${POSTGRES_DB}"',
]);
for (const name of [
  "data-init",
  "init-db",
  "bootstrap-users",
  "server",
  "celery-worker",
  "celery-beat",
]) {
  assert.equal(services[name].image, expectedImages.backend, `${name} must use the exact backend pin`);
  assert.equal(services[name].pull_policy, "never", `${name} must never pull during acceptance`);
}

assert.equal(services["data-init"].user, "0:0");
assert.deepEqual(services["data-init"].entrypoint, ["/bin/sh", "-c"]);
assert.deepEqual(services["data-init"].cap_drop, ["ALL"]);
assert.deepEqual(services["data-init"].cap_add, ["CHOWN"]);
assert.equal(services["data-init"].command.length, 1);
assert.match(services["data-init"].command[0], /chmod 0750 .*chown 901:999/u);
for (const name of ["init-db", "bootstrap-users", "server", "celery-worker", "celery-beat"]) {
  assert.equal(services[name].user, "901:999", `${name} must run as the image runtime uid:gid`);
  assert.deepEqual(services[name].cap_drop, ["ALL"]);
  assert.ok(services[name].security_opt.includes("no-new-privileges:true"));
}
assert.deepEqual(services["init-db"].command, ["flask init-db"]);
assert.equal(services["bootstrap-users"].command.length, 1);
assert.match(services["bootstrap-users"].command[0], /scout-a@example\.invalid.*scout-b@example\.invalid/u);
assert.deepEqual(services.server.command, ["gunicorn --config config.py application:application"]);

assert.equal(Object.hasOwn(services.server, "ports"), false);
assert.equal(model.networks.acceptance.internal, true);
assert.notEqual(model.networks.acceptance.enable_ipv6, true);
assert.equal(services.server.environment.USE_X_ACCEL, "0");
assert.equal(services.server.environment.USER_SELF_REGISTRATION, "0");
assert.equal(services.server.environment.MERGIN_BASE_URL, "http://server:5000");
assert.equal(Object.hasOwn(services.server.environment, "VERSION"), false);

console.log("Pinned Mergin CE isolated Compose policy test passed.");
