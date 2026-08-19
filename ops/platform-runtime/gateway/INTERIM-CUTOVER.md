# Anonymous apex interim gateway

Release `1.0.0-precutover.5` is a deliberately narrow traffic switch for the
period before Central identity migration and MFA are complete. It is not the
full reduced-launch gateway and must not be widened in place.

## Published scope

| Host | Interim behavior |
| --- | --- |
| `topomare.de` | Anonymous static Hub; only `GET` and `HEAD`; credentials and response cookies stripped; all `/api` paths return 404. |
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

Gallery is explicitly legacy and non-migrated in this release. Do not describe
the whole release as anonymous-only: only the new apex surface is anonymous.
The existing Piwigo login remains available solely to preserve Gallery service
while the coordinated identity cutover is deferred.

Cloudflare Tunnel remains the TLS boundary. Caddy listens only on loopback,
trusts `CF-Connecting-IP` only from the loopback connector, overwrites the
forwarded header set, and has access logging disabled.

## Release gate

Before installing this release:

1. Retain a byte-for-byte copy and SHA-256 digest of the active Caddyfile.
2. Confirm the Hub answers on `127.0.0.1:3210` and Piwigo answers on
   `127.0.0.1:8080`; no other upstream is required or permitted.
3. Run `ops/platform-runtime/gateway/scripts/validate.sh` with Caddy `2.10.2`.
4. Confirm the validated Caddyfile SHA-256 equals the value in
   `release-manifest.json`.
5. Stage and validate the candidate away from `/etc/caddy/Caddyfile`; keep the
   prior file available for immediate restoration.

Only after those checks pass, atomically replace `/etc/caddy/Caddyfile`, reload
Caddy, and test the loopback listener with each exact `Host` value. Apex `GET`
must reach the Hub, `www` must return 308, Gallery must retain its prior Piwigo
response, the eight closed hosts must each return 404 for both benign and
sensitive paths, and an unknown host must return 404. Do not publish or retain a
Cloudflare route that reaches an upstream directly instead of this listener.

## Revert

If any exact-host check differs, restore the retained prior Caddyfile
byte-for-byte, validate it with its pinned Caddy version, atomically replace the
active file, and reload Caddy. Recheck the prior apex, Gallery, and unknown-host
responses. A revert changes only the gateway file; it must not delete volumes,
restore databases, enable identity routes, or start deferred services.

Replace this interim release only with a separately versioned gateway whose
identity ledger, Keycloak/MFA, application upstreams, backups, and negative
route tests have all passed together.
