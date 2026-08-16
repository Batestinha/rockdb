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

## Consequences

- Multiple sources can describe the same physical boulder without creating
  competing canonical records.
- Every published field retains source and decision provenance.
- Import/reconciliation tools remain outside runtime images.
