# Drawpile command-agent operations

## Durable contract

`GET /v1/contract` and `PUT /v1/commands/{idempotencyKey}` require the dedicated
bearer token. The URL key, `idempotency-key` header, and strict JSON body must
agree. A key is permanently bound to the independently recomputed PostgreSQL
payload SHA-256 and to the full credential-free request identity. Exact
concurrent replays coalesce; a divergent replay is a conflict.

SQLite runs in WAL mode with `synchronous=FULL`. The PENDING receipt commits
before protected-media or Drawpile work. A success or exact rejection commits
before HTTP response. Expired/410 media capabilities, transport faults, native
timeouts, account/certificate failures, and internal failures remain PENDING
and return 503. The next worker attempt supplies fresh ephemeral authorization.
Never copy, prune, or restore `commands.sqlite`, its WAL, or its state root
independently. Stop the sole service instance and snapshot the complete state
root with the corresponding Drawpile server state as one epoch.

This outer service is the idempotency and trust authority. It recomputes the
central bootstrap, admin-description, blob, pixel, and PostgreSQL payload
digests; binds the alias to that verified bootstrap; coalesces exact duplicate
keys; and serializes all native mutations for one drawing document. The native
companion is a private evidence executor. Its syntactic request echoes are not
an idempotency decision or a central identity attestation.

The state root has an OS-backed exclusive SQLite instance lock. Multiple
replicas against one or copied roots are forbidden. After a crash, restart the
same release and state root; do not delete a PENDING row. Native provision and
route operations must rediscover and verify exact already-applied mutations.
On shutdown, HTTP admission closes first and the processor drains every tracked
native execution before SQLite or secret buffers close. Production concurrency
is capped at two, and the 150-second container grace period covers two
serialized worst-case operations plus cleanup; do not shorten it for rotation.

## Native FD contract

The child argv is exactly `probe`, `provision`, or `route-layer`. Its environment
contains only fixed non-secret runtime settings. Probe fd3 is exactly
`{schemaVersion:1,operation:"probe",server:{url:"drawpile://drawpile-srv:27750",accountUsername:"topomare-agent"},requiredServerCapability:"topomare-durable-sync-v1"}`;
fd7 carries the same exact pinned server certificate, and fds 4-6 carry no
credentials or pixels. Successful probe stdout is exactly the strict private
evidence object with operation `probe`, status `succeeded`, and serverCapability
`topomare-durable-sync-v1`.

| FD | Provision | Route layer |
| --- | --- | --- |
| 3 | strict private JSON envelope | strict private JSON envelope plus persisted provision evidence |
| 4 | internal account password | internal account password |
| 5 | operator-root secret | operator-root secret |
| 6 | exact canonical opaque RGBA8 bytes | closed/ignored |
| 7 | exact pinned Drawpile server PEM certificate | exact pinned Drawpile server PEM certificate |

Readiness runs this probe through one coalesced subprocess at a time and returns
503 unless STARTTLS, the certificate pin, and a fresh post-TLS nonce response
attest the fork-only capability. A greeting flag alone is discovery and cannot
make readiness green. The probe does not log in or host a session. Command
success additionally requires the operator-only `topomare-durable-sync:
synced-v1` response after verification; a probe alone is not a command
durability receipt.

The server defaults are part of the same boundary: all of `allowGuests`,
`allowGuestHosts`, `allowGuestWeb`, `allowGuestWebSession`, and
`allowGuestWebHosts` are false, as are `invites`, `forceNsfm`, and
`allowIdleOverride`; `idleTimeLimit=0` and `unlistedHostPolicy=""`. The one
dedicated, unlocked `topomare-agent` account has exactly
`HOST,PERSIST,WEBSESSION` and no moderator or administrator flag. Native checks
that effective authority on every credentialed login. It additionally requires
every canonical session to be open, non-autotitled, non-NSFM, passwordless,
without preserved chat, deputies, idle override, invites, or unlisted mode,
while `persistent`, `authOnly`, `allowWeb`, and the derived operator password
are present and reset threshold remains zero. Do not relax a server default and
rely on the native session override: both pre- and post-mutation checks are
required.

## Merged runtime readiness

The custom server image declares `USER 10001:10001`; the overlay hard-pins the
same process identity and replaces the generic stock target's configurable
identity. Precreate `DRAWPILE_STATE_DIR` as a canonical non-symlink mode-0700
directory owned by numeric `10001:10001`. Compose is forbidden from creating
it. Do not run this overlay with a root-owned, `1000:1000`, shared, read-only,
or separately restored state path.

