# RockDB synthetic native clean-start fixture

Status: source/guard tests only; the Docker fixture has **not yet run**. This is
test tooling, not a production launcher, restore, deployment receipt, or global
heavy-queue implementation. Do not install it in the host lifecycle.

## Existing executors and the missing gate

| Executor | What it actually does | Remaining boundary |
| --- | --- | --- |
| `scripts/integration-test.sh` | Empty temporary PostGIS, migrations, verifier, every `db/tests/*.sql` fixture, API integration suite | Host Node; fixed default Compose project/port; not rebuilt API/media images; no native queued copy |
| `scripts/tests/database-container-test.sh` | Rebuild native database image, real four login/three group roles and extensions, migrations, persistence marker, refusal of foreign PGDATA | Not API/media smoke; mutable local build name; separate existing container gate |
| `scripts/tests/host-portability-fixture.mjs` | Actual database/operator/API/media images; fresh role initialization and migrations; real HTTP readiness/public empty search/auth refusal; durable copy request, one real media worker, completed HTTP replay; exact owned-resource cleanup | Synthetic provider, test HTTP configuration, operator-supplied image/source labels; no external IAM, publication, UI, TLS, global dispatcher admission, or signed release attestation |

The fixture reuses the production Dockerfiles, entrypoints, migration CLI,
HTTP routes, source-provider contract, pixel decoder, file locks and one-shot
worker. It does not reimplement those application components. Only the 2x2 PNG,
provider response, requests and credentials are synthetic. No accounts, real
provider credentials, production database, host application directories or
backup are inputs.

The smaller `scripts/test/catalog-media-copy-queue.test.ts` also joins the real
API importer, gateway server, separate worker store, source-provider client and
pixel decoder. It uses in-memory HTTP transports (no listening sockets) and
private temporary POSIX files, with all external fetches rejected. Its three
cases cover parallel pending/completion/replay, durable backoff while another
request succeeds, and terminal/conflicting-request refusal. It is included in
`npm run test:scripts`; a focused Linux invocation with existing dependencies is:

```sh
node node_modules/vitest/vitest.mjs run scripts/test/catalog-media-copy-queue.test.ts --maxWorkers=1 --no-file-parallelism
```

Windows explicitly skips these POSIX ownership/directory-fsync assertions.
Passing this component test does not prove container isolation, database
migrations, the 2 GiB cgroup limit, or global dispatcher admission. The native
fixture below also starts its worker directly; proving the production queue
requires the normal signed-release queue service and its actual admission,
single-container, pressure, retry and terminal cleanup evidence.

## Resource and source prerequisites

Run only inside an explicitly leased, disposable Linux-amd64 Ubuntu VM, as
root, with Node 22+, Docker, and `systemd-detect-virt`. The raw `/etc/machine-id`
SHA256 in the input must match this guest. A normal 4 GiB guest is refused.
The existing Platform `host-portability-vm.yml` also exposes a separate manual
RockDB job on a fresh GitHub-hosted `ubuntu-24.04` VM. That VM is the disposable
boundary; it does not need nested LXD. See the CI entrypoint below. This does not
remove or replace the separate Ubuntu/Fedora bootstrap, portability or MAC gates.

A **5 GiB configured guest is a candidate, not automatic admission**. Review
outer-host memory first: preserve at least 1.5 GiB for that host independently
of the guest budget. Do not allocate 6 GiB on the approximately 7.2 GiB test
host. The fixture requires actual guest `MemTotal` >= 4.625 GiB and initial
`MemAvailable` >= 4 GiB. Immediately before the worker, `MemAvailable` must
still be >= 3.5 GiB: 2 GiB worker plus 1.5 GiB OS/Docker reserve. Exact measured
values enter the receipt. Failure means stop and review capacity, not weaken
the admission check. Run no overlapping VM, source builder or other heavy job.

Runtime limits are database 512 MiB, API 256 MiB, gateway 256 MiB, synthetic
provider 128 MiB and one worker 2048 MiB: 3.125 GiB combined cap. The 512 MiB
migration container and 128 MiB initializer exit before the worker starts.
Every container has no swap, capped CPU/PIDs/logs, read-only root, dropped
capabilities and no-new-privileges. Only database initialization and the
synthetic volume initializer receive their explicit required capabilities.
Application server users remain the image's fixed non-root UIDs.

