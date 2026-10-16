# Reviewed fact protocol

RockDB owns these generated schemas and synthetic interoperability fixtures.
Regenerate with `npm --workspace @topomare/rockdb-contracts run build` followed by
`node scripts/export-spatial-fact-contracts.mjs`. Producers pin this directory
and the originating Git commit. JSON schemas specify structural validation;
the Zod source and fixtures also specify semantic validation.

For the new protocol, hash RFC 8785 canonical JSON using SHA-256. The fact hash
covers the entire revision except `factSha256` and `approval`; the payload hash
covers the complete envelope including actual approvals. Seal hashes omit only
the seal's `evidenceSha256`. Legacy v1 hashing and sealed payloads are unchanged.

A revision is scoped by `(sourceSystem, sourceId, observationId)`. Revision 1
has no predecessor. Later revisions name the immediately preceding revision
and keep the subject and field identity. Out-of-order delivery returns
`409 fact_predecessor_missing`; replay the predecessor before retrying. A
different value under an existing revision or idempotency key returns a
conflict. Retractions withdraw a source claim, not a physical climbing feature.

`spatial_observation` values use `SourceSpatialObservationV1`; `subject_relation`
values use `SourceSubjectRelationV1`; `climbing_discipline` values contain a
nonempty `disciplines` array. Other reviewed facts retain their bounded JSON
values. The same source-scoped subject identity must be used in coordinates,
relations and discipline evidence. A boulder or problem's relation to a sector
does not copy that sector's point onto the boulder or problem.

Source precision is not positional accuracy. A reference point is not an area
extent. Unknown values require explicit reasons. Normalized geometry requires
a known source reference system, axis order and a recorded transformation.
Image-only observations belong in separate evidence facts.

Visibility is part of the reviewed revision. Producers must display it during
approval; use `PRIVATE` when no reviewed publication scope exists. Consumers
must process `unavailable: true` feed items as withdrawals and must not expose
the previous cached value. A feed snapshot is bounded by `through`; use
`nextAfter` until `hasMore` is false. Importing a fact is not a new observation
and must not generate a publication or independent validation label.

The example coordinates in the fixtures are synthetic protocol data. They
are not approved production facts or benchmark ground truth.
