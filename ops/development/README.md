# RockDB development execution

This directory is the only Compose path that permits local builds, mutable
base-image tags, loopback-published ports, development credentials, and host
tooling. Nothing here is a production launch procedure.

For host-based development, install Node.js 22+ and npm 10+, run `npm ci`, then
use the root `dev:api`, `dev:media`, and `dev:web` scripts. Use only disposable
development databases and secret files.

For local containers:

1. Copy `.env.example` to `.env` in this directory.
2. Create `secrets/` here with four distinct, development-only values named
   `platform-provider-client-secret`, `rockdev-evidence-token`,
   `rockdev-source-token`, and `media-copy-token`. Each value must contain at
   least 32 URL-safe characters.
3. Build the decoder and run its `print-decoder-digest` script; put that exact
   64-character value in `ROCKDB_DEV_PIXEL_DECODER_SHA256`.
4. Attach local Platform and Rockdev provider containers to
   `rockdb-development-providers` under the configured service names, or set
   the provider origins and Platform OIDC issuer to reachable development
   endpoints. The Platform fixture must implement the issuer-derived
   client-credentials token endpoint and issue a bounded RS256 JWT with sole
   `topomare-api` audience and exact `topomare-rockdb-api-service` party; a
   static bearer-token file is intentionally unsupported.
5. Run the `tools` profile's migration one-shot, then start `api`, `media`, and
   `web`.

The static web image does not proxy API traffic. A development reverse proxy
or the Vite host workflow must route `/api/*` to RockDB API with the `/api`
prefix removed and `/platform-api/*` to the Platform browser API.
