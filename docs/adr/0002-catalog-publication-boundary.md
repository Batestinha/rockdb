# ADR 0002: Catalog publication boundary

Status: accepted for implementation

## Decision

The catalog is the only owner of published climbing entities. Climbing ingest
and Rockdev submit proposals; neither writes catalog tables. Catalog entity IDs
are minted only after an explicit curator create, update, or merge decision.

Existing ingestion "canonical" rows are moved once into the catalog with
source references. After the bounded rollback window, ingestion's obsolete
canonical write path and tables are removed.

## Consequences

- Multiple sources can describe the same physical boulder without creating
  competing canonical records.
- Every published field retains source and decision provenance.
- Import/reconciliation tools remain outside runtime images.

