# Catalog media reconciliation and reversible quarantine

This directory implements a private, quiesced, one-shot inventory and
reconciliation operation. It does **not** currently authorize production
cutover. The bundle and final APPLY receipt deliberately contain
`BLOCKED_RESTORE_EXECUTOR_REQUIRED`, and `--verify-restore` always fails closed
until a bounded, artifact-consuming restore runner and receipt are implemented
and reviewed.

Keep the public protected-media gateway closed. Do not run PLAN or APPLY on the
live host while the restore gate is blocked.

## What PLAN proves

PLAN scans the complete protected, source-image, Catalog, and existing
`catalog-quarantine` trees. It rejects symlinks, unexpected paths, wrong
owners/modes/link counts, oversize objects, and non-canonical directory or CAS
layouts. It hashes every file and independently decodes every protected,
source, Catalog, and quarantined image with the release-pinned decoder.

The database comparison runs both ways. It checks protected blobs/photos and
submissions; upload intents and finalized/rejected/cleanup evidence; Mergin
imports and promotion outcomes; Drawpile bundles, artifacts, source requests,
receipts, manifests, and line mappings; Catalog copy requests, receipts,
assets, and verifications; and all existing reconciliation runs, events, and
quarantine objects. Every Catalog asset must have an exact verification row.
Every zero-reference Catalog CAS object is planned for reversible quarantine,
including a verified but otherwise unbound object (`UNBOUND_DISCOVERED`).

The database data manifest covers deterministic table rows and exact sequence
state. A separate structure fingerprint covers schema objects, extensions,
database/schema/object ACLs, and exact `topomare_*` runtime-role state. The
backup artifacts themselves are opened with `O_NOFOLLOW` and checked for exact
owner, mode, link count, size, and digest.

## Non-negotiable execution boundary

Never invoke the TypeScript CLI or `docker compose run` directly. Use only the
root-owned host helpers in this directory. They require a clean checkout and a
digest-pinned
`ghcr.io/batestinha/topomare-operator@sha256:<digest>` image, use `docker
compose create --no-build --pull never`, inspect the stopped one-shot, and then
start/attach that exact container ID.

The launcher rejects extra or parent-substituted mounts, extra networks,
unexpected environment, ports, devices, DNS, host namespaces, privilege,
capabilities, security options, writable rootfs, wrong resource limits, or an
unexpected working directory. Every bind path must also be ancestry-disjoint
after resolving bind aliases and nested submounts through Linux mountinfo; the
launcher checks host sources and the runner independently checks container
destinations. It also snapshots every bind-source inode and rechecks the
snapshots immediately before create and start.

Engine-wide closure is checked twice at every boundary. No unreviewed running
container may hold an overlapping media/backup/evidence mount, and membership
of the exact internal database network must equal the reviewed allowlist (plus
only the stopped one-shot while it exists).

The process runs only as the existing media owner, UID:GID `10002:10002`.
Do not chown media bytes and do not use the generic operator UID `10001`. Input
directories are canonical, non-symlink, mode `0700`; input files are mode
`0600`, single-link, and privately owned. The runner release manifest is kept
in a separately mounted root-owned directory, outside the runner-writable
evidence tree.

The final APPLY receipt has its own canonical mode-`0700` directory. Its bind
source, destination ancestry, and inode must be distinct from the media root,
the plan/attestation evidence tree, and every other bind. That directory is
mounted read-only for PLAN, CAPTURE_EMPTY, and RESTORE_VERIFY, and read-write
only for APPLY. APPLY keeps the reviewed plan/evidence tree read-only.

`TOPOMARE_RECONCILIATION_CONFIG_FILE` names the operation-specific config.
For RESTORE_VERIFY it must name the restored config, while
`TOPOMARE_RECONCILIATION_ORIGINAL_CONFIG_FILE` names a distinct original PLAN
config file; mounting one host file at both destinations is rejected as an
alias.

## Exact writer closure and stopped epoch

The reviewed writer set is closed and contains exactly:

- Central API
- media gateway
- Mergin intake worker
- Mergin attachment worker
- Drawpile command agent/provision processor
- Drawpile export writer
- media-retention worker

