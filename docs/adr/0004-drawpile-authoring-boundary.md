# ADR 0004: Drawpile is a constrained authoring provider

Status: accepted for the pre-production implementation

## Decision

Drawpile hosts one persistent drawing session per protected boulder photo. A
reserved service account provisions and retains operator control. The original
photo is copied into a known bottom `PHOTO` layer, while each proposed line has
one stable semantic Rockdev identifier and one separately recorded Drawpile
numeric layer identifier.

That service account is a target requirement, not a capability of the server
scaffold or outbox worker. The release-blocked command-agent candidate owns the
durable HTTPS boundary, exact protected-media decoder, and anonymous-FD runner,
while the separately pinned native-protocol image must provision and
exclusively own a dedicated internal account with `HOST` and `PERSIST` plus
per-session derived operator authority. Drawpile's administration
`/users` endpoint reports connected users; an empty response is a cutover-drain
check and does not prove that the required account exists in `/accounts`.

The browser's **Start topo** command is the freeze boundary. In one Rockdev
database transaction it locks the protected photo, verifies the expected
canonical pixel digest, changes the photo from `AVAILABLE` to `FROZEN`, creates
the photo's only drawing document, and appends the idempotent provisioning
command. No first-stroke callback or Drawpile webhook controls uploader
deletion. A failed transaction leaves neither a frozen orphan nor a drawing
document. An uploader may delete an `AVAILABLE` photo; after this transaction,
only a Rockdev administrator may delete it, and the referenced content blob is
retained for the drawing.

Provisioning consumes the strict version 2 bootstrap contract. It must install
the protected photo as the locked, bottom `PHOTO` layer with operator-only
structural writes. Creating a Rockdev line first allocates a unique immutable
semantic layer identity and then appends exactly one idempotent
`drawpile.route_layer.create` command for that identity. The database rejects
reassignment or reuse of a recorded Drawpile numeric layer ID. These invariants
are authoritative even if a browser omits or changes its controls.

Drawpile 2.3.0's administration HTTP API does not create sessions or canvas
layers. The central outbox worker therefore calls one private, pinned
protocol-speaking companion for those two commands. The companion contract is
release- and protocol-exact, bearer-authenticated, and durably idempotent by the
immutable outbox key plus payload SHA-256. The worker never writes Drawpile
state files, hosts through a guest/password account, or treats an admin API
operation as a substitute. It obtains only a short-lived protected-media read
authorization for the background and submits the complete version 2 contract.
The protected-media decoder admits only opaque canonical RGBA8 pixels. This
keeps the exact bytes representable across Drawpile's premultiplied `QImage`
storage path; the companion still verifies the byte-exact conversion before
hosting and rejects any mismatch.
The outer service independently reconstructs the PostgreSQL `jsonb::text`
payload digest (including the original route label), writes a
`synchronous=FULL` PENDING receipt before side effects, excludes the expiring
read authorization from durable identity, and retains successful provision
evidence for strict PHOTO/session verification around route-layer mutation.
Before reporting readiness, its credential-free native probe completes STARTTLS
against the exact pinned server certificate and requires the fork-only
`TOPOMARE-DURABLE-SYNC-V1` greeting. Every successful native mutation then
requires the operator-only `topomare-durable-sync: synced-v1` acknowledgement
after verification. Stock Drawpile 2.3.0 lacks this disk-sync boundary and is
not an acceptable runtime image even though public receipts continue to report
the compatible release and protocol numbers; immutable image and source
provenance must distinguish the reviewed Topomare fork.

Database-owned claim and completion functions are the reconciliation boundary.
They recover stale attempts, append claim/failure/success evidence, re-check
media and document availability under row locks, and assign a returned native
session ULID or numeric layer ID once. A permanent or exhausted document
failure becomes terminal with one stable sanitized code; remote bodies,
credentials and signed media URLs are never durable Rockdev data.

Rockdev provisions each drawing with a persisted, collision-safe
`topo-<19-lowercase-hex>` server alias that stays within Drawpile's 32-character
alias limit. The agent records Drawpile's separately generated, native
26-character lower-case ULID exactly once after verified hosting. Browser
clients join only by that ULID; neither the server alias nor a photo UUID is a
browser connection identifier.

