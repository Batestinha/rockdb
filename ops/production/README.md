# RockDB production deployment contract

RockDB production is container-only. The production host runs Docker and the
reviewed boot/ingress policy; it does not run Node, npm, TypeScript, nginx,
migrations, reconciliation code, or any RockDB application directly. This
manifest deliberately has no `build:` keys, mutable tags, host ports, host
application commands, or bind-mounted application source.

## Release evidence

Build the five definitions in `../images/` from the exact current source-tree
identity. The tree may contain reviewed tracked and non-ignored untracked
changes; a clean checkout is not required. The build records database, API,
media, web, and operator OCI archives plus their immutable digests and emits a
`runtime-images.env` fragment:

```bash
npm run build:production-release -- \
  --env /absolute/release-build.env --output /absolute/new-release-directory
npm run publish:production-release -- \
  --inventory /absolute/new-release-directory/inventory.json \
  --receipts /absolute/new-receipt-directory
```

Copy the five published digest references into the private production release
environment. Tags are not accepted even when a tag currently resolves to the
same manifest.
When destructive reconciliation is requested, the inspected local operator image ID is supplied by
the separate maintenance environment and must exactly match `operatorImageId` in its config.

Run the standalone deployment validator on the release workstation after all
five images exist locally by their published digests:

```bash
npm run production:validate -- release --env /absolute/path/to/release.env
```

It evaluates the rendered Compose model and real secret/image metadata. It
rejects production builds, host escape hatches, public private-service ports,
missing hardening, mutable image references, and documentation-only registries.
It deliberately does not inspect documentation prose, Git cleanliness,
historical evidence inventories, or backup receipts.

The source contract is complete when its automated build, typecheck, tests, migrations, and policy
validation pass. Deployment still supplies real immutable image digests; missing registry artifacts
are deployment inputs, not a repository acceptance blocker.

## Required host-owned state

Before launch, provision the exact external resources named in the reviewed
release environment:

- a RockDB-owned PostgreSQL volume and catalog-media volume;
- the exact shared provider network `topomare-providers-v1`; RockDB Compose
  creates its own internal application, database, and web-isolation networks;
- a RockDB-private web-isolation network; Platform reaches neither Docker
  network and consumes only the loopback publications;
- one append-only catalog-media volume whose root is mode `0700` and owned by
  UID:GID `62011:62011` before media starts;
- distinct bootstrap, migrator, read, write/publisher, and reconciliation
  PostgreSQL password files plus role-specific database URL files;
- one dedicated Platform OIDC client-secret file and four provider/media
  bearer-token files. The API and media copies of the
  catalog-copy credential contain the same reviewed value but are separate
  files owned by UID 62006 and UID 62011 respectively; all other values are
  distinct.

The Platform service secret belongs only to the dedicated
`topomare-rockdb-api-service` confidential client. The API obtains short-lived
client-credentials JWTs from the canonical issuer, validates their sole
`topomare-api` audience and exact authorized party, caches them only until the
early-refresh boundary, and never persists them. A token endpoint failure
fails authorization closed; there is no static production token fallback.

Every secret path must be absolute, non-symlink, single-line, at most 4096
bytes, mode `0400`, and owned by the numeric UID that consumes it. Compose
file-backed secrets retain host file ownership/mode on deployments that use
bind-backed local secrets; verify the effective in-container metadata before
cutover. Do not substitute environment values if a Compose implementation
cannot preserve the required file boundary.

RockDB is self-contained: its database image initializes a new verified-empty
volume, installs the required extensions, creates the three NOLOGIN group roles
and their separate LOGIN roles, and then marks the volume as RockDB-owned. It
refuses a foreign or partially initialized PostgreSQL volume. The migrator is
the only application login with schema ownership; steady services receive no
DDL privileges. Migration still verifies the complete role and grant shape.

## Launch order

Use Docker Compose with both `--env-file /absolute/reviewed/release.env` and
`-f /absolute/checkout/ops/production/compose.yaml` on every invocation. First
pull each of the five exact `@sha256` references using Docker and confirm the
local image IDs/repository digests against the release evidence. The manifest
uses `pull_policy: never`, so a normal start cannot silently replace an
attested image.

Create the two external volumes and provider network, then start only
`database` and wait for health. Execute exactly one migration container through
the `migration` profile.
Its command applies append-only migrations under the RockDB advisory lock and
immediately verifies the complete immutable migration ledger. A successful
zero exit is required before starting or replacing `media`, `api`, and `web`.
Start only those three steady-state services; operator profiles are never part
of a normal `up`.