Precreate its exact `sessions` child with mode `0700` and owner
`10001:10001`. Both host paths must be canonical non-symlink directories and
`realpath -e "$DRAWPILE_STATE_DIR/sessions"` must equal exactly
`$DRAWPILE_STATE_DIR/sessions`. A symlink or nested mount can place recordings
outside the reviewed durability epoch and is terminal deployment drift.

The command agent is a two-network relay, not a shared namespace. The
`drawpile-command-native` bridge contains exactly the server native address and
the agent native address. The precreated `drawpile-export-control` bridge is
internal and IPv4-only; it contains the agent's HTTPS address and, after the
export lane is deployed, the export worker. The Drawpile server must never be a
member. The native server certificate authenticates `drawpile-srv`, and the
agent HTTPS certificate authenticates `drawpile-command-agent`.

Provision or rotate the dedicated account through the private Drawpile
administration API while the public route is closed, then run:

```sh
TOPOMARE_DRAWPILE_BASE_ENV_FILE=/absolute/ops/drawpile/.env \
TOPOMARE_DRAWPILE_AGENT_ENV_FILE=/absolute/ops/drawpile-command-agent/.env \
ops/drawpile-command-agent/scripts/readiness.sh
```

The check renders both Compose files together, compares the custom server and
agent digest/user at model, image, and running-container layers, verifies the
preowned bind and exact contained sessions child from the host and as the
server user, requires the agent's live capability-attested health status, and
reads the private administration API to check all guest switches and the exact
account flags. It is read-only and does not provision, chmod, repair, or weaken
a partial deployment.

Native success stdout is credential-free evidence only:
`{schemaVersion:1,operation:"provision",status:"succeeded",drawpileSessionUlid,photoLayerId}`
or `{schemaVersion:1,operation:"route-layer",status:"succeeded",drawpileLayerId}`.
Native rejection contains only schema version, matching operation, `rejected`,
and the topic-allowed stable code. The wrapper constructs public echoes from
its already verified request and durable provision record.

The source-controlled native known answer is generated by the same envelope
builders used by the subprocess runner. It includes the exact PostgreSQL
`jsonb::text` input and SHA-256 for both commands; do not substitute compact
`jq` JSON when checking a central payload digest. Its generator accepts the
session ULID and layer IDs returned by a disposable live provision so the route
fd3 bytes can be bound without hand-editing the request or evidence.

## Bounds and logging

HTTP JSON is capped at 64 KiB, protected bytes at 25 MB, decoded pixels at 20
million, native stdout/stderr at 64 KiB, connections at 32, and native command
concurrency at two. Mutations for one drawing document serialize. Redirects,
encoded credentials, non-HTTPS media origins, animated/multi-page images,
non-opaque pixels, digest drift, decoder drift, and extra JSON fields fail
closed. Logging is disabled at the HTTP layer; the process emits only stable
startup status and never records URLs, capabilities, bearer tokens, account
credentials, user labels, UUIDs, or native stderr.

## Rotation and recovery

Stop the command agent before rotating any file. Replace each secret with a new
mode-0600 regular file owned by UID 10001, rotate the matching worker token or
Drawpile internal account/certificate in the same maintenance window, then
restart and verify the authenticated contract and TLS health check. Never
temporarily enable plaintext, certificate fallback, an admin password in argv,
or a second account path.

Emergency revocation stops the agent, revokes/locks the dedicated Drawpile
`topomare-agent` account, revokes the worker bearer token, and preserves both
state roots. Recovery uses reviewed receipts and exact native verification; it
does not mark commands successful by hand.

Before any candidate rehearsal, write `docker image inspect`'s exact image ID,
size, and configured user to a mode-0600 operator-owned inspection file and
pass it as the final argument to `scripts/validate-build-manifest.mjs`. A
manifest validated without that optional live-image binding is source review
only, not deployable provenance.

Merge the command-agent overlay only with a
`TOPOMARE_DRAWPILE_SERVER_IMAGE` immutable registry digest produced from the
reviewed 2.3.0 fork. The overlay deliberately replaces `DRAWPILE_IMAGE`; the
official stock digest and its configurable `1000:1000` runtime identity are
incompatible. Preserve and validate the custom server image's source-provenance
record alongside the command-agent manifest, which binds the required runtime
image and capability. Rotate or roll back the command agent, native companion,
custom server image, dedicated account, and coordinated state epoch as one
release.
