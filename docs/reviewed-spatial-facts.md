# Reviewed spatial facts

Rockingest owns extraction, normalization and human source approval. RockDB
accepts its exact approved revisions at `POST /v2/catalog/approved-deliveries`
using the existing distinct delivery credential, current Platform approval
authority, a fresh V2 Rockingest seal, and verified catalog source copies.
There is no second source-curation step. V1 deliveries remain readable.

`GET /v1/catalog/spatial-facts` exposes the revision feed through `catalog.view`;
anonymous readers receive public evidence only. Parameters are `after`,
`through`, `limit`, `bbox` (west,south,east,north) and `sourceSystem`. Read the
first page's `through` until `hasMore` is false. Then start another snapshot
using `after=nextAfter`. Keep a cursor separately for every filter and audience.
Do not reuse a public cursor for a newly privileged reader. Private responses
are not cacheable. Recheck authorization and purge private local state on logout.

Apply every observation revision by producer + source + observation identity.
`unavailable=true` removes locally retained evidence without revealing a newer
private value. A retraction withdraws a source claim; it does not assert that
the rock no longer exists. Historical geographic matches retain moved and
withdrawn records in an area's feed so consumers can remove them. Immutable
revisions preserve corrections and contradictory source claims separately.

Sector locations are area references. Parent relations preserve useful evidence
for unlocated child boulders. They never supply invented child coordinates,
accuracy buffers, field polygons, or exact object labels. Map image coordinates
belong to image evidence and cannot be treated as EPSG:4326 positions. Printed
coordinate precision and horizontal accuracy are separate facts. Missing CRS,
datum, transformation, uncertainty or extent carries an explicit unknown reason.

Scanner-derived ancestry survives revisions and cross-producer derivation.
Consumers must exclude these claims from independent scanner qualification.
Sharing and identity reconciliation are separate: source subjects are not
silently merged into canonical places merely because coordinates are close.

The optional Rockdev path is `POST /v1/catalog/reviewed-deliveries`, with its own
`ROCKDB_REVIEWED_DELIVERY_TOKEN_FILE`, current Rockdev Platform approval and a
fresh Rockdev review seal. It admits retained human-reviewed place facts only.
Leave this credential unset until the matching producer and Platform routes
are deployed. Existing protected media-copy requirements remain in force;
facts do not grant access to working media or publish object-storage keys.

V2 hashes use RFC 8785 (`canonicalFactsJson`). Existing V1 PostgreSQL-oriented
hashing is unchanged. Generated schemas and a cross-language byte/hash fixture
are in `packages/contracts/schemas`. SQL migration 028 adds the ledger, heads,
delivery receipts, and indexed PostGIS geography. Receipt and fact history are
append-only. A missing predecessor is retryable after its prior delivery;
divergent revisions and identities require producer reconciliation.

Validation includes an actual synthetic Rockingest prepare/approve/seal output,
source-byte hash verification, immediate private sector reads, immutable
history, correction, withdrawal, visibility downgrade, bounded pagination and
scanner ancestry checks. These fixtures are not production approvals or field
ground truth.

The production source-evidence overlay commissions Rockdev delivery with its own
`reviewed-delivery-token`, separate from Rockingest transport, evidence, media
and Platform credentials. Mount the same new credential only into the Rockdev
producer and RockDB receiver. Source approval remains in the producer. No
production facts or approval claims are created during commissioning.
