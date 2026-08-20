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

The public CE origin is exactly `https://rockdevmap.topomare.de`, and Rockdev
links only to `https://rockdevmap.topomare.de/projects/topomare/rockdev` for
this deployment. Historical attachment promotion targets the separate exact
protected-media origin `https://rockdevphotos.topomare.de`.

Those are browser and provenance origins, not worker egress paths. The intake
and attachment workers reach CE only at the exact internal origin
`http://mergin-server:5000` on a private Mergin control network. The attachment
worker reaches the protected-media service only at
`http://media-gateway:59090` on Central's exact internal `media-control`
network. Neither worker has an ordinary or public egress network.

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
photo-submission evidence. It uses the GeoPackage 1.3 header and core metadata
shape exercised by the CE acceptance lane. The extractor validates every
domain column, GeoPackage metadata, WGS84 point encoding, stable UUID, source
hash, GeoDiff row identity, and configured row/byte limit before returning
changes.

[`project/rockdev-field-v1.qgs`](project/rockdev-field-v1.qgs) is the reviewed
static project for that schema. It fixes four project-relative GeoPackage
layers, UUID-based area/site/boulder/photo relations, create-only UUID and
timestamp defaults, Rockdev-compatible form constraints, and a relative-path
photo attachment widget. `fid` is never a domain or relation identity. The
stock-client submission contract requires only the stable UUID, boulder UUID,
normalized project-relative attachment path, and capture time. SHA-256, byte
size, media type, and pixel dimensions are nullable, independently optional,
untrusted hints; the form never requires an operator to invent them. The
historical attachment importer must download the exact immutable bytes and
derive all five authoritative facts before protected import. A state change
likewise requires the operator to replace the transition reason and explicitly
advance the observed timestamp; neither field mutates silently on update.

Migration 026 and its historical-byte worker now implement this contract. The
former temporary hint-completeness quarantine and verification outbox are
removed; there is no compatibility adoption path for their declarations. Keep
both worker profiles disabled until the remaining database-role, image, live
CE, client, and recovery gates pass.

[`project/client-support-matrix.json`](project/client-support-matrix.json)
pins the exact desktop/plugin and Android client candidates. Its state is
deliberately `NOT_ACCEPTED`. The repository contains no claim that QGIS or a
physical mobile device has opened, edited, synchronized, conflicted, or retried
this project. Copy
[`project/manual-client-acceptance.template.json`](project/manual-client-acceptance.template.json)
to the protected release evidence store and populate only its redacted slots
during that pass; do not put login material, private origins, or raw diagnostics
in the repository.

The static artifact is checked without Docker, network access, or a live Mergin
account:

```bash
node --disable-warning=ExperimentalWarning \
  ops/mergin-production/scripts/validate-project.mjs
node --disable-warning=ExperimentalWarning \
  ops/mergin-production/scripts/tests/project-policy-test.mjs
```

The validator materializes the SQL into a temporary GeoPackage, proves the
exact table/column/foreign-key/geometry contract, checks all project forms and
relations, rejects macros, external form initialization, and external/legacy
sources, and enforces exact create-only defaults and form constraints. A
project-file-only Mergin version therefore has no
project-configured path that mutates a domain row; the sequential worker must
consume it as the attributed configuration-only domain no-op defined in ADR
0003. Physical desktop/mobile behavior remains a release gate. Do not register
or enable a production `rockdev-field-v1` project until migration 026, its
historical-byte worker, the manual pass, and the other gates in `OPERATIONS.md`
are complete.

## Assemble without deployment

1. Copy `.env.example` to a protected release-specific `.env` and replace the
   example paths, origins, and identities. Keep the two zero-digest deploy
   image values only until step 5 reports the RepoDigests; they are forbidden
   for validation or startup. The build manifest and publication receipt paths
   must be new absolute paths below an existing operator-private directory;
   neither file is overwritten or adopted from another VERSION.
2. Create the three persistent directories with the numeric owners and modes
   declared in the environment file. The validator accepts only `0700` or
   `0750` non-symlink directories.
3. Create independent `0600` secret files owned by the UID of the service that
   reads each file. The database and Redis values are intentionally duplicated
   for different UIDs; `validate.sh` proves the copies match. The Redis ACL must
   be exactly `user default on >PASSWORD ~* +@all`.
