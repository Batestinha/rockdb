# ADR 0007: Catalog media copy and reconciliation ledger

Status: accepted

## Decision

RockDB owns only the published Catalog media namespace:
`catalog/sha256/<prefix>/<sha256>`. Rockdev owns protected working media and
Drawpile exports. RockDB requests immutable source bytes through the strict
`topomare.rockdev.catalog-source.v1` provider contract; it has no Rockdev
database connection and no filesystem fallback.

Before calling Rockdev, the media service durably records the exact canonical
`CatalogMediaCopyRequestV1`. It validates the provider receipt, byte length,
byte digest, MIME type, decoded dimensions, canonical pixel digest, and
reviewed decoder digest. It then creates the content-addressed object without
overwrite and publishes one immutable copy receipt. Exact request replays are
idempotent; changed content under the same request UUID conflicts.

The Catalog API obtains proposal-bound source evidence through
`topomare.rockdev.catalog-evidence.v1`. After both photo and Drawpile copies are
verified, one RockDB transaction records media assets, provider evidence,
copy requests and receipts, line mappings, topo checkpoints, audit, and
outbox state. A failed database transaction can leave an unreferenced physical
copy; it cannot create a published topo without complete evidence.

Reconciliation is a RockDB-only, containerized one-shot. PLAN requires a
reviewed operator image ID, quiescence receipt, matching database/media backup
epoch, release manifest, and decoder digest. It compares the RockDB database
to the RockDB CAS and seals a canonical plan. APPLY requires the independently
reviewed plan digest, rechecks database references while holding the exclusive
RockDB media-reconciliation advisory lock, records an audited request, and
atomically moves only unreferenced objects into the run-specific quarantine
namespace. The API holds the matching session-level shared lock continuously
from external copy through checkpoint commit; the media-asset insert trigger
also takes it transactionally. A different direct writer is not permitted to
copy into the CAS before inserting an asset because its pre-insert interval
would not be serialized with reconciliation. Reconciliation provides no purge
operation.

## Production boundary

API and media receive separate private files containing the same catalog-copy
credential; Rockdev source access uses a distinct value. Production runs only
digest-pinned API, media, web, and operator images. Migration and
reconciliation profiles are one-shot and are never part of steady-state
startup. Development may use explicit local builds and host tooling.