A deferred writer is represented as `ABSENT`; a deployed writer must be one
exact stopped container. Receipts bind container/image IDs, restart count,
started/finished timestamps, exit/OOM/dead state, deployment ID, and the
engine-wide closure hash. The launcher re-inspects all writers and engine
closure immediately before starting the one-shot.

PLAN uses this acyclic evidence chain:

1. Capture an exclusive INITIAL receipt from live Docker inspections.
2. While the same writers remain stopped, create the full Central database
   backup and filesystem-consistent media backup.
3. Write canonical manifests that bind the INITIAL receipt SHA, PLAN config
   SHA, one shared backup epoch, absolute artifact path, size, and digest.
4. Capture an exclusive FINAL receipt that re-inspects the unchanged runtimes
   and closure and binds both backup-manifest hashes.

For example, from this directory, substituting exact absolute files, UUID, and
reviewer identity:

```sh
sudo node ./capture-quiescence.mjs \
  INITIAL PLAN /absolute/plan-config.json RUN_UUID - - \
  /absolute/plan-initial-quiescence.json REVIEWER

# Create both backups and their canonical manifests here.

sudo node ./capture-quiescence.mjs \
  FINAL PLAN /absolute/plan-config.json RUN_UUID - \
  /absolute/plan-initial-quiescence.json \
  /absolute/plan-final-quiescence.json REVIEWER
```

INITIAL and FINAL receipts are short-lived and exclusive; do not reuse paths
or backdate evidence. APPLY uses fresh operation-specific INITIAL/FINAL
receipts while binding the exact reviewed PLAN backup artifacts and unchanged
writer identities.

## Dedicated database role

The one-shot uses `topomare_media_reconciler` against the exact internal
`topomare` endpoint. Provision it with a new opaque credential and a canonical
UTC expiry 15 minutes to 8 hours in the future:

```sh
TOPOMARE_RECONCILIATION_OWNER_DATABASE_URL_FILE=/root/private/owner-url \
TOPOMARE_RECONCILIATION_DATABASE_PASSWORD_FILE=/root/private/reconciler-password \
TOPOMARE_RECONCILIATION_DATABASE_EXPIRY_FILE=/root/private/reconciler-expiry \
  sudo -E ./provision-database-access.sh
```

Provisioning converges current-table/current-sequence read access plus only the
three migration-029 append/check functions and `public.digest(bytea,text)`.
It grants no default privileges. It then checks *effective* privileges,
including privileges inherited through PUBLIC: no TEMP, schema CREATE, DDL,
general DML, sequence mutation, or non-extension application-function
execution outside the three exact functions is allowed. PostgreSQL extensions
installed in `public` retain their existing PUBLIC EXECUTE ACLs (and PostGIS
may retain benign PUBLIC SELECT data); those inherited global privileges are
audited as extension-owned rather than falsely claimed absent. The provisioner
intentionally does not change unrelated PUBLIC or default ACLs; an unsafe or
non-extension PUBLIC baseline blocks the operation.

After the attempt, retire the role and remove the one-shot credential:

```sh
TOPOMARE_RECONCILIATION_OWNER_DATABASE_URL_FILE=/root/private/owner-url \
TOPOMARE_RECONCILIATION_DATABASE_PASSWORD_FILE=/root/private/reconciler-password \
TOPOMARE_RECONCILIATION_DATABASE_EXPIRY_FILE=/root/private/reconciler-expiry \
  sudo -E ./retire-database-access.sh
```

Retirement sets `NOLOGIN`, clears the password/settings/memberships, revokes
all direct access, and checks that no effective mutation or non-extension
application-function access remains. Benign inherited PUBLIC extension access
may remain but is unusable by the retired `NOLOGIN` role and is still checked
to come from PUBLIC rather than a hidden direct grant. The SQL emits the exact
sorted inherited-PUBLIC inventory; retain that command output with the run
evidence. The wrapper then destroys the credential and expiry files. Preserve
the evidence before retiring; never put the owner credential in the one-shot
container.

## Prepare and run PLAN

