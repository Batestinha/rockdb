# Topomare Drawpile deployment target

This directory is deployment target **1.0.0** for the Drawpile authoring
component. It is a final-architecture target: Topomare owns user identity,
Drawpile accepts only signed Topomare external-auth tokens, and the public
gateway accepts only the reviewed self-host browser client.

Every browser-facing Drawpile route uses the exact dedicated origin
`https://rockdevdraw.topomare.de`. It shares Rockdev's internal application key
and confidential OIDC client, but not Rockdev's host-only session/CSRF cookie;
cross-host cookies, wildcard callbacks, and legacy Rockdev origins fail closed.

The target is intentionally not deployable from `.env.example`. Live
validation must reach all of these prerequisites before server configuration
is allowed:

- the same-origin `/drawpile-auth/` browser handoff page;
- the exact public `GET /api/v1/drawpile/auth/contract` signer contract;
- the session-protected `POST /api/v1/drawpile/auth` signer route;
- the exact, SHA-256-pinned self-host client deployment manifest and every
  hash-and-size-pinned artifact in its complete inventory; and
- a canonical mode-`0700`, numeric `1000:1000` state directory.

There is no guest mode, local-user migration path, hosted-client Origin,
password fallback, or feature switch that can bypass these prerequisites.

## Pinned server contract

Target 1.0.0 accepts exactly:

- Drawpile server release `2.3.0`;
- Drawpile protocol `25.1`; and
- `drawpile/drawpile-srv@sha256:ee3311b70571c7777a6c8c9b4789397babb4f45f46ba0bcf1441edc2c959aa4e`.

The image reference is still supplied through `.env`, as required for an
explicit deployment contract, but validation rejects any tag or different
digest. Updating Drawpile requires a new reviewed target version, matching
self-host client build, and coordinated data snapshot.

The container publishes no Docker ports, has no default route, drops all Linux
capabilities, runs as numeric `1000:1000`, and mounts exactly one writable state
directory. The native listener remains private on `27750`; the independently
configured public announcement port is `443`. Host Caddy is expected to reach
the fixed internal WebSocket address. The administration API must never be
routed publicly.

## External-auth boundary

There are two distinct URLs and they must not be interchanged:

| Setting | Purpose |
|---|---|
| `DRAWPILE_EXTAUTH_PAGE_URL` | Exact same-origin `/drawpile-auth/` iframe page advertised by `drawpile-srv --extauth`. |
| `DRAWPILE_EXTAUTH_API_URL` | Exact same-origin `/api/v1/drawpile/auth` JSON route called by that page with the Topomare session and CSRF header. |

The public `GET /api/v1/drawpile/auth/contract` response is also mandatory and
must exactly equal:

```json
{
  "schemaVersion": 1,
  "service": "topomare-drawpile-extauth",
  "route": "/v1/drawpile/auth",
  "origin": "https://rockdevdraw.topomare.de",
  "group": "topomare-rockdev",
  "keyId": "drawpile-2026-01",
  "publicKeySha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  "credentialMode": "same-origin-session",
  "csrfProtected": true,
  "tokenVersion": 1,
  "tokenFlags": ["WEB"],
  "requestFields": ["username", "nonce", "group"]
}
```

`publicKeySha256` is lowercase SHA-256 of the raw 32 public-key bytes, not of
their Base64 text. `route` names the API's internal route; the gateway exposes
it at the configured `/api/v1/drawpile/auth` path. The contract is compared as
an exact object before the credential-free denial probe is attempted.

The API request body is strict JSON with only `username`, `nonce`, and `group`.
It accepts neither a password nor an avatar. The signer emits Drawpile token
version 1 with only the `WEB` flag. Drawpile verifies the token with the one
configured 32-byte Ed25519 public key and exact external-auth group.

The server policy explicitly sets:

- `extauth=true`, `extauthweb=true`;
- `extauthfallback=false`;
- every external-auth elevation flag (`MOD`, `HOST`, `WEBHOST`, `WEBSESSION`,
  `PERSIST`, `BANEXEMPT`, and `GHOST`) to false;
- every guest/browser-host/session switch to false;
- custom and external-auth avatars to false;
- invites, forced NSFM, ghosts, idle override, and automatic idle close to
  false/zero; and
- the unlisted-host policy to the empty value required by canonical sessions.

Only the `WEB` token flag is honored. Session provisioning and administrative
automation use separately controlled companion-service credentials; users do
not gain hosting or operator authority from external authentication.

## Pinned 2.3.0 browser handoff protocol

The maintained self-host client must preserve the Drawpile 2.3.0 WASM browser
authentication message shapes while repairing the stock origin checks:

1. The client creates an iframe at `DRAWPILE_EXTAUTH_PAGE_URL`. When a suggested
   username exists, the only query parameter is `?name=<URL-encoded username>`.
