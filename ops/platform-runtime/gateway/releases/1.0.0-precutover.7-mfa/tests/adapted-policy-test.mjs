import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

if (process.argv.length !== 3) {
  process.stderr.write("usage: node adapted-policy-test.mjs ADAPTED_JSON\n");
  process.exit(64);
}

const config = JSON.parse(await readFile(process.argv[2], "utf8"));
const server = config.apps?.http?.servers?.srv0;
assert.ok(server);
assert.deepEqual(server.listen, ["127.0.0.1:80"]);
assert.deepEqual(server.trusted_proxies, { ranges: ["127.0.0.1/32", "::1/128"], source: "static" });
assert.equal(server.trusted_proxies_strict, 1);
assert.deepEqual(server.client_ip_headers, ["CF-Connecting-IP"]);
assert.equal(server.logs, undefined);

function objects(value, output = []) {
  if (Array.isArray(value)) for (const item of value) objects(item, output);
  else if (value && typeof value === "object") {
    output.push(value);
    for (const item of Object.values(value)) objects(item, output);
  }
  return output;
}

const hostRoutes = server.routes.filter((route) => route.match?.[0]?.host);
const authRoute = hostRoutes.find((route) => route.match[0].host[0] === "auth.topomare.de");
assert.ok(authRoute?.terminal);
const authObjects = objects(authRoute);
const proxies = authObjects.filter(({ handler }) => handler === "reverse_proxy");
assert.equal(proxies.length, 7);
for (const proxy of proxies) {
  assert.deepEqual(proxy.upstreams, [{ dial: "127.0.0.1:58080" }]);
  assert.deepEqual(proxy.headers.response.set["X-Topomare-Auth-Surface"], ["mfa-enrollment"]);
  assert.deepEqual(proxy.headers.request.set.Host, ["auth.topomare.de"]);
  assert.deepEqual(proxy.headers.request.set["X-Forwarded-Proto"], ["https"]);
  assert.ok(proxy.headers.request.delete.includes("Forwarded"));
}

const matchers = authObjects
  .filter(({ match }) => Array.isArray(match) && (match[0]?.method || match[0]?.path_regexp))
  .map(({ match }) => match[0]);
assert.deepEqual(matchers, [
  {
    method: ["GET", "HEAD"],
    path_regexp: {
      name: "keycloak_mfa_resources",
      pattern: "^/resources/[A-Za-z0-9_-]+/(?:login/keycloak\\.v2|account/keycloak\\.v3|common/keycloak)/.+$",
    },
  },
  {
    method: ["GET", "HEAD"],
    path: [
      "/realms/master/account", "/realms/master/account/*",
      "/realms/topomare/account", "/realms/topomare/account/*",
    ],
  },
  {
    method: ["GET", "HEAD"],
    path: [
      "/realms/master/protocol/openid-connect/auth",
      "/realms/master/protocol/openid-connect/logout",
      "/realms/master/protocol/openid-connect/login-status-iframe.html",
      "/realms/master/protocol/openid-connect/login-status-iframe.html/init",
      "/realms/master/protocol/openid-connect/3p-cookies/step1.html",
      "/realms/topomare/protocol/openid-connect/auth",
      "/realms/topomare/protocol/openid-connect/logout",
      "/realms/topomare/protocol/openid-connect/login-status-iframe.html",
      "/realms/topomare/protocol/openid-connect/login-status-iframe.html/init",
      "/realms/topomare/protocol/openid-connect/3p-cookies/step1.html",
    ],
  },
  { method: ["POST"], path: [
    "/realms/master/protocol/openid-connect/token",
    "/realms/topomare/protocol/openid-connect/token",
  ] },
  { method: ["POST"], path: [
    "/realms/master/login-actions/authenticate",
    "/realms/topomare/login-actions/authenticate",
  ] },
  { method: ["GET", "POST"], path: [
    "/realms/master/login-actions/required-action",
    "/realms/topomare/login-actions/required-action",
  ] },
  { method: ["GET"], path: [
    "/realms/master/login-actions/restart",
    "/realms/topomare/login-actions/restart",
  ] },
]);

const authStatuses = authObjects
  .filter(({ handler }) => handler === "static_response")
  .map(({ status_code: status }) => status);
assert.deepEqual(authStatuses, [404]);
const serializedAuth = JSON.stringify(authRoute);
for (const forbidden of ["/admin", "registrations", "reset-credentials", "action-token", "userinfo", "introspect"]) {
  assert.equal(serializedAuth.includes(forbidden), false, `adapted allowlist contains ${forbidden}`);
}

const allProxies = objects(config).filter(({ handler }) => handler === "reverse_proxy");
assert.deepEqual(new Set(allProxies.map((proxy) => proxy.upstreams[0].dial)), new Set(["127.0.0.1:8080", "127.0.0.1:58080"]));
const catchAll = server.routes.at(-1);
assert.equal(catchAll.match, undefined);
assert.equal(catchAll.terminal, true);
assert.deepEqual(objects(catchAll).filter(({ handler }) => handler === "static_response").map(({ status_code }) => status_code), [404]);

process.stdout.write("temporary MFA gateway adapted policy valid\n");
