# Supported reduced launch

This launch deliberately enables only the paths that have complete release
evidence. It is not the full media-authoring release described by the
architecture ADRs, and it must not be represented as such.

## Enabled scope

- Central Keycloak identities and `iam` application authorization.
- Hub, Catalog places/problems/search, and the non-topo Rockdev workflow.
- The subject-only Piwigo/WABP boundary and the single-owner WABP console,
  after their independently reviewed identity dry-runs and live operator
  prerequisites are complete.
- Digest-pinned Mergin CE collaboration and its already rehearsed account and
  project provisioning boundary.

## Required disabled scope

- Keep `TOPOMARE_CATALOG_MEDIA_IMPORT_ENABLED=0`. The API then has no Catalog
  media importer and returns `importer_unavailable` before any external copy.
- Start Mergin without the `polling` and `attachments` profiles. Do not deploy
  either worker for this launch.
- Do not deploy a Drawpile outbox worker, command agent, or any consumer of the
  `DRAWPILE_EXPORT_WRITE` capability.
- Do not admit Catalog topo-media proposals or publish topo entities. Direct
  browser photos remain Rockdev protected media and are not Catalog copy
  sources.

These are hard disables, not legacy fallbacks. No old identity, media, or
publication path is retained in their place.

The canonical technical origins remain `rockdevmap.topomare.de`,
`rockdevphotos.topomare.de`, and `rockdevdraw.topomare.de`; naming them in the
release contract does not enable the deferred Mergin polling/attachment or
Drawpile export workers.

## Data precondition

This scope is valid only for a fresh or reviewed database with no previously
checkpointed Catalog topo media. Before starting application writers, the
Catalog owner must run the following against the restored release database and
retain the single `t` result with the release evidence:

```sql
SELECT NOT EXISTS (SELECT 1 FROM catalog.media_import_receipts)
   AND NOT EXISTS (SELECT 1 FROM catalog.rockdev_topo_media_checkpoints)
   AND NOT EXISTS (SELECT 1 FROM catalog.media_import_asset_verifications)
   AND NOT EXISTS (SELECT 1 FROM catalog.topos) AS reduced_launch_media_empty;
```

If it returns `f`, stop. Do not delete, rewrite, or bypass the retained
evidence; use the full media release and its restore/reconciliation gates.

## Operator-owned prerequisites

The repository cannot manufacture production identities, DNS, certificates,
or snapshots. Before switching traffic, retain reviewed evidence for:

1. one coordinated freeze and restorable snapshot epoch for Central,
   Keycloak, WABP, Piwigo, Mergin, Redis, and configured object storage;
2. matching Central and WABP identity dry-run plan hashes, followed by the
   approved apply and immediate importer-capability revocation;
3. the configured WABP owner UUID matching
   `iam.identity_migration_ledgers.operator_console_owner_user_id` exactly;
4. `wabp.topomare.de` and one non-placeholder exact `*.ts.net` origin
   passing owner, wrong-user, cross-host, CSRF, logout, and revocation checks,
   with WABP attached as the only external console consumer of
   `topomare-browser-control` and pinned to exact internal session URL
   `http://topomare-central-api:3200/v1/integrations/operator-console/session`;
5. the Piwigo subject-only adapter and WABP callback runtime from the reviewed
   release set; and
6. one immutable manifest containing the source commits, image digests,
   rendered configuration hashes, gateway release, and snapshot identifiers.

Keep maintenance enabled and do not apply the identity ledger if any item is
missing. Rollback is a restore of the complete prior epoch, never a legacy
authentication or dual-write mode.

## Deferred enablement

Catalog topo media may be enabled only in a later reviewed release containing
all of the following together: migration 027's immutable PNG CAS constraint, a
real `DRAWPILE_EXPORT_WRITE` producer, a defined direct-photo source contract,
physical attachment and Catalog-copy rehearsals, and audited orphan-object
reconciliation. That release removes the production validation guard on
`TOPOMARE_CATALOG_MEDIA_IMPORT_ENABLED=1` only after those gates pass.