2. The iframe selects the current Topomare user's stable Drawpile username and
   sends `{type: "auth-username-selected", username: string}` to its parent.
3. After Drawpile receives `needExtAuth`, the parent sends the iframe
   `{type: "auth-authenticate", args: {nonce: string, s: string, group: string}}`.
   `avatar` must be absent because this target disables external-auth avatars.
4. The iframe calls the signer API with the current username plus `nonce` and
   `group`; the Drawpile server identifier `s` is not part of the signer API
   request. On `{status: "auth", token: string}`, the iframe sends
   `{type: "auth-identified", token: string}` to its parent. Denials remain in
   the iframe and never produce an identified message.

Both listeners must require `event.origin === DRAWPILE_WEB_ORIGIN`. The parent
must additionally require `event.source === iframe.contentWindow`; the iframe
must require `event.source === window.parent`. Both senders must use
`DRAWPILE_WEB_ORIGIN` as `postMessage`'s `targetOrigin`, never `"*"`. Message
objects, types, strings, and `args` keys must be validated before use.

The stock 2.3.0 browser build is not acceptable unchanged: it hardcodes
`https://drawpile.net/auth/`, recognizes only `drawpile.net` as browser auth,
accepts messages without checking source or origin, and posts with wildcard
target origin. The client deployment manifest makes the corrected behavior an
explicit release prerequisite.

## Pinned browser connection policy

The reviewed client accepts one and only one launch query parameter: `session`
containing the native lowercase Drawpile ULID. It must match
`^[0-7][0-9a-hjkmnp-tv-z]{25}$` exactly. The URL must have no fragment.
Duplicate `session` parameters and every other parameter—including `host`,
`scheme`, `path`, and `standalone`—are rejected rather than interpreted.

This native connection identifier is not the separately persisted server alias.
The alias matches `^topo-[0-9a-f]{19}$` and must never be substituted for the
26-character native ULID in the launch or WebSocket `session` parameter.

The WebSocket URL is constructed only from the client page's current origin
and the literal path `/drawpile-web/ws`; HTTPS maps to WSS. The one validated
session value is copied to that URL. There is no host, scheme, path, standalone
mode, or full-URL override.

The client entry response must also contain exactly one
`Content-Security-Policy` header with exactly one `connect-src` directive whose
only source is `'self'`. Other CSP directives may further restrict the page,
but `connect-src` may not name another source. Live validation checks the
response header as well as the manifest declaration.

## Self-host client deployment manifest

`DRAWPILE_WEB_CLIENT_MANIFEST_URL` must return exactly this JSON shape, using
the deployment's real values:

```json
{
  "schemaVersion": 1,
  "application": "topomare-drawpile-web",
  "drawpileVersion": "2.3.0",
  "protocolVersion": "25.1",
  "origin": "https://rockdevdraw.topomare.de",
  "clientUrl": "https://rockdevdraw.topomare.de/drawpile/",
  "websocketUrl": "wss://rockdevdraw.topomare.de/drawpile-web/ws",
  "artifactsComplete": true,
  "connectionPolicy": {
    "queryParameters": ["session"],
    "queryCardinality": "exactly-one",
    "sessionPattern": "^[0-7][0-9a-hjkmnp-tv-z]{25}$",
    "duplicateQueryParameters": false,
    "fragmentAllowed": false,
    "standaloneAllowed": false,
    "websocketOrigin": "same-origin",
    "websocketPath": "/drawpile-web/ws",
    "websocketSessionParameter": "session",
    "websocketOverridesAllowed": false
  },
  "contentSecurityPolicy": {
    "connectSrc": ["'self'"]
  },
  "externalAuth": {
    "pageUrl": "https://rockdevdraw.topomare.de/drawpile-auth/",
    "apiUrl": "https://rockdevdraw.topomare.de/api/v1/drawpile/auth",
    "group": "topomare-rockdev",
    "keyId": "drawpile-2026-01",
    "publicKey": "CHANGE_ME_STANDARD_BASE64_ED25519_PUBLIC_KEY",
    "publicKeySha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    "tokenFlags": ["WEB"],
    "requestFields": ["username", "nonce", "group"],
    "credentialMode": "same-origin-session",
    "csrfProtected": true,
    "passwordField": false,
    "avatarField": false,
    "messageOrigin": "https://rockdevdraw.topomare.de",
    "messageSourceBound": true,
    "wildcardPostMessage": false,
    "internalLogin": false,
    "guestLogin": false
  },
  "artifacts": [
    {
      "role": "client-entry",
      "url": "https://rockdevdraw.topomare.de/drawpile/",
      "bytes": 1234,
      "sha256": "1111111111111111111111111111111111111111111111111111111111111111"
    },
    {
      "role": "client-script",
      "url": "https://rockdevdraw.topomare.de/drawpile/init.topomare.js",
      "bytes": 2345,
      "sha256": "2222222222222222222222222222222222222222222222222222222222222222"
    },
    {
      "role": "client-wasm",
      "url": "https://rockdevdraw.topomare.de/drawpile/drawpile.wasm",
      "bytes": 3456,
      "sha256": "3333333333333333333333333333333333333333333333333333333333333333"
    },
    {
      "role": "auth-page",
      "url": "https://rockdevdraw.topomare.de/drawpile-auth/",
      "bytes": 4567,
      "sha256": "4444444444444444444444444444444444444444444444444444444444444444"
    }
  ]
}
```

