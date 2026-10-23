# RockDB live browser suite

This opt-in suite uses the actual public RockDB application, APIs, map tiles,
media, Keycloak login and Platform offline permits. Ordinary `npm test` stays
isolated. The only live writes are the leased test identities, their own offline
devices and normal browser authentication/preferences. No producer fixtures or
human accounts are used.

When the deployment host's storage guard rejects browser build headroom, use
`execution: "local"` and a task-owned `localContainerRoot` in the deployment
configuration. The same pinned browser container then runs through a dedicated
Podman store on the workstation. The reviewed host adapter uses Platform's
documented `ensure` lease operation, verifies the live release, and transfers
credentials only over a private SSH pipe into a mode-0700 directory. The local
Podman mounts apply private SELinux labels only to the run's own files.
The runner enforces the lease window, uploads only sanitized evidence, deletes its
credential files, and invokes the same host `release` finalizer. It never changes
the server guard or pulls the browser image into the server's Docker storage.

## Build and install

Use a clean committed runner revision. Install the root npm lockfile and package
`scripts/e2e` plus exactly its locked `node_modules/playwright-core` into the
runner build context (`scripts/` and `playwright-core/`). Build the checked-in
Dockerfile on the digest-pinned Playwright 1.63.0 Noble amd64 image; its browsers
must match the dependency version. Build through `topomare-guarded-build`, reserve
6 GiB, use a task-owned builder, and retain the pushed runner digest with its
source commit. No browser downloads or npm install occur during a live run.

Install `host.mjs` and `core.mjs` from that same commit as root-owned mode-0500
files under `/srv/topomare-reviewed/rockdb-e2e/<runner-commit>/`. Record their
SHA-256 hashes in the installation receipt. The machine launcher and its sibling
lease module must match the currently reviewed Platform source.

Supply a mode-0600 deployment JSON file with `host` (`strongsidecar`), `issuer`
(`https://auth.topomare.de/realms/topomare`), digest-qualified `runnerImage` and
`operatorImage`, `runnerRoot`, an existing task-owned `outputRoot` beneath
`/srv/topomare-data/release-authority/`, and the already reviewed
`archiveInstallationId`/`archiveScopeId`. These are non-secret deployment
identifiers, not credentials. Do not copy a previous run ID or credential path.

```sh
npm run test:e2e:check
npm run test:e2e:live -- --config /absolute/deployment.json
npm run test:e2e:live -- --config /absolute/deployment.json --project chromium-desktop --case offline
npm run test:e2e:cleanup -- --config /absolute/deployment.json --run-id EXACT_RUN_UUID
```

The wrapper creates a fresh UUID unless one is supplied. Reusing an existing run
for execution is rejected; cleanup is repeatable. For server execution, Platform's documented `run`
command commissions and reserves the identities for two hours, then launches a
single bounded browser container. It serializes its required Keycloak
maintenance and respects other leases. The suite deadline is 90 minutes, with
12 minutes per project. The container runs browser processes unprivileged, uses
Xvfb for actual Chromium/Firefox rendering, and keeps credentials/profiles in
temporary storage. No application service is restarted by the suite itself.
The `/tmp` filesystem has a 4 GiB capacity so Firefox's quota calculation can
accommodate the 250 MiB download budget. Actual memory use, including temporary
files, remains constrained by the container's 4 GiB memory limit. Runtime image
qualification requires WebGL and at least 300 MiB of real browser storage quota;
it also verifies offline service-worker navigation after removing request
interception. The live offline journey records and checks its quota before enrollment.

## Matrix and evidence

Viewer journeys run in Chromium and Firefox at desktop 1440×1000 and mobile
390×844 with touch input. Contributor A/B and admin run desktop Chromium role
checks. The mobile cases are emulation, not physical-device certification.
Every browser context logs in freshly with password and TOTP; browser processes
render under Xvfb. The deployed release, public web bundle SHA-256,
browser version and source revision are recorded. Dataset or deployment drift
invalidates the corresponding evidence.

Named cases are `explorer`, `geography`, `layers`, `preferences`, `recovery`,
`offline` and `map-startup`. The focused `map-startup` case verifies the shared map,
real basemap pixels, the authenticated layer/parking/trail/tool endpoints, silent
loading, and recovery after an explicitly injected manifest transport failure.
The full run checks the offline lifecycle first. Selectors use accessible controls and exact place name/type, and
verify the selected source-scoped ID. The known Bloco dos Amores identity is a
required baseline; its current hierarchy and ready photos are discovered through
the authenticated API. Source evidence, topos and pagination depend on live data
and missing prerequisites are explicit coverage gaps, never passed checks.
Intentional browser network failures are identified in the report; no positive
journey uses substituted API responses. Injected route aborts do not exempt real
HTTP errors. Recovery requires a real successful retry, and resumed/reconnected
requests are checked after fault exemptions end. Offline downloads use detail 12 and a
250 MiB per-project ceiling. Every ready photo must actually decode. Layer
comparisons capture the map interior with the menu closed and controls/attribution
hidden only during the pixel capture, and require real imagery/geology tile
responses. Normal UI screenshots retain those controls and finish animations.
The open layer panel must fit the viewport.

