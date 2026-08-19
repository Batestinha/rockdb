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
const hostRoutes = publicServer.routes.filter((route) => route.match?.[0]?.host);
assert.deepEqual(new Set(hostRoutes.flatMap((route) => route.match[0].host)), expectedHosts);
assert.equal(hostRoutes.length, expectedHosts.size, "each known host needs one terminal route");
assert.ok(hostRoutes.every((route) => route.terminal === true));
const catchAll = publicServer.routes.at(-1);
assert.equal(catchAll.match, undefined, "last route must be the unknown-host catch-all");
assert.equal(catchAll.terminal, true);
assert.ok(JSON.stringify(catchAll).includes('"status_code":404'));
assert.ok(!JSON.stringify(catchAll).includes("reverse_proxy"));

const drawpileRoute = hostRoutes.find(
  (route) => route.match[0].host[0] === "rockdevdraw.topomare.de",
);
assert.ok(drawpileRoute, "adapted config must retain the deferred Drawpile exact host");
const drawpileJson = JSON.stringify(drawpileRoute);
assert.ok(drawpileJson.includes('"status_code":404'));
assert.ok(!drawpileJson.includes("reverse_proxy"));
assert.ok(!drawpileJson.includes('"handler":"rewrite"'));
assert.ok(!drawpileJson.includes('"handler":"redir"'));

const ingestRoute = hostRoutes.find(
  (route) => route.match[0].host[0] === "rockingest.topomare.de",
);
assert.ok(ingestRoute, "adapted config must retain the climbing-ingest exact host");

function objects(value, output = []) {
  if (Array.isArray(value)) {
    for (const item of value) objects(item, output);
  } else if (value && typeof value === "object") {
    output.push(value);
    for (const item of Object.values(value)) objects(item, output);
  }
  return output;
}

const allObjects = objects(config);
const guardedProposalRoute = objects(ingestRoute).find(({ match }) => (
  match?.length === 1
  && match[0]?.method?.length === 1
  && match[0].method[0] === "POST"
  && match[0]?.path?.length === 1
  && match[0].path[0] === "/api/v1/catalog/proposals"
));
assert.ok(guardedProposalRoute, "adapted config must retain the exact guarded proposal matcher");
const guardedProposalObjects = objects(guardedProposalRoute);
const guardedProposalProxies = guardedProposalObjects.filter(({ handler }) => handler === "reverse_proxy");
assert.equal(guardedProposalProxies.length, 1, "guarded proposals need exactly one ingest proxy");
assert.deepEqual(guardedProposalProxies[0].upstreams, [{ dial: "127.0.0.1:5174" }]);
assert.equal(
  guardedProposalObjects.some(({ handler }) => handler === "rewrite"),
  false,
  "guarded proposals must retain their /api path for climbing-ingest",
);
const reviewRoutes = [
  objects(ingestRoute).find(({ match }) => match?.[0]?.method?.[0] === "GET"
    && match[0]?.path?.length === 1
    && match[0].path[0] === "/api/review/catalog-proposals"),
  objects(ingestRoute).find(({ match }) => match?.[0]?.method?.[0] === "GET"
    && match[0]?.path_regexp?.name === "ingest_review_image"),
  objects(ingestRoute).find(({ match }) => match?.[0]?.method?.[0] === "POST"
    && match[0]?.path_regexp?.name === "ingest_review_mutation"),
];
assert.ok(reviewRoutes.every(Boolean), "adapted config must retain every reviewed local API matcher");
for (const route of reviewRoutes) {
  const routeObjects = objects(route);
  const routeProxies = routeObjects.filter(({ handler }) => handler === "reverse_proxy");
  assert.equal(routeProxies.length, 1, "each reviewed local API matcher needs one proxy");
  assert.deepEqual(routeProxies[0].upstreams, [{ dial: "127.0.0.1:5174" }]);
  assert.equal(
    routeObjects.some(({ handler }) => handler === "rewrite"),
    false,
    "reviewed local API routes must retain their /api paths for climbing-ingest",
  );
}
assert.deepEqual(
  new Set(objects(drawpileRoute).filter(({ handler }) => handler).map(({ handler }) => handler)),
  new Set(["subroute", "headers", "static_response"]),
  "deferred Drawpile host may only set response headers and return its static 404",
);
assert.equal(
  objects(drawpileRoute).filter(({ match }) => match).length,
  1,
  "deferred Drawpile host must not contain path, method, or header matchers",
);
const proxies = allObjects.filter(({ handler }) => handler === "reverse_proxy");
assert.ok(proxies.length > 0);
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
  assert.ok(expectedHosts.has(headers.set.Host[0]), "proxy Host must be one approved exact host");
}

const dials = new Set(proxies.map((proxy) => proxy.upstreams[0].dial));
assert.deepEqual(dials, new Set([
  "127.0.0.1:13200",
  "127.0.0.1:3210",
  "127.0.0.1:8080",
  "127.0.0.1:3212",
  "127.0.0.1:58300",
  "127.0.0.1:3213",
  "127.0.0.1:3100",
  "127.0.0.1:5174",
  "127.0.0.1:3211",
  "127.0.0.1:58080",
]));

assert.equal(allObjects.some(({ remote_ip: remoteIp }) => remoteIp), false);

const stripPrefixes = allObjects
  .filter(({ handler }) => handler === "rewrite")
  .map(({ strip_path_prefix: prefix }) => prefix)
  .filter(Boolean);
assert.ok(stripPrefixes.length > 0);
assert.ok(stripPrefixes.every((prefix) => prefix === "/api"));

process.stdout.write("gateway adapted policy valid\n");
