import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

if (process.argv.length !== 3) {
  process.stderr.write("usage: node adapted-policy-test.mjs ADAPTED_JSON\n");
  process.exit(64);
}

const config = JSON.parse(await readFile(process.argv[2], "utf8"));
const servers = config.apps?.http?.servers;
assert.ok(servers, "adapted Caddy config must contain HTTP servers");
assert.deepEqual(Object.keys(servers), ["srv0"]);
const publicServer = servers.srv0;
assert.deepEqual(publicServer.listen, ["127.0.0.1:80"]);
assert.deepEqual(publicServer.trusted_proxies, {
  ranges: ["127.0.0.1/32", "::1/128"],
  source: "static",
});
assert.equal(publicServer.trusted_proxies_strict, 1);
assert.deepEqual(publicServer.client_ip_headers, ["CF-Connecting-IP"]);
assert.equal(publicServer.logs, undefined, "access logging must remain disabled");

const expectedHosts = new Set([
  "topomare.de",
  "www.topomare.de",
  "gallery.topomare.de",
  "rockdev.topomare.de",
  "rockdevmap.topomare.de",
  "rockdevphotos.topomare.de",
  "rockdevdraw.topomare.de",
  "wabp.topomare.de",
  "rockingest.topomare.de",
  "rockdb.topomare.de",
  "auth.topomare.de",
]);
const failClosedHosts = [
  "rockdev.topomare.de",
  "rockdevmap.topomare.de",
  "rockdevphotos.topomare.de",
  "rockdevdraw.topomare.de",
  "wabp.topomare.de",
  "rockingest.topomare.de",
  "rockdb.topomare.de",
  "auth.topomare.de",
];

function objects(value, output = []) {
  if (Array.isArray(value)) {
    for (const item of value) objects(item, output);
  } else if (value && typeof value === "object") {
    output.push(value);
    for (const item of Object.values(value)) objects(item, output);
  }
  return output;
}

function hostRoute(hostRoutes, host) {
  const route = hostRoutes.find((candidate) => candidate.match[0].host[0] === host);
  assert.ok(route, `adapted config must retain exact host ${host}`);
  return route;
}

function staticStatuses(route) {
  return objects(route)
    .filter(({ handler }) => handler === "static_response")
    .map(({ status_code: status }) => status);
}

const hostRoutes = publicServer.routes.filter((route) => route.match?.[0]?.host);
assert.deepEqual(new Set(hostRoutes.flatMap((route) => route.match[0].host)), expectedHosts);
assert.equal(hostRoutes.length, expectedHosts.size, "each known host needs one terminal route");
assert.ok(hostRoutes.every((route) => route.terminal === true));

const catchAll = publicServer.routes.at(-1);
assert.equal(catchAll.match, undefined, "last route must be the unknown-host catch-all");
assert.equal(catchAll.terminal, true);
assert.deepEqual(staticStatuses(catchAll), [404]);
assert.ok(!JSON.stringify(catchAll).includes("reverse_proxy"));

for (const host of failClosedHosts) {
  const route = hostRoute(hostRoutes, host);
  const routeObjects = objects(route);
  assert.deepEqual(
    new Set(routeObjects.filter(({ handler }) => handler).map(({ handler }) => handler)),
    new Set(["subroute", "headers", "static_response"]),
    `${host} may only set response headers and return its static response`,
  );
  assert.deepEqual(staticStatuses(route), [404], `${host} must return exactly one 404`);
  assert.equal(
    routeObjects.filter(({ match }) => match).length,
    1,
    `${host} must not contain path, method, or header matchers`,
  );
}