The adapter creates one internal bridge with no external route or published
port, and three fresh labeled named volumes (database, catalog media, synthetic
secrets). There are no host binds, sockets, devices or privileged containers.
The controller alone talks to the local Docker socket. It requires >=8 GiB
free at Docker's actual data-root **after** image import/build, records that
measurement, and creates only tiny known synthetic data. Named volumes have
no independent byte quota; the disposable guest storage budget is an external
prerequisite. Original images/build cache are retained, not silently pruned.
The CLI receives a new empty private Docker configuration directory, so host
credential-helper, context and proxy settings are not inherited. Only that
original empty directory is removed afterward; it is never recursively deleted.

Obtain an exact reviewed RockDB source snapshot using the migration's existing
snapshot process. Preserve both source commit and complete dirty-worktree tree;
do not substitute HEAD for the tree. For a real checkout,
`scripts/lib/worktree-source-identity.mjs` calculates both with a private Git
index/object directory without touching staging. Verify source identity before
and after building. An exported archive must instead use its verified external
snapshot receipt. Build/import only in the leased VM, sequentially, and finish
all builders before running the fixture.
The outer wrapper must apply explicit per-build and total build budgets and
must have at least **30 minutes of the parent VM lease remaining before starting
this fixture**. Image builds do not consume the fixture's own work timer, but
they do consume that parent lease. No second VM may overlap another app's lease
or the Fedora baseline/security run.

Use the four existing Dockerfiles with reviewed digest-qualified base inputs:

| Role | Dockerfile | Build arguments |
| --- | --- | --- |
| database | `ops/images/Dockerfile.database` | `ROCKDB_POSTGIS_IMAGE` |
| operator | `ops/images/Dockerfile.operator` | `ROCKDB_NODE_BUILD_IMAGE`, `ROCKDB_NODE_RUNTIME_IMAGE` |
| api | `ops/images/Dockerfile.api` | same Node arguments |
| media | `ops/images/Dockerfile.media` | same Node arguments |

The checked-in PostGIS fixture pin is
`postgis/postgis@sha256:44126d872ac91993766c341e369c539e8196614321765d36a6f1bab0419a5fa5`.
Read-only registry inspection on 2026-09-09 confirmed it is a Linux/amd64
manifest with image ID
`sha256:06287eb8e12c43f425773085c48d6ad02d73f8b442ac209810c1b211eb0a643b`
and PostgreSQL 16.4. This retained synthetic fixture pin is not a recommendation
or approval for a production database release.
There is **no approved Node digest in the example configuration**: its
`registry.invalid` values are deliberately unusable. Resolve/review exact
Linux-amd64 Node 22 build/runtime image digests before native execution. The
media and operator Dockerfiles require `/usr/bin/flock` in the runtime image;
the build must prove this, not assume a tag supplies it. Base acquisition and
build may need internet; the fixture itself never pulls or builds.

