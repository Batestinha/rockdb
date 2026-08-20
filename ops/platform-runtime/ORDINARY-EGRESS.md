# Ordinary-container egress boundary

This is the versioned egress contract for the deliberately reduced launch in
[`SUPPORTED-LAUNCH.md`](SUPPORTED-LAUNCH.md). It is separate from the
`topomare-host-publication` reply-only bridge and its firewall. Neither policy
may replace or weaken the other.

## Reduced-launch destination inventory

| Process | Destination need | Path in this launch | Ordinary-egress decision |
|---|---|---|---|
| Central API | OIDC discovery, JWKS and token exchange at `auth.topomare.de:443` | `topomare-ordinary-egress` | Allow only the API's fixed `172.30.253.2` source to the exact two reviewed public IPv4 addresses, TCP port 443 |
| Central API | Protected-media control | Internal `media-control` service name `media-gateway:59090` | No host egress rule |
| Keycloak | Postgres | Internal `backend` service name `database:5432` | No ordinary-egress attachment |
| Keycloak | SMTP or external identity provider | Not configured for the reduced launch | No ordinary-egress attachment or rule |
| Mergin | Rockdev project URL | Browser navigation only; polling and attachment workers are absent | No platform-runtime egress rule |
| OpenStreetMap | Raster tiles and attribution links | Browser fetch from `tile.openstreetmap.org` | No platform-runtime egress rule |
| Media gateway and retention worker | Media control and Postgres | Dedicated internal networks | No ordinary-egress attachment or rule |

The external bridge is exactly `topomare-ordinary-egress`, backed by host
interface `topomare-eg0` and subnet `172.30.253.0/29`. Its only reduced-launch
member is the API at `172.30.253.2`. The bridge retains masquerading because its
one allowed flow is Internet HTTPS, but inter-container communication is
disabled. A priority-before-Docker nftables chain permits established
reply-direction traffic for the API's loopback listener, drops every other
forwarded flow, and drops every new flow to the host.

Keycloak and its bootstrap profile deliberately have no egress attachment.
Their loopback-only HTTP and management listeners use the separate reply-only
`topomare-host-publication` bridge because Docker does not activate published
ports for a container attached only to the internal Postgres bridge.
Enabling SMTP or an external identity provider is a later release change. It
must add a distinct, source-identifiable path and exact reviewed destination
policy with positive and negative tests; it must not broaden the API rule.

## DNS and address pinning

Docker's embedded DNS proxy can originate upstream queries from the host even
when a container's forwarded packets are dropped. Therefore every service and
one-shot in this runtime sets its external resolver to container loopback.
Docker's embedded resolver continues to answer names on attached user-defined
networks, while arbitrary external UDP and TCP queries receive no answer or
`SERVFAIL`.

The API receives exactly two `/etc/hosts` rows for `auth.topomare.de`, sourced
from these required environment values:

```text
TOPOMARE_ORDINARY_EGRESS_OIDC_IPV4_A=<first-public-IPv4>
TOPOMARE_ORDINARY_EGRESS_OIDC_IPV4_B=<second-public-IPv4>
```

The same two values render the nftables destination set. The validator accepts
only two distinct individual public-unicast IPv4 addresses. It rejects DNS
names, CIDRs, private, loopback, link-local, carrier NAT, documentation,
benchmark and multicast/reserved ranges. The examples in `.env.example` are
documentation addresses and intentionally cannot deploy.

This is an availability-biased response to dynamic DNS, not a permissive DNS
allowlist. If Cloudflare changes either A record, the old addresses remain the
only reachable destinations and the application fails closed. Do not permit a
Cloudflare range or a shared anycast range to avoid rotation. A release cannot
proceed unless the host resolver returns exactly the configured two-address
set:

```bash
sudo env TOPOMARE_PLATFORM_ENV_FILE=/etc/topomare/platform-runtime.env \
  ops/platform-runtime/scripts/ordinary-egress.sh review-dns
```

Retain the command's timestamped JSON with the release receipt. If resolution
returns a different count or set, stop. Review the new individual addresses,
put the API in maintenance, stop it, update both environment values, reapply
the policy, and recreate the API so its `/etc/hosts` and nftables set change in
one maintenance window. There is no union/range fallback.

## Installation and validation

Run the offline gate first:

```bash
ops/platform-runtime/scripts/tests/ordinary-egress-policy-test.sh
```

After the DNS review succeeds, install the guard:

```bash
sudo env TOPOMARE_PLATFORM_ENV_FILE=/etc/topomare/platform-runtime.env \
  ops/platform-runtime/scripts/ordinary-egress.sh install
```

Installation copies the exact renderer, nftables template, semantic live-state
validator, DNS reviewer, systemd unit and Docker ordering drop-in to
`/usr/local/libexec/topomare-platform` and `/etc/systemd/system`. It does not
restart Docker. The unit is required before every future Docker start; a
missing or invalid runtime environment makes the unit and therefore Docker
startup fail. `scripts/compose.sh` also reapplies and validates the installed
policy and exact external bridge before every Compose operation.

The isolated root boundary test uses uniquely labelled temporary containers,
a bridge and an nftables table. It performs only two external TCP handshakes,
no HTTP requests. It proves all of the following together:

- the pinned OIDC addresses are reachable only on TCP 443;
- the API-style loopback publication returns while container-initiated host flows stay denied;
- an unreviewed address, a wrong port and the bridge gateway are unreachable;
- `database` and `media-gateway` aliases still resolve through Docker's
  embedded resolver; and
- direct `127.0.0.11` UDP and TCP queries for an arbitrary external name return
  no usable answer.

Run it before starting the release and retain its final line and nftables
counter evidence:

```bash
sudo env \
  TOPOMARE_PLATFORM_ENV_FILE=/etc/topomare/platform-runtime.env \
  TOPOMARE_ORDINARY_EGRESS_BOUNDARY_SENTINEL=TOPOMARE_ORDINARY_EGRESS_BOUNDARY_V1 \
  ops/platform-runtime/scripts/tests/ordinary-egress-boundary-test.sh
```

After the real runtime is recreated, `scripts/validate.sh
--require-running-bindings` must also prove the API is the sole member of the
ordinary-egress bridge, has the fixed source address and exact host pins, and
that Keycloak has no ordinary-egress attachment. Any missing boundary-test
evidence is a release blocker, not permission to re-enable Docker's ordinary
unrestricted network.

## Existing-host adoption

Installing this guard does not retroactively constrain a container attached to
the old Compose-managed `${COMPOSE_PROJECT_NAME}_egress` bridge. Keep public
maintenance active and stop the existing API and Keycloak before the first
ordinary-egress installation. After both guards and external bridges validate:

1. recreate Postgres before running the role/migration sequence so its inert
   external-DNS setting is effective;
2. recreate `keycloak`, `api`, `media-retention-worker`, `media-gateway`,
   `hub-web`, `catalog-web`, and `rockdev-web` in dependency-safe order;
3. run `validate.sh --require-running-bindings`, which requires Keycloak to have
   no egress attachment and the API to be the sole fixed-address member of
   `topomare-ordinary-egress`; and
4. inspect the exact old `${COMPOSE_PROJECT_NAME}_egress` network and remove
   only that network, only after its member set is empty.

A container restart is insufficient: Docker retains its old network
attachments, resolver settings and `/etc/hosts`. Do not reopen public traffic
or delete the old network on name alone if any endpoint remains attached.
