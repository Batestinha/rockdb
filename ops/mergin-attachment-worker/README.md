# Historical Mergin attachment worker

This worker is the only runtime allowed to claim migration-026 attachment
imports. It re-fetches an exact pinned Mergin CE 2025.7.3 project version,
derives byte and decoded-image evidence locally, and publishes the unmodified
bytes through the existing `MERGIN_IMPORT` source-image gateway authority.

The database login must be exactly `topomare_mergin_attachment_worker`. It has
no table, column, sequence, ownership, membership, inheritance, or cross-schema
access. Its seven-function allowlist is checked on every process start by
`rockdev.assert_mergin_attachment_worker_access()`.

Runtime configuration uses three distinct owner-only regular files, opened
with `O_NOFOLLOW`: the worker database URL, the dedicated CE historical-reader
credential JSON, and the `MERGIN_IMPORT` gateway token. The loader rejects
shared inodes, equal credential values, the normal reconciler database role,
the normal reconciler CE credential, and a gateway origin equal to the CE
origin. Secrets are never accepted directly in environment variables.

Provisioning expects an owner-only session to create a one-row temporary table
named `pg_temp.mergin_attachment_worker_password_input`, stream the new opaque
password into it over stdin, and then run `provision-database-access.sql`.
Never pass the password in a command argument or psql variable. Emergency
revocation uses `revoke-database-access.sql`; it removes access, clears the
password, sets `NOLOGIN`, and terminates sessions.

The receipt bind and completion are deliberately separate database commits.
A crash after publishing can only replay the same gateway request ID. A crash
after receipt binding retains the exact receipt, and a later lease rechecks the
source event/row/path binding before creating the protected photo.

Keep the attachment byte and pixel limits at or below the deployed media
gateway's source-write limits; the production defaults match the gateway
defaults of 25,000,000 bytes and 20,000,000 pixels.
