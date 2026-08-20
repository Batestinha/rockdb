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
operator logic on the host. Development is intentionally separate and may use
the host Node toolchain, local images, and bind mounts.

See [the architecture](docs/architecture.md) for domain boundaries and
cutover blockers. No release is production-ready until the platform provider,
Rockdev evidence provider, split restore, immutable image publication, and
container smoke gates are all proven for one coordinated release epoch.
