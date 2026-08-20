# Mergin production operations

These are release instructions, not commands to run against live state from a
development session. Replace every example and obtain an approved release
epoch before performing a state-changing step.

## Preconditions

- `scripts/validate.sh`, the database migration tests, API typecheck/unit and
  integration suites, worker image smoke, and the disposable CE acceptance
  exercise all pass from the same commit.
- The reviewed HTTPS gateway routes the exact public Mergin origin
  `https://rockdevmap.topomare.de` only to
  `127.0.0.1:$MERGIN_HTTP_LOOPBACK_PORT` and preserves the required Mergin API
  methods and bodies. Rockdev's configured link is exactly
  `https://rockdevmap.topomare.de/projects/topomare/rockdev`.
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
- Attachment-verification migration 026 is applied and the reviewed worker can
  derive authoritative SHA-256, byte size, media type, width, and height from
  exact historical attachment bytes. Provision its dedicated database role
  through `../mergin-attachment-worker`, and provide database, historical CE
  reader, source-only `MERGIN_IMPORT`, and protected-promotion token files with
  distinct inodes and values.
- The external-by-name networks `topomare-platform_backend` and
  `topomare-platform_media-control` already exist and remain Docker-internal.
  The latter contains the exact reviewed Central `media-gateway` service. The
  Mergin release creates only its own internal `worker_control` network; neither
  worker has an ordinary/public egress attachment. Inspect and retain the full
  `docker network inspect` documents before starting a worker profile.

The two disposable reports are commit-scoped release inputs, not evergreen
certificates. Create both from the final clean release commit and retain them
outside the checkout at new mode-`0600` paths:

```bash
umask 077
release_commit="$(git rev-parse --verify HEAD)"
MERGIN_ACCEPTANCE_BACKUP_RESTORE_REHEARSAL=1 \
MERGIN_ACCEPTANCE_REPORT_PATH="/approved/evidence/mergin-native-${release_commit}.json" \
  ops/mergin-acceptance/run.sh
TOPOMARE_MERGIN_GATE_POSTGIS_IMAGE='postgis/postgis:16-3.4@sha256:REVIEWED_64_HEX_DIGEST' \
MERGIN_PROVISIONING_GATE_REPORT_PATH="/approved/evidence/mergin-provisioning-${release_commit}.json" \
  ops/mergin-production/provisioning-gate/run.sh

release_tree="$(git rev-parse --verify "${release_commit}^{tree}")"
package_lock_sha256="$(sha256sum package-lock.json | awk '{print $1}')"
ops/mergin-production/scripts/verify-release-evidence.mjs \
  "${release_commit}" "${release_tree}" "${package_lock_sha256}" \
  "/approved/evidence/mergin-native-${release_commit}.json" \
  "/approved/evidence/mergin-provisioning-${release_commit}.json" \
  >"/approved/evidence/mergin-disposable-verification-${release_commit}.json"
```

The verifier rejects stale source identities, a native pass without the
quiesced empty-target restore, incomplete provisioning or revocation evidence,
symlinks, non-private report modes, and changed pins. Its successful output
explicitly says `productionDeploymentAuthorized: false`: runtime assembly,
physical client acceptance, and the coordinated production snapshot/restore
remain separate gates.

The two custom worker images have a separate source-to-registry receipt. After
the clean build and guarded publication procedure in `README.md`, load the
protected release environment and verify that its exact deploy RepoDigests are
the ones bound to the source and remote manifests:

```bash
set -a
# shellcheck disable=SC1091
source /etc/topomare/mergin/release.env
set +a
release_commit="$(git rev-parse --verify HEAD)"
release_tree="$(git rev-parse --verify 'HEAD^{tree}')"
worker_verification="/approved/evidence/mergin-worker-images-${release_commit}.json"
umask 077
set -o noclobber
ops/mergin-production/scripts/verify-worker-release-evidence.mjs verify \
  "${TOPOMARE_MERGIN_WORKER_BUILD_MANIFEST_FILE}" \
  "${TOPOMARE_MERGIN_WORKER_PUBLICATION_RECEIPT_FILE}" \
  "$(pwd -P)" "${release_commit}" "${release_tree}" \
  "$(<ops/mergin-production/VERSION)" "${TOPOMARE_NODE_BUILD_IMAGE}" \
  "${TOPOMARE_MERGIN_WORKER_BUILD_TAG}" \
  "${TOPOMARE_MERGIN_ATTACHMENT_WORKER_BUILD_TAG}" \
  "${TOPOMARE_MERGIN_INTAKE_WORKER_IMAGE}" \
  "${TOPOMARE_MERGIN_ATTACHMENT_WORKER_IMAGE}" \
  >"${worker_verification}"
set +o noclobber
```

