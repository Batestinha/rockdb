# ADR 0001: Credential and authorization ownership

Status: accepted for implementation

## Decision

Keycloak 26.7 is the OIDC credential provider. Topomare IAM creates its own
opaque UUID for every person and links the Keycloak subject through an explicit
provider record. Topomare IAM, not Keycloak realm roles, owns application and
resource authorization.

Applications validate audience-bound OIDC credentials and resolve effective
grants using the Topomare subject. Service-to-service operations use dedicated
OIDC clients and never impersonate a person implicitly.

WABP's Gallery integration uses one confidential client-credentials principal.
Its token must have the canonical issuer, the sole `topomare-api` audience,
RS256, and the exact configured `azp`/`client_id`. User-scoped Piwigo calls also
bind an immutable namespaced WABP identity to the supplied opaque Topomare user,
then evaluate `app.launch` and the requested Gallery grant. The three userless
status/media-metadata/announcement-download operations use a separate exact
operation enum; they never invent or impersonate a dummy user. Piwigo may also
submit a bounded, strictly sorted list of IDs from the configured immutable
Piwigo namespace to the service-only active-user filter. The filter returns
only IDs linked to active Topomare accounts that currently pass both
`app.launch` and `gallery.view`; missing links, expired grants, and any explicit
deny are omitted without disclosing a reason for an individual ID.

## Consequences

- Replacing the credential provider does not change catalog authorship IDs.
- Piwigo, WABP, Mergin, and Drawpile identifiers are projections, not identity.
- Landing-page visibility is presentation; every destination enforces access.
- The canonical operator-console origin is
  `https://wabp.topomare.de`. It and the alternate Tailscale origin use
  the same principal and `operator_console.full` grant.
- The two console origins share one confidential OIDC client but have separate
  host-only cookies and database sessions bound to their exact initiating
  origin. A session cannot be replayed between them.
- Console login and every session resolution require the configured owner UUID,
  an active account, effective `app.launch`, and effective
  `operator_console.full`. Losing any condition permanently revokes the current
  console session; restoring a grant does not revive it.
- WABP consumes the no-store, strict v1 projection at
  `/v1/integrations/operator-console/session`. It must treat any non-affirmative
  response or central unavailability as denial and has no token-auth fallback.
- Rockdev's primary application origin is `https://rockdev.topomare.de`.
  `https://rockdevdraw.topomare.de` is a second exact browser origin for the
  same internal application key and confidential client, solely for the
  Drawpile handoff/client boundary. Both callbacks and web origins are explicit
  (never wildcarded), and each host has an independent host-only session and
  CSRF cookie that the other host rejects.
- Climbing-ingest uses one dedicated confidential authorization-code client on
  exactly `https://rockingest.topomare.de` and one required configured HTTPS
  `*.ts.net` alternate. Central performs code exchange with S256 PKCE; the
  browser receives only independent host-only opaque session and CSRF cookies,
  never OIDC tokens or the client secret. The climbing-ingest submission
  projection and its Host-scoped Catalog routes have no bearer fallback.
- Climbing-ingest session issuance and every session resolution require an
  ACTIVE account and effective deny-wins `climbing_ingest.submit` access. That
  permission check also fails closed while the application is disabled. A
  revoked session cannot be revived by restoring the grant.
- Mutating same-origin API requests additionally require the exact configured
  `Origin` and the session-bound double-submit CSRF value. Neither exact Host
  accepts a session issued for the other origin.