Platform is the sole external ingress. RockDB publishes only two loopback listeners for it:

- the catalog web origin to `127.0.0.1:$ROCKDB_WEB_LOOPBACK_PORT`;
- remaining `/api/*` to `127.0.0.1:$ROCKDB_API_LOOPBACK_PORT`, stripping the `/api` prefix;
- `/platform-api/*` and the exact `/api/v1/auth/callback` to the Platform-owned
  browser/session API, with their documented prefixes stripped.

The API advertises `rockdb-api` only on the provider network for Rockingest's
private HTTP boundary. No Platform container joins a RockDB network; never route
by the Compose-local names `api` or `web` across the Platform boundary.

Do not expose the media copy service, PostgreSQL, provider network, or internal
RockDB service network publicly. The ingress must preserve the browser Origin
header and the Platform credential/CSRF evidence expected by RockDB.

## Coordinated backup and restore

`compose.backup.yaml` adds four named one-shot profiles. It reuses the reviewed
database image, contains no host application command, and writes database and
media archives to two RockDB-owned external backup volumes. Validate the
overlay before use:

```bash
npm run production:backup:validate -- release \
  --env /absolute/reviewed/release.env \
  --backup-env /absolute/reviewed/backup.env
```

Provision both backup-volume roots mode `0700`, owned respectively by UID 999
and UID 62011. Choose a fresh lowercase UUIDv4 as `ROCKDB_BACKUP_EPOCH_ID`.
Stop `api` and `media`, confirm no migration or reconciliation one-shot is
running, and keep them stopped through both commands. Leave only `database`
running, then execute the two copies sequentially:

```bash
docker compose --env-file /absolute/reviewed/release.env \
  --env-file /absolute/reviewed/backup.env \
  -f ops/production/compose.yaml -f ops/production/compose.backup.yaml \
  --profile backup-database run --rm --no-deps backup-database
docker compose --env-file /absolute/reviewed/release.env \
  --env-file /absolute/reviewed/backup.env \
  -f ops/production/compose.yaml -f ops/production/compose.backup.yaml \
  --profile backup-media run --rm backup-media
```

Each service refuses to overwrite an epoch and emits an archive, SHA-256 file,
and small manifest. Require both manifests to name the same epoch before
restarting writers. Copy the backup volumes to the host's separate retention
target after the one-shots complete.

A restore never targets the failed volumes. Stop every RockDB container,
preserve those volumes, configure a newly created database volume and an empty
catalog-media volume, then start only `database`. Its initialization marker and
role bootstrap must complete before running `restore-database`, followed by
`restore-media`, one at a time. The restore verifies both archive digests,
refuses a database that already has RockDB's migration ledger, and refuses a
non-empty media target. Run the migration verifier and rebuilt-container smoke
checks before starting `media`, `api`, or `web` and before reopening ingress.

The disposable rebuilt-image tests exercise both the initialization boundary
and a complete source-to-replacement-volume restore without using live state:

```bash
npm run test:database-container
npm run test:backup-restore-container
```

## Queued catalog media copies

The continuously available `media` gateway has a 256 MiB budget. Its existing
copy route persists each immutable request and returns a completed receipt only
after checking its request binding and the retained object's SHA-256 using a
64 KiB streaming buffer. It never fetches source images or decodes catalog
pixels. The API submits photo/export requests concurrently and polls the
internal `503 {"error":"catalog_copy_pending"}` response within its existing
copy timeout. Public successful media-import responses remain 201/200 with the
same schema; unavailable or deferred work retains the existing 503 response.

Platform's host dispatcher submits the fixed `rockdb-media-copy` job through
the global heavy-work queue. Only that admitted, digest-pinned 2 GiB one-shot
fetches, decodes, and stores source images. Do not invoke its Compose service
directly. A batch processes at most 100 eligible requests and continues after
individual failures. Requests and completed receipts remain immutable.

The dispatcher reads `catalog/copy-requests/<request-id>.json` beneath the
profile's catalog-media root. A matching `copy-receipts/<request-id>.json`
means completion. Otherwise the lexicographically latest
`copy-attempts/<request-id>/<8-digit-attempt>.json` controls eligibility. These
append-only, canonical JSON records (one trailing LF, at most 8192 bytes) use
`topomare.rockdb.media-copy-attempt.v1` and bind `requestId`, `requestSha256`,
`attempt`, `attemptedAt`, `status`, `retryAfter`, and `errorCode`. The digest
covers the canonical request JSON without its trailing LF. Files are 0600 and
directories 0700, owned by the reserved media identity (62011).

