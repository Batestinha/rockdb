# Topomare Platform

This repository is the clean source boundary for Topomare accounts and
entitlements, the canonical climbing catalog, and the accepted Rockdev ledger.

It intentionally does not contain compatibility paths for Piwigo-owned
accounts or any previous Rockdev representation.

## Product flow

```text
guide source -> ingestion review --------\
                                         -> catalog proposal -> curator -> catalog
Rockdev web map -> accepted ledger ------/
Mergin offline sync -> reconciled intake /
                       |
                       +-> protected photos -> Drawpile -> immutable topo export
```

- Ingestion owns extraction evidence and candidate review.
- Mergin owns offline field editing and synchronization history.
- Rockdev owns online map actions, accepted observations, and their audit trail.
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
Rockdev map/hierarchy and state-transition workflow, intake/drawing ledgers,
direct boulder, protected-photo, transactionally frozen topo workflows,
immutable curator-reviewed Rockdev-to-Catalog proposal submission, and a
separate capability-authenticated protected-media gateway. The gateway, strict
Drawpile provisioning/layer contracts, crash-safe Drawpile outbox worker target,
and database reconciliation ledger are implemented but undeployed; the pinned
native-protocol companion that actually hosts sessions and writes layers is a
separate remaining gate, including provisioning its dedicated internal
`HOST`+`PERSIST` account and session operator authority. Mergin has a
digest-pinned, deployment-disabled production target, native exact-version
GeoPackage/GeoDiff extraction, and a durable sequential poller.
Reviewed Mergin desktop/mobile acceptance, account/project provisioning,
attachment import, coordinated backup/restore rehearsal, the reviewed Drawpile
browser/agent build and export verifier, Catalog topo-media import, production
deployment, and the coordinated Piwigo/WABP cutover remain release gates.
