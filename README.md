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
immutable curator-reviewed Rockdev-to-Catalog proposal submission with an
enforced API/Catalog/Mergin database-role split, and a
separate capability-authenticated protected-media gateway. The gateway, strict
Drawpile provisioning/layer contracts, crash-safe Drawpile outbox worker,
durable HTTPS command-agent candidate, and database reconciliation ledger are
implemented but undeployed. The combined command-agent image deliberately
remains release-blocked until its exact native-protocol image, route replay,
dedicated internal `HOST`+`PERSIST` account, server certificate, and derived
session-operator authority are pinned and rehearsed together. The runtime must
also pin the Topomare 2.3.0 server fork that advertises and implements
`topomare-durable-sync-v1`; the official stock image cannot back a durable
command receipt. Mergin has a
digest-pinned, deployment-disabled production target, native exact-version
GeoPackage/GeoDiff extraction, and a durable sequential poller.
Reviewed Mergin desktop/mobile acceptance, account/project provisioning,
attachment-import deployment rehearsal, coordinated backup/restore rehearsal, the reviewed Drawpile
browser/agent build and export verifier, Catalog topo-media import, production
deployment, and the coordinated Piwigo/WABP cutover remain release gates.

An explicitly reduced supported launch may proceed with the unfinished media
producer/import paths hard-disabled. Its exact scope, database precondition,
and operator-owned cutover evidence are defined in
[`ops/platform-runtime/SUPPORTED-LAUNCH.md`](ops/platform-runtime/SUPPORTED-LAUNCH.md).
