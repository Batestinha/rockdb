# Reviewed source publication commissioning

The release must include `compose.yaml`, `compose.heavy.yaml`, then
`compose.source-evidence.yaml`, followed by the generated security overlay.
`validate-deployment.mjs` selects and validates the source overlay when
`ROCKDB_SOURCE_EVIDENCE_ENABLED=true`; an enabled family with a missing overlay
fails validation. Install `systemd/topomare-rockdb-source-evidence.conf` as
`topomare-rockdb.service.d/source-evidence.conf` as part of that same release.
The drop-in makes both boot and stop use the reviewed effective files and preserves
the installed `runtime.env` followed by `release.env` input order.

Required release environment:

```
ROCKDB_SOURCE_EVIDENCE_ENABLED=true
ROCKDB_ENABLE_ROCKINGEST_TOPO=true
ROCKDB_ENABLE_ACCESS_FEATURE=true
ROCKDB_ENABLE_ACCESS_MAP=true
ROCKDB_ENABLE_PLACE_CONTEXT=true
ROCKDB_ROCKINGEST_EVIDENCE_ORIGIN=https://rockingest-provider:4103
ROCKDB_MEDIA_ROCKINGEST_SOURCE_ORIGIN=https://rockingest-provider:4103
ROCKDB_ROCKINGEST_EVIDENCE_TOKEN_SECRET_FILE=/etc/topomare/rockdb/secrets/rockingest-evidence-token
ROCKDB_ROCKINGEST_SOURCE_TOKEN_SECRET_FILE=/etc/topomare/rockdb/secrets/rockingest-source-token
ROCKDB_ROCKINGEST_PROVIDER_CA_FILE=/etc/topomare/rockdb/secrets/rockingest-provider-ca
ROCKDB_APPROVED_DELIVERY_TOKEN_SECRET_FILE=/etc/topomare/rockdb/secrets/approved-delivery-token
```

The evidence token file is mode 0400, UID 62006, mounted only into the API.
Its value matches Rockingest's `CATALOG_EVIDENCE_TOKEN_FILE`. The separate byte
token file is mode 0400, UID 62011, mounted only into the bounded `media-copy`
worker. Its value matches Rockingest's `CATALOG_SOURCE_TOKEN_FILE`. These machine
credentials do not authorize human review or fact submission. Keep them distinct
from every existing provider, media-copy and mutation credential. Keep the
Rockingest private provider routes outside its browser gateway.
The exact mirrored public CA is `root:root` mode `0444`, mounted only into API
and media-copy as `/run/secrets/rockingest-provider-ca`. Their `NODE_EXTRA_CA_CERTS`
uses that file with normal certificate and hostname verification. Rockingest's
separate private TLS listener is reachable as `rockingest-provider:4103` on the
provider network. Its leaf private key and CA signing key never enter RockDB.

Approved-source intake additionally requires migration 026 and Platform migration
075 with the paired exact-delivery routes. Its distinct transport token is mode
0400, UID 62006, mounted only into the API, and privately matches Rockingest's
approved-delivery token. Every attempt freshly verifies the actual human approval,
immutable payload hash, current Platform grants, Rockingest's native seal and
RockDB source-copy receipts. Logout does not invalidate an exact approval;
revocation and grant loss stop delivery. The machine token cannot approve facts
or publish canonical data. Approved source facts appear in Catalog review for
an authorized curator to link or decline, while canonical publication retains
the existing curator/proposal boundaries.

The authorized heavy-job launcher must use the same four effective Compose files,
followed by `/etc/topomare/rockdb/compose.heavy.security.yaml`, with both environment
files in the same order and `--profile heavy run --rm --no-deps media-copy`. Its existing shared lock,
single-copy concurrency and 2 GiB limit remain required. The steady 256 MiB media
gateway admits one raster response at a time; the 512 MiB API admits two, each
bounded to 64 MiB until the HTTP response finishes. Native canonical decoding runs
only in the bounded copy worker and Rockingest attestation lane.

Qualification gates: fresh 001–011 migration verification; provider and decoder
known-answer tests; exact browser-UUID V1/V2 replay; all four member source
families; independent geographic accuracy at most 10 m; private/retired target
scope; immutable media copy and machine receipt; capability failure without
schema fallback. Existing V1 snapshots retain their original bytes and archive
state. New V1 intake has an explicit immutable active marker.

These files define the coordinated release input. Creating secret files, changing
installed units, starting services and enabling production facts are release
actions owned by the main release coordinator.