const allObjects = objects(config);
const proxies = allObjects.filter(({ handler }) => handler === "reverse_proxy");
assert.equal(proxies.length, 1, "only legacy Gallery may have an upstream");
assert.deepEqual(
  new Set(proxies.map((proxy) => proxy.upstreams[0].dial)),
  new Set(["127.0.0.1:8080"]),
);
for (const proxy of proxies) {
  assert.equal(proxy.upstreams.length, 1, "every route has one reviewed upstream");
  const headers = proxy.headers?.request;
  assert.ok(headers, "every proxy needs explicit request header policy");
  for (const removed of ["Forwarded", "X-Forwarded-Port", "X-Forwarded-Scheme", "X-Forwarded-Server"]) {
    assert.ok(headers.delete.includes(removed), `proxy did not erase ${removed}`);
  }
  assert.deepEqual(headers.set["X-Forwarded-Proto"], ["https"]);
  assert.deepEqual(headers.set["X-Forwarded-For"], ["{http.vars.client_ip}"]);
  assert.deepEqual(headers.set["X-Real-Ip"], ["{http.vars.client_ip}"]);
  assert.deepEqual(headers.set["Cf-Connecting-Ip"], ["{http.vars.client_ip}"]);
  assert.deepEqual(headers.set.Host, headers.set["X-Forwarded-Host"]);
  assert.equal(headers.set.Host[0], "gallery.topomare.de");
}
assert.equal(allObjects.some(({ handler }) => handler === "rewrite"), false);
assert.equal(allObjects.some(({ remote_ip: remoteIp }) => remoteIp), false);
assert.equal(JSON.stringify(config).includes("127.0.0.1:13200"), false);
assert.equal(JSON.stringify(config).includes("127.0.0.1:3210"), false);

const hubRoute = hostRoute(hostRoutes, "topomare.de");
const hubObjects = objects(hubRoute);
assert.equal(hubObjects.some(({ handler }) => handler === "reverse_proxy"), false);
assert.deepEqual(
  hubObjects.filter(({ handler }) => handler === "file_server").length,
  1,
  "the apex needs exactly one static file handler",
);
assert.ok(
  hubObjects.some(({ match }) => (
    match?.[0]?.method?.length === 2
    && match[0].method[0] === "GET"
    && match[0].method[1] === "HEAD"
    && match[0].path?.join(",") === "/,/index.html,/style.css"
  )),
  "landing files must use the exact GET/HEAD path allowlist",
);
assert.ok(
  hubObjects.some(({ handler, root }) => (
    handler === "vars"
    && root === "/usr/share/caddy/topomare/1.0.0-precutover.6"
  )),
  "landing file server must use the immutable release root",
);
assert.deepEqual(staticStatuses(hubRoute), [404]);
const hubHeaders = hubObjects.find(({ handler, response }) => (
  handler === "headers"
  && response?.set?.["Content-Security-Policy"]
));
assert.ok(hubHeaders, "landing response headers are missing");
assert.deepEqual(hubHeaders.response.delete, ["Set-Cookie"]);
assert.deepEqual(hubHeaders.response.set["Cache-Control"], ["no-store"]);
assert.deepEqual(hubHeaders.response.set["X-Frame-Options"], ["DENY"]);
assert.deepEqual(hubHeaders.response.set["Content-Security-Policy"], [
  "default-src 'none'; style-src 'self'; script-src 'none'; connect-src 'none'; img-src 'none'; font-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; manifest-src 'none'; worker-src 'none'",
]);

const galleryRoute = hostRoute(hostRoutes, "gallery.topomare.de");
const galleryObjects = objects(galleryRoute);
const galleryProxy = galleryObjects.find(({ handler }) => handler === "reverse_proxy");
assert.deepEqual(galleryProxy.upstreams, [{ dial: "127.0.0.1:8080" }]);
assert.ok(
  galleryObjects.some(({ match }) => match?.[0]?.path?.join(",") === "/api,/api/*"),
  "Gallery must deny every Central-style /api route",
);
assert.deepEqual(
  new Set(galleryObjects
    .filter(({ match }) => match?.[0]?.path_regexp?.name)
    .map(({ match }) => match[0].path_regexp.name)),
  new Set([
    "gallery_local_config",
    "gallery_pre_edit_copy",
    "gallery_raw_upload",
    "gallery_wabp_upload",
  ]),
);
assert.equal(galleryProxy.headers.request.delete.includes("Authorization"), false);
assert.equal(galleryProxy.headers.request.delete.includes("Cookie"), false);
assert.equal(galleryProxy.headers.response, undefined);

const wwwRoute = hostRoute(hostRoutes, "www.topomare.de");
assert.deepEqual(staticStatuses(wwwRoute), [308]);
assert.ok(JSON.stringify(wwwRoute).includes("https://topomare.de{http.request.uri}"));

process.stdout.write("gateway anonymous-interim adapted policy valid\n");