`retryable_failure` records have a future ISO `retryAfter`, starting at 30
seconds and doubling to a one-hour cap. `terminal_failure` records have a null
retry time and require operator investigation; never overwrite retained
requests, receipts, or attempts to force a retry. A new host queue request ID
is used for each eligible batch. Startup leaves `.tmp-<UUID>` files untouched
because another process may still be committing them; cleanup requires
quiesced, reviewed reconciliation.

The reviewed digest-pinned Node runtime base must provide `/usr/bin/flock`;
media and operator image builds check this capability. The worker holds a
shared kernel lock on `.media-reconciliation.lock` in the private media root.
Reconciliation APPLY holds the exclusive lock and fails if a copy is active,
so a copy that outlives an HTTP timeout cannot race catalog quarantine. These
locks release automatically when their containers stop.

## Optional reconciliation one-shots

Reconciliation is not a core startup dependency. It is added only with
`compose.reconciliation.yaml` and `.env.reconciliation.example`; that overlay owns the reconciliation
credential, config, run/plan bindings, and evidence volume. Validate and invoke it with both files:

```bash
# Reconciliation has its own narrow configuration and operator checks. The
# core deployment validator remains scoped to the core release environment.
docker compose --env-file /absolute/release.env --env-file /absolute/reconciliation.env \
  -f ops/production/compose.yaml -f ops/production/compose.reconciliation.yaml \
  --profile reconciliation-plan run --rm reconciliation-plan
```

PLAN and APPLY remain deliberately separate profiles. PLAN mounts catalog media
read-only and writes a review bundle to the evidence volume. APPLY is the only
profile with write access to catalog media and requires the independently
reviewed plan SHA-256. Never start both profiles together, and never use a
generic profile-wide `up`; create/run exactly one named one-shot.
The canonical config must name the evidence file
`plan-<run-id>.json`; PLAN uses exclusive creation and refuses a reused or
run-mismatched path, so every attempt retains distinct evidence.

The profile boundary does not itself authorize deletion. The operator must
fail closed unless its release-specific backup, quiescence, provenance,
zero-reference, quarantine-retention, and restore gates are satisfied. APPLY
may move an object only to audited reversible quarantine. Physical purge is a
later retention operation and is not provided by this Compose file.

## Rollback and cutover

Rollback restores one coordinated database/catalog-media snapshot epoch and
the previous complete digest set. It never starts old and new RockDB writers
together and never uses a host runtime as fallback. Operators should require image, secret metadata,
database migration/role, provider, backup/restore, health, and rebuilt-container smoke checks for an
actual cutover; these operational checks do not leave the repository permanently incomplete.

### Installed signed local-registry image references

The normal deployment validator understands digest-pinned images from the
installed 169.254.74.1:5055/topomare/ release registry. A local repository
must identify the exact image role: canonical rockdb-<role> or a bounded
release-name prefix ending in that same role. The pre-existing canonical RockDB loopback address remains accepted for the same role.

Authenticate the Platform-signed release set and verify the release/environment
digest before supplying a release environment. The application validator
checks image reference syntax and equality between each rendered local service
image and its exact environment role, including dormant roles, and continues
to enforce the rest of the deployment boundary. This check is not a replacement
for Platform signature/source verification. No floating tags, alternate local
registry/namespace, another application or image role, or silently substituted
digest is admitted.

A validator source change has its own source-tree identity. Re-run the normal
hosted reader qualification and obtain the artifacts with matching image/source
labels; never relabel a prior qualification. Retain the previous signed release
set and its immutable images and use the normal signed rollback if activation
is unsuccessful.

The Catalog production Compose API always supplies the documented
`topomare-api` audience. Deployment validates this rendered value (and
rejects a conflicting optional host environment entry), rather than requiring
a redundant copy in the host environment. The installed historical versioned
climbing/geography CA path is admitted alongside the previous canonical path,
but still requires a direct root:root 0444 single-link file and preservation of
the pre-existing Rockingest CA certificate set. A CA file owned by the running
API identity is not valid. Reprovision byte-for-byte without adding trust,
keep a protected restore receipt, and don't change the active bundle's
certificate set during a reader release.
