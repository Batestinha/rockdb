# Climbing-ingest browser session boundary

Central is the confidential OIDC BFF for climbing-ingest. The ingest runtime
serves the UI but does not exchange authorization codes, receive OIDC tokens,
or mount the OIDC client secret. This contract has no bearer-token fallback.

## Exact origins and client

- canonical origin: `https://rockingest.topomare.de`
- alternate origin: the one required configured canonical HTTPS `*.ts.net`
  origin
- client: the single dedicated confidential climbing-ingest client, shared by
  only those two exact origins

The Keycloak client enables only authorization code flow with S256 PKCE. Its
two redirect URIs are each origin plus `/api/v1/auth/callback`; its two web
origins are exact and contain no wildcard. Central performs code exchange and
validates the configured issuer and client/audience binding.

## Reverse-proxy contract

The versioned shared declaration is
`CLIMBING_INGEST_BROWSER_SESSION_BOUNDARY_V1` in
`@topomare/contracts`. The ingest server must proxy only these mappings:

| Method | External same-origin path | Central upstream path |
| --- | --- | --- |
| GET | `/api/v1/auth/login` | `/v1/auth/login` |
| GET | `/api/v1/auth/callback` | `/v1/auth/callback` |
| GET | `/api/v1/auth/session` | `/v1/auth/session` |
| POST | `/api/v1/auth/logout` | `/v1/auth/logout` |
| GET | `/api/v1/integrations/climbing-ingest/submission-authorization` | `/v1/integrations/climbing-ingest/submission-authorization` |
| GET | `/api/v1/catalog/search` | `/v1/catalog/search` |
| GET | `/api/v1/catalog/tree` | `/v1/catalog/tree` |
| POST | `/api/v1/catalog/proposals` | `/v1/catalog/proposals` |

For these routes the proxy must:

1. strip exactly the leading `/api` and make no other path rewrite;
2. preserve the original exact `Host`, `Origin`, query, `Cookie`,
   `X-Topomare-CSRF`, response `Set-Cookie`, and redirect `Location` values;
3. remove any browser-supplied `Authorization` header; and
4. reject unknown Host values instead of choosing a default upstream/origin.

Central independently rejects bearer authentication on the submission
projection and, on either climbing-ingest Host, on the listed Catalog routes.
This makes proxy header removal defense in depth rather than the authorization
boundary.

## Cookie and CSRF contract

Successful callback sets `__Host-topomare-session` as `Secure`, `HttpOnly`,
`SameSite=Lax`, path `/`, plus the readable `__Host-topomare-csrf` cookie with
the same host-only attributes. The short-lived `__Host-topomare-login` cookie
is also Secure, HttpOnly, SameSite=Lax, and host-only. No cookie has a `Domain`
attribute. The canonical and Tailscale hosts therefore have independent login
transactions and sessions; a cookie from one host cannot resolve on the other.

All browser requests use same-origin credentials. `POST /auth/logout` and
`POST /catalog/proposals` must copy the exact CSRF cookie value into the
`X-Topomare-CSRF` header. Central requires the request `Origin` to equal the
configured origin byte-for-byte and binds the header value to the opaque
session. GET routes do not require CSRF because they are side-effect free.

## Authorization behavior

Login issuance and every session resolution require an ACTIVE Topomare user,
an enabled `climbing-ingest` application, and effective deny-wins
`climbing_ingest.submit`. Losing any condition revokes the opaque session; a
later grant restoration does not revive it. The submission-authorization route
then returns the strict no-store v1 ACTIVE-user projection. Catalog search and
tree additionally enforce `catalog.view`; proposal submission rechecks
`climbing_ingest.submit` and the envelope's exact opaque submitter UUID.
The generic `/api/v1/auth/session` application-entry check also requires
`app.launch`; the built-in climbing-ingest `publisher` role contains both
`app.launch` and `climbing_ingest.submit`.

The ingest UI starts login by navigating to `/api/v1/auth/login?returnTo=...`,
where `returnTo` is a same-host absolute path. It reads auth state from
`/api/v1/auth/session` and the strict submission projection. It must treat every
non-affirmative response or Central outage as denial and must never request,
store, log, or forward an OIDC access, ID, or refresh token.
