# Mergin production operations

These are release instructions, not commands to run against live state from a
development session. Replace every example and obtain an approved release
epoch before performing a state-changing step.

## Preconditions

- `scripts/validate.sh`, the database migration tests, API typecheck/unit and
  integration suites, worker image smoke, and the disposable CE acceptance
  exercise all pass from the same commit.
- The reviewed HTTPS gateway routes the configured public Mergin origin only to
  `127.0.0.1:$MERGIN_HTTP_LOOPBACK_PORT` and preserves the required Mergin API
  methods and bodies.
- The dedicated `topomare_mergin_worker` database login can read only the IAM
  and Rockdev rows needed for registered-project reconciliation and can mutate
  only intake, quarantine, accepted-observation, outbox, audit, and poll
  evidence. It cannot read promotion snapshots, mutate Catalog or IAM, or
  execute the sealed Rockdev-to-Catalog submission function.
- A dedicated CE reader account exists with only the project access needed for
  registered projects. Its JSON secret contains exactly `login` and
  `password`. Mergin usernames are linked to opaque Topomare user IDs before
  authored versions are consumed.
- The production QGIS project uses exactly `rockdev-field-v1` and has completed
  supported desktop and mobile/offline acceptance.

## First initialization

Never run `init-db` against an existing or ambiguous database. Resolve and
inspect the exact bind directories first. The production validator refuses
broad paths and symlinks but cannot decide whether an existing database is safe
to initialize.

With a confirmed new target, the intended order is:

```bash
docker compose --env-file ops/mergin-production/.env \
  -f ops/mergin-production/compose.yaml up -d database redis
docker compose --env-file ops/mergin-production/.env \
  -f ops/mergin-production/compose.yaml --profile operator run --rm init-db
docker compose --env-file ops/mergin-production/.env \
  -f ops/mergin-production/compose.yaml up -d server celery-worker celery-beat
```

Account and project provisioning is deliberately a separate, audited operator
step. This milestone does not automate deletion, rename, shared accounts, or
credential fallback.

## Enabling intake

Before enabling polling, query the registered project and record its immutable
local ID, provider namespace, upstream UUID, path, schema version, registrar,
enabled state, and current cursor. Confirm the current upstream path resolves
to that UUID. Start exactly one release of the worker:

```bash
docker compose --env-file ops/mergin-production/.env \
  -f ops/mergin-production/compose.yaml --profile polling up -d intake-worker
```

Observe `rockdev.mergin_poll_attempts`, `rockdev.intake_batches`,
`rockdev.quarantined_changes`, and audit/outbox records. A failed attempt must
retain the cursor, set `retry_not_before`, and never be worked around by
editing the database. Disable the immutable project registration to stop new
intake while preserving evidence.

## Recovery

- `UP_TO_DATE` means the exact next version does not yet exist.
- `APPLIED_WITH_QUARANTINE` advances the sequential cursor but requires curator
  review of the retained feature evidence; it is not a worker failure.
- `FAILED` never advances the cursor. Fix the external cause, retain the failed
  attempt, and allow a later cycle after `retry_not_before`.
- An unfinished attempt with an exact finalized intake batch is finalized from
  that batch on the next worker lock. An unfinished attempt without a batch is
  sealed as `orphaned_poll_attempt` and retried after backoff.
- Project UUID mismatch, version gaps, author-link failure, schema drift,
  missing GeoDiff, changed replay, or hash mismatch are fail-closed incidents.
  Do not rebind a registration or synthesize a replacement version.

## Backup and restore gate

A release backup must cover one coordinated epoch containing the Mergin
PostgreSQL database, `/data` project history, Redis persistence, the Topomare
database, and release configuration/digests. Put Mergin into the reviewed
maintenance procedure, quiesce writers and workers, take storage-level
snapshots plus logical database exports, and record checksums and timestamps.

Restore only into disposable isolated infrastructure first. Prove:

- the Mergin project UUID and every historical manifest are unchanged;
- an old `rockdev.gpkg` and native GeoDiff reproduce the same extractor output;
- the Topomare Mergin cursor and last intake batch agree;
- an exact replay returns the same batch and changed replay fails; and
- no service connects to production during the rehearsal.

The disposable tooling is implemented below; repeating the full coordinated
epoch against the reviewed production release remains a deployment gate.
Rollback is a coordinated release-and-snapshot restore, never a dual-write or
legacy intake path.

The offline disposable implementation is exercised with:

```bash
MERGIN_ACCEPTANCE_BACKUP_RESTORE_REHEARSAL=1 ops/mergin-acceptance/run.sh
```

It is the executable minimum for quiescence, artifact checksums, empty-target
restore, and historical byte verification. Production evidence must additionally
bind the Topomare database and protected configuration from the same maintenance
epoch; the disposable result must never be substituted for the production
snapshot.
