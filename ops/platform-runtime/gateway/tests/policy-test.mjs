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

assert.equal(version, "1.0.0-precutover.1");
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
assert.equal(
  manifest.caddyfileSha256,
  createHash("sha256").update(caddyfile).digest("hex"),
  "manifest Caddyfile digest drifted",
);
assert.deepEqual(manifest.hosts.map(({ host }) => host), expectedHosts);
assert.deepEqual(
  [...caddyfile.matchAll(/^http:\/\/([a-z0-9.-]+) \{$/gmu)].map((match) => match[1]),
  expectedHosts,
  "Caddyfile exact-host declaration set or order drifted",
);
for (const host of expectedHosts) {
  assert.match(site(host), /\{\n\tbind 127\.0\.0\.1\n/u, `${host} must bind only loopback`);
}
assert.doesNotMatch(caddyfile, /bind (?:0\.0\.0\.0|::)(?:\s|$)/u, "gateway must not bind broadly");
assert.doesNotMatch(caddyfile, /TOPOMARE_GATEWAY_MEDIA_(?:BIND|PRIVATE_SOURCE)/u);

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
  "127.0.0.1:3200",
  "127.0.0.1:3210",
], "Hub");

assert.match(site("www.topomare.de"), /redir https:\/\/topomare\.de\{uri\} 308/u);

const gallery = site("gallery.topomare.de");
includesAll(gallery, [
  "method GET",
  "/api/v1/auth/login /api/v1/auth/callback /api/v1/auth/session",
  "method POST",
  "/api/v1/auth/logout",
  "@gallery_reserved_api path /api /api/*",
  "uri strip_prefix /api",
  "127.0.0.1:3200",
  "127.0.0.1:8080",
  "local/config",
  "gallery_raw_upload",
  "gallery_wabp_upload",
  "path /galleries/*",
], "Gallery");

for (const [host, webPort] of [["rockdev.topomare.de", "3212"], ["rockdb.topomare.de", "3211"]]) {
  const body = site(host);
  includesAll(body, ["path /api /api/*", "uri strip_prefix /api", "127.0.0.1:3200", `127.0.0.1:${webPort}`], host);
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
  "path /drawpile-web/ws",
  "header Origin https://rockdevdraw.topomare.de",
  "reverse_proxy {$TOPOMARE_GATEWAY_DRAWPILE_WEBSOCKET_UPSTREAM}",
  "/api/v1/auth/login /api/v1/auth/callback /api/v1/auth/session",
  "/api/v1/drawpile/identity /api/v1/drawpile/auth/contract",
  "/api/v1/auth/logout /api/v1/drawpile/auth",
  "@drawpile_reserved_api path /api /api/*",
  "uri strip_prefix /api",
  "reverse_proxy 127.0.0.1:3200",
  "path /drawpile /drawpile/* /drawpile-auth /drawpile-auth/*",
  "reverse_proxy {$TOPOMARE_GATEWAY_DRAWPILE_WEB_UPSTREAM}",
  "redir \"/drawpile/?{query}\" 302",
  "redir \"/drawpile/\" 302",
], "Drawpile");
assert.doesNotMatch(drawpile, /172\.29\.0\.2/u, "Drawpile address must remain an environment prerequisite");
assert.doesNotMatch(drawpile, /web\.(?:drawpile\.net|foxdice\.cn)/u, "Drawpile must stay self-hosted");

const wabp = site("wabp.topomare.de");
includesAll(wabp, [
  "/api/v1/auth/login /api/v1/auth/callback /api/v1/auth/session",
  "/api/v1/auth/logout",
  "@wabp_reserved_api path /api /api/*",
  "uri strip_prefix /api",
  "127.0.0.1:3200",
  "127.0.0.1:3100",
], "WABP");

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
  "127.0.0.1:3200",
  "127.0.0.1:5174",
], "climbing ingest");

const keycloak = site("auth.topomare.de");
includesAll(keycloak, [
  "^/(?:admin(?:/|$)|realms/master(?:/|$))",
  "respond \"Not Found\\n\" 404",
  "reverse_proxy 127.0.0.1:58080",
], "Keycloak");

assert.match(caddyfile, /# Mandatory last-resort virtual host[\s\S]*\n:80 \{[\s\S]*respond "Not Found\\n" 404\s*\}\s*$/u);
assert.match(caddyfile, /:80 \{\n\tbind 127\.0\.0\.1\n/u);
process.stdout.write("gateway static policy valid\n");
