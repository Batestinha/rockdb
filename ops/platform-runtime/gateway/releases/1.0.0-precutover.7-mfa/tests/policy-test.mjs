import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const releaseDirectory = join(dirname(fileURLToPath(import.meta.url)), "..");
const baseDirectory = join(releaseDirectory, "..", "..");
const caddyfile = await readFile(join(releaseDirectory, "Caddyfile"), "utf8");
const baseCaddyfile = await readFile(join(baseDirectory, "Caddyfile"), "utf8");
const version = (await readFile(join(releaseDirectory, "VERSION"), "utf8")).trim();
const manifest = JSON.parse(await readFile(join(releaseDirectory, "release-manifest.json"), "utf8"));
const arm = await readFile(join(releaseDirectory, "scripts/arm-expiry.sh"), "utf8");
const expiry = await readFile(join(releaseDirectory, "scripts/expire-window.sh"), "utf8");
const open = await readFile(join(releaseDirectory, "scripts/open-window.sh"), "utf8");
const smoke = await readFile(join(releaseDirectory, "scripts/smoke-mfa-window.sh"), "utf8");
const service = await readFile(join(releaseDirectory, "systemd/topomare-mfa-window-expiry.service"), "utf8");
const failClosedService = await readFile(join(releaseDirectory, "systemd/topomare-mfa-window-fail-closed.service"), "utf8");
const documentation = await readFile(join(releaseDirectory, "MFA-WINDOW.md"), "utf8");
const digest = (value) => createHash("sha256").update(value).digest("hex");
const directives = caddyfile.replace(/^\s*#.*$/gmu, "");

assert.equal(version, "1.0.0-precutover.7-mfa");
assert.equal(manifest.release, version);
assert.equal(manifest.caddyVersion, "2.10.2");
assert.equal(manifest.keycloakVersion, "26.7.0");
assert.equal(manifest.caddyfileSha256, digest(caddyfile));
assert.equal(manifest.baseRelease.caddyfileSha256, digest(baseCaddyfile));
assert.equal(manifest.baseRelease.caddyfileSha256, "3ab6b744f314f30a62b10144744137faa0e0422a3ada8e085487d87d446a47be");
assert.equal(manifest.cutoverReadiness.expiresAfterSeconds, 1800);
assert.deepEqual(manifest.artifactSha256, {
  "scripts/arm-expiry.sh": digest(arm),
  "scripts/expire-window.sh": digest(expiry),
  "scripts/open-window.sh": digest(open),
  "scripts/smoke-mfa-window.sh": digest(smoke),
  "systemd/topomare-mfa-window-expiry.service": digest(service),
  "systemd/topomare-mfa-window-fail-closed.service": digest(failClosedService),
});
assert.match(open, new RegExp(manifest.caddyfileSha256, "u"));
assert.match(expiry, new RegExp(manifest.baseRelease.caddyfileSha256, "u"));
assert.match(expiry, /systemctl stop caddy/u);
assert.match(expiry, /caddy reload --config "\$\{TOPOMARE_ACTIVE_CADDYFILE\}" --adapter caddyfile/u);
assert.doesNotMatch(expiry, /systemctl reload caddy/u);
assert.ok(
  expiry.indexOf("trap topomare_fail_closed ERR") < expiry.indexOf("topomare_active_sha256="),
  "fail-closed expiry trap must precede the first active-file hash read",
);
assert.ok(
  expiry.indexOf("trap topomare_fail_closed ERR") < expiry.indexOf("[[ ! -L /run/lock/topomare ]]"),
  "fail-closed expiry trap must precede lock setup",
);
assert.match(expiry, /topomare_active_sha256.*TOPOMARE_ROLLBACK_SHA256/su);
assert.doesNotMatch(expiry, /TOPOMARE_CANDIDATE_SHA256/u);
assert.doesNotMatch(expiry, /already active|nothing to close/u);
assert.match(
  expiry,
  /caddy validate --config "\$\{TOPOMARE_ACTIVE_CADDYFILE\}"[\s\S]*sha256sum "\$\{TOPOMARE_ACTIVE_CADDYFILE\}"[\s\S]*caddy reload --config "\$\{TOPOMARE_ACTIVE_CADDYFILE\}"/u,
  "expiry must validate and rehash the boot config immediately before reload",
);
for (const script of [arm, expiry, open]) {
  assert.match(script, /exec 9>\/run\/lock\/topomare\/mfa-window\.lock/u);
  assert.match(script, /flock --exclusive --timeout 10 9/u);
}
assert.match(open, /topomare_deadline_epoch >= topomare_now_epoch \+ 60/u);
assert.match(open, /flock --unlock 9[\s\S]*TOPOMARE_EXPIRY_HELPER/u);
assert.ok(open.indexOf("trap topomare_close_on_error ERR") < open.indexOf("timeout 15s caddy validate"));
assert.match(open, /timeout 15s caddy validate[\s\S]*topomare_assert_root_file[\s\S]*timeout 15s caddy reload/u);
assert.match(expiry, /timeout 15s caddy validate[\s\S]*timeout 15s caddy reload/u);
assert.match(arm, /OnCalendar=\$\{TOPOMARE_DEADLINE\}/u);
assert.match(arm, /Persistent=true/u);
assert.match(arm, /systemctl enable --now topomare-mfa-window-expiry\.timer/u);
assert.doesNotMatch(documentation, /systemd-run|sudo mv --[\s\S]*candidate[\s\S]*\/etc\/caddy\/Caddyfile/u);
assert.match(documentation, /open-mfa-window-1\.0\.0-precutover\.7-mfa/u);
assert.match(documentation, /`\/etc\/caddy\/Caddyfile` stays at `\.6`/u);
assert.match(service, /OnFailure=topomare-mfa-window-fail-closed\.service/u);
assert.match(service, /TimeoutStartSec=60s/u);
assert.match(failClosedService, /TimeoutStartSec=20s/u);
assert.match(failClosedService, /ExecStart=\/usr\/bin\/systemctl stop caddy\.service/u);

const expectedHosts = [
  "topomare.de", "www.topomare.de", "gallery.topomare.de",
  "rockdev.topomare.de", "rockdevmap.topomare.de", "rockdevphotos.topomare.de",
  "rockdevdraw.topomare.de", "wabp.topomare.de", "rockingest.topomare.de",
  "rockdb.topomare.de", "auth.topomare.de",
];
assert.deepEqual(
  [...caddyfile.matchAll(/^http:\/\/([a-z0-9.-]+) \{$/gmu)].map((match) => match[1]),
  expectedHosts,
);
assert.equal((caddyfile.match(/\breverse_proxy\b/gu) ?? []).length, 2);
assert.equal((caddyfile.match(/\bimport keycloak_mfa_proxy\b/gu) ?? []).length, 7);
assert.doesNotMatch(caddyfile, /^\s*(?:debug|log)\b/mu);
assert.doesNotMatch(caddyfile, /\{\$[A-Z][A-Z0-9_]*\}/u);
assert.doesNotMatch(caddyfile, /bind (?:0\.0\.0\.0|::)(?:\s|$)/u);
assert.doesNotMatch(directives, /\/admin(?:\/|\s)/u);
assert.doesNotMatch(directives, /reset-credentials|action-token|registrations|userinfo|introspect/u);
assert.doesNotMatch(directives, /127\.0\.0\.1:(?:13200|3100|3210|3211|3212|3213|5174|58300)\b/u);
assert.match(caddyfile, /root \* \/usr\/share\/caddy\/topomare\/1\.0\.0-precutover\.6/u);
assert.match(caddyfile, /reverse_proxy 127\.0\.0\.1:8080/u);
assert.match(caddyfile, /reverse_proxy 127\.0\.0\.1:58080/u);
assert.match(caddyfile, /path_regexp keycloak_mfa_resources \^\/resources\/\[A-Za-z0-9_-\]\+\/\(\?:login\/keycloak\\\.v2\|account\/keycloak\\\.v3\|common\/keycloak\)\/\.\+\$/u);

for (const requiredNegative of [
  "/admin/master/console/", "/admin/realms/master/users", "registrations",
  "reset-credentials", "action-token", "userinfo", "introspect",
  "/realms/other/account/", "DELETE", "/admin/keycloak.v2/",
]) {
  assert.ok(smoke.includes(requiredNegative), `negative smoke is missing ${requiredNegative}`);
}

process.stdout.write("temporary MFA gateway static policy valid\n");
