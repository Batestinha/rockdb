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
through a Catalog-owned sealed-snapshot database function in the same
transaction as its receipt; the ordinary API role has zero direct Catalog DML.
Proposal review/publication/media import use a dedicated Catalog publisher
pool, while Mergin uses a separate intake-only login with no Catalog access or
submission-function privilege. Its reconciliation writes are limited to the
named intake/cursor columns; the only IAM lock capability is a no-argument
owner-defined function for the exact Rockdev application enabled flag. The
worker can also execute the pure immutable naming helper required by the
Rockdev outbox shape constraint; that helper reads and mutates no state.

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

The same gateway also owns a physically separate, append-only source-image CAS
for historical Mergin attachments and verified Drawpile export artifacts. The
two producer credentials and the Catalog source-read credential are mutually
distinct. Canonical requests and receipts make interrupted writes replayable;
Catalog reads rehash and re-decode the retained source before copying it into
its own namespace. Source objects are not eligible for protected-media cleanup.

Catalog publication never points at Rockdev or Drawpile object keys. A curator
first requests verified copies into the Catalog content-addressed namespace;
each proposal/topo/role edge retains the exact canonical copy request, verifier
receipt, rights declaration, and digest even when two edges reuse one byte-identical
Catalog asset. The copy is necessarily an external side effect before the
database checkpoint transaction. Request IDs and destination keys are therefore
deterministic, so retrying the same import reconciles a completed copy instead of
creating another object. The gateway's concrete copy ledger uses the exact
source request/receipt identity, re-verifies both namespaces on every replay,
and retains request-only or object-without-receipt crash states for recovery.
If the database transaction still cannot commit, the
copy remains unreferenced: the Catalog object-store operator must inventory
`catalog/sha256/` against `catalog.media_assets` and the immutable verification
ledger, quarantine unmatched objects for the configured retention interval, and
route physical removal through the audited media-retention workflow. An object
listing alone must never be promoted into a Catalog checkpoint, and an unmatched
object must never be deleted inline with an API failure. The bounded copy-ledger
inventory accepts optional database evidence for this classification but never
discovers, promotes, quarantines, or deletes. Source producers and the physical
release rehearsal remain independent gates.

## Migration and rollback

There is no production dual-auth or dual-write interval. Before cutover, users
establish central credentials and one-shot tools create explicit identity
links. During a maintenance window, writes stop, coordinated snapshots are
taken, migrations run, new-only releases deploy, negative tests pass, and
writes resume.

Rollback restores all databases, images, environment manifests, and gateway
routing from the same epoch. Old code is never run against new schemas.
