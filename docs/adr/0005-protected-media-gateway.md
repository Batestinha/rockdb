# ADR 0005: protected-media gateway

## Status

Accepted as a deployment candidate; not yet deployed.

## Decision

Rockdev API processes never receive protected image bytes. A separate,
single-instance media gateway owns one private filesystem root and implements
three boundaries:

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
bytes. The decoder evidence is a SHA-256 of a canonical manifest containing the
pixel contract and every Sharp/libvips/codec version. Startup fails unless that
digest equals the reviewed release value.

Upload authorizations and completion evidence are durable, canonical JSON.
Files are written with exclusive atomic publication, content-addressed objects
are never overwritten, and exact retries return the original completion
receipt. Object bytes are rehashed before every read authorization and read.
Secrets and storage paths are environment-contract values; secret files must be
private regular non-symlinks. Capability URLs are short lived, response bodies
are `no-store`, and the Rockdev image element sends no referrer.

## Consequences

The production gateway must run as one non-root instance over a dedicated
mode-0700 persistent root. The API and gateway share only the gateway service
credential; browser capabilities cannot authorize service endpoints. The
physical-purge worker remains a separate audited outbox consumer and must be
completed and restore-tested before public deployment. Gateway storage is part
of the coordinated cutover snapshot and rollback epoch.
