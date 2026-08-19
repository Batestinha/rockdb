# Protected-media retention worker

This service is the only runtime allowed to execute reviewed physical-media
cleanup. It consumes approved database claims and calls the protected-media
gateway with a separate retention service token. The gateway never scans or
expires storage autonomously.

Provision or rotate the dedicated login with
`scripts/provision-database-access.sh`. Set only these file-path variables; the
secrets themselves must never be environment variables or command arguments:

```text
TOPOMARE_MEDIA_RETENTION_ADMIN_DATABASE_URL_FILE=/absolute/mode-0600/owner-url
TOPOMARE_MEDIA_RETENTION_DATABASE_PASSWORD_FILE=/absolute/mode-0600/worker-password
```

Both files must be regular, owner-only, non-symlink files. The wrapper opens
them with `O_NOFOLLOW`, moves the owner password into a protected `pgpass` file
descriptor, and streams the worker password through fixed stdin `COPY` into a
temporary table. Provisioning creates or rotates
`topomare_media_retention_worker` as `LOGIN NOINHERIT` with no elevated
attributes, memberships, ownership, table, column, or sequence privileges. Its
only function allowlist is startup self-check, claim, fail, and complete.
Rotation terminates existing worker sessions.

The worker refuses to claim anything until
`rockdev.assert_media_retention_worker_access()` confirms the exact database,
session role, role attributes, ownership, membership, and privilege allowlist.
Its runtime database URL must name the exact role and `/topomare` database, use
the internal `database:5432` endpoint with no query or fragment, and live in a
different private inode from the gateway retention token. The isolated backend
network is the trust boundary; the stock PostGIS service is not configured for
TLS, so adding `sslmode` would make the worker unavailable rather than improve
transport security. The media gateway control origin is likewise pinned to
`http://media-gateway:59090` on the separate internal `media-control` network.
Only the API, gateway, and this worker join that network; this worker has no
egress attachment. The control origin is not the public capability origin and
must never be replaced with a public-DNS or host-gateway route. The lease must
exceed the HTTP timeout by at least 30 seconds. Never reuse the API runtime
database URL or the gateway API token.

Cleanup starts in `REQUESTED`. A named active user with `rockdev.admin` must
review it through `rockdev.review_media_cleanup_request`; approval starts a new
retention interval, so time elapsed before review does not shorten retention.
The worker can claim only after `not_before` and can mutate state only through
the three security-definer state functions. The gateway does not scan storage,
expire objects, or delete on its own; it accepts only an exact leased request
from this worker.

Example review from an operator-only psql session (place values in psql
variables; do not put credentials on the command line):

```sql
SELECT rockdev.review_media_cleanup_request(
  :'cleanup_request_id'::uuid,
  :'reviewer_user_id'::uuid,
  true,
  :'review_reason',
  interval '30 days'
);
```

An independent Rockdev administrator can deliberately cancel an approved
request before its first claim:

```sql
SELECT rockdev.cancel_media_cleanup_request(
  :'cleanup_request_id'::uuid,
  :'operator_user_id'::uuid,
  :'cancellation_reason'
);
```

Once any claim exists, cancellation is refused because a gateway preparation
may exist. Operators must preserve the evidence and reconcile it instead.

Back up and restore the Postgres ledger and the whole gateway data root as one
coordinated epoch. Cleanup preparations and receipts are retained evidence and
must never be pruned independently. A gateway success followed by a database
outage is recovered by lease expiry and exact receipt replay; operators must
not mark the row completed manually.

Emergency revocation uses `scripts/revoke-database-access.sh` with the same
admin URL file. It removes all privileges and memberships, sets `NOLOGIN`,
clears the password, and terminates active sessions. Restore access only by
running the provision/rotation path with a new password.

The disposable role gate is
`scripts/tests/database-role-test.sh`. It verifies creation, drift detection,
rotation, revocation, session termination, `O_NOFOLLOW` handling, and that
credentials are absent from process arguments, `pg_stat_activity`, and
PostgreSQL statement logs.
