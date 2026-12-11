# RockDB explorer

The current climbing-place/discovery-lead distinction is defined by the [shared discovery contract](https://github.com/Batestinha/rockexplorer/blob/main/docs/discovery-leads.md): Busted is a negative lead outcome; successful containment/conversion retains lineage on the resulting climbing place. Archived climbing places are never map-visible.


RockDB is the read-only exploration application at rockdb.topomare.de. Users
browse climbing places on a synchronized 2D map and list, open the hierarchy,
search and filter, inspect source details, photos and topos, and save areas for
offline use. Mobile users switch between map and list. URL parameters preserve
filters, hierarchy, selection and camera. An item without its own recorded
position stays in the list; its parent's coordinates are never substituted.

Map, list/tree, marker artwork and topo presentation come from the same private
`Batestinha/rockexplorer` release used by Rockdev. `vendor/rockexplorer/release.json`
records the immutable artifact, source commit and SHA-256. Both apps update this
pin together; the pinned shared artifact is 1.14.0. Rockexplorer owns climbing
identity, hierarchy, lifecycle, access, source claims and media references.
Platform authorizes original application credentials, and RockDB provides viewer
workflows and offline read caches. Vector-source label metadata travels through
the authenticated tile adapter, preserving the common outdoor style offline.

Annotated topos appear before original photos. Their legend is bound to the
rendered image's document, revision and SHA-256; pending or empty drawings are
shown explicitly. Originals remain available separately and are never used as
an annotated-topo fallback.

## Source ownership

Rockexplorer owns one canonical record. Rockdev edits it, RockDB reads it, and
Rockingest contributes reviewed source evidence. Sharing changes visibility on
that same identity; it does not publish a second copy. Native photos and verified
topos use authenticated Rockdev media references. Original source claims,
corrections, immutable evidence and aliases survive imports and merges.

Regions are roots, areas belong to regions, sectors belong to areas, and every
boulder or low cliff has a sector, area and region. The owner enforces these
relationships and resolves display outlines before either app presents them.
Privacy applies before hierarchy traversal, counts and search; a private ancestor
can hide an otherwise member-visible child.

“Hide boulders without problems” starts enabled and persists in browser storage.
It filters map, list and related-place queries consistently. Offline downloads
retain all authorized records so the same preference can be changed offline.
Turning the filter off reveals photo-only boulders and their photos.

Rockingest owns review of extracted source facts. RockDB exposes delivered
current claims with their original visibility, lineage and citation. RockDB
has no second acceptance or publication workflow. Historical proposals,
approvals, delivery receipts and APIs remain immutable compatibility evidence;
they are not the explorer's intake path. Source identities stay distinct even
when names or coordinates coincide.

## Retained projection history

The following describes the former intake and publication implementation.
Canonical writers and publication gates are fenced after the Rockexplorer
cutover; these contracts and receipts remain history, not a second active model.

Rockdev previously consumed the Climbing Ingest public/member ledger through
`GET /v1/rockdev-projections/source-facts`, authenticated by the dedicated machine
projection bearer. Browser cookies and private claims are rejected at this
boundary. Import cursors resume at a fixed watermark and backfill from zero.
Source imports become ordinary working places and metadata-only problems in
Rockdev. Once an approved Rockdev projection carries an exact source binding,
the explorer uses its native identity and retains the visible source claims in
provenance. Old source links resolve to that node. Ambiguous bindings never
collapse subjects; a withdrawn native projection exposes the source node again.

## Automatic projection

`rockdev.catalog-projection.v2` is a machine contract, separate from approved
fact envelopes. Every eligible root carries immutable `publication` evidence (`STAGE_AUTOMATIC`
for the photo/stage policy; retained `CURATOR`/`V1_MIGRATION` for older decisions); v1
(advanced-only, lifecycle-derived) remains historical evidence. Source snapshots and receiver receipts are immutable. A durable
outbox retries in revision order; the receiver requires the exact predecessor
and deduplicates identical snapshot retries. One transaction replaces the
current complete closure. Omitted nodes are withdrawals and remain in history.
The initial snapshot backfills existing eligible boulders. Relevant source tables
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


## Shared workspace and geographic tools

Rockexplorer owns the complete 2D map/list workspace, common controls, symbols,
selection panels, measurement, geographic results, route planning and guidance.
RockDB supplies authorized owner records and permission checked HTTP adapters.
It does not expose Rockdev editing, discovery, working records or 3D tools.

The authenticated `/v2/explorer/search` forwards geographic queries to
Rockexplorer geography `/v2/search`, the same provider used by Rockdev. Shared
Places & POIs results are visible and selectable in both map and list views,
including mobile layouts and coordinate search. Requests use the existing
`catalog.view` authorization before contacting the provider. Version 1 tool
routes remain compatibility transports. No shared database credential is added.
The map provider also publishes immutable navigation dataset inventories and
individually hashed graph assets through `/navigation` and `/navigation/:sha/:index`.

Downloads can include geographic search for up to 500 km² and a covering offline
navigation graph. Graph bytes stay in the existing encrypted, device bound vault.
The app checks the saved inventory before starting the worker and verifies each
asset on read. Expired or locked access and damaged data fail closed. An online
permission failure is shown to the user; only transport unavailability can fall
back to an unlocked saved area. Existing saved maps without these optional fields
remain readable. Topos retain their verified revision and rendered image binding.

Both apps must pin the same immutable Rockexplorer tarball and integrity. Publish
and qualify that artifact before updating the application release images. Deploy
the provider API before the browser releases that require its endpoints.

## Layers, access and problem details

The map inventory includes Rockdev's published thematic releases, including rock
types, land classification, ownership and available ICNF layers. The shared
Rockexplorer controls and native renderer own their legends and filters. Private
scanner inputs remain with the development application.

`GET /v1/explorer/trails` and `/parkings` expose bounded, viewport-paged access
context through the provider. Authored free trail sections preserve difficulty
and notes; OpenStreetMap-backed sections continue to use the map dataset.
Approved approach paths and linked parking also appear in related place details
via `items?related=…`. Problem cards and numbered topo links show descriptions
and direct characteristics; ancestor characteristics are not silently inherited.

The private HTTPS listener on Rockdev's existing web gateway serves map-provider
calls and Platform request authorization. The production Compose manifest uses `ROCKDB_EXPLORER_PROVIDER_ORIGIN` and
`ROCKDB_PLATFORM_PRIVATE_PROVIDER_ORIGIN` set to `https://rockdev-explorer:8443`.
`ROCKDB_EXPLORER_PROVIDER_CA_FILE` is the combined trust bundle, retaining the
Rockingest provider CA. Verification and request-bound authorization remain
mandatory. Public origins stay configured for legacy operations and rollback.

New offline packs include selected parking and authored trails. Oversized access
selections require a smaller area. Partial imagery can be displayed online but
cannot be committed as a complete offline tile; online-only thematic layers are
explicitly excluded from downloads.

Verified map tiles are reused in a process-local LRU capped at 32 MiB and 256
basemap entries plus 64 imagery entries for five minutes. Every request still obtains current Platform
authorization before reading the cache. Partial tiles and failures are never
cached. Duplicate reads coalesce; the basemap admits four upstream reads, 128 unique
pending tiles and 256 subscribers. Imagery has two separate upstream slots, 32
pending tiles and 128 subscribers so a stalled photo provider cannot block the
basemap. The 32 MiB budget is split 24/8 MiB between them. Outgoing responses,
including cache hits, hold at most 16 MiB across 128 writes; clients that stop
draining are disconnected after 20 seconds. Queued work expires after ten seconds,
reads after twenty seconds, and abandoned requests release their work. Saturation
returns a retryable 429 instead of growing memory or upstream concurrency.

Both applications use the same shared composition code: complete basemap vectors,
terrain and symbols are committed together, while optional photographic
underlays load independently. This changes display scheduling only; immutable
source data, offline completeness checks and training inputs remain unchanged.

Shared search shows climbing records and Places & POIs in both map and list.
The same owner provider and shared 1.13.4 presentation are used by Rockdev. Empty
climbing results use a compact view so they do not bury POIs on mobile.

## Sport, trad and multi-pitch routes

Cliffs, routes and pitches are read from Rockexplorer with the same authorization as boulders. Roped filters combine protection style, French grade range and pitch count; ranges sort and filter by their lower bound. Boulders keep Font grades. Detail panels show source grades, gear, ordered pitches, belays, approaches and walking/rappel descents. Filtered maps retain authorized ancestor markers.

Saved collections and printed editions include the ordered pitch and walking-segment closure. Default collection counts count whole routes once; pitches count independently only when a pitch filter explicitly requests them. Frozen guidebooks render the retained source grade, pitch sequence, gear and descent details, including unavailable-conversion and incomplete-sequence states. Typed topo V2 keeps the existing image/revision/digest proof.

### Pending source geography (Rules 9 reader qualification)

An owner-issued climb processing item with a typed sourceAssessment and
PENDING status displays **Cliff position under review** or **Sector guide
map under review**. An authoritative sector guideMaps pending assessment
also appears in the list, detail and map context of adjacent records through
the owner's typed path/ancestor projection. It is neither a verified
omission nor a coordinate or route marker. A named physical cliff, guide
photograph, drawn line, independent recorded parking/trail, sector point
or previously verified map is not suppressed by this status. An unlocated
climb frames the nearest actually positioned ancestor, not a fabricated
footprint. Offline snapshots preserve the validated wire fields; old
snapshots cannot infer pending work from missing data.

This private qualification requires the matching immutable new Rockexplorer
reader package. Ship the shared reader and both apps before enabling the
owner and producer gates; no application-side completion or publication
decision is introduced.

### Documentary source photographs (shared reader 2.15.3)
An exact documentary citation accompanies each published documentary photo in
both the short item and the full view. Old saved views can identify it by the
same asset identity and SHA in their full media record; absent this evidence
legacy photographs remain unchanged. The list opens documentary photos by
their own name, not as a computed topo. Shared details show the original
attribution and a documentary label, not route or cleanup status.
A saved collection retains these identities and bytes; its guidebook shows a
selected climb's documentary photos as attributed photographs, without line
geometry and without using them in the containing rock's reference-photo
fallback. Map geometry and source line-pending states are unchanged.
Upgrade this strict reader before enabling the new owner short DTO and writer;
old package rollback additionally requires stopping the new short projection.


#### Deployment evidence (2026-12-05 UTC)

The coordinated normal signed reader release is active. The actually served
rockdb source is `4566830fd1f33f1ce406d18f5c4786904c4ad953`, shared SDK 2.15.3
(`9918d4918c2cfdb99a71cec08ca23b8cdaf3d8e798be5ec5c222b5436dcae7fd`).
The reader-only rule is that a source documentary photograph retains
its independently cited identity and credit, is shown as a documentary
photo (not a rendered line/topo or inferred reference picture), and does
not create geometry or resolve any pending source work.

- [Hosted six-role reader and browser qualification](https://github.com/Batestinha/rockexplorer/actions/runs/47520722328):
  four desktop/mobile app viewports and documentary/legacy controls; the
  accepted source inputs are immutable. These are not actual new guide
  deliveries.
- Signed enabled set
  `0e73d5f22c32bc51390fc7c2c02de76fc959269965a408eb1826a92388ff425a`.
  Actual stock activation/readback receipt
  `56325114d9a15a37fdfd5490833324207c5d5804be4a0566445c488f334d8793`:
  both apps and active revision worker returned HTTP 200; installed API
  and seven served web asset hashes match the qualified bytes. Separate
  read-only live verification receipt `981868b77995862dd1117592d65a53a770d08e5d1a69cd3b51412d90d43f7274`.
- Roll back as a signed two-app cohort only to the compatible bridge
  `9dbdbbd89345b3057fec4236463d82cdcd9abd20122aa26c1de23268a691c21d`.
  The old historical authority `3d5744315599c3362f24e59fe7016af3c0c966a63be5cdd48790b5e585431804`
  is not a valid rollback after RockDev schema 421. Never change the
  applied schema backward or re-enable new writer projections until all
  appropriate reader/owner qualification is complete. Production automatic
  guide imports remain retired; owner writer flags were not changed.