4. From an exact clean release commit, build both `linux/amd64` worker
   candidates from the digest-pinned Dockerfile frontend and Node base:

   ```bash
   TOPOMARE_MERGIN_ENV_FILE=ops/mergin-production/.env \
     ops/mergin-production/scripts/build-worker-image.sh
   ```

   The builder rejects a dirty checkout, any tag other than the exact `VERSION`
   in each dedicated package, a mutable base/frontend, the wrong platform or
   runtime user, and an existing manifest. Its mode-`0600` manifest binds the
   source commit/tree, Dockerfile and `.dockerignore`, every reviewed tracked
   build input by SHA-256, and both inspected local image identities.
   Each image also carries the exact source commit/tree, VERSION, and target as
   inspected OCI labels; the manifest writer refuses an unlabeled or retagged
   substitute even when invoked directly.

5. Authenticate and publish only through the guarded wrapper. Give the
   `Batestinha` classic GitHub token with package-only `write:packages` (and its
   implied/read scope), but no `repo` or `delete:packages`, on standard input;
   do not place it in the environment, an argument, the checkout, or either
   receipt. The wrapper verifies both the actor and this least-privilege scope:

   ```bash
   TOPOMARE_MERGIN_ENV_FILE=ops/mergin-production/.env \
     ops/mergin-production/scripts/publish-worker-images.sh \
     < /protected/operator/ghcr-write-token
   ```

   The wrapper uses a new mode-`0700` temporary `DOCKER_CONFIG`, authenticates
   before checking both tags, and treats only registry HTTP 404 as absence.
   HTTP 401/403, network failure, or an existing tag blocks publication. It
   repeats the absence check immediately before each serial push, independently
   downloads and hashes the resulting single-platform manifest, requires the
   push digest and registry digest to match, requires its config digest to equal
   the local image ID, and verifies through GitHub that both packages are
   private. Only then does it write the mode-`0600`, no-overwrite publication
   receipt. The token and temporary Docker configuration are removed on exit.

   A partial publish is fail-closed: if one exact VERSION tag is pushed and a
   later push or verification fails, no receipt authorizes either image. Do not
   delete, overwrite, adopt, or retry that VERSION. Increment `VERSION`, use the
   two corresponding new tags and new evidence paths, rebuild both images from
   the reviewed commit, and publish again.

6. Put the two reported immutable RepoDigests in
   `TOPOMARE_MERGIN_INTAKE_WORKER_IMAGE` and
   `TOPOMARE_MERGIN_ATTACHMENT_WORKER_IMAGE`, then validate and smoke those
   exact locally present images. Copy the two receipts into their final
   operator-owned mode-`0600` paths if validation will run as root. Validation
   must run as an operator that can read the intentionally service-owned `0600`
   secret copies (normally root):

   ```bash
   sudo env TOPOMARE_MERGIN_ENV_FILE=ops/mergin-production/.env \
     ops/mergin-production/scripts/validate.sh
   TOPOMARE_MERGIN_ENV_FILE=ops/mergin-production/.env \
     ops/mergin-production/scripts/smoke-worker-image.sh
   ```

   Validation rebinds both receipts to the current clean commit/tree, exact
   VERSION tags and configured RepoDigests. The smoke wrapper uses
   `--pull never`, `--network none`, and the exact `linux/amd64` RepoDigests.

`intake-worker` is behind the explicit `polling` Compose profile. Normal CE
startup cannot accidentally begin Rockdev reconciliation.

The `attachments` profile additionally requires the pre-existing external-by-
name Docker network `topomare-platform_media-control`. That network must still
be Docker-internal and contain the reviewed Central media gateway; Compose
must refuse attachment startup when it is absent. The Central backend network
has the same pre-existence and internal-network requirement for both workers.

## Required release order

The detailed runbook is in [OPERATIONS.md](OPERATIONS.md). In summary:

1. rehearse and verify a coordinated backup/restore epoch;
2. apply all Topomare migrations, including attachment-verification migration
   026;
3. initialize CE only against a new, verified-empty Mergin database and data
   directory;
4. provision the dedicated Mergin reader and field accounts;
5. expose only the loopback Gunicorn port through the reviewed HTTPS gateway;
6. register the immutable upstream project UUID and explicit account links in
   Rockdev;
7. complete desktop/mobile acceptance; and, for the later full media release,
   only then
8. start the `polling` and `attachments` profiles and observe v0, v1,
   quarantine, retry, receipt-bind, and replay evidence before admitting
ordinary field work.

The reduced supported launch stops before step 8 and keeps both profiles
absent. See `../platform-runtime/SUPPORTED-LAUNCH.md`; this is an explicit
feature deferral, not permission to substitute another intake or attachment
path.

The existing disposable proof in `ops/mergin-acceptance` remains the native CE
API compatibility test. It does not use this production volume and must never
be pointed at it.

Both disposable gates must be rerun from the final release commit. Follow the
source-bound report and verification commands in `OPERATIONS.md`; report files
from an earlier commit, including otherwise successful restore or provisioning
runs, are not cutover evidence.