The worker verifier also emits `productionDeploymentAuthorized: false`. A
successful image receipt does not replace the native restore, provisioning,
physical-client, role, network, production-snapshot, or gateway gates. If the
first serial push succeeds and any later step fails, the exact VERSION is
permanently occupied but unauthorized: keep the routes and profiles closed,
increment VERSION, rebuild both images, and never delete, overwrite, or adopt
the partial publication.

## Private empty-CE staging boundary

An empty CE instance may be staged before physical client acceptance only as a
loopback-only infrastructure rehearsal. This does not authorize DNS or gateway
traffic, account/project provisioning, or either worker profile. Resolve the
three configured bind paths first; each must be a newly created empty directory
owned exactly as declared in the release environment. Stop if any path already
exists with unexplained contents.

After the source-bound native restore report passes, the worker candidates are
published by digest, and `scripts/validate.sh` plus
`scripts/smoke-worker-image.sh` pass against the protected release environment,
the bounded private startup is:

```bash
docker compose --env-file /etc/topomare/mergin/release.env \
  -f ops/mergin-production/compose.yaml up -d database redis
docker compose --env-file /etc/topomare/mergin/release.env \
  -f ops/mergin-production/compose.yaml --profile operator run --rm init-db
docker compose --env-file /etc/topomare/mergin/release.env \
  -f ops/mergin-production/compose.yaml up -d server celery-worker celery-beat
curl --noproxy '*' --fail --silent --show-error --max-time 5 \
  http://127.0.0.1:58300/config
```

Render the environment first and use its configured loopback port if it is not
`58300`. Confirm the response reports CE `2025.6.2`, build
`8e650d6ba51695ba3071b0a7ed34e864e1773aa8`, and self-registration disabled.
The command intentionally omits `--profile polling` and
`--profile attachments`. Keep `rockdevmap.topomare.de` and
`rockdevphotos.topomare.de` on the closed gateway response throughout this
stage.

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

Account and project provisioning is a separate, audited operator step. Follow
`PROVISIONING.md` with one complete deployment-owned manifest and pre-created
mode-0600 credential files. Keep polling disabled until dry-run, apply, check,
and the disposable cross-authority gate all pass from the release commit. The
tool is absent from runtime images and does not automate deletion, rename,
shared accounts, reactivation, or credential fallback.

## Project assembly and client acceptance

Run the offline project validator from the exact release commit before creating
any upstream project:

```bash
node --disable-warning=ExperimentalWarning \
  ops/mergin-production/scripts/validate-project.mjs
node --disable-warning=ExperimentalWarning \
  ops/mergin-production/scripts/tests/project-policy-test.mjs
```

In a new protected, empty release workspace, copy `rockdev-field-v1.qgs`,
materialize `rockdev.gpkg` from `rockdev-field-v1.sql`, and record SHA-256
digests for both. The equivalent explicit assembly is:

```bash
umask 077
install -m 0600 ops/mergin-production/project/rockdev-field-v1.qgs \
  /approved/empty/release-workspace/rockdev-field-v1.qgs
sqlite3 -bail /approved/empty/release-workspace/rockdev.gpkg \
  < ops/mergin-production/project/rockdev-field-v1.sql
sha256sum /approved/empty/release-workspace/rockdev-field-v1.qgs \
  /approved/empty/release-workspace/rockdev.gpkg
```

Resolve and inspect the exact approved path before running these commands; the
workspace must not be an existing Mergin checkout or any deployed data volume.
Do not add fixture rows, rename a layer, add a companion payload, or point a
layer outside that workspace. The QGIS project intentionally stores attachment
paths relative to the project root. The GeoPackage contains only untrusted
field observations; it has no Catalog or canonical Rockdev write path.

Use exactly the `NOT_ACCEPTED` candidates in
`project/client-support-matrix.json`. Record the operating-system build and
device model in a protected copy of
`project/manual-client-acceptance.template.json`; retain only actor labels and
opaque Topomare IDs in redacted evidence. Then perform, in order:

