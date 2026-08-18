# Mergin CE production target

This directory is the release candidate for Topomare's Mergin Maps CE field
satellite and native Rockdev intake worker. It is deliberately not a deployed
environment and does not authorize touching an existing Mergin, Topomare, or
media volume.

The target fixes three identities independently:

- Mergin backend image tag `2025.7.3` and digest
  `sha256:1d2982f32e14665814b254cc45caa467ef11b81f66368d0335279878c5263e40`;
- runtime-reported server version `2025.6.2`; and
- runtime build hash `8e650d6ba51695ba3071b0a7ed34e864e1773aa8`.

The apparent version mismatch is accepted evidence, not something the
deployment overrides. PostgreSQL, Redis, the worker build base, and the final
worker image are also digest-pinned. `pull_policy: never` makes release
assembly explicit.

## Boundary

Mergin remains an offline field-editing and synchronization satellite. The
worker requests one immutable project version at a time, validates the exact
manifest and historical `rockdev.gpkg`, consumes Mergin's native GeoDiff for
updates, and runs the deterministic `rockdev-field-v1` extractor. It then calls
the existing Rockdev reconciliation service. There is no companion JSON,
current-snapshot shortcut, direct catalog write, username fallback, or second
Rockdev ledger.

Every poll attempt is durable. A successful attempt references the exact
finalized Rockdev intake batch. An extraction or upstream failure leaves the
project cursor unchanged and records only a stable non-sensitive failure code,
fingerprint, consecutive-failure count, and retry deadline. Source deletes are
normal native evidence but remain quarantined by reconciliation for curator
review. A crash after an intake commit but before attempt finalization is
recovered from that exact batch.

The worker authenticates to Topomare only as `topomare_mergin_worker`. That
login is separate from the API runtime and has no Catalog schema access or
Rockdev-to-Catalog submission capability.

## Field schema

[`project/rockdev-field-v1.sql`](project/rockdev-field-v1.sql) is the exact
extractor schema. It contains areas, development sites, boulders, and untrusted
photo-submission metadata. The extractor validates every domain column,
GeoPackage metadata, WGS84 point encoding, stable UUID, source hash, GeoDiff
row identity, and configured row/byte limit before returning changes.

This SQL is a schema fixture, not the completed reviewed QGIS/mobile project.
Form widgets, attachment capture behavior, offline conflict UX, and supported
desktop/mobile client acceptance remain release gates. Do not register a
production project with `field_schema_version = 'rockdev-field-v1'` until the
reviewed project generated from this schema has passed those gates.

## Assemble without deployment

1. Copy `.env.example` to a protected release-specific `.env` and replace all
   example paths, origins, identities, and the zero worker digest.
2. Create the three persistent directories with the numeric owners and modes
   declared in the environment file. The validator accepts only `0700` or
   `0750` non-symlink directories.
3. Create independent `0600` secret files owned by the UID of the service that
   reads each file. The database and Redis values are intentionally duplicated
   for different UIDs; `validate.sh` proves the copies match. The Redis ACL must
   be exactly `user default on >PASSWORD ~* +@all`.
4. Build the worker candidate from the repository root context:

   ```bash
   TOPOMARE_MERGIN_ENV_FILE=ops/mergin-production/.env \
     ops/mergin-production/scripts/build-worker-image.sh
   ```

5. Push that candidate to the release registry, record the immutable digest in
   `TOPOMARE_MERGIN_INTAKE_WORKER_IMAGE`, then validate and smoke that exact
   image. Validation must run as an operator that can read the intentionally
   service-owned `0600` secret copies (normally root):

   ```bash
   sudo env TOPOMARE_MERGIN_ENV_FILE=ops/mergin-production/.env \
     ops/mergin-production/scripts/validate.sh
   TOPOMARE_MERGIN_ENV_FILE=ops/mergin-production/.env \
     ops/mergin-production/scripts/smoke-worker-image.sh
   ```

`intake-worker` is behind the explicit `polling` Compose profile. Normal CE
startup cannot accidentally begin Rockdev reconciliation.

## Required release order

The detailed runbook is in [OPERATIONS.md](OPERATIONS.md). In summary:

1. rehearse and verify a coordinated backup/restore epoch;
2. apply all Topomare migrations, including migration 020;
3. initialize CE only against a new, verified-empty Mergin database and data
   directory;
4. provision the dedicated Mergin reader and field accounts;
5. expose only the loopback Gunicorn port through the reviewed HTTPS gateway;
6. register the immutable upstream project UUID and explicit account links in
   Rockdev;
7. complete desktop/mobile acceptance; and only then
8. start the `polling` profile and observe v0, v1, quarantine, retry, and replay
   evidence before admitting ordinary field work.

The existing disposable proof in `ops/mergin-acceptance` remains the native CE
API compatibility test. It does not use this production volume and must never
be pointed at it.
