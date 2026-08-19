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
const interimDocumentation = await readFile(
  join(gatewayDirectory, "INTERIM-CUTOVER.md"),
  "utf8",
);
const installedAssetValidator = await readFile(
  join(gatewayDirectory, "scripts/validate-installed-assets.sh"),
  "utf8",
);
const interimSmoke = await readFile(
  join(gatewayDirectory, "scripts/smoke-interim.sh"),
  "utf8",
);
const caddyDirectives = caddyfile.replace(/^\s*#.*$/gmu, "");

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
const failClosedHosts = expectedHosts.slice(3);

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

function escapeRegexp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

assert.equal(version, "1.0.0-precutover.6");
assert.equal(manifest.release, version);
assert.deepEqual(manifest.cutoverReadiness, {
  status: "ready",
  mode: "standalone-anonymous-apex-with-legacy-gallery",
  centralIdentityRoutes: "disabled",
  newIdentityDependentHosts: "fail-closed",
  galleryIdentityBoundary: "legacy-piwigo-non-migrated",
});
assert.equal(manifest.caddyVersion, "2.10.2");
assert.deepEqual(manifest.requiredEnvironment, {});
assert.equal(
  manifest.caddyfileSha256,
  createHash("sha256").update(caddyfile).digest("hex"),
  "manifest Caddyfile digest drifted",
);
assert.deepEqual(manifest.hosts.map(({ host }) => host), expectedHosts);
assert.ok(installedAssetValidator.includes(manifest.staticAssets.installRoot));
for (const asset of manifest.staticAssets.files) {
  assert.ok(installedAssetValidator.includes(asset.sha256));
  assert.ok(interimSmoke.includes(asset.sha256));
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
assert.doesNotMatch(caddyfile, /\{\$[A-Z][A-Z0-9_]*\}/u, "interim gateway must not have unresolved environment routes");
assert.doesNotMatch(caddyfile, /^\s*(?:debug|log)\b/mu, "query-bearing access logs must stay disabled");
assert.doesNotMatch(caddyDirectives, /127\.0\.0\.1:(?:13200|3100|3210|3211|3212|3213|5174|58080|58300)\b/u);
assert.doesNotMatch(caddyDirectives, /\/api\/v1\/auth|session-projection|submission-authorization/u);
assert.doesNotMatch(caddyDirectives, /uri strip_prefix|media_public_|ingest_|keycloak_/u);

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
includesAll(caddyfile, [
  "(fail_closed)",
  "Cache-Control \"no-store\"",
  "Referrer-Policy \"no-referrer\"",
  "X-Content-Type-Options \"nosniff\"",
  "X-Robots-Tag \"noindex, nofollow\"",
  "respond \"Not Found\\n\" 404",
], "fail-closed response contract");
assert.equal((caddyfile.match(/\breverse_proxy\b/gu) ?? []).length, 1);
assert.equal((caddyfile.match(/\bimport proxy_headers\b/gu) ?? []).length, 1);

const hub = site("topomare.de");
const hubDirectives = hub.replace(/^\s*#.*$/gmu, "");
includesAll(hub, [
  "@landing_public",
  "method GET HEAD",
  "path / /index.html /style.css",
  "root * /usr/share/caddy/topomare/1.0.0-precutover.6",
  "file_server",
  "Content-Security-Policy \"default-src 'none'; style-src 'self'; script-src 'none'; connect-src 'none'",
  "Permissions-Policy \"camera=(), geolocation=(), microphone=()\"",
  "X-Frame-Options \"DENY\"",
  "-Set-Cookie",
], "standalone anonymous landing page");
assert.equal((hub.match(/\breverse_proxy\b/gu) ?? []).length, 0);
assert.equal((hub.match(/\bimport proxy_headers\b/gu) ?? []).length, 0);
assert.equal((hub.match(/\bfile_server\b/gu) ?? []).length, 1);
assert.equal((hub.match(/\bimport fail_closed\b/gu) ?? []).length, 1);
assert.doesNotMatch(hubDirectives, /127\.0\.0\.1:\d+|\/api|reverse_proxy|proxy_headers|uri strip_prefix/iu);
assert.deepEqual(manifest.hosts[0], {
  host: "topomare.de",
  status: "standalone-anonymous-static",
  staticRoot: "/usr/share/caddy/topomare/1.0.0-precutover.6",
  allowedMethods: ["GET", "HEAD"],
  allowedPaths: ["/", "/index.html", "/style.css"],
  otherRoutes: 404,
  identityDependency: "none",
  networkUpstreams: [],
});

assert.match(site("www.topomare.de"), /^http:\/\/www\.topomare\.de \{\n\tbind 127\.0\.0\.1\n\tredir https:\/\/topomare\.de\{uri\} 308\n\}$/u);
assert.deepEqual(manifest.hosts[1], {
  host: "www.topomare.de",
  status: "anonymous-redirect",
  redirect: "https://topomare.de{uri}",
  responseStatus: 308,
});

const gallery = site("gallery.topomare.de");
includesAll(gallery, [
  "existing legacy Piwigo behavior",
  "@gallery_reserved_api path /api /api/*",
  "127.0.0.1:8080",
  "import proxy_headers gallery.topomare.de",
  "local/config",
  "gallery_raw_upload",
  "gallery_wabp_upload",
  "path /galleries/*",
], "legacy Gallery");
assert.equal((gallery.match(/\breverse_proxy\b/gu) ?? []).length, 1);
assert.doesNotMatch(gallery, /header_up -(?:Authorization|Cookie)|header_down -Set-Cookie/u);
assert.deepEqual(manifest.hosts[2], {
  host: "gallery.topomare.de",
  status: "legacy-available-non-migrated",
  defaultUpstream: "127.0.0.1:8080",
  centralIdentityRoutes: [],
  deniedPrefixes: ["/api", "/galleries", "local/config", "raw-upload-files", "pre-edit-backups"],
  legacyLoginAndCookieBehavior: "preserved",
});

for (const host of failClosedHosts) {
  assert.match(
    site(host),
    new RegExp(`^http://${escapeRegexp(host)} \\{\\n\\tbind 127\\.0\\.0\\.1\\n\\timport fail_closed\\n\\}$`, "u"),
    `${host} must be an unconditional fail-closed site`,
  );
  const entry = manifest.hosts.find(({ host: candidate }) => candidate === host);
  assert.deepEqual(entry, {
    host,
    status: "maintenance-fail-closed",
    responseStatus: 404,
  });
}

assert.match(caddyfile, /# Mandatory last-resort virtual host[\s\S]*\n:80 \{\n\tbind 127\.0\.0\.1\n\timport fail_closed\n\}\s*$/u);
includesAll(interimDocumentation, [
  "Release `1.0.0-precutover.6`",
  "The apex has no application or network upstream",
  "only the new apex surface is anonymous",
  "existing Piwigo login",
  "all eight closed hosts",
  "Any other host | Unconditional 404",
  "validate-installed-assets.sh",
  "smoke-interim.sh",
  "restore the prior Caddyfile byte-for-byte",
], "interim cutover documentation");
process.stdout.write("gateway anonymous-interim static policy valid\n");
