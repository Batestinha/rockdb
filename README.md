# RockDB

RockDB is part of **RockSuite**, the collective name for Rockingest,
Rockexplorer, RockDev and RockDB. RockSuite has no separate repository.
The [RockSuite climbing model and delivery contract](https://github.com/Batestinha/rockingest/blob/main/docs/rocksuite-climb-delivery.md)
defines internal Raw Facts, the shared RockSuite Language and delivery of one
assembled RockSuite Climb. Rockingest enforces the rules before delivery; RockDB
does not receive Raw Facts or finish source assembly. Genuine omissions
must be visible, and processing delays or failures must remain distinct. That
delivery migration is not yet implemented.

RockDB explores climbing places on a synchronized map and list. Advanced
Rockdev places appear automatically with their supporting context; Rockingest
facts retain their source review and evidence; climbing records are public. There is no RockDB acceptance
step. See [the active explorer architecture](docs/explorer.md).

The material below documents retained compatibility contracts and operations.
It does not define the current user workflow.

# RockDB

RockDB is the canonical climbing catalog in the Topomare six-repository
architecture. It owns proposal intake and review, publication, version history,
provenance, search, catalog-owned media, and catalog media reconciliation.

```text
rockingest ---- catalog proposal ----\
                                  RockDB -> reviewed canonical catalog
rockdev ------- catalog proposal ----/                 |
                                                      +-> catalog media
```

RockDB does not own users, grants, browser sessions, Rockdev working records,
Mergin storage, Drawpile operations, Piwigo, WABP, or source extraction. It
consumes the platform authorization provider and Rockdev evidence provider via
versioned, fail-closed HTTP contracts; it never connects to their databases.

## Repository contents

- `packages/contracts`: versioned RockDB proposal, review, publication, read,
  and catalog-media contracts.
- `services/api`: catalog HTTP API and domain services.
- `services/media-gateway`: catalog-owned append-only media copy ledger and
  object namespace.
- `apps/catalog-web`: catalog browse/search and curator review UI.
- `db/migrations`: RockDB-only schema and append-only migrations.
- `ops/production`: Docker-only production manifests and policy validation.
- `scripts/catalog-media-reconciliation.ts`: RockDB-only plan/apply engine,
  shipped only in the one-shot operator image described by `ops/production`.

## Execution contract

Production launches only immutable digest-pinned images. The production
manifests never build images and never invoke Node, migration scripts, or
operator logic on the host. The production stack includes a private
RockDB-owned PostGIS database and catalog-media volume; neither is shared with
Platform, Rockdev, or Rockingest. Development is intentionally separate and
may use the host Node toolchain, local images, and bind mounts.

Personal logbooks, entry videos, official beta and community grades are described in [docs/logbook.md](docs/logbook.md).

See [the architecture](docs/architecture.md) for domain boundaries and deployment checks. Repository
completion is determined by automated build, strict typecheck, tests, migration verification, and
production-policy validation. Runtime cutover still uses immutable images and verifies the Platform
and Rockdev provider boundaries without turning operator ceremonies into source blockers.

## Shared display preferences

Theme and interface language are shared with the Hub and its other child apps
in the same browser. Each app can change either setting. The default is dark
mode and Portuguese, independent of the operating system or browser language.
The presentation-only `topomare-ui-preferences-v1` cookie is scoped to the Hub
hostname; children are deployed directly under that hostname. It contains no
identity or authorization data. Visible tabs refresh within 1.5 seconds and
background tabs refresh on focus. React pages keep their forms and drafts.
Interface translations preserve user-entered names, messages, and evidence.
Unknown extension metadata falls back to English.

The producer-only `GET /v1/climbing/climb-delivery-documentary-capability`
negotiates the owner's documentary writer flag separately from existing strict
Rules 8/9 capabilities. It is a bounded, no-store relay under the ordinary
Rockingest delivery service bearer; browser cookies and query overrides are
not authority. Legacy owner/relay absence is not positive capability. No
feature setting, owner write, or public image rendering changes here.
