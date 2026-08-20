# ADR 0003: Mergin and Rockdev ownership

Status: accepted; production enablement remains blocked on reviewed
desktop/mobile client acceptance, the provisioning disposable gate,
attachment-import deployment rehearsal, and the production restore rehearsal

## Decision

Rockdev is the authoritative development ledger and the source of every
permission, state transition, protected-media decision, drawing handoff, and
catalog proposal. Mergin Maps CE is an offline-capable field-editing and sync
satellite for one registered QGIS project. Rockdev never treats Mergin project
permissions or current project contents as authorization or canonical state.

The first provider target is the exact image:

```text
lutraconsulting/merginmaps-backend:2025.7.3@sha256:1d2982f32e14665814b254cc45caa467ef11b81f66368d0335279878c5263e40
```

That image reports server version `2025.6.2` and build hash
`8e650d6ba51695ba3071b0a7ed34e864e1773aa8`. Tag, digest, reported version,
and build hash are separate compatibility facts. The adapter must validate the
observed server response and must not override `VERSION` to make the tag and
runtime report appear equal.

Every project registration is performed by an active, effective Rockdev
administrator. Registration records the authorization audit and immutable
upstream project UUID, provider, path, field schema, and Topomare registrar in
one transaction. A registration may be disabled, but not deleted or rebound.
The upstream UUID is compared before cursor decisions so path reuse fails
closed.

Native empty project creation is immutable `v0`. It is recorded as the
distinct `MERGIN_NATIVE_EMPTY_V0` baseline, retaining the upstream creator as
provenance while attributing the Topomare action to the project registrar; it
requires no Mergin-account projection and contains no field changes. Versions
`v1` and later are consumed strictly in sequence with provenance
`MERGIN_NATIVE_GPKG_V1`:

1. Read the exact project snapshot and version detail, binding project UUID,
   path, version, author, creation time, and a canonical full-manifest digest.
2. Resolve the author only through an active, project-specific Mergin account
   projection. A caller cannot assert a Topomare user ID.
3. If `rockdev.gpkg` changed, download its exact historical bytes and verify
   size and SHA-1 against the immutable manifest. Read the native GeoDiff for
   that same version when CE exposes one.
4. Pass the exact integrity-checked GeoPackage bytes, native GeoDiff, and
   registered field-schema version to a mandatory deterministic GeoPackage
   extractor. Its output is Zod-validated; there is no alternate companion-file
   or payload path.
5. Persist the normalized intake envelope inside the same Rockdev database
   transaction that records its source hashes, accepted effects, quarantines,
   actor, counts, and cursor advancement.
6. A version that does not change the registered GeoPackage is an attributed,
   audited domain no-op. It still advances sequentially. A force update,
   schema drift, malformed stable UUID, unexplained diff, project-file removal,
   or other change that cannot be derived deterministically fails closed or is
   quarantined according to the registered policy.

Exact replay is idempotent. Changed replay, version gaps, project identity
changes, and author mapping failures fail closed. Feature deletes are intake
observations and are quarantined rather than interpreted as authorization to
delete Rockdev state.

Mergin attachments are untrusted submissions. Rockdev verifies and imports
their bytes into protected storage before applying uploader/admin deletion and
topo-creation rules. The path in a GeoPackage never becomes a protected-media
ownership record by itself.

Migration 026 is the authoritative import boundary. Reconciliation binds one
request to the exact intake batch, accepted event, photo row/UUID, source
feature and boulder UUID/source feature, uploader, registered provider/project UUID/path, positive project
version, full-manifest digest, Mergin author, normalized attachment path, and
capture time. The five client metadata values are independently nullable,
untrusted hints. A supplied mismatch quarantines; an absent hint neither blocks
intake nor supplies an authoritative value.
Uploader ownership is assigned when a source photo feature is first accepted.
A later version by a different Mergin author is quarantined for curator review;
it cannot replace the uploader or attachment binding.

Only `topomare_mergin_attachment_worker` may claim that ledger. For each lease
it rechecks the source event/row/path binding, re-fetches the exact CE 2025.7.3
historical snapshot and version detail, verifies the full manifest and author,
and proves that the named path occurs exactly once as `ADDED` or `UPDATED` and
never as `REMOVED`. It also reads the exact preceding snapshot: an added path
must be absent there, while an updated path must be present with a different
SHA-1. The change descriptor, current manifest entry, and downloaded bytes must
all agree on size and SHA-1. A path omitted from the version changes, an
ambiguous path, a byte-identical update, or an inferred rename fails closed.
The worker independently derives SHA-256, byte size, MIME type, decoded
dimensions, canonical pixel digest, and decoder digest. The immutable derived
request retains the change kind and nullable preceding SHA-1 and is staged
before `MERGIN_IMPORT` publish.
The exact stable source receipt is committed before any protected-storage
effect. The database then publishes an immutable, source-receipt-bound
promotion intent. A separately tokenized, idempotent gateway route re-verifies
the retained source CAS and persists either the actual stable primary metadata
or a hash-bound protected-digest tombstone rejection; its outcome is bound in a
second database checkpoint before resolution. Expired leases replay retained
source and promotion checkpoints without CE access. A source that changes
before intent is safely stale. After intent, resolution must account for the
protected effect: a current source becomes a protected photo, while a stale
source records the accurate blob and creates an independently reviewed 30-day
cleanup only when that resolution inserted a novel orphan. No import path
deletes protected bytes inline, and a reviewed/purged digest cannot be
reintroduced into primary storage. The append-only source CAS is independent
of protected-retention tombstones. Retry exhaustion, declared mismatch, decode
rejection, manifest drift, and storage conflicts remain terminal evidence
rather than alternate import paths. No pre-026 verification declaration is
adopted.

