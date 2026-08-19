# Standalone apex interim gateway

Release `1.0.0-precutover.6` is a deliberately narrow traffic switch for the
period before Central identity migration and MFA are complete. It is not the
full reduced-launch gateway and must not be widened in place.

## Published scope

| Host | Interim behavior |
| --- | --- |
| `topomare.de` | Source-controlled standalone landing page; only `GET` and `HEAD` for `/`, `/index.html`, and `/style.css`; every other path returns 404. |
| `www.topomare.de` | Permanent redirect to the same path and query on `https://topomare.de`. |
| `gallery.topomare.de` | Existing Piwigo behavior, including its legacy login and cookie flow; all Central-style `/api` paths return 404. |
| `rockdev.topomare.de` | Unconditional 404. |
| `rockdevmap.topomare.de` | Unconditional 404. |
| `rockdevphotos.topomare.de` | Unconditional 404. |
| `rockdevdraw.topomare.de` | Unconditional 404. |
| `wabp.topomare.de` | Unconditional 404. |
| `rockingest.topomare.de` | Unconditional 404. |
| `rockdb.topomare.de` | Unconditional 404. |
| `auth.topomare.de` | Unconditional 404. |
| Any other host | Unconditional 404. |

The apex has no application or network upstream and no API, script, form,
cookie, or authentication dependency. Its immutable HTML and CSS are listed by
source path, install name, and SHA-256 in `release-manifest.json`. A restrictive
Content Security Policy disallows scripts, network connections, images, fonts,
frames, objects, forms, workers, and manifests; only the release-local
stylesheet is permitted.

Gallery is explicitly legacy and non-migrated in this release. Do not describe
the whole release as anonymous-only: only the new apex surface is anonymous.
The existing Piwigo login remains available solely to preserve Gallery service
while the coordinated identity cutover is deferred.

Cloudflare Tunnel remains the TLS boundary. Caddy listens only on loopback,
trusts `CF-Connecting-IP` only from the loopback connector, overwrites Gallery's
forwarded header set, and has access logging disabled.

## Install and release gate

Run these commands from the repository root. They stage immutable assets before
the Caddyfile, so an interrupted install cannot expose an application route.
The named backup and candidate paths must not already exist.

```bash
ops/platform-runtime/gateway/tests/policy-test.sh

sudo test ! -e /etc/caddy/Caddyfile.before-topomare-precutover.6
sudo test ! -e /etc/caddy/Caddyfile.topomare-precutover.6.candidate
sudo install -o root -g root -m 0644 \
  /etc/caddy/Caddyfile \
  /etc/caddy/Caddyfile.before-topomare-precutover.6
sha256sum /etc/caddy/Caddyfile.before-topomare-precutover.6

sudo install -d -o root -g root -m 0755 \
  /usr/share/caddy/topomare \
  /usr/share/caddy/topomare/1.0.0-precutover.6
sudo install -o root -g root -m 0644 \
  ops/platform-runtime/gateway/assets/landing/index.html \
  /usr/share/caddy/topomare/1.0.0-precutover.6/index.html
sudo install -o root -g root -m 0644 \
  ops/platform-runtime/gateway/assets/landing/style.css \
  /usr/share/caddy/topomare/1.0.0-precutover.6/style.css
sudo ops/platform-runtime/gateway/scripts/validate-installed-assets.sh

sudo install -o root -g root -m 0644 \
  ops/platform-runtime/gateway/Caddyfile \
  /etc/caddy/Caddyfile.topomare-precutover.6.candidate
sudo caddy validate \
  --config /etc/caddy/Caddyfile.topomare-precutover.6.candidate \
  --adapter caddyfile
sha256sum /etc/caddy/Caddyfile.topomare-precutover.6.candidate
```

The candidate Caddyfile SHA-256 must be
`3ab6b744f314f30a62b10144744137faa0e0422a3ada8e085487d87d446a47be`.
The installed-asset validator checks the exact two-file inventory, regular-file
types, absence of symlinks, ownership, modes, Caddy-user readability, and both
manifest-pinned digests. Piwigo must already answer on `127.0.0.1:8080`; no
apex or deferred-host upstream is required or permitted.

Only after every gate passes, atomically install and reload:

```bash
sudo mv -- \
  /etc/caddy/Caddyfile.topomare-precutover.6.candidate \
  /etc/caddy/Caddyfile
sudo systemctl reload caddy
ops/platform-runtime/gateway/scripts/smoke-interim.sh
```

The smoke gate verifies the exact served HTML and CSS digests, apex CSP and
cookie absence, method/path denial, `www` redirect, legacy Gallery availability,
all eight closed hosts, and the unknown-host catch-all. Do not publish or retain
a Cloudflare route that reaches Piwigo or any application upstream directly
instead of this listener.

## Revert

If reload or any smoke check fails, keep the retained asset directory and
restore the prior Caddyfile byte-for-byte:

```bash
sudo install -o root -g root -m 0644 \
  /etc/caddy/Caddyfile.before-topomare-precutover.6 \
  /etc/caddy/Caddyfile.topomare-precutover.6.rollback
sudo caddy validate \
  --config /etc/caddy/Caddyfile.topomare-precutover.6.rollback \
  --adapter caddyfile
sudo mv -- \
  /etc/caddy/Caddyfile.topomare-precutover.6.rollback \
  /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

Recheck the prior apex, Gallery, and unknown-host responses. A revert changes
only the gateway file; it must not delete assets or volumes, restore databases,
enable identity routes, or start deferred services. Remove a retained asset
release only after proving no active or rollback Caddyfile references it.

Replace this interim release only with a separately versioned gateway whose
identity ledger, Keycloak/MFA, application upstreams, backups, and negative
route tests have all passed together.
