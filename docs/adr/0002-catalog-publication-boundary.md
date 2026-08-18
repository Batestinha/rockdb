# ADR 0002: Catalog publication boundary

Status: accepted for implementation

## Decision

The catalog is the only owner of published climbing entities. Climbing ingest
and Rockdev submit proposals; neither writes catalog tables. Catalog entity IDs
are minted only after an explicit curator create, update, or merge decision.

Existing ingestion "canonical" rows are moved once into the catalog with
source references. After the bounded rollback window, ingestion's obsolete
canonical write path and tables are removed.

Canonical writes are accepted only through the catalog publication service.
Its transaction runs at `READ COMMITTED`, locks each existing entity in stable
ID order, and acquires the catalog hierarchy advisory lock before reading or
changing places. Runtime and integration roles must not receive direct write
privileges on catalog tables. Database triggers are defense in depth; arbitrary
direct SQL at a different isolation level is not a supported write interface.

Rockdev's runtime submission path is narrower than the generic proposal
contract. A `rockdev.curate` user first reviews readiness for one exact site
aggregate revision and visibility. Rockdev then stores and seals an immutable
snapshot containing its hierarchy, accepted protected-photo evidence, verified
Drawpile exports, and the derived `CatalogProposalEnvelopeV1`. Submission reads
that envelope back from the sealed snapshot and invokes one Catalog-owned
`SECURITY DEFINER` function inside the same transaction that records the
Rockdev submission, promotion event, audit event, and outbox message. The
function accepts only a snapshot ID and exact derived-envelope digest,
revalidates immutable snapshot identity, current aggregate revision, review
event, and curator grant, and derives the Catalog row itself. The API runtime
has no direct Catalog DML; Mergin uses a separate login with neither Catalog
access nor execute privilege on this function. The public generic proposal
route is ingestion-only and rejects caller-authored Rockdev envelopes.

All other proposal, review, publication, and media-import writes use the
dedicated `topomare_catalog_publisher` login. That login has exact Catalog and
audit grants but no IAM or Rockdev DML.

## Consequences

- Multiple sources can describe the same physical boulder without creating
  competing canonical records.
- Every published field retains source and decision provenance.
- Import/reconciliation tools remain outside runtime images.
