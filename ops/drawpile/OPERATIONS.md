# Drawpile target 1.0.0 operations

## Canonical state and ownership

Drawpile is an authoring system. Its bind-mounted state contains the SQLite
configuration database and persistent session histories, but only a verified,
immutable export accepted through the Topomare publication workflow can become
catalog data.

Treat the complete `DRAWPILE_STATE_DIR` and `.env` as sensitive. The configured
path must be canonical, narrowly scoped, end in `/drawpile`, have mode `0700`,
and be owned by numeric `1000:1000`. Do not reset, partially restore, or share
this directory with another target. Do not copy state from an older
authentication architecture into this target without a separately reviewed
one-shot migration and coordinated snapshot epoch.

This target owns only Drawpile deployment policy. The Topomare API owns the
signer and permission decision; the self-host client build owns the repaired
WASM browser-auth integration; the public gateway owns TLS, route mapping and
Origin enforcement.

## Release gate

Before starting or reconfiguring Drawpile, all of the following must be true:

1. `.env` is a non-symlink mode-`0600` file and contains no example values.
2. `DRAWPILE_STATE_DIR` is a canonical non-symlink mode-`0700`, numeric
   `1000:1000` directory under the approved `/var/lib`, `/srv`, or isolated test
   roots. The container also renders and runs as numeric `1000:1000`.
3. The API has one Ed25519 private signing key, and `.env` contains its matching
   key identifier and standard-Base64 32-byte public key.
4. The external API route is exactly `/api/v1/drawpile/auth`, maps to Fastify's
   `/v1/drawpile/auth`, requires a Topomare session and CSRF, and accepts only
   `{username, nonce, group}`.
5. `GET /api/v1/drawpile/auth/contract` exactly identifies the signer route,
   origin, group, key identifier, raw-public-key SHA-256, credential/CSRF mode,
   token version/flags, and request fields documented in README.
6. `/drawpile-auth/` and the client are served from the exact configured
   Rockdev origin. The handoff page implements the source/origin-checked
   message protocol documented in README.
7. The client deployment manifest matches release 2.3.0, protocol 25.1, both
   auth URLs, signer identity, public WebSocket URL, and the one `WEB` token
   flag; its exact response-byte SHA-256 is pinned in `.env`. Its complete
   inventory matches the byte size and SHA-256 of every served client and
   handoff artifact. It also fixes exactly one native lowercase Drawpile ULID
   `session` matching `^[0-7][0-9a-hjkmnp-tv-z]{25}$`, no
   duplicate/fragment/standalone or endpoint overrides, same-origin
   `/drawpile-web/ws`, and `connectSrc: ["'self'"]`. The persisted
   `^topo-[0-9a-f]{19}$` server alias is never a connection ID.
8. The public WebSocket gateway is held at unconditional HTTP `503` for every
   Origin before `scripts/configure-server.sh` runs.
9. The final proxy strips every inbound `X-Real-IP` value and overwrites one
   upstream `X-Real-IP` from the transport peer or an explicitly configured
   trusted-proxy chain. Drawpile must never receive an untrusted client header.
10. `scripts/validate.sh` succeeds without `--offline`.

The live signer probe intentionally sends a credential-free, schema-valid POST
to the API. Because the route is registered only when the signer is configured,
the required result is exactly HTTP `401` with
`{"error":"authentication_required"}`. A `404`, redirect, transport failure,
different body, or any `2xx` response fails deployment.

## Rollout

Publish the API signer/contract, handoff page, client and manifest first. Put
the public WebSocket route behind the unconditional `503` gate. Take a
quiesced, atomic snapshot as described below, run live validation, then:

```bash
docker compose --env-file .env pull drawpile-srv
docker compose --env-file .env up -d drawpile-srv
scripts/configure-server.sh
```

`configure-server.sh` fails before writing policy unless all four staged
gateway probes return `503`. After it verifies every managed server setting,
an empty connected-user `/api/users` drain, and the listing whitelist, replace
the gate with the reviewed exact-Origin proxy and run `scripts/healthcheck.sh`. Repeat this
gate/configure/reopen sequence after a restore, database replacement, or any
restart whose persisted configuration has not already been verified.

Do not substitute a `2.3.0` tag for the verified digest. Do not add a second
service, published port, template mount, alternative auth URL, or guest switch
to make a partial rollout pass.

`configure-server.sh` sends administration credentials through a mode-`0600`
temporary curl configuration file, sends policy JSON only on stdin, and removes
the credential file on exit. The resulting server policy must be checked again
through the authenticated administration API before the script reports
success. The check covers every value managed by this target, including the
exact 2.3.0 key `minimumAutoResetThreshold`, normalized size/time values, and
`logpurgedays`; checking only the external-auth subset is insufficient.

## Routine health

Run:

```bash
scripts/healthcheck.sh
docker compose --env-file .env ps
docker compose --env-file .env logs --tail 100 drawpile-srv
```

The health check proves:

