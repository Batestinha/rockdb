# Platform runtime operations and cutover gates

The deliberately reduced launch that leaves attachment polling, Drawpile
export, and Catalog topo media disabled is defined in
[SUPPORTED-LAUNCH.md](SUPPORTED-LAUNCH.md). Its hard-disable and empty-ledger
preconditions apply in addition to the relevant identity, backup, gateway, and
operator checks below. It does not claim completion of the full media release.

## Release gate

Publishing any Topomare hostname requires all of the following from one source
commit and one versioned deployment manifest:

1. every image and build base is immutable-digest pinned and provenance is
   recorded, including the no-overwrite GHCR publication receipt and its
   verified remote RepoDigests;
2. offline validation, policy tests, repository unit/type/build gates, all
   migrations from an empty database, and the isolated integration suite pass;
3. the rendered Keycloak realm has registration disabled, exact callbacks,
   distinct browser/service clients, and no users or credentials embedded;
   the existing Rockdev client has only the exact `rockdev.topomare.de` and
   `rockdevdraw.topomare.de` callbacks/origins, with independent host-only
   sessions and no wildcard;
   climbing-ingest has one confidential client bound only to
   `https://rockingest.topomare.de`, with no alternate browser origin,
   with no token or client-secret material present in either browser runtime;
   the temporary master administrator is deleted, the bootstrap secret is
   retired, a named permanent administrator has strong MFA, and live realm
   state is reconciled against the create-only import declaration;
4. the API runtime, Catalog publisher, and Mergin worker roles are independent,
   non-owner/non-superuser logins; runtime has zero direct Catalog DML,
   publisher has no IAM/Rockdev DML, Mergin cannot read promotion snapshots or
   invoke the sealed submission bridge, and Mergin has no IAM DML or
   operator/promotion-field update privilege; none can mutate identity
   migration receipts or provider projections;
5. the reviewed application registry enables only actually deployed services;
6. the media gateway, Mergin intake, Drawpile external auth/client/agent, Piwigo
   projection, WABP service boundary, and callback receiver pass their own
   release gates;
7. the signed identity ledger dry-run plan hash is explicitly approved, and
   every human mapping and the sole console owner are resolved without
   email/JID/name inference;
8. a coordinated restore rehearsal has restored Postgres (both databases),
   Keycloak state, WABP databases/queues, Piwigo database/media, Drawpile
   state, Mergin state, and protected object storage from the same epoch; and
9. the versioned Caddy/gateway release passes exact-host, unknown-host,
   forwarded-header, CSP, CSRF, OIDC callback, WebSocket and SSE tests.

The host firewall or an authenticated egress proxy must also constrain the
ordinary Docker egress network to reviewed OIDC, media, Mergin, mail, and map
destinations. The Compose network by itself is not an egress allowlist.
The reduced launch's API-only decision, literal-address rotation procedure and
mandatory DNS/TCP probes are defined in
[ORDINARY-EGRESS.md](ORDINARY-EGRESS.md); absent probe evidence blocks release.
The separate `topomare-host-publication` bridge is never ordinary egress: its
versioned nftables guard, systemd-before-Docker ordering, disabled masquerade
and inter-container communication, inert DNS upstream, exact five-member set,
and live negative probes are mandatory. A requested `ports:` entry in rendered
Compose is not evidence of publication; the release gate requires the matching
active `NetworkSettings.Ports` entries and loopback smoke.

## Upgrade order

1. Put affected public routes behind a reviewed maintenance response and stop
   new identity, Gallery, Rockdev, callback and upload mutations.
2. Drain or explicitly cancel every durable job named in the WABP/Piwigo and
   Rockdev cutover preflights.
3. Record one capture-epoch manifest and take coordinated snapshots. Do not
   snapshot one component and let writes resume before the rest are captured.
4. Start only Postgres. On an existing deployment, require a container
   recreation, not a restart, so the inert external-DNS setting is effective.
   Run `provision-service-database-roles` first so existing clusters
   create/adopt the exact runtime, Catalog publisher, and Mergin worker
   logins and rotate them from the mounted credentials. Then run `migrate`,
   `provision-runtime-access`, `provision-media-retention-access`, and
   `reconcile-applications`, in that order. Review every receipt. Keep
   application and worker processes stopped until both role rotators have
   terminated stale sessions and the grants are complete.
5. On an existing deployment, stop API and Keycloak before installing the
   ordinary-egress guard; the new policy does not govern their old project
   egress bridge. Install/validate both the host-publication and
   ordinary-egress guards without restarting Docker, then start Keycloak/API/web
   behind loopback. Recreate, rather than restart, exactly `keycloak`, `api`,
   `media-retention-worker`, `media-gateway`, `hub-web`, `catalog-web`, and
   `rockdev-web` in dependency-safe order after both external bridges exist.
   Verify the old `${COMPOSE_PROJECT_NAME}_egress` network has zero members
   before removing only that network. A restart cannot detach the old network,
   attach the new one, replace DNS settings, or rewrite the API host pins.
   Run `validate.sh --require-running-bindings`, `smoke.sh`, and authenticated
   browser/API negative tests through a local exact-Host gateway route.
6. Apply the already-approved signed identity ledger through the dedicated
   one-shot importer role; revoke that role immediately afterward.
7. Deploy Piwigo, WABP, callback, media, and Mergin components from the
   matching release set. For the reduced launch, leave both Mergin worker
   profiles and every Drawpile worker/agent absent as required by
   `SUPPORTED-LAUNCH.md`. Old login/register/link endpoints must be absent,
   not redirected.
8. Atomically switch the versioned gateway release. Publish DNS/tunnel routes
   only after local exact-host smoke succeeds.
9. Verify hub 0/1/many application behavior, Piwigo same-user projection,
   WABP subject upload/idempotency, console domain and Tailscale login, Rockdev
   map/hierarchy/media/Drawpile, climbing-ingest login and CSRF behavior on its
   exact public origin, Catalog search, revocation, and real audit attribution.

## Failure and rollback

Do not run old binaries against new schemas or partially undo individual
migrations. If any blocking check fails:

1. keep or restore the maintenance gate and stop all writers;
2. preserve the failed state as a separate forensic snapshot;
3. restore every component from the prior coordinated epoch, including both
   Postgres databases and the exact prior Keycloak/gateway/image manifests;
4. restore the prior release as one set; and
5. rerun its complete smoke suite before reopening traffic.

There is no dual-auth, dual-write, fallback lookup, dormant endpoint, or
read-through compatibility mode for rollback.

## Backups

Postgres contains both `topomare` and `topomare_keycloak`. A valid recovery
point must capture both while the API and Keycloak are stopped or otherwise
proven quiescent. It also records:

- database dump hashes and restore commands;
- the source commit, runtime VERSION, image RepoDigests and rendered Compose;
- the secret-bearing realm file hash (not its contents in an ordinary report);
- application-registry hash;
- the corresponding WABP, Piwigo, Mergin, Drawpile and object-store snapshot
  identifiers; and
- the gateway release/manifest hash.

Never use `docker compose down -v`. This target uses an explicit bind-mounted
database directory precisely so backup and recovery scope is unambiguous.

Restore rehearsals use a disposable isolated project, private ports/networks,
and new empty directories. They must fail closed unless a dedicated disposable
sentinel is supplied. A successful SQL import alone is insufficient: run
migrations verification, runtime-role denial tests, Keycloak readiness, API
and web smoke, and at least one complete OIDC login before accepting the
recovery point.
