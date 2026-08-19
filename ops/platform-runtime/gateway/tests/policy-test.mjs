import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const gatewayDirectory = join(dirname(fileURLToPath(import.meta.url)), "..");
const caddyfile = await readFile(join(gatewayDirectory, "Caddyfile"), "utf8");
const version = (await readFile(join(gatewayDirectory, "VERSION"), "utf8")).trim();
const manifest = JSON.parse(
  await readFile(join(gatewayDirectory, "release-manifest.json"), "utf8"),
);

const expectedHosts = [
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
];

function site(host) {
  const marker = `http://${host} {`;
  const start = caddyfile.indexOf(marker);
  assert.notEqual(start, -1, `missing exact site ${host}`);
  let depth = 0;
  for (let index = start + marker.length - 1; index < caddyfile.length; index += 1) {
    if (caddyfile[index] === "{") depth += 1;
    if (caddyfile[index] === "}") {
      depth -= 1;
      if (depth === 0) return caddyfile.slice(start, index + 1);
    }
  }
  assert.fail(`unterminated site ${host}`);
}

function includesAll(value, fragments, label) {
  for (const fragment of fragments) {
    assert.ok(value.includes(fragment), `${label} is missing ${fragment}`);
  }
}

assert.equal(version, "1.0.0-precutover.4");
assert.equal(manifest.release, version);
assert.deepEqual(
  {
    status: manifest.cutoverReadiness.status,
    mediaBearerControlBoundary: manifest.cutoverReadiness.mediaBearerControlBoundary,
  },
  {
    status: "ready",
    mediaBearerControlBoundary: "internal-compose-network-only",
  },
);
assert.equal(manifest.caddyVersion, "2.10.2");
assert.deepEqual(manifest.requiredEnvironment, {});
assert.equal(
  manifest.caddyfileSha256,
  createHash("sha256").update(caddyfile).digest("hex"),
  "manifest Caddyfile digest drifted",
);
assert.deepEqual(manifest.hosts.map(({ host }) => host), expectedHosts);
for (const host of manifest.hosts.filter(({ centralUpstream }) => centralUpstream)) {
  assert.equal(
    host.centralUpstream,
    "127.0.0.1:13200",
    `${host.host} must use the collision-free Central host-loopback port`,
  );
}
assert.deepEqual(
  [...caddyfile.matchAll(/^http:\/\/([a-z0-9.-]+) \{$/gmu)].map((match) => match[1]),
  expectedHosts,
  "Caddyfile exact-host declaration set or order drifted",
);
for (const host of expectedHosts) {
  assert.match(site(host), /\{\n\tbind 127\.0\.0\.1\n/u, `${host} must bind only loopback`);
}
assert.doesNotMatch(caddyfile, /bind (?:0\.0\.0\.0|::)(?:\s|$)/u, "gateway must not bind broadly");
assert.doesNotMatch(
  caddyfile,
  /127\.0\.0\.1:3200/u,
  "gateway must not target the WABP-owned host port",
);
assert.doesNotMatch(caddyfile, /TOPOMARE_GATEWAY_MEDIA_(?:BIND|PRIVATE_SOURCE)/u);
assert.doesNotMatch(caddyfile, /\{\$[A-Z][A-Z0-9_]*\}/u, "reduced launch must not have unresolved environment routes");

includesAll(caddyfile, [
  "trusted_proxies static 127.0.0.1/32 ::1/128",
  "trusted_proxies_strict",
  "client_ip_headers CF-Connecting-IP",
  "header_up -Forwarded",
  "header_up -X-Forwarded-Port",
  "header_up -X-Forwarded-Scheme",
  "header_up -X-Forwarded-Server",
  "header_up Host {args[0]}",
  "header_up X-Forwarded-Host {args[0]}",
  "header_up X-Forwarded-Proto https",
  "header_up X-Forwarded-For {client_ip}",
  "header_up X-Real-IP {client_ip}",
  "header_up CF-Connecting-IP {client_ip}",
], "trusted proxy contract");
assert.equal(
  (caddyfile.match(/\breverse_proxy\b/gu) ?? []).length,
  (caddyfile.match(/\bimport proxy_headers\b/gu) ?? []).length,
  "every proxy must import the overwrite-only forwarding contract",
);
assert.doesNotMatch(caddyfile, /^\s*(?:debug|log)\b/mu, "query-bearing access logs must stay disabled");

const hub = site("topomare.de");
includesAll(hub, [
  "/api/v1/auth/login /api/v1/auth/callback /api/v1/auth/session /api/v1/me/applications",
  "/api/v1/auth/logout",
  "@hub_reserved_api path /api /api/*",
  "uri strip_prefix /api",
  "127.0.0.1:13200",
  "127.0.0.1:3210",
], "Hub");

assert.match(site("www.topomare.de"), /redir https:\/\/topomare\.de\{uri\} 308/u);

const gallery = site("gallery.topomare.de");
includesAll(gallery, [
  "method GET",
  "/api/v1/auth/login /api/v1/auth/callback /api/v1/auth/session /api/v1/integrations/piwigo/session-projection",
  "method POST",
  "/api/v1/auth/logout",
  "@gallery_reserved_api path /api /api/*",
  "uri strip_prefix /api",
  "127.0.0.1:13200",
  "127.0.0.1:8080",
  "local/config",
  "gallery_raw_upload",
  "gallery_wabp_upload",
  "path /galleries/*",
], "Gallery");
assert.ok(
  manifest.hosts
    .find(({ host }) => host === "gallery.topomare.de")
    .centralRoutes.includes("GET /api/v1/integrations/piwigo/session-projection"),
);

for (const [host, webPort] of [["rockdev.topomare.de", "3212"], ["rockdb.topomare.de", "3211"]]) {
  const body = site(host);
  includesAll(body, ["path /api /api/*", "uri strip_prefix /api", "127.0.0.1:13200", `127.0.0.1:${webPort}`], host);
}
assert.match(site("rockdevmap.topomare.de"), /reverse_proxy 127\.0\.0\.1:58300/u);

const media = site("rockdevphotos.topomare.de");
includesAll(media, [
  "method OPTIONS PUT",
  "^/v1/uploads/",
  "/content$",
  "method GET",
  "^/v1/objects/[0-9a-f]{64}$",
  "reverse_proxy 127.0.0.1:3213",
  "respond \"Not Found\\n\" 404",
], "protected media");
assert.doesNotMatch(media, /media_private|upload-authorizations|read-authorizations|source-images|catalog-media|media-cleanup/u);

const drawpile = site("rockdevdraw.topomare.de");
includesAll(drawpile, [
  "bind 127.0.0.1",
  "respond \"Not Found\\n\" 404",
  "every ops/drawpile release gate must pass first",
], "deferred Drawpile host");
assert.doesNotMatch(
  drawpile,
  /(?:reverse_proxy|redir|\broute\b|\bhandle\b|\bmethod\b|\bpath\b|\buri\b|\$\{|\/api\/|\/drawpile\/)/u,
  "deferred Drawpile host must remain an unconditional 404",
);
const drawpileManifest = manifest.hosts.find(({ host }) => host === "rockdevdraw.topomare.de");
assert.deepEqual(
  {
    status: drawpileManifest.status,
    responseStatus: drawpileManifest.responseStatus,
  },
  { status: "deferred", responseStatus: 404 },
);
assert.ok(drawpileManifest.enablementRequirements.length >= 5);
assert.ok(
  drawpileManifest.enablementRequirements.every((requirement) => requirement.startsWith("ops/drawpile/")),
  "Drawpile enablement requirements must reference its owned release gates",
);
assert.equal(
  Object.keys(drawpileManifest).some((key) => /upstream|route|path|origin|redirect/iu.test(key)),
  false,
  "deferred Drawpile manifest must not expose a dormant route or enablement setting",
);

const wabp = site("wabp.topomare.de");
includesAll(wabp, [
  "/api/v1/auth/login /api/v1/auth/callback /api/v1/auth/session /api/v1/integrations/operator-console/session",
  "/api/v1/auth/logout",
  "@wabp_reserved_api path /api /api/*",
  "uri strip_prefix /api",
  "127.0.0.1:13200",
  "127.0.0.1:3100",
], "WABP");
assert.ok(
  manifest.hosts
    .find(({ host }) => host === "wabp.topomare.de")
    .centralRoutes.includes("GET /api/v1/integrations/operator-console/session"),
);

const ingest = site("rockingest.topomare.de");
includesAll(ingest, [
  "/api/v1/auth/login",
  "/api/v1/auth/callback",
  "/api/v1/auth/session",
  "/api/v1/auth/logout",
  "/api/v1/integrations/climbing-ingest/submission-authorization",
  "/api/v1/catalog/search",
  "/api/v1/catalog/tree",
  "/api/v1/catalog/proposals",
  "@ingest_reserved_api path /api /api/*",
  "uri strip_prefix /api",
  "127.0.0.1:13200",
  "127.0.0.1:5174",
], "climbing ingest");
const proposalMarker = "@ingest_guarded_post";
const proposalStart = ingest.indexOf(proposalMarker);
const centralGetStart = ingest.indexOf("@ingest_central_get");
const centralPostStart = ingest.indexOf("@ingest_central_post");
assert.ok(proposalStart >= 0, "climbing ingest must declare its guarded proposal route");
assert.ok(
  proposalStart < centralGetStart && centralGetStart < centralPostStart,
  "the guarded proposal route must run before Central and reserved API handlers",
);
const proposalRoute = ingest.slice(proposalStart, centralGetStart);
includesAll(proposalRoute, [
  "method POST",
  "path /api/v1/catalog/proposals",
  "reverse_proxy 127.0.0.1:5174",
  "header_up -Authorization",
], "climbing ingest guarded proposal route");
assert.doesNotMatch(
  proposalRoute,
  /uri strip_prefix \/api|127\.0\.0\.1:13200/u,
  "guarded proposal submissions must retain /api and never bypass ingest to Central",
);
const ingestManifest = manifest.hosts.find(({ host }) => host === "rockingest.topomare.de");
assert.equal(ingestManifest.guardedIngestUpstream, "127.0.0.1:5174");
assert.deepEqual(ingestManifest.guardedIngestRoutes, ["POST /api/v1/catalog/proposals"]);
assert.deepEqual(ingestManifest.ingestReviewRoutes, [
  "GET /api/review/catalog-proposals",
  "GET /api/review/source-pages/:uuid/image",
  "POST /api/review/catalog-proposals/:uuid/finalize",
  "POST /api/review/catalog-proposals/:uuid/submit",
]);
includesAll(ingest, [
  "@ingest_review_list",
  "method GET",
  "path /api/review/catalog-proposals",
  "@ingest_review_image",
  "^/api/review/source-pages/[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/image$",
  "@ingest_review_mutation",
  "method POST",
  "^/api/review/catalog-proposals/[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/(?:finalize|submit)$",
], "climbing ingest reviewed local API");
assert.equal(
  ingestManifest.centralRoutes.includes("POST /api/v1/catalog/proposals"),
  false,
  "the manifest must not classify guarded proposals as direct Central routes",
);

const keycloak = site("auth.topomare.de");
includesAll(keycloak, [
  "^/(?:admin(?:/|$)|realms/master(?:/|$))",
  "respond \"Not Found\\n\" 404",
  "reverse_proxy 127.0.0.1:58080",
], "Keycloak");

assert.match(caddyfile, /# Mandatory last-resort virtual host[\s\S]*\n:80 \{[\s\S]*respond "Not Found\\n" 404\s*\}\s*$/u);
assert.match(caddyfile, /:80 \{\n\tbind 127\.0\.0\.1\n/u);
process.stdout.write("gateway static policy valid\n");
