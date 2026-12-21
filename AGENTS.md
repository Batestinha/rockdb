# RockDB Repository Rules

RockSuite is the official collective name for Rockingest, Rockexplorer, RockDev
and RockDB; no separate repository is added. Follow the accepted
[climb delivery contract](https://github.com/Batestinha/rockingest/blob/main/docs/rocksuite-climb-delivery.md):
Rockingest retains **Raw Facts** internally and assembles **RockSuite Records**
in the **RockSuite Language**. It enforces the rules before delivering one
**RockSuite Climb**; no Raw Fact delivery or downstream source repair is allowed.
Rockexplorer checks and maintains authoritative records, and RockDB presents them.
One climb is an import, including a genuinely incomplete, possibly unnamed climb whose
omissions are shown and whose whereabouts are source-supported. Processing still owed is pending or failed work, not absent
information. The v2 implementation uses shared package 2.0.0 and migration
057. Raw Fact delivery is fenced. Report runtime activation separately from
source implementation and test results.

## Purpose and boundaries

RockDB is the viewer of Rockexplorer climbing records. Rockexplorer owns shared
identity, source claims, corrections, hierarchy, lifecycle, access, characteristics,
media/topo references and learning eligibility. RockDB owns viewer workflows and
offline read caches. Existing catalog tables and projections remain migration
history after the completed authority cutover; do not add independent
shared-record rules here. Producers own source capture and fact review.
RockDB does not add an acceptance or publication
step for catalog facts. See `docs/explorer.md` for the active workflow. Historical
contracts and receipts remain compatibility evidence.

RockDB also owns account-scoped community data (`community` schema, see
`docs/logbook.md`): personal logbook entries, entry videos, the official RockDB
beta selection and consented voting. RockExplorer computes authoritative grade and quality from one current eligible vote per person and field, with five completed-ascent voters required to establish consensus. RockDB transports the durable vote outbox and displays the shared owner-issued RecordView. Retain historical manual overrides without applying them. Neither this app nor its offline cache resolves climbing facts or grades independently.
It does not implement Topomare IAM, grants, sessions, the application hub,
Rockdev working state, Mergin projects, protected working media, Drawpile,
Piwigo, WhatsApp, or source extraction. Cross-domain input is accepted only
through versioned contracts and authenticated provider APIs. RockDB never
reads or writes another domain's database or object-storage namespace.

## Identity and authorization

- `topomare-platform` owns users, sessions, grants, and application enablement.
- RockDB stores only opaque `topomare_user_id` values and immutable display
  snapshots for audit presentation. A display name is never an identity key.
- Permission scope is resolved by the versioned platform authorization
  provider before filtering, search, ranking, facets, counts, review, or
  mutation.
- Missing, malformed, unavailable, or stale provider evidence fails closed.
- Do not add local IAM tables, local browser sessions, copied grant logic,
  dual authentication, fallbacks, or read-through access to platform data.

## Catalog and media safety

- Legacy proposals remain immutable, versioned history. Rockingest owns source
  capture, review, interpretation and RockSuite Climb assembly. Rockexplorer owns
  accepted RockSuite Records and retains their provenance and corrections.
  RockDB reads those owner records without another source-curation gate. Preserve
  source-scoped identities and conflicting claims; do not silently merge them.
- Preserve source provenance, proposal payload hashes, publication receipts,
  and catalog version history.
- Rockdev and Rockingest use the Rockexplorer API; neither writes catalog tables.
  Former RockDB intake and publication gates remain fenced.
- Rockdev media evidence is obtained through the versioned Rockdev provider.
  RockDB copies verified bytes into its own append-only catalog namespace and
  never publishes a Rockdev object key.
- Physical deletion uses a reconciliation plan, audited quarantine event, and
  retention delay. Never delete media inline with an API failure.
- Database migrations are append-only after deployment. Do not edit an applied
  RockDB migration.

## Production execution

- Every production application, migration, worker, reconciliation operation,
  and scheduled job runs in a container from an immutable digest-pinned image.
- Production Compose manifests contain `image:` references only: no `build:`,
  mutable tags, host application commands, host runtimes, or host fallback.
- The host may provide Docker, storage mounts, secret files, firewall/network
  policy, and boot orchestration. A host timer may only launch a digest-pinned
  one-shot container.
- Development may use Node on the host, local images, bind mounts, and explicit
  development Compose files. Development paths must never be presented as a
  production launch procedure.

## Implementation and verification

- Use Node.js 22+, TypeScript strict mode, Zod at external boundaries, and
  parameterized SQL.
- Keep handlers small; domain rules belong in services and transactions.
- Security-sensitive and administrative actions require immutable audit events.
- Frontends use React, the shared @topomare/ui Adwaita components, Lucide icons, and accessible named controls.
- Ordinary tests must not depend on live services or production accounts.
  Explicitly invoked `test:e2e:live` uses the reviewed Platform machine-account
  lease path and existing live read-only places; see `docs/live-e2e.md`.
  Human credentials and producer fixture mutations are outside that suite.
- Before handoff run format/lint where configured, typecheck, unit tests,
  integration tests, empty-database migration tests, and rebuilt-container
  smoke tests for every changed image. When container execution is explicitly
  out of scope, report that gate as unrun rather than substituting host tests.
- Commit meaningful milestones and inspect `git status` after each commit.

## Brand wording

User-facing Portuguese uses “Topo & Maré” without an article: “de Topo & Maré”,
“em Topo & Maré”, and “para Topo & Maré”. Use “Hub” as the Hub header subtitle.
Presentation names do not change stable application identifiers.

## Discovery and climbing-place distinction

Follow the shared [discovery lead contract](https://github.com/Batestinha/rockexplorer/blob/main/docs/discovery-leads.md). Boulders, cliffs and gyms are climbing places. Busted belongs only to opportunities and search areas. Successful area containment or direct conversion consumes the lead and retains provenance on the resulting place; successful leads have no map visibility toggle. Separate legend toggles expose only busted search areas and busted opportunities. Archived climbing places never appear on the map.
