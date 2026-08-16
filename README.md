# Topomare Platform

This repository is the clean source boundary for Topomare accounts and
entitlements, the canonical climbing catalog, and the accepted Rockdev ledger.

It intentionally does not contain compatibility paths for Piwigo-owned
accounts or any previous Rockdev representation.

## Product flow

```text
guide source -> ingestion review ----\
                                     -> catalog proposal -> curator -> catalog
Mergin -> Rockdev accepted ledger ---/
                       |
                       +-> protected photos -> Drawpile -> immutable topo export
```

- Ingestion owns extraction evidence and candidate review.
- Mergin owns field editing and offline synchronization.
- Rockdev accepts and audits development observations.
- Catalog owns published climbing facts and immutable versions.
- Keycloak owns credentials; `iam` owns application authorization.

See [architecture](docs/architecture.md) and the records in `docs/adr` before
changing a service boundary.

## Status

Foundation implementation is in progress. Nothing in this repository is a
production deployment until the migration, restore, and release gates in the
architecture document are complete.

The repository currently contains the identity and permission ledger,
authenticated hub/catalog foundations, canonical catalog publication,
Rockdev intake/drawing ledgers, and pre-production Mergin and Drawpile
boundaries. Live Mergin polling, the reviewed Drawpile browser/agent build, and
the coordinated Piwigo/WABP cutover remain release gates.
