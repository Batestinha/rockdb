# Keycloak development realm

This directory provides a disposable Keycloak 26.7 development realm for the
Topomare hub, gallery, catalog, Rockdev, and the single-owner WABP operator
console, plus two direction-specific Gallery service principals. It consumes
the same OIDC origins, client IDs, audiences, secret-file paths, image reference,
and bootstrap-admin variables as the repository environment contract.

It is not a production deployment manifest. The local launcher accepts only a
loopback HTTP issuer, derives its bind port from that issuer, and uses an
ephemeral Keycloak container filesystem.

## Authorization boundary

Keycloak verifies credentials and emits the stable issuer/subject pair. It
does not decide which Topomare applications or resources a person may use.
Those grants are stored and evaluated by Topomare IAM.

The realm contains one role, `platform-operator-bootstrap`. It is a temporary,
one-shot marker for establishing the owner's central IAM record. It grants no
runtime access by itself, and the API must never translate it into permissions
on each login. The cutover procedure is:

1. create the owner's Keycloak credential without putting a password in this
   realm import;
2. assign the bootstrap marker to that one Keycloak subject;
3. run the signed, one-shot IAM bootstrap so the opaque Topomare user receives
   the explicit `operator_console.full` grant;
4. verify the IAM grant and remove the Keycloak bootstrap marker.

No users, passwords, application grants, Piwigo identities, or legacy login
paths are present in the realm template.

## Local use

Create the eight client-secret files referenced by `.env`, with distinct random
values of at least 32 characters: six interactive BFF secrets, the WABP-to-
Piwigo authorization client, and the separate Piwigo-to-WABP callback client.
Keep them under the ignored `tmp/` directory for local development. Then run
from the repository root:

```sh
node --env-file=.env ops/keycloak/run-local.mjs up --detach
```

Use distinct hostnames such as `hub.localhost`, `gallery.localhost`,
`catalog.localhost`, and `rockdev.localhost` in the four development origins.
The console client always uses its exact canonical
`https://wabp.topomare.de` origin and one exact configured HTTPS
`*.ts.net` alternate. The climbing-ingest client similarly uses only
`https://rockingest.topomare.de` and its one required exact configured HTTPS
`*.ts.net` alternate. The existing Rockdev client has exactly two browser
origins: `https://rockdev.topomare.de` and
`https://rockdevdraw.topomare.de`. Each receives an independently named
host-only session; a cookie issued on either host is rejected on the other.
Different ports on one hostname are rejected because host-only session cookies
do not isolate by port.

The launcher renders a mode-`0600` import at
`tmp/keycloak-import/topomare-realm.json`, then starts the pinned image from
`TOPOMARE_KEYCLOAK_IMAGE`. The confidential clients accept only these exact
callbacks:

- `${TOPOMARE_HUB_ORIGIN}/api/v1/auth/callback`
- `${TOPOMARE_GALLERY_ORIGIN}/api/v1/auth/callback`
- `${TOPOMARE_CATALOG_ORIGIN}/api/v1/auth/callback`
- `${TOPOMARE_ROCKDEV_ORIGIN}/api/v1/auth/callback`
- `https://rockdevdraw.topomare.de/api/v1/auth/callback`
- `https://wabp.topomare.de/api/v1/auth/callback`
- `${TOPOMARE_OPERATOR_CONSOLE_TAILSCALE_ORIGIN}/api/v1/auth/callback`
- `https://rockingest.topomare.de/api/v1/auth/callback`
- `${TOPOMARE_CLIMBING_INGEST_TAILSCALE_ORIGIN}/api/v1/auth/callback`

There are no wildcard callbacks, implicit grants, or password/direct grants.
All six authorization-code clients are confidential BFF clients, require S256
PKCE, disable service accounts,
and emit the `topomare-api` access-token audience. Two direction-specific
confidential service clients have no browser flow, redirect URI, web origin, or
optional scope. WABP's Piwigo authorization client receives only the
`topomare-api` audience. Piwigo's durable callback client receives only the
`wabp-gallery-callback` audience. Their client IDs and secrets must differ from
each other and every interactive client. Each receiving service additionally
requires its exact configured `azp`/`client_id`; neither an interactive token nor
one direction's token can enter the other boundary.

Stop the disposable realm with:

```sh
node --env-file=.env ops/keycloak/run-local.mjs down
```

The generated import contains client secrets even though it is ignored and
mode-restricted. Treat it as secret material and remove it when the local realm
is no longer needed.

## Passkey posture

The realm starts Keycloak's `passkeys` preview feature and enables both
WebAuthn registration actions. Ordinary WebAuthn
prefers a discoverable credential and user verification; the passkey policy
requires both. Passkey support uses conditional mediation in Keycloak's normal
login form. No authenticator AAGUID allow-list is set, which keeps development
hardware-neutral.

The realm does not install a custom authentication flow. Keycloak's built-in
passkey form remains available alongside passwords, so removing passwords or
requiring passkeys is a separate, tested rollout after account migration.

## Offline validation

The validator uses only Node.js standard-library modules. It does not pull an
image, contact Keycloak, or require a live database:

```sh
./ops/keycloak/validate.sh
```

It checks the secret-free template, exact callback policy, both isolated
service-account clients, their non-overlapping audience mappers,
confidential-flow settings, WebAuthn/passkey requirements, empty user list, and
the IAM authorization boundary. The renderer tests use temporary secret files
and verify that the generated import is mode `0600`.
