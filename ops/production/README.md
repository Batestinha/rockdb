# RockDB production deployment contract

RockDB production is container-only. The production host runs Docker and the
reviewed boot/ingress policy; it does not run Node, npm, TypeScript, nginx,
migrations, reconciliation code, or any RockDB application directly. This
manifest deliberately has no `build:` keys, mutable tags, host ports, host
application commands, or bind-mounted application source.

## Release evidence

Release CI builds the four definitions in `../images/` with digest-pinned Node
and nginx base-image arguments. It records the resulting API, media, web, and
operator repository digests plus the source commit, lockfile digest, migration
set digest, decoder digest, build provenance, and vulnerability-policy result.
The four final references go into a private release environment file; tags are
not accepted even when a tag happens to point at the same manifest.
The inspected local operator image ID is recorded separately and must exactly
match both `ROCKDB_OPERATOR_IMAGE_ID` and `operatorImageId` in the reviewed
canonical reconciliation config.

Run `validate.mjs /absolute/path/to/release.env` in CI or on the release
workstation. With no argument it validates repository policy and the
documentation-only `.env.example`; that weaker mode is not release evidence.
The validator rejects production builds, host escape hatches, plaintext
credentials, missing hardening, mutable image references, placeholder release
digests, and accidental use of `registry.invalid`.

No image was built or published merely by adding this contract. A deployment
is blocked until all four reviewed image digests exist in the authorized
registry and those exact manifests have been pulled and inspected on the
target architecture.

## Required host-owned state

Before launch, provision the exact external resources named in the reviewed
release environment:

- an internal RockDB service network;
- private database and cross-domain provider networks;
- an ingress network shared only with the reviewed reverse proxy;
- one append-only catalog-media volume whose root is mode `0700` and owned by
  UID:GID `10002:10002` before either media or reconciliation starts;
- one reconciliation-evidence volume whose root is mode `0700` and owned by
  `10002:10002`;
- distinct read, write, migrator, and reconciliation PostgreSQL credentials;
- one dedicated Platform OIDC client-secret file and four provider/media
  bearer-token files. The API and media copies of the
  catalog-copy credential contain the same reviewed value but are separate
  files owned by UID 10001 and UID 10002 respectively; all other values are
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

The database is external to this stack. Before migration, a database
administrator must provision the three `rockdb_api_read`, `rockdb_api_write`,
and `rockdb_reconciliation` NOLOGIN group roles with no superuser, database,
role, replication, or row-security-bypass attributes. Migration fails closed
if they are absent or unsafe; it does not require cluster-wide `CREATEROLE`.
The administrator then provisions API read, API write/publisher, and
reconciliation LOGIN roles, grants each exactly its matching group role, and
puts those credentials in their corresponding secret files. The separately
provisioned migrator LOGIN must be the only
credential with the ownership/DDL rights required to apply migrations and must
not be used by a steady-state service. The API does not receive DDL privileges,
and the reconciliation login receives only its explicit ledger functions and
reads through its group membership.

## Launch order

Use Docker Compose with both `--env-file /absolute/reviewed/release.env` and
`-f /absolute/checkout/ops/production/compose.yaml` on every invocation. First
pull each of the four exact `@sha256` references using Docker and confirm the
local image IDs/repository digests against the release evidence. The manifest
uses `pull_policy: never`, so a normal start cannot silently replace an
attested image.

Then execute exactly one migration container through the `migration` profile.
Its command applies append-only migrations under the RockDB advisory lock and
immediately verifies the complete immutable migration ledger. A successful
zero exit is required before starting or replacing `media`, `api`, and `web`.
Start only those three steady-state services; operator profiles are never part
of a normal `up`.

The external ingress must terminate TLS and route:

- the catalog web origin to `web:8080`;
- `/api/*` to `api:3200`, stripping the `/api` prefix;
- `/platform-api/*` to the Platform-owned browser/session API.

Do not expose the media copy service, PostgreSQL, provider network, or internal
RockDB service network publicly. The ingress must preserve the browser Origin
header and the Platform credential/CSRF evidence expected by RockDB.

## Reconciliation one-shots

PLAN and APPLY are deliberately separate profiles. PLAN mounts catalog media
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

## Rollback and cutover gate

Rollback restores one coordinated database/catalog-media snapshot epoch and
the previous complete digest set. It never starts old and new RockDB writers
together and never uses a host runtime as fallback. Cutover remains blocked if
any image, secret metadata, database migration/role check, provider contract,
backup/restore proof, health check, or rebuilt-container smoke test is missing.
