# Topomare platform production runtime target

Target `1.0.0-precutover.2` packages the central account/API service, the Hub,
Catalog and Rockdev browser applications, the protected-media gateway,
the audited media-retention worker, Keycloak, and Postgres. It is a
pre-cutover target: it can be built and rehearsed without exposing a hostname,
but it must not be published until every gate in [OPERATIONS.md](OPERATIONS.md)
is complete.

The target has no Piwigo password adapter, JID lookup, shared browser cookie,
dual authentication, or legacy route. Keycloak owns credentials; the API's
`iam` schema owns authorization. Piwigo, WABP, Mergin and Drawpile are explicit
permanent relying-party integrations.

## Runtime topology

The production public-name contract is exact:

| Public name | Surface |
|---|---|
| `topomare.de` | Hub landing page (`www.topomare.de` is a gateway-only alias/redirect, not a second OIDC origin) |
| `gallery.topomare.de` | Gallery/Piwigo |
| `rockdev.topomare.de` | Rockdev application |
| `rockdevmap.topomare.de` | Mergin Maps CE; Rockdev opens `/projects/topomare/rockdev` |
| `rockdevphotos.topomare.de` | Protected-media gateway |
| `rockdevdraw.topomare.de` | Drawpile browser client, handoff, and WebSocket gateway |
| `wabp.topomare.de` | WABP operator console |
| `rockingest.topomare.de` | Climbing-guide ingest |
| `rockdb.topomare.de` | Catalog |
| `auth.topomare.de` | Keycloak |

`rockdevdraw.topomare.de` is a second exact browser origin for the existing
internal `rockdev` application and confidential OIDC client. It has its own
host-only session and CSRF cookies; neither Rockdev origin accepts the other
host's cookies, and neither callbacks nor web origins use wildcards. The
application registry still contains one `rockdev` row whose launch URL is
`https://rockdev.topomare.de`.

```text
host Caddy / Cloudflare Tunnel
  -> 127.0.0.1:3210  Hub static image
  -> 127.0.0.1:3211  Catalog static image
  -> 127.0.0.1:3212  Rockdev static image
  -> 127.0.0.1:13200 Topomare API (mapped to container port 3200)
  -> 127.0.0.1:3213  protected-media gateway
  -> 127.0.0.1:58080 Keycloak
  -> 127.0.0.1:59000 Keycloak health management (never gateway-routed)

API + Keycloak -> private Postgres network
API -> API-only ordinary outbound bridge; exact pinned auth IPv4 addresses on TCP 443 only
Keycloak -> no ordinary outbound attachment in the reduced launch
API -> exact internal media-gateway control origin on the dedicated media-control network
API Catalog publisher -> the same control origin using a dedicated copy-only token
API -> exact `topomare-central-api` alias on the dedicated internal browser-control network;
       only the climbing-ingest API and WABP operator console may join that named network;
       WABP pins its session/broker transport to `http://topomare-central-api:3200`
retention worker -> private Postgres + the same isolated media-control network (no egress)
Keycloak + media gateway + static web images -> dedicated host-publication bridge for loopback
                                                port mapping; new container-originated
                                                host/external flows are dropped