Pin the SHA-256 of the response bytes in
`DRAWPILE_WEB_CLIENT_MANIFEST_SHA256`. Validation rejects extra, missing, or
different top-level contract fields as well as a digest mismatch. `artifacts`
must inventory every independently served file needed by the reviewed client
and handoff page, including lazy chunks, workers, styles and data. Each URL is
unique, canonical same-origin HTTPS and is downloaded and checked against its
declared integer byte count and lowercase SHA-256. The manifest itself is
covered by `DRAWPILE_WEB_CLIENT_MANIFEST_SHA256` and is excluded from its own
inventory to avoid a circular digest.

`connectionPolicy` and `contentSecurityPolicy` are exact release assertions,
not optional capability flags. Validation rejects any added query input,
weaker session pattern, duplicate/fragment/standalone allowance, configurable
WebSocket endpoint, alternate path/origin, or expanded `connect-src`.

## Deploy

1. Create a protected environment and state root:

   ```bash
   cd ops/drawpile
   cp .env.example .env
   chmod 0600 .env
   sudo install -d -m 0700 -o 1000 -g 1000 /var/lib/topomare/drawpile
   ```

2. Replace every reserved example hostname and `CHANGE_ME` value. Set the
   public key derived from the API signer's Ed25519 private key. Set the client
   manifest digest only after reviewing that build.

3. Use offline validation only while assembling the coordinated release:

   ```bash
   scripts/validate.sh --offline
   ```

   Its success is explicitly non-deployable.

4. Publish the signer route and contract, handoff page, self-host client, and
   manifest. Put the public WebSocket route behind an unconditional `503`
   response for every Origin. Then require live validation:

   ```bash
   scripts/validate.sh
   ```

5. Start only after live validation succeeds and apply the fail-closed server
   policy. `configure-server.sh` mechanically refuses to proceed unless the
   public WebSocket still returns `503` for allowed, absent, hosted-client and
   hostile Origins:

   ```bash
   docker compose --env-file .env up -d drawpile-srv
   scripts/configure-server.sh
   ```

6. Only after configuration succeeds, replace the `503` gate with the reviewed
   exact-Origin proxy and run the complete public health check:

   ```bash
   scripts/healthcheck.sh
   ```

`configure-server.sh` has no offline option. `healthcheck.sh` has no local-only
success mode. Both re-run live prerequisite validation.

## Gateway contract

The gateway configuration is owned outside this target. Its Drawpile route
must:

- serve the reviewed client and handoff page from `DRAWPILE_WEB_ORIGIN`;
- send the reviewed client entry CSP whose sole `connect-src` source is
  `'self'`;
- expose the API's internal `/v1/drawpile/auth` route only as the exact external
  `/api/v1/drawpile/auth` path and expose its exact `/contract` child;
- proxy `/drawpile-web/ws` unchanged to the configured private address;
- accept WebSocket upgrade only when `Origin` exactly equals
  `DRAWPILE_WEB_ORIGIN`;
- return `403` for missing Origin, the official hosted Drawpile origins, and
  every other Origin;
- preserve the public Host expected by Drawpile;
- discard every client-supplied `X-Real-IP` value and overwrite the single
  upstream `X-Real-IP` header with the gateway's canonical client address. If
  a tunnel or reverse proxy precedes the gateway, derive that address only
  from explicitly trusted proxy ranges and the configured trusted header;
  never copy an untrusted inbound address header;
- never route the administration port; and
- avoid logging WebSocket query strings or authentication payloads.

This is a browser-only public contract. Native clients that omit `Origin` are
intentionally rejected.

## Test

The offline harness uses a temporary environment, real Compose rendering, and
mocked HTTP, Docker-runtime, signer, client, administration, and WebSocket
responses. It proves validation/control-flow behavior, not Drawpile's runtime
implementation. It does not contact or mutate production services:

```bash
scripts/tests/extauth-policy-test.sh
```

The separate pinned-container test requires the exact digest to be present
locally, starts it with `--pull never` on a random isolated Docker network and
temporary state directory, exercises its real administration API, and removes
both afterward. It has no production route or state path:

```bash
scripts/tests/pinned-container-policy-test.sh
```

See [OPERATIONS.md](OPERATIONS.md) for backup, rollout, rotation, incident, and
rollback requirements.
