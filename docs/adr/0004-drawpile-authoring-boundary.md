# ADR 0004: Drawpile is a constrained authoring provider

Status: accepted for the pre-production implementation

## Decision

Drawpile hosts one persistent drawing session per protected boulder photo. A
reserved service account provisions and retains operator control. The original
photo is copied into a known bottom `PHOTO` layer, while each proposed line has
one stable semantic Rockdev identifier and one separately recorded Drawpile
numeric layer identifier.

Only users with effective `rockdev.topo.draw` permission may enter a live
session. The Topomare signer emits a nonce-bound Ed25519 external-auth token
with the `WEB` flag only. It never emits Drawpile `TRUSTED`, `MOD`, or `HOST`
flags, never accepts a Drawpile password, and exposes no guest or internal-user
fallback for ordinary users.
Route-layer brush content is available to authenticated session users; the
`PHOTO` layer and all structural commands remain operator-only.

The Drawpile-visible username is the unpadded base64url encoding of the opaque
Topomare UUID's 16 bytes. This is a collision-free 22-character projection that
fits Drawpile 2.3.0's username limit; the full UUID remains the token `uid`.
Drawpile's non-zero server nonce is accepted only in its native unpadded,
lowercase 1–16 hexadecimal form.

Rockdev uses its own confidential OIDC client and host-only browser session.
Drawpile advertises the same-origin `/drawpile-auth/` browser handoff page; that
page calls `/api/v1/drawpile/auth` with the current Rockdev session and CSRF
proof. The self-hosted browser client must validate both `postMessage` origin
and source. The stock hosted client is not part of this architecture.
The API publishes a non-secret, exact signer contract containing the Rockdev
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

## Deployment gate

The Drawpile deployment remains unpublished until the pinned self-hosted web
client, browser handoff, signer, provisioning/export agent, exact-origin
WebSocket gateway, and end-to-end negative tests are deployed together. There
is no compatibility switch to guest, password, or hosted-client access. A new
server starts behind a deliberate WebSocket `503` gate; the route is enabled
only after the external-auth-only policy and empty local-user set are verified.
