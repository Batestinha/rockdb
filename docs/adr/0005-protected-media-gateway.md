# ADR 0005: protected-media gateway

## Status

Accepted as a deployment candidate; not yet deployed.

## Decision

Rockdev API processes never receive protected image bytes. A separate,
single-instance media gateway owns one private filesystem root and implements
three boundaries:

The reviewed public gateway origin is exactly
`https://rockdevphotos.topomare.de`. It is a technical Rockdev origin, not an
additional application-registry key or browser-login origin.

Service control traffic uses the distinct exact origin
`http://media-gateway:59090` on an internal Compose network. Only the API,
media gateway, and retention worker join that network. The gateway does not
join the shared frontend, backend, or egress networks, and the retention worker
has no egress attachment. Plain HTTP is accepted only for that exact service
origin (or exact port-59090 loopback during development); it is not exposed as
a browser origin. Upload and read capabilities returned to the API must have
the exact configured public HTTPS origin, so changing the control path cannot
leak an internal service name to a browser.

1. the API creates an immutable upload declaration through a bearer-authenticated
   service request;
2. the browser receives a short-lived HMAC capability for one exact `PUT` from
   the configured Rockdev origin; and
3. after independent verification, the gateway promotes the original to the
   exact `sha256/<prefix>/<digest>` key and issues short-lived read capabilities.

The accepted direct-upload formats are exactly JPEG, PNG, and WebP. Completion
measures the original byte SHA-256 and size, sniffs the decoded format, rejects
multi-page/animated input and pixel bombs, applies embedded orientation,
converts to sRGB, and hashes a canonical header followed by the exact RGBA8
bytes. The accepted RGBA8 domain is opaque-only: after color conversion every
alpha byte must be `255`, including for formats that carry an alpha channel.
Transparent and semi-transparent pixels fail closed because Drawpile stores
canvas pixels through a premultiplied `QImage`, which cannot round-trip every
unassociated RGBA tuple byte for byte. JPEG, PNG, and WebP signatures and exact
container termination are checked before Sharp sees the bytes; all other
decoder entry points are out of scope. The decoder evidence is a SHA-256 of a
canonical manifest containing the pixel contract, every Sharp/libvips/codec
version, one fixed input/output opaque known-answer vector, the opaque-only
alpha policy, one decoder worker, and the bounded Sharp cache policy.
Startup executes that vector and fails unless both its output and the manifest
digest equal the reviewed release. The immutable runtime-image manifest binds
that behavior to the exact source commit, source tree, build arguments, and
image digest.

Upload authorizations, terminal decoder rejections, and completion evidence are
durable, canonical JSON. Files and newly created prefix directories are
published with file and parent-directory synchronization; startup removes only
strictly owned crash-temporary files. Content-addressed objects are never
overwritten, duplicate byte uploads reuse the first stable object evidence, and
exact retries reverify the object before returning the original completion
receipt. Successful finalization removes the upload authorization and staged
hardlink, so a racing or replayed PUT cannot recreate terminal staging. Object
bytes are rehashed before every read authorization and read.
Secrets and storage paths are environment-contract values; secret files must be
private regular non-symlinks. Capability URLs are short lived, response bodies
are `no-store`, and the Rockdev image element sends no referrer.

## Consequences

The production gateway must run as one non-root instance over a dedicated
mode-0700 persistent root. The API and gateway share only the gateway service
credential; browser capabilities cannot authorize service endpoints. The
Catalog-copy and retention credentials remain separate, least-privilege
authorities even though all three clients share the isolated control network.
No API or retention request depends on public DNS, Cloudflare hairpinning, a
host-gateway mapping, or local TLS termination. The
gateway never autonomously deletes expired staged bytes. Expiry and physical
purge remain separate retained, audited outbox commands with a retention delay
and must be completed and restore-tested before public deployment. Gateway
storage is part of the coordinated cutover snapshot and rollback epoch.