```

Postgres is never published. All runtime and management ports bind host
loopback only; the Keycloak management port is not public gateway input.

Rockdev initially uses the standard OpenStreetMap raster tile service with
visible `© OpenStreetMap contributors` attribution. This is a low-traffic,
best-effort launch configuration: it has no SLA and must not be used for bulk
downloads, offline maps, or prefetching.
Static containers, the API, and the gateway root filesystem are read-only,
capability-free,
and have `no-new-privileges`. No service mounts the Docker socket.

Docker does not activate a published port for a container attached only to an
`internal: true` bridge. The five running otherwise-no-egress services therefore also
join the externally declared `topomare-host-publication` bridge. Its fixed
`topomare-pub0` interface is guarded by an nftables table at a priority before
Docker/firewalld: only conntrack **reply-direction** traffic is accepted, so a
host-initiated loopback request can return while every new container-initiated
host or forwarded flow is dropped. Inter-container communication and IP
masquerading are disabled on that bridge. Their Docker DNS upstream is fixed
to container loopback; even a direct UDP or TCP query to Docker's
`127.0.0.11` resolver must return `SERVFAIL` with zero answers. The persistent
systemd unit is a required dependency of future Docker starts, so a reboot
cannot restore these containers before the guard.
The normal and bootstrap Keycloak services use the same guarded publication
path and are never run concurrently; the normal eight-service runtime therefore
has exactly five members on this bridge.

The API is the sole member of the separately guarded
`topomare-ordinary-egress` bridge. Its fixed source address may reach only the
two literal IPv4 addresses reviewed for `auth.topomare.de`, on TCP 443. The
same values provide its exact `/etc/hosts` rows. Its loopback listener may
return only established reply-direction traffic through that bridge; new
container-originated host flows remain denied. Every service and one-shot
uses an inert external DNS upstream while Docker's embedded resolver retains
internal service-name answers. Media control remains internal; Mergin and map
URLs are browser destinations; and the reduced launch configures neither SMTP
nor an external identity provider. The complete install, rotation, and probe
contract is in [ORDINARY-EGRESS.md](ORDINARY-EGRESS.md).

Postgres initializes distinct owner/migrator, API runtime, Catalog publisher,
Mergin intake worker, and Keycloak roles. The API receives separate
`topomare_runtime` and `topomare_catalog_publisher` URLs: only the latter pool
can write Catalog proposal/review/publication/media-import state. Rockdev's one
atomic submission path is a sealed-snapshot function executable only by the API
runtime. The independently deployed Mergin worker uses
`topomare_mergin_worker`, which cannot read promotion snapshots, access Catalog,
or execute that function. It receives only the exact reconciliation/poller
update columns; the narrowly scoped application-lock helper and invoker-rights
global-permission helper needed to verify the enabled application and an
author's launch/view authority; the pure immutable naming helper referenced by
the Rockdev outbox shape constraint; and the attachment-enqueue function. It
receives no IAM DML and no access to the operator-only provisioning or
media-reconciliation ledgers. The API runtime and Catalog publisher are denied
those ledgers as well, despite their otherwise broad read access.
Migration and
application-registry jobs remain
explicit `operator` profile one-shots, and identity-ledger projections remain
read-only to every runtime service role.

Climbing-ingest remains an externally packaged application, but Central owns
its identity boundary. Central registers one dedicated confidential client
only for `https://rockingest.topomare.de`. The exact public origin receives
host-bound opaque `HttpOnly` sessions; Keycloak tokens and the client secret
remain inside Central. The secret file is an API/operator input and must not be
mounted into the climbing-ingest runtime.

The media cleanup service uses the separately provisioned
`topomare_media_retention_worker` login. Its create/rotate/revoke procedure and
the required private-file boundaries are documented in
[the retention worker operations guide](../media-retention-worker/README.md).

## Assemble a release

These commands intentionally require a narrowly scoped root deployment
context: secret files are split across numeric container owners, and the realm
renderer reads UID-10001 inputs to produce a UID-1000 file. An ordinary service
account cannot read the complete credential set.

1. Copy `.env.example` to `.env`, set mode `0600`, replace every reserved
   hostname/UUID/example digest, and create every secret as a mode-`0600`
   non-symlink file. Database URL files use the fixed internal host `database`
   and their matching dedicated role. Create the protected-media data directory
   as mode `0700`, owned by the configured media UID. The API-owned and
   gateway-owned copies of the service token must be byte-identical; the
   independent retention-worker token is mounted only in the gateway and the
   audited cleanup worker and must never equal that API token. The capability
   key is canonical base64 for exactly 32 bytes. Set the public media origin to
   exactly `https://rockdevphotos.topomare.de` and the container-only control
   origin to exactly `http://media-gateway:59090`; the validator rejects any
   alternate production value.
