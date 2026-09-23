# Source evidence browser qualification

Run these steps in isolated containers against an empty disposable Catalog
database migrated through `011`. The fixture never uses production users or facts.

1. Install the locked workspace dependencies, build the contracts and pixel
   decoder, and build `@topomare/rockdb-web`.
2. Create `/test-artifacts/rockdb-browser`. Set `ROCKDB_TEST_DATABASE_URL` to the
   disposable database and `ROCKDB_BROWSER_FIXTURE_OUTPUT` to a new JSON filename
   directly inside that directory. Run the API's
   `test/source-publication.integration.test.ts` with Vitest. This publishes eight
   synthetic source subjects, records exact owner API responses, and exports the
   committed synthetic raster beside the JSON. Existing files are never replaced.
3. Mount the source tree read-only, the artifacts directory writable, and run
   `python scripts/tests/source-evidence-browser.py --fixtures=/test-artifacts/rockdb-browser/NAME.json --output=/test-artifacts/rockdb-browser/REPORT`
   in the pinned Playwright container with networking disabled. Apply the shared
   test lock and the normal CPU, memory, process and time limits.

The browser uses the built application and production Content Security Policy.
All requests are intercepted, and unexpected requests fail the qualification.
Responses replay strict fixtures from the actual API and SQL publication flow.
The report records the fixture digest, browser version, exact synthetic mutation
bodies, errors and screenshots. It covers all four source families, image-only
maps and surveyed geography, private and retired filtering, member and curator
boundaries, and bounded raster failures with explicit retry.

This qualifies browser behavior and the separate SQL fixtures. Live private TLS,
image deployment, provider identity and production permissions remain release
checks performed by the main coordinator.