Stock CE accounts receive centrally provisioned, Mergin-only application
credentials. CE does not become a Topomare identity provider, and no
forward-auth, shared-account, username fallback, or imitation SSO mode will be
built. Mergin usernames are immutable projections of explicit opaque
Topomare-user links and are disabled rather than renamed or recycled.

The Topomare Rockdev web application owns the online map, hierarchical view,
search, sorting, permissions, and navigation. Mergin CE supplies sync APIs for
QGIS and Mergin clients; it is not used as Rockdev's browser map or catalog.
The reviewed public CE origin is `https://rockdevmap.topomare.de`, and the one
Rockdev project URL is exactly
`https://rockdevmap.topomare.de/projects/topomare/rockdev`. Protected attachment
promotion is represented only by `https://rockdevphotos.topomare.de`; neither
origin is an additional Topomare application key. Runtime workers do not
round-trip through either public origin: they use only the exact internal CE
origin `http://mergin-server:5000` and, for attachment promotion, the exact
Central media-control origin `http://media-gateway:59090` on separate internal
Docker networks. They have no ordinary/public egress attachment.

Online location proposals and state transitions are written directly to the
canonical Rockdev ledger. They use immutable actor-scoped mutation IDs, exact
request digests, optimistic state versions, audit events, and transactional
outbox messages. They are not represented as synthetic Mergin projects,
features, versions, or authors. Mergin-origin records retain their separate
project/feature/version provenance; a later projection worker may transport a
canonical online action into the field project, but that projection cannot
become the authoritative action or rewrite its actor.

## Acceptance evidence

The isolated target in `ops/mergin-acceptance` was exercised on 2026-08-16
against the exact pinned images. It established:

- stable native empty `v0`;
- sequential `v1` through `v3`, attributed to two independent authenticated
  accounts;
- exact historical manifests and raw GeoPackage bytes;
- a full GeoPackage update with native row-level GeoDiff;
- a photo file and its GeoPackage reference in one immutable version;
- explicit stale-version rejection rather than blended attribution;
- a native feature delete that Rockdev must quarantine;
- unchanged historical digest on reread; and
- no Topomare companion file in any version.

The acceptance runner uses fresh credentials, an internal Docker network, no
published container ports, uniquely named disposable volumes, and a temporary
host-loopback forwarder. It neither reads nor resets a deployed Mergin volume.

## Rejected alternative: semantic companion file

The earlier provisional design required
`topomare/rockdev-version-companion-v1.json` in every field version. It is
rejected and removed, not retained as a fallback.

Stock QGIS and Mergin clients do not produce that file. A post-sync service can
only add it in a later version with the service as author. Even if a custom
client placed it atomically beside the GeoPackage, co-location would not prove
that its UPSERT and DELETE claims match the actual GeoPackage. The previous
synthetic fixtures proved only that a reader could parse invented JSON; they
did not exercise CE, a GeoPackage, or native GeoDiff.

## Remaining release gates

- The deterministic `rockdev-field-v1` extractor and durable sequential poller
  are implemented and container-smoked in the digest-pinned production target.
  They cover initial snapshots, normal GeoDiff updates, forced empty updates,
  schema drift, bounded resources, exact intake-batch linkage, failure evidence,
  backoff, and interrupted-attempt recovery. Keep the `polling` profile disabled
  until the remaining gates pass.
- Run the reviewed QGIS project through supported desktop and Mergin mobile
  clients, including offline concurrency, retry/rebase, attachments, account
  disablement, and a configuration-only no-op sync.
- The disposable Mergin backup/restore gate in `ops/mergin-acceptance` proves
  a quiesced logical/database and storage restore into empty volumes, including
  exact historical manifest, GeoPackage, attachment, GeoDiff, and Redis
  evidence. A production release must repeat the same coordinated epoch with
  its Topomare database and protected release configuration.
- Audited project/account provisioning is implemented as the operator-only
  strict-manifest boundary in `ops/mergin-production/PROVISIONING.md`; its
  disposable cross-authority release gate still must pass. The attachment byte
  verifier/importer is implemented but must pass its database-role, container,
  live historical-byte, reconciliation-observability, and operator-recovery
  rehearsal gates.

Production polling remains disabled until those gates pass. If the permanent
CE credential and client experience is unacceptable, work stops for an EE or
maintained-fork decision; it does not add an authentication shim.
