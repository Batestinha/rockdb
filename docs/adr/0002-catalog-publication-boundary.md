# ADR 0002: RockDB publication authority

Status: accepted

## Decision

RockDB is the sole owner of canonical climbing places, problems, topos,
versions, provenance, proposal review, and publication. Rockdev and Rockingest
submit versioned proposal envelopes through the RockDB API. They never receive
database credentials and never write `catalog.*` tables.

Every request that is not explicitly public is authorized by the Platform v1
request-authorization provider. RockDB forwards the request credential and
requested Catalog permission, validates fresh request-bound decision evidence,
and stores an immutable actor snapshot keyed by the Platform decision UUID.
There is no IAM schema, local session implementation, cached grant fallback, or
identity lookup by email/name in RockDB.

The publisher transaction locks existing entities in stable UUID order and
uses the hierarchy advisory lock before changing places. Curator decisions
mint or select canonical entity IDs explicitly. Every resulting version keeps
the proposal snapshot, source reference, observation, decision, publication
receipt, and audit event. A deferred database invariant requires each entity
to have exactly one matching typed row and a retained current version.

Production uses separate read and write credentials. The read role can query
only published Catalog projections. The write role has exact DML grants needed
by the API but no schema ownership or DDL. Reconciliation has a third,
function-scoped role. Migration ownership is a one-shot operator concern.

## Consequences

- sources can propose overlapping descriptions without competing canonical
  tables;
- permission filtering occurs before review search, ranking, facets, or counts;
- Platform or Rockdev provider failure is an explicit fail-closed response;
- rollback restores one coordinated RockDB database/media epoch and one
  complete digest-pinned release, never an old parallel writer.