1. With QGIS Desktop `4.2.1` and Mergin plugin `2026.5.0`, open the materialized
   project without repair warnings. Create and sync an area, development site,
   boulder, and photo row through the configured relation forms. Confirm all
   four stable IDs are lowercase UUIDs and every relation uses those IDs rather
   than `fid`.
2. With the exact Android arm64 Mergin mobile `2026.3.2` artifact and digest in
   the matrix, download the project, go offline, create/edit the same hierarchy,
   and capture JPEG/PNG/WebP evidence as applicable. Leave all five untrusted
   byte-fact hints empty for at least one capture; optionally populate any
   independently known hints for a second. Return online and sync. Confirm the
   attachment and its GeoPackage row land in one immutable version without
   requiring freehand SHA-256, size, media type, or dimensions.
3. Download each historical attachment, independently compute its byte length,
   SHA-256, media type, and decoded dimensions. Prove the migration-026 worker
   persists those derived values as the authoritative facts. Prove the target
   is exactly `ADDED` or `UPDATED` in vN, absent from `REMOVED`, and agrees with
   its vN manifest entry. Read vN-1 as well: `ADDED` requires absence there;
   `UPDATED` requires a different prior SHA-1. Confirm the persisted source
   request/receipt binds that classification and nullable prior SHA-1. Compare
   an optional hint only when it was supplied; a mismatch fails the lane and
   is never corrected by trusting or rewriting the hint.
4. Exercise two separately linked field actors offline from the same baseline.
   Prove the supported concurrent-edit result, stale-client rejection,
   retry/rebase UX, sequential author attribution, and stable relations after
   synchronization. Do not accept blended or fallback authorship.
5. Change a site's state and prove the form rejects a missing or retained
   transition reason and a retained or earlier observed timestamp. Supply a new
   nonempty reason and later observed timestamp, sync, and confirm both become
   the accepted state-event evidence without an update-time default changing
   either value silently.
6. Disable one projected account centrally and prove new download/sync attempts
   fail while prior immutable version attribution and the other actor remain
   intact. Do not rename, recycle, or share the account.
7. Record the current `rockdev.gpkg` manifest digest, change and save only a
   harmless QGIS display/configuration setting, and sync it. Prove the new
   version changes the project file but not the GeoPackage digest or GeoDiff;
   then prove the worker advances exactly once with an attributed domain no-op
   and no accepted/quarantined domain changes.
8. Complete every template observation, attach redacted version IDs/digests and
   failure/retry evidence, and obtain the named release decision. A follow-up
   reviewed release commit may mark the exact matrix accepted only from this
   evidence; this static milestone itself remains `NOT_RUN`.

This procedure is manual by design. The static checks do not substitute for a
physical desktop/mobile pass, live CE account behavior, attachment byte import,
or the coordinated production restore rehearsal.

## Enabling intake

This section applies only to the later full media release. The reduced launch
defined in `../platform-runtime/SUPPORTED-LAUNCH.md` must not run either command
below.

Do not start the polling or attachment profiles until migration 026 is applied
and the exact historical-attachment verifier/importer has passed the
byte-derivation lane above. The parser and Central ledger accept independently
nullable hints; the migration-026 importer is the only authoritative byte path.

Before enabling polling, query the registered project and record its immutable
local ID, provider namespace, upstream UUID, path, schema version, registrar,
enabled state, and current cursor. Confirm the current upstream path resolves
to that UUID. Retain the exact worker-network inventories first:

```bash
umask 077
docker network inspect topomare-platform_backend \
  > /approved/evidence/topomare-platform-backend-network.json
docker network inspect topomare-platform_media-control \
  > /approved/evidence/topomare-platform-media-control-network.json
```

Both retained documents must report `"Internal": true`; the media-control
document must list the exact currently reviewed Central media-gateway
container. Stop if either network is missing, not internal, ambiguously owned,
or contains an unexpected member. Then start exactly one release of each
worker:

```bash
docker compose --env-file ops/mergin-production/.env \
  -f ops/mergin-production/compose.yaml --profile polling up -d intake-worker
docker compose --env-file ops/mergin-production/.env \
  -f ops/mergin-production/compose.yaml --profile attachments up -d attachment-worker
```

Observe `rockdev.mergin_poll_attempts`, `rockdev.intake_batches`,
`rockdev.quarantined_changes`, `rockdev.mergin_attachment_imports`, its
immutable event history, and audit/outbox records. A failed attempt must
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