Start with `.env.example`, `config.example.json`, the backup-manifest examples,
and `quiescence-receipt.example.json`. Examples contain placeholders and are
not authorization artifacts. `expectedWriterRuntimes`,
`expectedDatabaseNetworkMembers`, and `expectedRunnerMounts` must be complete,
exact, unique, and byte-sorted where required.

After the stopped-epoch evidence and backups exist, create the separately
reviewed release manifest from the clean checkout:

```sh
sudo node ./prepare-runner-release.mjs \
  PLAN /absolute/plan.env /absolute/root-reviewed/runner-release-plan.json \
  I_ACKNOWLEDGE_THIS_ONLY_CREATES_A_REVIEWABLE_RUNNER_RELEASE_MANIFEST
```

Independently review the output SHA and place that exact value in
`TOPOMARE_RECONCILIATION_RUNNER_RELEASE_MANIFEST_SHA256`, then run:

```sh
sudo node ./attest-and-run.mjs PLAN /absolute/plan.env
```

A `BLOCKED` PLAN is terminal for that attempt. Repair the discrepancy, choose
a new run ID, and issue fresh exclusive evidence. For a `READY` PLAN, review
every finding/candidate and all config, source/tree, image, decoder, backup,
quiescence, closure, release, and attestation hashes. Record the exact
`planSha256` separately. `READY` means the reconciliation plan is internally
consistent; it does not clear the restore or cutover gate.

## APPLY implementation (not production-authorized)

The implemented APPLY path requires the separately supplied reviewed plan
hash, fresh stopped-runtime evidence, a fresh APPLY release manifest and
attestation, and exact original backups/build. It records `REQUESTED` durably.
For the final zero-reference check it holds a SHARE lock on
`catalog.media_assets` in one serializable transaction across the same-device,
no-overwrite hard-link/unlink move and the `MOVED` insert/commit. This prevents
a concurrent Catalog reference from racing the physical move.

Crash recovery accepts only the exact planned source, an exact two-link inode,
or an exact terminal destination. Each `MOVED` event stores canonical physical
evidence including device/inode, owner/mode/link count, digest, and the attempt
quiescence/release/attestation hashes. The exclusive final APPLY receipt binds
the complete sorted evidence set, pre/post manifests, and the actual pre/post
`audit.events.id` sequence states. Rolled-back audit inserts may leave sequence
gaps; only monotonic advancement of that one cache-1, increment-1 sequence is
normalized, while every other row, structure fingerprint, role fingerprint,
and sequence remains exact. A retry may contain
per-object evidence from several valid attempts; the receipt’s
`finalizationRunner*` fields name the attempt that finalized the receipt. That
private receipt is retained as the finalization authority and is never
overwritten. Publication first writes and fsyncs a deterministic pending file,
then atomically hard-links it without replacement to the final name and fsyncs
the directory. Recovery accepts only a partial private pending file, a complete
valid pending receipt with no final, or a final/pending pair that is the same
inode. A pre-existing final or complete pending receipt is checked under the
database lock before any plan/event/media mutation and succeeds only when the
entire current terminal state matches it exactly.

There is no delete or purge command. Protected and source-image bytes are never
candidates. Keep all plans, receipts, attestations, backups, audit rows, and the
quarantine tree.

## Restore and release blocker

`CAPTURE_EMPTY` can attest an empty target, but it is non-authorizing. Manual
database/media restore plus observation cannot prove that the reviewed
artifacts performed the restore. Consequently `RESTORE_VERIFY` currently
throws unconditionally, PLAN/APPLY evidence says
`BLOCKED_RESTORE_EXECUTOR_REQUIRED`, and this runbook provides no production
APPLY or cutover command.

The remaining release requirement is an exact bounded restore executor that:

- starts only from attested empty database and media targets;
- opens the already hash-verified database and media artifacts itself;
- uses pinned database/archive tools and exact reviewed options;
- records tool image, command, artifact hashes, and target identities in an
  exclusive receipt; and
- feeds that receipt into an exact restored data/sequence/structure/ACL/role
  and media-root verification.

Until that code, receipt schema, negative tests, and a private rehearsal pass,
the safe release decision is **BLOCKED**.
