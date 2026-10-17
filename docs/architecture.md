> Historical architecture. The active read-only workflow is documented in [explorer.md](explorer.md). Proposal acceptance below describes retained compatibility services.

# RockDB architecture

## Authority

Approach names in Catalog access v5 may be null. Migration 029 preserves all
existing names and still requires names for other access feature kinds.
Read projections display “Unnamed approach”; this is never written as a name.
Free sections retain strict path evidence, source ancestry and pinned traversal
metadata supplied in reviewed proposals. RockDB publication remains independent
of RockDev's OpenStreetMap review and upload lifecycle.

RockDB is the only writer of canonical catalog records. Its database contains
only RockDB migration metadata, immutable audit evidence, and the `catalog`
domain. Other repositories submit proposals through the API and consume
published representations through read APIs or outbox events.

| Boundary | Owner | RockDB relationship |
| --- | --- | --- |
| users, sessions, grants, app enablement | `topomare-platform` | versioned authorization provider |
| working maps, Mergin, protected media, Drawpile | `rockdev` | proposal and immutable evidence provider |
| source extraction and candidate review | `rockingest` | proposal producer |
| canonical entities and catalog media | `rockdb` | sole database and object-store writer |
| Piwigo presentation | `gallery` | published media/event consumer |
| WhatsApp transport | `wabp` | public catalog/Gallery consumer |

There are no cross-database foreign keys, shared schemas, direct domain-table
writes, or host-filesystem shortcuts. Provider failure is an authorization or
source-evidence failure, never a reason to consult a legacy schema.

## Versioned contracts

RockDB publishes strict v1 proposal, review, publication, read, and
catalog-media schemas from `@topomare/rockdb-contracts`. Producers pin an exact
artifact version; a contract version changes instead of adding a runtime shim.

RockDB consumes two owner-published contracts:

- `topomare.platform.request-authorization.v1`: authenticates the incoming
  browser or service request and returns an opaque Topomare user plus a
  deny-wins resource scope for one permission. The scope is applied before any
  search, ranking, facet, count, list, detail, or mutation query.
- `topomare.rockdev.catalog-evidence.v1`: returns immutable, receipt-bound media
  evidence for one exact proposal payload hash. The response includes its own
  canonical digest and expiry; RockDB revalidates it before copying bytes and
  again before committing a checkpoint.

The consumer schemas in this repository are strict mirrors used to fail closed
at runtime. Automated compatibility fixtures prove the repository boundary; an actual deployment
also verifies that the configured provider endpoints advertise the same schema IDs.

RockDB authenticates to the Platform endpoint with its dedicated
`topomare-rockdb-api-service` confidential client. It obtains short-lived
client-credentials tokens from the canonical issuer, accepts only a sole
`topomare-api` audience, exact service-client party, RS256 JWT, and bounded
lifetime, and refreshes before expiry. No static production Platform JWT is
stored or accepted as a fallback. The pinned owner fixture lives at
`packages/contracts/fixtures/platform-request-authorization-v1.json`.

## Proposal and publication lifecycle

Rockdev and Rockingest submit immutable envelopes. The authenticated actor must
match `submittedByUserId`; service delegation, if introduced, requires a new
explicit contract version. Idempotency is scoped by source system. Curators may
request changes, reject, explicitly match/create each entity, and publish an
immutable version. Automated matching may suggest a target but never decides.

Catalog actor snapshots contain `topomare_user_id`, display text, provider
evidence digest, and observation time. They are audit presentation data, not
an IAM projection and not an authorization source.

## Read permission ordering

Anonymous reads are restricted to `PUBLIC`. Authenticated visibility and
resource scope come from the platform provider. SQL first creates an authorized
relation, then applies query text, hierarchy filters, ranking, ordering, and
counting. A broad query followed by response filtering is forbidden.

## Catalog media

RockDB never points a published topo at a Rockdev key. A curator requests a
copy using exact proposal/evidence identifiers and rights declarations. The
RockDB media service records the request before fetching a receipt-bound source
from Rockdev, rehashes and decodes the bytes, writes the deterministic
`catalog/sha256/<prefix>/<sha256>` object, and records an immutable receipt.
Only that receipt can become a database media checkpoint.

Interrupted copies remain recoverable. Unreferenced physical objects are
planned, quarantined, audited, and retained. Purge is deliberately not
implemented by this release. The
reconciliation operator is a one-shot image and is not part of API or media
runtime images.

## Production and development

Production uses only digest-pinned repository images. Compose contains no
build directives or host application commands. Migrations and scheduled work
are one-shot containers. The host owns only Docker, storage mounts, secret
files, firewall/network policy, and boot orchestration.

Platform Caddy is the sole external ingress. It reaches the Catalog API and web
through distinct host-loopback publications; no Platform container joins a
RockDB network. RockDB API separately advertises `rockdb-api` on
`topomare-providers-v1` for strict internal consumers such as Rockingest.
Database, media, private app, and web-isolation networks never join Platform.

Development may run `npm` on the host or use local Compose builds. Development
files use loopback addresses and clearly local credentials and cannot satisfy
the production release validator.

## Cutover and rollback

The split is a one-time RockDB-owned epoch: stop RockDB writes, snapshot its
database and catalog media together, export only catalog/audit data, import
opaque actor snapshots, verify hashes and row counts, deploy digest-pinned
images, switch its routes, and run negative provider-boundary tests. Rollback
restores RockDB's database/media epoch and previous digest set. Independently
deployed producers or Platform are rolled back only when their own release has
changed; RockDB does not require an all-repository rollback ceremony. New code
never runs against the old shared schema and no runtime dual-write or
compatibility lookup exists.