Primary-source candidate rechecked 2026-09-09: Docker Official Images' Node
inventory lists Node 22.23.2 `bookworm-slim`, Linux/amd64, as
`docker.io/library/node@sha256:4d676821dff059fd00d277ee4261ef34ea712317fed0737c03941481b5760c96`,
with local image ID
`sha256:6e6261159fd399ebe5a3d556b7d89da9c85c873f3f270918aad6c8107da8b411`.
See the [official image inventory](https://github.com/docker-library/repo-info/blob/master/repos/node/remote/22-bookworm-slim.md).
This is a concrete **test-build candidate**, not an approved production release
or a verified `flock`/npm build result. The same pin may serve both Node inputs
only after the actual guest builds succeed; do not fall back to a mutable tag.

For each role the reviewed builder should use the normal pattern below,
substituting the role's fixed Dockerfile and applicable approved build args:

```sh
docker buildx build --platform linux/amd64 --load \
  --file ops/images/Dockerfile.media \
  --build-arg "ROCKDB_NODE_BUILD_IMAGE=$reviewed_node_build_digest" \
  --build-arg "ROCKDB_NODE_RUNTIME_IMAGE=$reviewed_node_runtime_digest" \
  --label "org.opencontainers.image.revision=$verified_source_commit" \
  --label "de.topomare.fixture.source-tree=$verified_source_tree" \
  --iidfile "$private_fixture_directory/media.iid" .
```

Before any build, require `docker buildx version`, verify the two local base
image IDs above after pulling only their exact digest references in the guest,
and verify that the selected builder is local to that disposable guest. Do not
inherit a remote Docker context, credential helper, proxy environment or
existing foreign builder. A missing Buildx plugin is an explicit guest-tooling
prerequisite, not permission to fall back to a different host or mutable image.
Use `--progress=plain` and private bounded build logs. Run database, operator,
API and media sequentially, with a ten-minute maximum for each and a
twenty-five-minute aggregate build budget (including base acquisition). These
are upper bounds, not an assurance that all builds will fit. Stop if the parent
lease cannot still reserve thirty minutes for fixture work/cleanup afterward.
Any explicitly created builder resources must be removed by exact owned
identity before the fixture's memory admission; no global Docker pruning.

Retain the snapshot receipt, exact base references, build outputs and four
`--iidfile` results. The adapter uses those immutable local image IDs, checks
Linux/amd64, exact source labels, runtime UIDs and absence of unexpected
anonymous volume declarations. Exact packaged entrypoint, command and application
working directory are checked; image-inherited health checks are disabled in
favor of the fixture's actual probes. Labels are operator build provenance, not a
cryptographic release attestation; the result explicitly says so. Do not
represent these locally built test IDs as published release digests.
The media Dockerfile inherits the reviewed Node base's `docker-entrypoint.sh`
and reads its token files directly. API/operator alone install
`/usr/local/bin/rockdb-secret-env`; the fixture verifies these distinct exact
entrypoints instead of assuming all application images use the same wrapper.

## Input and execution

Create a new owner-private 0700 directory. Supply a regular non-symlink 0600
input file with exactly this shape (all shown hashes are placeholders):

```json
{
  "schemaVersion": "topomare.rockdb.native-fixture-input.v1",
  "machineIdSha256": "<SHA256 of the raw guest /etc/machine-id bytes>",
  "source": { "commit": "<40-hex commit>", "tree": "<40-hex verified snapshot tree>" },
  "images": {
    "database": "sha256:<64-hex local image ID>",
    "operator": "sha256:<64-hex local image ID>",
    "api": "sha256:<64-hex local image ID>",
    "media": "sha256:<64-hex local image ID>"
  }
}
```

Then, inside that guest only:

```sh
node scripts/tests/host-portability-fixture.mjs \
  --input /private/fixture/input.json --report /private/fixture/new-result.json
```

The CLI has a 20-minute work-abort deadline followed by signal-triggered cleanup;
this is not a 20-minute process deadline. Docker cleanup has an independent
8-minute aggregate deadline, retaining the shorter per-command limits. It is
not cancelled merely because the work/user signal was cancelled. If that cleanup
budget is exhausted, the receipt fails and cannot claim resource absence; the
remaining parent lease margin permits evidence collection and VM destruction.
It refuses existing output, foreign/mismatched images and wrong machines before
creating application resources. It never adopts pre-existing application state.
All exact candidate names are checked before resource creation, and created
volumes must use the local driver with no storage options. A name-preflight
failure never activates the cleanup scope for pre-existing resources.
At completion/failure it enumerates the unpredictable per-run label, validates
the exact allowed names and labels, removes exact container IDs then volumes and
network, and proves label absence. Cleanup failure prevents a pass. The outer
VM lease/destruction is still mandatory protection against SIGKILL, host failure
or Docker daemon unavailability. Capture the private result before releasing
that lease. Do not release another agent's lease or infer any other app passed.
Cleanup continues to later owned resources if an earlier target is foreign,
replaced, busy or cannot be inspected; it preserves unsafe targets and fails
the receipt instead of silently skipping the remaining cleanup work.

The HTTP sequence proves two concurrent identical submissions return 503 with
retry-after, the gateway did not fetch source bytes, one worker fetched exactly
once, API readiness and media liveness answered while source fetch was pending,
and parallel completed replays return identical successful receipts without
fetching again. A token-protected, 15-second-bounded source release barrier
makes concurrency observable even on slower guests; it is not a performance
benchmark. The controller only releases the worker after checking exact health
response bodies while the source is active. Redirects are refused. Only one
copy job runs. **Host global-queue admission is
not exercised** and needs its separate Platform dispatcher integration gate.

The packaged migration entrypoint is executed twice to test clean migration
and idempotent verification. Before the worker, a separate media process verifies
the retained exact request, absent receipt/object and single pending entry.
Afterward it checks the full receipt schema, canonical request/receipt hashes,
verifier, every image-evidence field, actual retained request/receipt and physical
bytes, re-decodes the tiny retained PNG and requires no pending request/failure
attempt. These assertions run only against the fixture-owned media volume.

The report contains actual command exit codes and output hashes, image IDs,
source/machine/input hashes, measured capacity, bounded check results and cleanup
absence, never raw command logs, provider credentials or SQL dumps. Expected
transient readiness failures may appear before success. This test does not prove
end-user publication, real OIDC/provider registrations, public routes/UI/TLS, or
the full six-application acceptance plan.

## Local source checks

```sh
node --test scripts/tests/host-portability-fixture.test.mjs
node --check scripts/tests/host-portability-fixture.mjs
```

These checks never invoke Docker or stand in for a native fixture receipt. Keep
the existing full isolated SQL/API integration and database/backup container
suites as separate gates; this smoke intentionally does not silently broaden
into those longer tests or restore production data.
The focused suite includes mocked cleanup regressions for foreign resources,
changed inspect identities, removal/listing failures, and successful complete
absence; these mocks prove controller behavior, not Docker kernel semantics.

## Existing shared CI integration

Platform's `host-portability-vm.yml` manual dispatch can explicitly select
`run_rockdb_native:true`; existing Platform-only dispatch keeps its default false.
When requested, the job requires a reviewed 40-hex `rockdb_commit`, containing
`scripts/tests/run-native-ci.mjs` and its tests. Missing/invalid commit selectors
fail; an unrequested job proves no RockDB acceptance, and no mutable `main`
fallback is used. The existing
read-only `PROVIDER_CONTRACTS_TOKEN` must permit checkout of `Batestinha/rockdb`;
checkout credentials are not persisted or passed to the build/test process.
This local integration has not been dispatched or proved by a native CI result.

The new repo-native entrypoint requires a clean committed checkout and a fresh
GitHub-hosted Linux-amd64 VM, checks the local default Docker builder, acquires
only the two exact fixture base pins above, and builds database/operator/API/media
sequentially. It compares the committed source tree and real Git index before
and after; it does not stage or publish. `npm ci` supports the unchanged restore
script's normal host-side migration command. No production credentials are used.

After builds it checks the unchanged RAM admission and at least8GiB free at the
actual Docker data root, then runs this complete fixture and the unchanged
`backup-restore-container-test.sh`. The worker stays2GiB/no-swap, the reserve
stays1.5GiB and no fixture assertion is skipped. The restore script retains its
own exact-resource EXIT trap; post-run container/volume/network inventories must
match the fresh-job baseline. Failed or interrupted cleanup is not a PASS; no
global prune occurs. GitHub's job-VM retirement is the outer failure boundary,
not an assertion that the script observed VM destruction.

The job has90minutes: dependency install<=5, base acquisition plus all builds<=25
(each build<=10), existing fixture<=29 including its unchanged20+8 work/cleanup,
and restore<=15. The entrypoint has an80-minute aggregate bound and requires45
minutes remaining before the fixture. Logs are bounded per command and retained
alongside image IDs, native report and source/index/inventory proof on failure.
Only synthetic fixture evidence is uploaded, never npm caches or Docker config.

GitHub currently documents8GB RAM for private-repository Ubuntu runners and16GB
for public repositories, with14GB SSD; actual postbuild RAM/disk admission is
still mandatory and may refuse that runner. No disk pruning, memory reduction,
larger-runner purchase, nested VM or retry is automatic. See the
[GitHub runner specifications](https://docs.github.com/en/actions/reference/runners/github-hosted-runners).
CI needs registry/npm network access, installed local Docker/Buildx and root
via the runner's supported sudo; no SSH, source host or production account.

Local-only validation: `node --test scripts/tests/run-native-ci.test.mjs`.
A future coordinated release must bind the actual reviewed native CI receipt;
merely adding or dispatching this job is not production or global-queue acceptance.