Chromium verifies automatic reconnection through the browser's online event.
The pinned Firefox runtime restores real networking without emitting that event;
its journey reconnects through an actual browser reload and verifies the live
session and workspace. The reports record which reconnect method was used.

The suite writes `report.json`, per-project reports and authenticated-state
screenshots under the run's `browser/` directory. Reports contain sanitized
paths/statuses, no authentication bodies or tokens. Raw traces/HAR and saved
authentication states are deliberately not captured. A missing project, failed
case, unexplained browser/network error or failed cleanup prevents acceptance.

## Recovery and retention

`devices.json` durably records exact device IDs and owners before an enrollment
request is sent. A damaged ledger fails closed. Enrollment interception is active
only until enrollment and its durable ledger are confirmed. It is removed before
downloads and offline navigation: the pinned Firefox runtime fails offline
service-worker navigation while an unrelated request route remains installed.
The suite checks that the real shell is cached and controls the page before
disconnecting it. Ordinary browsing retains its cache behavior.
The suite revokes its devices and verifies their status before closing its
profiles. Host finalization retries pending cleanup, then always attempts
Platform `release --run-id` and removal of exact run-owned containers. Retirement
must prove credentials and leases are gone. Review `host-result.json` as well as
the browser report: browser success alone is insufficient.

After cancellation, invoke the cleanup command with the original deployment
configuration and run UUID. It must never retire another run or revoke a device
belonging to a different subject. Expired identity authority is reported rather
than bypassed. The local cleanup command can fetch credentials from its original,
still-active lease; it never commissions replacement subjects. Preserve exact
unresolved IDs and launcher recovery records if retirement already occurred.

Reports and runner images are release evidence owned by `rockdb-live-e2e`,
retained until their associated deployment/recovery references are retired.
Remove task-specific builders, cache, staging and disposable containers by exact
IDs; preserve service volumes and other tasks' resources. Finish with one I/O
pressure read and `df` on the touched filesystems.

`--case stack-performance` measures both RockDB and RockDev using the same leased
machine session and verifies both deployed bundles. It records fresh/repeat map
readiness, pan frame scheduling, bounded 1/4/8/16-request ramps and simultaneous
eight-request workloads from each app. Load ramps use successfully read vector
tiles and bounded PMTiles ranges; external imagery is exercised by the normal
map views. Failed readiness and HTTP responses remain failures in the evidence.

For hardware measurements use `execution: "local", rendering: "hardware"` on
the reviewed workstation with display `:0` and `/dev/dri/renderD128`. The runner
copies its X authority into its private tmpfs, verifies Chromium's GPU and WebGL
status, and deletes the task's authority copy during finalization. Software
rendering remains available for functional checks; do not present those timings
as hardware smoothness acceptance. Sample server cgroups independently, outside
the browser container, and compare identical workloads without concurrent builds.

`scripts/tests/map-resource-exhaustion.mjs` is a separate isolated HTTP saturation
test for a built API image. It requires a 256 MiB, one CPU, network-isolated
container; its mocked upstream never contacts production providers. It verifies
bounded reads/queues/cache, oversized-body rejection, client cancellation and
post-saturation recovery. RockDev carries its corresponding imagery test.

Map startup performance samples the visible map interior, outside the controls
and with DOM place markers hidden only during pixel capture, after its loading cover is
hidden. It requires more than 50 sampled colors and less than 85% dominance by
one color. The retained composition snapshot is recorded only as a diagnostic:
that snapshot is intentionally not redrawn for later tile arrival or every pan,
and therefore cannot measure current visible-map readiness. Earlier runs using
that snapshot may contain false readiness timeouts and are retained as evidence.

The `stack-parity` case uses current shared explorer controls in both apps. It
checks real Bloco dos Amores annotated media, problem text, narrow panel overflow,
mobile expansion, tree/flat lists and sector-owned parking. Chromium also records
startup/pan timings; Firefox runs the read-only UI checks without repeating load
ramps. This case does not use the older legacy-drawer journey selectors.