- the exact signer contract, credential-free signer denial, pinned manifest,
  hash/size of every inventoried client/handoff artifact, the fixed
  same-origin connection policy, and the client entry response's sole
  `connect-src 'self'` directive;
- the exact image digest and rendered Compose contract;
- numeric runtime identity `1000:1000`, no host port binding, one state mount,
  all capabilities dropped, and `no-new-privileges`;
- one IPv4-only internal bridge and no container default route;
- the public announcement host and port;
- every managed server value, including external-auth, guest, elevation,
  avatar, invite, forced-NSFM, zero-idle, no-idle-override,
  empty-unlisted-host, limits, persistence, lookup, host, reset and
  log-retention settings;
- an empty Drawpile connected-user `/api/users` response (this endpoint is not
  an `/accounts` inventory and does not provision the companion account);
- an unlocked, enabled, empty listing-server whitelist; and
- the public WebSocket Origin matrix: exact self-host Origin `101`, with
  absent, official-hosted and hostile Origins all `403`.

The Origin probes cannot prove how the gateway derived `X-Real-IP`; review and
test that gateway-owned header rewrite independently at every gateway release.

Alert on any failed check, container restart loop, disk use above 70%, state or
session growth outside expected bounds, backup age above 26 hours, or a change
in the client manifest response digest.

## Backups and restore

Snapshots must be quiesced and atomically published. First switch the public
WebSocket to unconditional `503` and drain authoring work. Stop `drawpile-srv`
and verify that it is stopped before reading either `config.db` or session
files. Use the platform's encrypted snapshot system to write the entire state
root and `.env` into a new, non-visible staging object; verify its object and
byte counts, hashes, SQLite integrity, encryption metadata and restore
metadata; then atomically promote that one object as a complete recovery epoch.
Never copy a live SQLite database alongside changing session files, and never
publish individual files into an existing recovery point.

A valid recovery point includes:

- the exact target version and image digest;
- the complete SQLite database and all session files;
- the environment contract, excluding no values needed for verification;
- the signer key identifier and public-key fingerprint; and
- the matching API, client-manifest and gateway release identifiers.

After the atomic snapshot is committed, start the server while the `503` gate
remains in place, reapply and verify policy, replace the gate with the
exact-Origin proxy, and run the full health check.

Rehearse restores on an isolated bridge with no public gateway route. Restore
the entire state root, never only `config.db` or selected session histories.
Run offline structure validation, start the isolated server, inspect canonical
sessions through a reviewed client, then destroy the rehearsal environment by
the platform's approved recoverable process.

For a production restore, first switch the public Drawpile route to `503`, stop
the server, preserve the damaged state as a separate atomic snapshot, and
restore one complete coordinated epoch. Require server configuration behind
the gate, then the full health check after restoring the exact-Origin proxy.

## Ed25519 key rotation

Drawpile 2.3.0 accepts one external-auth validation key; this target therefore
does not implement overlapping keys or a fallback signer.

1. Change the public Drawpile WebSocket to unconditional `503` and drain active
   authoring sessions.
2. Stop Drawpile and take a quiesced, atomic, verified complete snapshot.
3. Deploy the API with the new private key while the route remains disabled.
4. Put the matching public key in `.env` and run live validation.
5. Start Drawpile and reapply its policy with `scripts/configure-server.sh`.
6. Replace the `503` gate with the reviewed exact-Origin proxy and run
   `scripts/healthcheck.sh`.

Previously issued tokens are nonce-bound to their login connection; users may
need to restart login after the coordinated cut. Never temporarily enable the
old key, guest login, internal login UI, or `extauthfallback` to smooth a
rotation.

## Incident response

If the signer, handoff page, client, gateway policy, or manifest check fails:

1. Change the public Drawpile gateway route to unconditional `503`. Do not
   weaken validation.
2. Preserve API audit events, gateway logs without sensitive query/body data,
   Drawpile logs, client manifest bytes, and the exact release identifiers.
3. Determine whether tokens, the private signing key, or client artifacts may
   have been exposed.
4. If the private key may be compromised, perform the single-key coordinated
   rotation above before restoring access.
5. Re-run live validation and configuration while the `503` gate remains,
   then restore the exact-Origin proxy and run the complete Origin matrix.

The administration API remains private during incidents. Do not publish it as
an emergency workaround.

## Rollback and upgrades

Rollback is one coordinated release-and-snapshot operation. Switch the public
route to `503`, stop Drawpile, preserve the failed epoch, restore the prior
API/client/gateway target and one complete atomic Drawpile state epoch, validate
and configure it behind the gate, then restore the exact-Origin proxy. There is
no runtime compatibility path between architectures.

An upgrade beyond Drawpile 2.3.0 or protocol 25.1 requires a new target version.
Build and review the matching self-host browser first, confirm the browser-auth
message contract against that exact source, pin a new immutable server digest,
exercise external-auth denial and Origin tests in isolation, and rehearse full
state restore before production rollout.