Only users with effective `app.launch` and `rockdev.topo.draw` permission may
enter Rockdev or a live session. Explicit denial of either permission wins.
The Topomare signer emits a nonce-bound Ed25519 external-auth token with the
`WEB` flag only. It never emits Drawpile `TRUSTED`, `MOD`, or `HOST` flags,
never accepts a Drawpile password, and exposes no guest or internal-user
fallback for ordinary users.
Route-layer brush content is available to authenticated session users; the
`PHOTO` layer and all structural commands remain operator-only.

The Drawpile-visible username is a stable, explicitly provisioned 22-character
lower-case alias. A sequence-backed provisioning service assigns it without
using user profile data, stores it with a case-folded uniqueness constraint,
and permits only an active effective Rockdev administrator to record the alias
and provisioning batch in the append-only audit ledger atomically.
Deployment fails its completeness check while any currently entitled editor
lacks an alias. It is never derived from email, phone, display name, or another
provider identifier; the opaque Topomare UUID remains the signed token `uid`.
Drawpile's non-zero server nonce is accepted only in its native unpadded,
lowercase 1–16 hexadecimal form.

Rockdev uses one confidential OIDC client with two explicit browser origins.
The primary application remains `https://rockdev.topomare.de`; Drawpile uses
the exact `https://rockdevdraw.topomare.de` client/gateway origin under the
same internal `rockdev` application key. Each origin has its own host-only
session and CSRF cookie, exact callback, and exact web-origin entry. Cross-host
cookies and wildcard or legacy Rockdev origins are rejected. Drawpile
advertises the same-origin `/drawpile-auth/` browser handoff page. The page
first resolves the stored alias through the session-only
`/api/v1/drawpile/identity` endpoint, then calls `/api/v1/drawpile/auth` with
the native nonce, current Rockdev session, and CSRF proof. Missing aliases and
revoked application access fail closed. The self-hosted browser client must
validate both `postMessage` origin and source. The stock hosted client is not
part of this architecture.
The API publishes a non-secret, exact signer contract containing the Drawpile
origin, external-auth group, signing-key identifier and raw-public-key
fingerprint. Deployment validation must compare it with the server's configured
public key and a complete digest inventory for the handoff and browser-client
HTML, JavaScript, worker, WASM, and data artifacts.

The Drawpile server's layer locks are useful collaboration controls, but raw
history is not trusted as proof that the photo stayed immutable. Publication
requires a frozen history cut identified by session ULID, reset start ID, and
history position; retained raw history; an ACL-filtered replay; a matching
canonical background pixel hash; an exact route-layer mapping; rejected-command
evidence; and a signed verifier manifest. Read-only users see verified exports
in Rockdev or Catalog rather than joining live authoring sessions.

Automatic history reset is disabled for canonical sessions. A controlled reset
requires a verified predecessor export and retained raw history, and records
the predecessor/successor lineage.

Protected bytes are not served from the API process. A separately authenticated
media gateway issues exact upload and read authorizations and, at upload
completion, returns independently measured byte SHA-256, size, MIME type,
dimensions, canonical pixel SHA-256, and decoder SHA-256. Rockdev accepts only
the declared content-addressed object identity. A completion retry asks the
gateway for that upload ID's exact durable finalization receipt even after the
authorization deadline; it accepts the receipt only when its immutable
declaration bindings and pre-deadline verification timestamp match. An expired
upload with no finalization receipt transitions terminally with an audit event
and outbox event in the same database commit. Successful protected-read
authorization is audited without storing its URL or capability. Gateway
failures are exposed as a generic unavailable result; upstream details and
credentials never cross the browser boundary.

## Deployment gate

The Drawpile deployment remains unpublished until the pinned self-hosted web
client, browser handoff, signer, provisioning/export agent, exact-origin
WebSocket gateway, and end-to-end negative tests are deployed together. There
is no compatibility switch to guest, password, or hosted-client access. A new
server starts behind a deliberate WebSocket `503` gate; the route is enabled
only after the external-auth-only human-user policy, zero connected-user drain,
and exact dedicated companion account/authority are independently verified.
