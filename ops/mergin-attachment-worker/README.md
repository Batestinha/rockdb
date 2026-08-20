# Historical Mergin attachment worker

This worker is the only runtime allowed to claim migration-026 attachment
imports. It re-fetches an exact pinned Mergin CE 2025.7.3 project version,
proves the attachment path was added or changed from the exact preceding
snapshot, derives byte and decoded-image evidence locally, and publishes the
unmodified bytes through the existing `MERGIN_IMPORT` source-image gateway
authority. `ADDED` requires the path to be absent at vN-1; `UPDATED` requires a
different prior SHA-1. Unchanged, removed, ambiguous, or byte-identical updates
are quarantined rather than treated as attachment authorship.

The database login must be exactly `topomare_mergin_attachment_worker`. It has
no table, column, sequence, ownership, membership, inheritance, or cross-schema
access. Its ten-function allowlist is exact across the Topomare application
schemas and is checked on every process start by
`rockdev.assert_mergin_attachment_worker_access()`. Installed extensions may
retain ordinary `PUBLIC` privileges in schema `public`, but direct
role-specific ACLs there are forbidden and removed during provisioning.

The production database URL is exactly
`postgresql://topomare_mergin_attachment_worker:PASSWORD@database:5432/topomare`
with no query or fragment. This connection stays on the isolated shared
Topomare Docker network. The stock PostGIS service does not provide TLS, so the
worker deliberately rejects `sslmode` parameters instead of claiming transport
security that the internal database cannot negotiate.

Runtime configuration uses four distinct owner-only regular files, opened
with `O_NOFOLLOW`: the worker database URL, the dedicated CE historical-reader
credential JSON, the source-only `MERGIN_IMPORT` gateway token, and the
independent `MERGIN_PROTECTED_PROMOTION` token. The loader rejects shared
inodes, equal credential values (including equal gateway-authority tokens), the
normal reconciler database role, the normal reconciler CE credential, and a
CE or gateway origin other than the two exact internal control origins.
Historical CE reads use `http://mergin-server:5000` on Mergin's internal
`worker_control` network. Source and promotion calls use
`http://media-gateway:59090` on Central's internal `media-control` network.
The worker has no ordinary/public egress attachment. Secrets are never
accepted directly in environment variables.

Provisioning expects an owner-only session to create a one-row temporary table
named `pg_temp.mergin_attachment_worker_password_input`, stream the new opaque
password into it over stdin, and then run `provision-database-access.sql`.
Never pass the password in a command argument or psql variable. Emergency
revocation uses `revoke-database-access.sql`; it removes access, clears the
password, sets `NOLOGIN`, and terminates sessions.

Source publication, source-receipt binding, protected-promotion intent,
promotion-outcome binding, and resolution are deliberate durable checkpoints.
The staged source binding includes the exact `ADDED`/`UPDATED` classification
and the prior manifest SHA-1 (JSON `null` only for `ADDED`), so both source and
protected promotion receipts transitively authenticate the vN/vN-1 proof.
The initial PUT writes only the append-only source CAS. After the database has
bound that exact source receipt, it records an immutable promotion intent; only
then may the separately authorized promotion route finalize primary protected
storage. The gateway persists either the actual stable protected metadata or
an exact tombstone rejection. Lost responses replay those checkpoints without
CE access or re-decoding. Resolution rechecks the source event/row/path: current
sources become protected photos, while post-intent stale sources retain the
actual blob and, only for a newly orphaned blob, request an independently
reviewed 30-day cleanup. No worker path deletes protected bytes inline.

Keep the attachment byte and pixel limits at or below the deployed media
gateway's source-write limits; the production defaults match the gateway
defaults of 25,000,000 bytes and 20,000,000 pixels.
