# Drawpile command agent (native integration candidate)

This service is the durable, private HTTPS boundary between the Rockdev outbox
worker and the Drawpile 2.3.0 native protocol companion. It is not an admin-API
shim. It independently reconstructs the PostgreSQL `jsonb::text` command
digest, excludes expiring protected-media authorization from durable identity,
verifies the exact blob and opaque canonical RGBA pixels, and passes native
inputs only through anonymous file descriptors.

## Release status: blocked

Do not deploy this candidate. Release assembly remains blocked until all of the
following refer to one reviewed native source commit and immutable registry
digest:

- provision, crash replay, route-layer creation, route crash replay, and the
  SIGKILL/remove/recreate durability rehearsal pass against the pinned
  Topomare Drawpile 2.3.0 fork and protocol 25.1;
- the fork's source provenance and immutable server image are pinned, and its
  TLS greeting plus operator-only `topomare-durable-sync` acknowledgement are
  reviewed as one `topomare-durable-sync-v1` capability;
- native stdout uses only the strict private evidence envelopes documented in
  `OPERATIONS.md`;
- the combined image is rebuilt from that digest, its provenance manifest is
  sealed, and the Drawpile server certificate/account rotation rehearsal passes;
- the merged Compose model and live readiness check prove that the custom
  server image and process both run as `10001:10001`, its separately precreated
  state root is mode `0700`, owned by `10001:10001`, and writable, and the sole
  `topomare-agent` account binding has exactly `HOST,PERSIST,WEBSESSION`
  authority;
- the precreated worker-control network is internal, IPv4-only, and contains
  the command agent but never the Drawpile server; the separate native-control
  network contains only those two trusted services;
- the worker origin and final network overlay are validated in the coordinated
  cutover rehearsal.

The zero native, command-agent, and custom Drawpile server digests and reserved
origins in `.env.example` are deliberately non-deployable. A locally built
candidate may be used only for disposable tests. The command-agent overlay
intentionally overrides the official image from `ops/drawpile/compose.yaml`;
stock Drawpile 2.3.0 cannot acknowledge durable recording persistence and must
not be used with this receipt boundary.

Both custom images and processes must run as `10001:10001`. The Drawpile server
state root and the command-agent state root are distinct, precreated mode-0700
directories owned by `10001:10001`. The agent also requires six distinct,
non-symlink, owner-private files: service bearer token, HTTPS key, HTTPS
certificate chain, internal Drawpile account password, operator-root secret,
and the exact Drawpile server certificate. Secret values never belong in
environment variables, command arguments, URLs, logs, or receipts.
Core dumps are disabled for both Node and every inherited native process because
their address spaces hold all six secrets and decoded protected pixels.

The overlay is merged with `ops/drawpile/compose.yaml`. It gives the server and
agent distinct process/network namespaces and connects them only through the
internal `drawpile-command-native` bridge. The server binds its native listener
to its fixed address there and its browser WebSocket listener to the disjoint
`drawpile-internal` bridge. The agent alone also joins the precreated internal
`drawpile-export-control` network and binds HTTPS only to its fixed address on
that network. The export worker must join only that latter network. The agent
certificate must authenticate `drawpile-command-agent`; the pinned server
certificate must authenticate `drawpile-srv`. The overlay deliberately
replaces the generic stock target's
configurable `1000:1000` server identity and volume with exact `10001:10001`
and `create_host_path: false`; do not let Compose create or chown the server
state root implicitly.

Precreate `${DRAWPILE_STATE_DIR}/sessions` with the same exact mode and owner.
Both paths must already be canonical non-symlink directories, and `sessions`
must resolve to that exact child of the reviewed bind. Neither a symlink to
another persistent path nor an ephemeral path can satisfy durable readiness.

`GET /healthz` is readiness, not a static process liveness assertion. It invokes
the credential-free native `probe` operation over fd3 and fd7, completes TLS
against the exact pinned certificate, and returns ready only after a fresh
post-TLS nonce challenge attests `topomare-durable-sync-v1`. It returns 503 for
the stock server, wrong certificate, missing listener, malformed native
evidence, or probe timeout. The probe never receives the account password or
operator root.

After the private administration API has applied the reviewed server policy and
created the exact `topomare-agent` account, run the merged live check (it never
creates or changes either):

```sh
TOPOMARE_DRAWPILE_BASE_ENV_FILE=/absolute/ops/drawpile/.env \
TOPOMARE_DRAWPILE_AGENT_ENV_FILE=/absolute/ops/drawpile-command-agent/.env \
ops/drawpile-command-agent/scripts/readiness.sh
```

It rejects the generic UID override, missing/non-private/wrong-owner/read-only
state or sessions, a sessions symlink/canonical escape, any of the five guest
switches, account flag drift, a non-healthy agent probe, and
runtime/image/Compose identity disagreement. The administration credential is
used only through a temporary mode-0600 curl configuration and is not included
in readiness evidence.

The checked known answer at
`services/drawpile-command-agent/test/fixtures/native-contract-known-answer.json`
is generated by the outer service. It contains exact PostgreSQL `jsonb::text`
identities, the central v2 admin description, opaque RGBA bytes, and both fd3
envelopes. After building the workspace, regenerate a live route envelope with:

```sh
npm run native:known-answer --workspace @topomare/drawpile-command-agent -- \
  SESSION_ULID PHOTO_LAYER_ID ROUTE_LAYER_ID
```

The definitive cross-repository gate is executable, not a fake-runner parser:

```sh
TOPOMARE_NATIVE_INTEGRATION_SCRIPT=/absolute/native-repo/pkg/topomare-command-agent/tests/native-durability.integration.sh \
ops/drawpile-command-agent/scripts/test-real-native-known-answer.sh
```

The wrapper first proves the checked fixture equals the current outer generator.
It accepts only the frozen native repository's
`native-durability.integration.sh`, not the lower-level provision script. That
wrapper builds and runs server tests, a hook-enabled native image across every
crash cutpoint, and a hooks-off/IPO-on production image. Both native runs
consume probe fd3, provision fd3, and provision fd6 byte-for-byte, invoke the
same central generator again with the live provision ULID and PHOTO layer ID,
and consume the regenerated route fd3. They include the custom server's
SIGKILL/remove/recreate durability, degraded-storage, and memory-only negative
cases; a unit fake, one raw provision run, or hand-edited `jq` envelope is not
this gate.

The blocked build provenance records both the immutable native companion image
used to assemble the agent and the immutable custom Drawpile server image
required at runtime. The custom server image must have separate provenance that
binds its digest to the reviewed fork source commit; the public receipt may
continue to identify release `2.3.0` only under that fork/image binding.

`scripts/smoke-image.sh` checks the nonroot combined Node/native image and
`scripts/smoke-running-image.sh` starts it read-only with disposable
owner-private file secrets and no Drawpile listener, then proves the TLS 1.3
readiness endpoint fails closed with the exact 503 capability response. The
cross-repository real-native known-answer gate is the positive readiness and
mutation test. Both smoke scripts use `TOPOMARE_DRAWPILE_AGENT_SMOKE_IMAGE`;
neither sends a Drawpile command.
