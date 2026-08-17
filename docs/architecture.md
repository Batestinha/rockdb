# Target architecture and delivery gates

## Services

| Service | Sole authority |
| --- | --- |
| Keycloak | credentials, MFA/passkeys, OIDC sessions |
| Topomare IAM | stable users, identity links, applications, grants |
| Catalog | published places, problems, media, versions, provenance |
| Rockdev | accepted development observations and protected working media |
| Mergin Maps CE | field project, offline edits, synchronization history |
| Drawpile | collaborative layered drawing documents |
| Climbing ingest | immutable source evidence and candidate review |
| Piwigo | gallery presentation, media ownership projection and album ACL |
| WABP | WhatsApp identity, scopes, bot runtime and gallery transport |

No service may read or mutate another service's database. Cross-service changes
use authenticated APIs, immutable object references, idempotency keys, and
outboxes.

Rockdev browser actions enter the accepted ledger directly. Mergin changes enter
through sequential, provenance-bound reconciliation. These are two explicit
sources in one canonical ledger, not dual writes: Mergin remains a field-sync
satellite and cannot overwrite a direct action by matching names or coordinates.

## Publication lifecycle

Ingestion and Rockdev submit immutable, versioned proposals. The catalog owns
matching, explicit merge decisions, final IDs, publication, and subsequent
versions. A source can update a published entity only by submitting a proposal
against the catalog version it observed.

`development_advanced` is not a publication state. Rockdev publication uses a
separate lifecycle: `not_ready`, `ready_for_review`, `submitted`,
`changes_requested`, `published`.

Readiness is calculated server-side after `rockdev.curate` authorization. A
curator freezes the complete working hierarchy at one aggregate revision and
one visibility; the initial promotion event seals the snapshot's protected
blob and verified-export evidence links. Catalog submission must echo that
revision, visibility, and snapshot SHA-256. If any Rockdev child changes after
review, submission fails and a new snapshot is required. Rockdev submits only
through the catalog proposal service and never writes published catalog tables.

The Rockdev hierarchy is a working view of sites, boulders, protected photos,
and Drawpile line records. It is intentionally separate from Catalog's
published hierarchy and search; publishing or matching occurs only through an
explicit Catalog curator decision.

## Visibility

The catalog contains canonical entities with explicit visibility. A derived
read layer may also expose permitted Rockdev development records in a clearly
labelled Development mode, but that read layer does not make those records
canonical and cannot edit them.

Permission filters are applied before search, facets, counts, map tiles, and
hierarchy expansion.

## Media

Mergin attachments are submissions. Accepted originals are copied to protected,
content-addressed Rockdev storage. Starting a topo freezes uploader deletion,
creates one Drawpile drawing document, and installs a locked derivative
background. Each line has its own stable semantic layer. Drawpile locks are not
the trust boundary: only signed exports produced from an ACL-filtered replay,
with the protected background's canonical pixel hash verified, are proposed for
catalog publication. Workspace deletion never silently removes a published
catalog asset; legal/privacy purge is a separate audited operation.

Direct browser uploads use an authenticated protected-media gateway rather than
API filesystem access. Rockdev records an immutable upload declaration before
issuing the exact `PUT`, then accepts the object only after independent byte,
metadata, decoded-pixel, and decoder-digest verification. An unannotated photo
may be deleted by its uploader or a Rockdev administrator. **Start topo** freezes
that policy and creates the one-per-photo drawing plus its version 2 locked
background contract transactionally; from then on deletion is administrator
only and the background blob remains referenced. Every semantic line queues one
idempotent, separately mapped Drawpile layer command.

## Migration and rollback

There is no production dual-auth or dual-write interval. Before cutover, users
establish central credentials and one-shot tools create explicit identity
links. During a maintenance window, writes stop, coordinated snapshots are
taken, migrations run, new-only releases deploy, negative tests pass, and
writes resume.

Rollback restores all databases, images, environment manifests, and gateway
routing from the same epoch. Old code is never run against new schemas.