2. Pin the Node and Nginx build bases, set the seven local build tags, and run:

   ```bash
   TOPOMARE_PLATFORM_ENV_FILE=ops/platform-runtime/.env \
     ops/platform-runtime/scripts/build-images.sh
   ```

   The reviewed registry is GitHub Container Registry. The GitHub username
   `Batestinha` is deliberately normalized to the lowercase OCI namespace
   `ghcr.io/batestinha`. Each target has one dedicated package:
   `topomare-api`, `topomare-media-gateway`,
   `topomare-media-retention-worker`, `topomare-operator`,
   `topomare-hub-web`, `topomare-catalog-web`, and `topomare-rockdev-web`.
   The builder rejects any other registry, namespace, package name, or version
   tag.

   Follow [GitHub's Container registry authentication procedure][ghcr-auth]
   and authenticate only through standard input with a classic GitHub token
   that has `write:packages` but neither `repo` nor `delete:packages`. Set
   `DOCKER_CONFIG` to a new mode-`0700` temporary directory for the login and
   all publication commands, then destroy that directory when publication
   ends; the normal Docker configuration must not retain the write token. Do
   not put the token in this repository, the environment contract, a command
   argument, or a release receipt.

   Treat release tags as mutable remote state. Before the first push, resolve
   every exact build tag remotely and abort the release if any already exists;
   an authentication, authorization, or network error is not proof that a tag
   is absent. Never overwrite or reuse a release tag. Push serially. For each
   push, capture the returned RepoDigest, independently resolve the tag with
   `docker buildx imagetools inspect`, and require the remote digest to equal
   the pushed digest. Write a new mode-`0600`, no-overwrite publication receipt
   under `/etc/topomare/releases/` containing the build-manifest SHA-256,
   source commit/tree, VERSION, and ordered target/tag/remote-digest rows. New
   command-line-published GHCR packages are private by default; verify their
   visibility before cutover. Provision a separate token with only
   `read:packages` for later private pulls, or prove that every digest-pinned
   image is already present locally; never deploy with the write token.

   Replace all seven deploy image values with their immutable
   `ghcr.io/batestinha/<package>@sha256:<digest>` RepoDigests. A mutable tag is
   never a production deployment input. The builder refuses a dirty worktree
   and writes the no-overwrite `TOPOMARE_BUILD_MANIFEST_FILE`, linking the clean
   source commit/tree, VERSION, bases, public build arguments and seven local
   image IDs. The build runs the gateway's executable decoder known-answer
   check inside the isolated image and records its exact decoder digest in the
   same manifest. Copy that reviewed digest into the release environment;
   production validation reruns the attestation in the digest-pinned image.
3. Render the secret-bearing Keycloak realm from the same environment:

   ```bash
   TOPOMARE_PLATFORM_ENV_FILE=ops/platform-runtime/.env \
     ops/platform-runtime/scripts/render-realm.sh
   ```

   `TOPOMARE_KEYCLOAK_ORIGIN` is the public server origin
   `https://auth.topomare.de`; `TOPOMARE_OIDC_ISSUER` is the distinct realm
   issuer `https://auth.topomare.de/realms/topomare`. The realm path must not
   be configured as Keycloak's server base path.

4. Create `/var/lib/topomare/postgres` (or `/srv/topomare/postgres`) as a
   dedicated mode-`0700` non-symlink directory. Prepare the complete
   application-registry declaration with all applications disabled except the
   hub until their individual backends are ready. Install the persistent
   host-publication firewall and API-only ordinary-egress firewall/bridge
   before any normal runtime service is created. The canonical root-owned
   environment at `/etc/topomare/platform-runtime.env` must contain the two
   currently reviewed OIDC IPv4 values:

   ```bash
   sudo ops/platform-runtime/scripts/host-publication.sh install
   sudo env TOPOMARE_PLATFORM_ENV_FILE=/etc/topomare/platform-runtime.env \
     ops/platform-runtime/scripts/ordinary-egress.sh review-dns
   sudo env TOPOMARE_PLATFORM_ENV_FILE=/etc/topomare/platform-runtime.env \
     ops/platform-runtime/scripts/ordinary-egress.sh install
   ```

   These install only the two dedicated nftables policies, systemd units and
   Docker ordering drop-ins; they do not restart Docker. All runtime starts use
   `scripts/compose.sh`. That root-only wrapper refuses to invoke Compose unless
   the installed guard, live nftables table, bridge options and persistent
   files exactly match this release. It also verifies enforcing SELinux and
   applies `container_file_t:s0` only to the exact validated bind sources. This
   is required because the long bind API preserves `create_host_path:false`
   but does not reliably apply its `z`/`Z` request.
   On an existing host, installing the guard does not constrain the old
   Compose-managed egress bridge. Stop API and Keycloak first, then follow the
   recreation and empty-old-network retirement sequence in
   [ORDINARY-EGRESS.md](ORDINARY-EGRESS.md); a restart is insufficient.
5. On a first installation only, create the exact one-use sentinel named in
   `TOPOMARE_POSTGRES_INITIALIZE_SENTINEL_FILE`, owned by the configured
   Postgres UID, mode `0600`, containing only
   `TOPOMARE_POSTGRES_INITIALIZE_V1`. Then run:

   ```bash
   TOPOMARE_PLATFORM_ENV_FILE=ops/platform-runtime/.env \
     ops/platform-runtime/scripts/initialize-postgres.sh
   ```

   The initializer requires an exactly empty PGDATA, prepares the exact SELinux
   bind contexts, verifies `PG_VERSION`, removes its container, and retires the
   sentinel. The normal database service always refuses empty PGDATA and cannot
   initialize a replacement cluster.
6. Continue with the isolated bootstrap below. Final offline validation is
   intentionally deferred until the temporary Keycloak administrator and its
   password file have been retired; validation rejects either artifact.

## First isolated start

Do this with no public gateway route:

```bash
TOPOMARE_PLATFORM_ENV_FILE=ops/platform-runtime/.env \
  ops/platform-runtime/scripts/compose.sh up -d database
TOPOMARE_PLATFORM_ENV_FILE=ops/platform-runtime/.env \
  ops/platform-runtime/scripts/compose.sh --profile operator run --rm provision-service-database-roles
TOPOMARE_PLATFORM_ENV_FILE=ops/platform-runtime/.env \
  ops/platform-runtime/scripts/compose.sh --profile operator run --rm migrate
TOPOMARE_PLATFORM_ENV_FILE=ops/platform-runtime/.env \
  ops/platform-runtime/scripts/compose.sh --profile operator run --rm provision-runtime-access
TOPOMARE_PLATFORM_ENV_FILE=ops/platform-runtime/.env \
  ops/platform-runtime/scripts/compose.sh --profile operator run --rm provision-media-retention-access
TOPOMARE_PLATFORM_ENV_FILE=ops/platform-runtime/.env \
  ops/platform-runtime/scripts/compose.sh --profile operator run --rm reconcile-applications
TOPOMARE_PLATFORM_ENV_FILE=ops/platform-runtime/.env \
  ops/platform-runtime/scripts/compose.sh --profile bootstrap up -d keycloak-bootstrap
# Complete the audited permanent-admin/MFA/bootstrap-admin retirement procedure below.
TOPOMARE_PLATFORM_ENV_FILE=ops/platform-runtime/.env \
  ops/platform-runtime/scripts/compose.sh --profile bootstrap rm --force --stop keycloak-bootstrap
# Delete TOPOMARE_KEYCLOAK_BOOTSTRAP_ADMIN_PASSWORD_FILE before final validation.
TOPOMARE_PLATFORM_ENV_FILE=ops/platform-runtime/.env \
  ops/platform-runtime/scripts/validate.sh
TOPOMARE_PLATFORM_ENV_FILE=ops/platform-runtime/.env \
  ops/platform-runtime/scripts/compose.sh up -d keycloak api media-gateway media-retention-worker hub-web catalog-web rockdev-web
TOPOMARE_PLATFORM_ENV_FILE=ops/platform-runtime/.env \
  ops/platform-runtime/scripts/validate.sh --require-running-bindings
TOPOMARE_PLATFORM_ENV_FILE=ops/platform-runtime/.env \
  ops/platform-runtime/scripts/smoke.sh
```

The running-binding gate reads `NetworkSettings.Ports`, not only the requested
Compose model. It therefore fails if Docker records `HostConfig.PortBindings`
but silently omits the active mapping. It also proves the exact seven
loopback-only listeners, the five-member publication network, inert DNS
upstream and live external-TCP/direct-embedded-DNS denial before any public
gateway route is switched.

The one-use database initialization described above precedes this sequence on
a first install only. The dedicated service-role one-shot is required on both
first install and upgrade: it safely creates/adopts the three exact service
logins on an existing cluster, rotates their credentials, removes role
memberships and role/per-database settings, and terminates sessions using old
passwords. It does not initialize PGDATA or grant application-table access.
The separate post-migration `provision-media-retention-access` one-shot creates
or adopts the retention login, rotates the mounted credential, rebuilds its
exact four-function allowlist, and terminates sessions using an old password.
The order is intentional: normal startup cannot initialize PGDATA, the
retention allowlist cannot be granted before its migration exists, new
application code never starts against an unmigrated schema, and runtime roles
are not used for DDL or registry reconciliation.

Before starting normal Keycloak for the first time, run the isolated
`keycloak-bootstrap` profile on loopback only. Create a named permanent master
administrator, grant only the required administration role, enroll strong MFA,
verify a fresh login, delete the temporary bootstrap administrator, stop the
profile, and retire its password file. Record the affected identities and
Keycloak admin-event IDs in the release receipt. Normal `keycloak` neither
mounts nor reads the bootstrap credential. Startup realm import is create-only;
it does not reconcile an existing realm, so every later callback, client, or
secret change requires an explicit audited Keycloak reconciliation and drift
comparison before restart.

## Gateway boundary

The versioned host gateway owns TLS and exact host routing. It must strip the
external `/api` prefix before proxying to host-loopback port 13200, which maps
to API container port 3200, preserve the exact Host,
set the public HTTPS scheme, reject unknown hosts, and overwrite rather than
append trusted client-IP headers. Static application hosts proxy their other
paths to the corresponding loopback web port. `auth.topomare.de` proxies only
to the Keycloak loopback port; it must deny `/admin`, master-realm, and
administration REST surfaces. The operator console remains a separate WABP
surface at `wabp.topomare.de`; its browser-auth endpoints use this API.
The WABP operator console reaches Central only through exact internal URL
`http://topomare-central-api:3200/v1/integrations/operator-console/session` on
`topomare-browser-control`; changing the scheme, alias, port, or path is a
release-contract failure. WABP retains the exact canonical or Tailscale HTTPS
browser host as the upstream `Host` when brokering login, callback, logout, and
session projection. The public gateway must route those browser paths to WABP
and must not publish Central's internal paths as a bypass.
The sole climbing-ingest origin must route only its external `/api/v1/auth/*`,
`/api/v1/integrations/climbing-ingest/submission-authorization`, and reviewed
Catalog read paths directly to Central. `POST /api/v1/catalog/proposals` must
instead traverse climbing-ingest's exact-receipt/Final Stamp guard; that guard
relays to exact internal origin `http://topomare-central-api:3200` over the
restricted-consumer `topomare-browser-control` network. The exact reviewed local
proposal list, source-image, finalize, and submit routes likewise proxy to the
ingest console before the default `/api/*` denial. The browser sends the opaque
session cookie and, for
mutations, the readable CSRF cookie value in `X-Topomare-CSRF`; Central rejects
any mismatched Host or Origin. The climbing-ingest frontend must never receive,
persist, or forward an OIDC bearer token or the confidential-client secret.
The exact route, header, cookie, and permission contract is documented in
[the climbing-ingest browser-session boundary](../../docs/integrations/climbing-ingest-browser-session.md).
The exact protected-media origin proxies only to the media-gateway loopback
port. Browser capability URLs are pinned to the exact public HTTPS origin.
Bearer-authenticated API, Catalog-copy, and retention requests instead use
`http://media-gateway:59090` on an internal Docker network whose only members
are the API, media gateway, and retention worker. The gateway has no attachment
to the shared frontend, backend, or egress networks; the retention worker has no
egress network. The control origin is intentionally plaintext only inside that
isolated bridge and is never a browser URL or host-gateway route. Public clients
receive only `OPTIONS`/`PUT`
`/v1/uploads/*/content` and `GET /v1/objects/*`. Those browser routes require
their short-lived, method-bound capabilities. Gateway access logs must redact
the entire query string because it contains those capabilities.

Catalog media import calls only the bearer-protected
`POST /v1/catalog-media/copies/:requestId` route. The gateway retains the exact
request before requiring its deterministic source receipt, then copies into the
separate `catalog/sha256/` namespace. The API-owned and gateway-owned copies of
the Catalog-copy token have equal values but distinct private inodes; the
Catalog source-read token is a different authority. The bounded
`POST /v1/catalog-media/inventory` route is operator/API input only and performs
no discovery or deletion. See [ADR 0007](../../docs/adr/0007-catalog-media-copy-ledger.md).

Do not add an apex Piwigo fallback or legacy login/register proxy to this
target. The atomic cutover either installs the new release and signed identity
ledger together or restores the previous coordinated epoch.

## Local policy test

The test renders Compose using disposable non-secret fixture files and proves
loopback binding, lack of database publication/Docker socket, strict secret
handling, non-creating bind sources, SELinux relabel declarations, and symlink
rejection. The database-role test starts real Postgres with SELinux labels
enabled:

```bash
ops/platform-runtime/scripts/tests/policy-test.sh
ops/platform-runtime/scripts/tests/ordinary-egress-policy-test.sh
ops/platform-runtime/scripts/tests/database-role-test.sh
sudo ops/platform-runtime/scripts/tests/startup-test.sh
sudo env TOPOMARE_PLATFORM_ENV_FILE=/etc/topomare/platform-runtime.env \
  ops/platform-runtime/scripts/tests/host-publication-boundary-test.sh
sudo env \
  TOPOMARE_PLATFORM_ENV_FILE=/etc/topomare/platform-runtime.env \
  TOPOMARE_ORDINARY_EGRESS_BOUNDARY_SENTINEL=TOPOMARE_ORDINARY_EGRESS_BOUNDARY_V1 \
  ops/platform-runtime/scripts/tests/ordinary-egress-boundary-test.sh
```

The startup test uses a uniquely named disposable `/tmp` root, the production
numeric service owners, real bind mounts and the host SELinux policy. It proves
that an absent bind source is not created, empty normal startup fails closed,
the authorization sentinel is single-use, and the initialized cluster accepts
migrations and the restricted runtime role. The initializer's disposable path
exception is available only to root, only when the test control is supplied
outside the environment file, and only below that exact startup-test prefix.
The host-publication boundary test uses one uniquely named disposable bridge,
container and nftables table. It proves positive loopback publication and
negative Internet TCP, host-gateway, and explicit `127.0.0.11` UDP/TCP DNS
flows, then removes only those labelled disposable resources.
The ordinary-egress boundary test separately proves internal service-name
resolution, inert external DNS, exact OIDC TCP success, and wrong-address,
wrong-port and host-gateway denial. It performs two TCP handshakes and no HTTP
requests, then removes only its uniquely labelled disposable resources.

[ghcr-auth]: https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry#authenticating-to-the-container-registry
