# RockDB explorer

RockDB is the read-only exploration application at rockdb.topomare.de. Users
browse climbing places on a synchronized 2D map and list, open the hierarchy,
search and filter, inspect source details, photos and topos, and save areas for
offline use. Mobile users switch between map and list. URL parameters preserve
filters, hierarchy, selection and camera. An item without its own recorded
position stays in the list; its parent's coordinates are never substituted.

## Source ownership

Rockdev owns working places and field edits. Every non-retired place whose own
lifecycle is `DEVELOPMENT_ADVANCED` is automatically projected to RockDB. Its
ancestors, problems, photos, verified drawing revisions, parking and relevant
shared approach paths provide context. A context ancestor need not be advanced.
Unfinished siblings and children are not included merely because their parent
qualifies. Shared context is retained while any eligible root needs it.

Rockingest owns review of extracted source facts. RockDB exposes delivered
current claims with their original visibility, lineage and citation. RockDB
has no second acceptance or publication workflow. Historical proposals,
approvals, delivery receipts and APIs remain immutable compatibility evidence;
they are not the explorer's intake path. Source identities stay distinct even
when names or coordinates coincide.

## Automatic projection

`rockdev.catalog-projection.v1` is a machine contract, separate from approved
fact envelopes. Source snapshots and receiver receipts are immutable. A durable
outbox retries in revision order; the receiver requires the exact predecessor
and deduplicates identical snapshot retries. One transaction replaces the
current complete closure. Omitted nodes are withdrawals and remain in history.
The initial snapshot backfills existing advanced places. Relevant source tables
mark the projection dirty; the worker runs every 15 seconds, with a five-minute
full reconciliation. A 10,000-node / 30 MiB bound fails explicitly rather than
truncating the graph. Delivery errors remain queued with bounded exponential
backoff. Monitor `rockdev.catalog_projection_outbox` attempts and age.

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

- `POST /v1/rockdev-projections`: authenticated machine snapshot intake.
- `GET /v1/explorer/items` and `/map`: filtered, paged source-scoped items.
- `GET /v1/explorer/detail?id=…`: read-only place and evidence details.
- `GET /v1/explorer/offline-manifest`: a consistent snapshot plus access context.
- `GET /v1/explorer/maps`, `/tiles/…`, `/media/…`: authenticated map/media reads.

Roll out append-only receiver migration 030 before producer migration 325 and
its token. Platform migration 082 enables the separate read-only offline device
ledger. Deploy only tested digest-qualified application images, then verify
backfill, receiver lag, source isolation and the Bloco dos Amores journey.
