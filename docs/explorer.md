# RockDB explorer

RockDB is the read-only exploration application at rockdb.topomare.de. Users
browse climbing places on a synchronized 2D map and list, open the hierarchy,
search and filter, inspect source details, photos and topos, and save areas for
offline use. Mobile users switch between map and list. URL parameters preserve
filters, hierarchy, selection and camera. An item without its own recorded
position stays in the list; its parent's coordinates are never substituted.

## Source ownership

Rockdev owns working places, field edits and publication. A curator publishes
a place by explicit, audited approval in Rockdev at any active lifecycle stage
(potential/unvisited, scouted, development started or advanced); Rockdev then
projects it to RockDB. RockDB validates and ingests producer-approved content
and adds no curation gate of its own. The explorer shows each place's stage
rather than assuming one. Ancestors, problems, photos, verified drawing
revisions, parking and relevant shared approach paths provide context; a
context ancestor need not be approved. Unapproved siblings and children are not
included merely because their parent is published. Shared context is retained
while any approved root needs it.

Rockingest owns review of extracted source facts. RockDB exposes delivered
current claims with their original visibility, lineage and citation. RockDB
has no second acceptance or publication workflow. Historical proposals,
approvals, delivery receipts and APIs remain immutable compatibility evidence;
they are not the explorer's intake path. Source identities stay distinct even
when names or coordinates coincide.

## Automatic projection

`rockdev.catalog-projection.v2` is a machine contract, separate from approved
fact envelopes. Every approved root carries its `publication` approval; v1
(advanced-only, lifecycle-derived) remains historical evidence. Source snapshots and receiver receipts are immutable. A durable
outbox retries in revision order; the receiver requires the exact predecessor
and deduplicates identical snapshot retries. One transaction replaces the
current complete closure. Omitted nodes are withdrawals and remain in history.
The initial snapshot backfills existing approved places. Relevant source tables
mark the projection dirty; the worker runs every 15 seconds, with a five-minute
full reconciliation. A 10,000-node / 30 MiB bound fails explicitly rather than
truncating the graph. Delivery errors remain queued with bounded exponential
backoff. Monitor `rockdev.catalog_projection_outbox` attempts and age.

### v1 to v2 cutover

Rockdev first calls `POST /v1/rockdev-projections/cutover` with a `cutoverId`.
Under the receive lock RockDB fences the source: it records the cutover
immutably (with audit) and returns the confirmed head. Replaying the same
`cutoverId` returns the identical receipt; a different one is a 409
`projection_cutover_conflict`. After fencing, new v1 snapshots are rejected
with `projection_contract_fenced` (an exact replay of an already-received v1
snapshot still returns its original receipt), and v2 snapshots are accepted
(before fencing they are rejected with `projection_contract_not_accepted`).
The first v2 snapshot carries `transition`: it names the fence's `cutoverId`,
continues exactly from the confirmed head and lists the undelivered v1
revisions it supersedes, which RockDB records. Later v2 snapshots require the
strict predecessor. `GET /v1/rockdev-projections/status?sourceId=…` reports the
accepted contract, fence and head.

A dedicated projection credential has no human approval authority. RockDB
view authorization is sufficient to explore projected content; no Rockdev user
grant is required. Rockingest visibility filtering precedes grouping, search,
counts and spatial filtering.

## Maps and media

The versioned `topomare.maps-2d-provider.v1` boundary exposes allowlisted
provider layers and revision-bound tile reads. RockDB serves authenticated,
same-origin tiles. Both applications use exactly `@topomare/maps-2d` 1.0.0,
including the shared renderer and road scale extracted from Rockdev. Glyphs
retain their upstream license and source receipts. The explorer offers plain
and topographic maps, imagery, geology, terrain shading, contours, roads,
trails, POIs and access overlays. It has no field editing or 3D mode.

Media reads require an immutable exported media reference. Verified bytes are
copied into RockDB's `explorer-objects` namespace, addressed by SHA-256.
Source object paths are never sent to browsers. Missing or pending media does
not hide the place. Historic copies follow the existing retention policy.

## Offline access

Platform issues a device/account-bound Ed25519 permit with only `catalog.view`,
valid for 30 days. RockDB has its own IndexedDB database and service worker.
A PIN-derived PBKDF2 key wraps a random AES-GCM data key; place snapshots and
asset bodies are encrypted with record-bound associated data. Plain storage
metadata contains only device identity, generic pack labels and progress.

Downloads include parent and approach context even beyond the chosen bounds.
Only layers whose provider allows offline use are included. Users see an
estimated size and can include photos/topos. Verified asset writes can resume;
a pack becomes available only after the encrypted snapshot is committed.
Refreshing creates a new complete pack before replacing the user's choice.
Old saved packs remain available for explicit deletion. Device revocation and
live grant loss are checked on reconnect; permits enforce expiry while fully
disconnected. Signing out or switching accounts removes the in-memory key.

## APIs

- `POST /v1/rockdev-projections`: historical machine snapshot intake, fenced per source after cutover.
- `POST /v1/rockdev-projections/cutover`, `GET /v1/rockdev-projections/status`: machine cutover fence and receiver state.
- `POST /v2/rockdev-projections`: authenticated machine snapshot intake of curator-approved places.
- `GET /v1/explorer/items` and `/map`: filtered, paged source-scoped items.
- `GET /v1/explorer/detail?id=…`: read-only place and evidence details.
- `GET /v1/explorer/offline-manifest`: a consistent snapshot plus access context.
- `GET /v1/explorer/maps`, `/tiles/…`, `/media/…`: authenticated map/media reads.

Roll out append-only receiver migration 030 before producer migration 325 and
its token, and receiver migration 031 (cutover fence and v2 intake) before the
producer switches to v2. Platform migration 082 enables the separate read-only offline device
ledger. Deploy only tested digest-qualified application images, then verify
backfill, receiver lag, source isolation and the Bloco dos Amores journey.
