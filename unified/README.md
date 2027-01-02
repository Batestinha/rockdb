# Unified RockDB web

The RockDB web image serves this single shell. RockDev retains its own API, drawing services and rollback frontend. Keep the prior signed release and gateway configuration together for recovery.

## Ownership and UI rules

The specification pass examined existing behavior, operation permissions, site routing and persistent data formats. Independent presentation implementers received the product requirements, versioned data contracts, synthetic examples and Platform kit. The shared shell and feature packages are independent of both prior shells. The map deliberately reuses the catalog map and RockExplorer renderer. The composition pass supplies transport, authorization, offline compatibility, fixtures and tests.

| Owner | Build input |
| --- | --- |
| RockDB | packages/rock-app owns the shell, shared navigation, community, logbook, collections, guidebooks, offline packs and composition |
| RockExplorer | packages/rock-explorer owns map, list, filters, photos, topos and records |
| RockDev | packages/rock-development owns contextual edits, drawing handoff, Discovery, scanning, paths, contribution browsing and source controls |
| Rockingest reader | packages/rock-reader displays resident work, original documents, evidence, publication receipts and operational controls |
| Platform | packages/ui owns the components and workspace palette. Platform also owns session checks, grants, the launcher and gateway |

Apply WAAP's console component choices. Use WorkspaceShell with one adaptive navigation model, centered headers, page toolbars, named Lucide actions, grouped rows, local feedback and the shared Adwaita palette. Use custom rendering only for specialized content. Use inline navigation on desktop and a bottom bar on phones. Retain Explore while visiting other workspaces and confirm before leaving a dirty editor. Current grants determine which destinations are visible. Old Development parameters cannot grant access. Disabled or revoked grants remove dependent navigation and private parameters.

- Explore keeps the shared map and list. Save adds the selection to Library.
- Logbook groups entries by day. Projects shows attempts and partial climbs without a completed ascent. Statistics uses up to 900 available entries and labels partial results.
- Library contains device bookmarks, account collections and guides. The first guide can create its own edition. Keep that view open until the edition is ready for automatic submission.
- Fieldwork contains recent work and place tools, Discovery and Surveys. Surveys keep observations, photos and an optional foreground GPS track in the encrypted device vault. GeoJSON exports the route and observations. Photos stay on this device.
- Review groups source material by stage and links to eligible map contributions. Viewing a source grants no approval or publication permission.
- Preferences contains Storage and the granted administration tools. Old collection, guide, field and storage links remain usable.

## Shared map

The stage legend explains badges without changing visibility. The header badge shows account access across pages. Map review, map publishing or guide review grants show Reviewer. Other development access shows Developer, including view-only guide access. The navigation accent follows the active workspace independently. Climber-only sessions browse boulders with recorded problems at any stage. Development access includes empty boulders too. The catalogue applies this rule before pagination, and offline browsing uses the active offline grant. Old stage preferences and shared filter values are ignored. This is a presentation rule for public records. Record authorization, editing and Rockingest grants remain separate.

Explore uses a single map. The original styles, hierarchy, marker art, map fonts and saved appearance come from the catalog map and the pinned RockExplorer source. The unified host supplies permission-filtered sources, requests, offline storage, translations and record navigation. The adapter list in assemble.mjs excludes the former application shell and its UI library. The kit renders the map controls, popovers, tool panels and accordions. MapLibre supplies the zoom and compass artwork.

RockExplorer builds the map sprites and marker legend from `markerRegistry` in `src/map/presentation-registry.ts`. Edit the underlying place artwork, lead artwork or hierarchy pictogram once. Its role selects the legend group. Use `legend: false` for compatibility aliases. Explore includes discovery groups only for users who can access those layers. Panning, zooming and filtering leave the marker key intact. Only Places opens initially. Badges, rings and sketch accuracy share a separate section, as do parking and approaches. The browser remembers which sections were expanded independently of the layer switches.

Legend owns simple visibility. Its switches update the same map appearance and exploration settings that drive rendering. A section switch restores its previous selection. Individual lead artwork can declare a visibility key, terrain variants share one switch, and both search symbols use the same search settings. Informational symbols stay visible in the key when their layer is off.

Map settings owns the base map, labels, focus, configurable overlays and source selection. Filters determine which records qualify. More map sources opens the additional imagery and terrain choices. Three-dimensional terrain waits for decoded elevation data. The map container and canvas must always fill their viewport, including when returning from the list or resizing a phone. During a viewport refresh, the map keeps the last successful page visible and reprojects its features. A new search, permission change, catalog revision or explicit data refresh invalidates that page.

On phones, tap or drag the title row to switch between half and full height on the map. Scroll through a full sector guide to collapse navigation. The title row keeps the sector and current boulder visible. Use Show navigation or return to the top to restore the controls. On larger screens, drag the panel edge to change its width. With location permission, the active map shows your position automatically. The location button toggles camera follow. Panning stops follow and keeps the position visible.

A sector groups photos by boulder. Scroll, jump to a boulder by name or select its map marker. Scrolling highlights the current boulder without recentering the map. Each photo lists its linked problems. Problems without a photo link appear after the photos. A verified digital topo and its marked original share one entry. Cleaned backgrounds are internal drawing inputs. A reviewed panel can place each label independently and connect it to the relevant section of the tracing. Older panels use the visible endpoints, so converging routes can show their numbers at separate starts. Where a guide supplies verified paths and panel bindings, the photo and legend use the guide’s labels and the viewer highlights the selected line. Expand a problem to see personal history, watch available beta videos or log a climb.

RockDev identifies original uploads by photo ID and image digest. The owner pairs each one with its verified drawing revision and route list. The gallery keeps these photos whole and offers the unmarked original alongside the digital topo. Imported and restyled guide pages require separate cleanup evidence even when stored by RockDev on the same boulder.

## Reproducible checks

Use Node 22.23 or compatible and Chromium. Put the repositories side by side under the names in sources.json, with this repository named rockdb. Use the exact sibling revisions there. For private reader frontend builds only packages/rock-reader is needed. No reader reports, drafts or credentials belong in the web build.

From rockdb/unified run

```sh
npm ci --workspaces=false --ignore-scripts --no-audit --no-fund
CHROME_BIN=/path/to/chromium npm run verify
```

The verify target runs strict TypeScript, unit tests, the production web build, the browser matrix and local offline journeys. Browser fixtures use synthetic principals and records. Set SHOTS to an existing output directory to capture examples. The parity comparison covers .rock-main with and without a legacy Development query. It permits up to 0.03% of pixels with at most 12 levels of channel difference for Chromium edge rounding. Navigation checks cover English and Portuguese, light and dark themes, and four viewport widths.

The assembly checks all five source copies of the kit and the installed copy against the pinned digest. It rejects changed external feature inputs and retired UI imports. Local CI runs the kit and dependency check without access to private repositories. Refresh copies using Platform scripts/sync-ui-kit.mjs. Review any source change before updating sources.json and headless.json. The latter permits only the RockDB vault, queue and worker, the RockExplorer offline key and shell helpers, and the RockDev offline permit client and schemas. The two legacy web module aliases resolve only to the new transport implementation. Generated modules and dist are disposable.

Run the reader tests with `python3 -B -m unittest test_unified_review` in rockingest/services/private-reader. Platform checks include the API typecheck, access-service, external-authorization-service, rockdev-ingestion-permissions, private-reader, unified-rockdb and the gateway caddy-v2 test file.

## Access and rollout

1. Preserve existing Platform grant inheritance. RockDev membership already supplies baseline catalog launch and viewing. Keep explicit denials. Verify current grants with fresh checks. No new grant backfill is required.
2. Prepare the web image context with unified/Dockerfile, the generated dist directory and a copy of ops/images/nginx.conf whose root changes from /usr/share/nginx/html to /usr/share/nginx/unified. Supply BASE_IMAGE from the signed prior release and SOURCE_COMMIT and SOURCE_TREE from the checkout. Use Dockerfile.retained only for unchanged companion roles after checking their source delta against that release. Preserve the worker URL and origin. Retain the prior image, gateway configuration and independent RockDev origin. Test login, return URLs, callbacks and service endpoints in an isolated environment first.
3. Enable TOPOMARE_ROCKDB_UNIFIED=1 together for Platform API and gateway with RockDB and RockDev selected. The Hub launcher lists RockDB once. The public gateway redirects RockDev document entry points and forwards the scoped Development API through the existing RockDev web upstream. No service changes are needed for direct RockDB catalog calls. Keep the RockDev proxy, callbacks and drawing services until their replacements are independently qualified.
4. Commission the private reader before starting Platform. Follow rockingest/services/private-reader/README.md. Create /var/lib/topomare/rockingest/reader-review with isolated state and channel subdirectories. Platform mounts only channel at /run/rockingest-reader read-only. Configure TOPOMARE_READER_INTERNAL_URL as unix:/run/rockingest-reader/review.sock and TOPOMARE_READER_TOKEN_FILE as /run/rockingest-reader/token. The only endpoint allowed is /internal/rockdb. Never expose the shared experiment endpoint. Require RockDev launch and view plus climbing-ingest launch and climbing_ingest.view on every read. Uploads require climbing_ingest.operate. Pause and resume require climbing_ingest.configure. No automatic Rockingest enrollment exists.
5. The reader defaults to no publisher. Only a commissioned adapter that verifies real evidence, identity, rights, completeness, service seals and signed owner receipts may enable it. PENDING results are unsafe to send. Never test delivery on the live catalog. Prior approval, exact payload digest, current permission, an idempotency key and a complete matching receipt are required. The fixture publisher cannot be activated by configuration.
6. Roll back by restoring the previous web image and disabling the coordinated switch. Keep account-bound storage, queued work and the private reader history. Do not clear browser data or databases. Check outstanding Development corrections before withdrawing access to their sync interface.

## Qualification limits

The device vault stores recent place details, up to 30 pages of visited logbook history, bookmarks and local surveys. Recent places can prepare eligible maps and photos after a short visit. Automatic downloads skip known cellular connections and data saver. Each automatic visit keeps the selected record, up to six gallery photos or topos and four nearby map zoom levels within 32 MiB. Missing or oversized assets are skipped. Automatic areas share 128 MiB. Pinned places are separate. Downloads use one permitted vector basemap through zoom 17, eligible images, at most 800 assets, 256 MiB and five minutes. Storage can disable automatic retention and remove areas.

A valid device permit permits automatic offline reopen for the last account using a device key. Explicit sign-out clears automatic resume. PIN-protected devices still require the PIN. The account-scoped logbook queue replays after reauthentication. Field corrections require an individual opt-in for each record and a separate Platform permit. Review and confirm pending corrections in Storage. Rejected changes stay on the device. Rockingest needs a connection. No legacy RockDev draft migration is included.

Test specialist workflows against their owner contracts. The shell includes field project history, photo upload, OSM proposal review and terrain controls. Keep the previous clients available for specialist workflows outside this scope, including advanced project administration and offline media authoring. Verify real Drawpile sessions, large existing packs, video and guidebook jobs, keyboard and touch accessibility on devices, both stale and revoked credentials and cross-tab behavior. Qualify the reader with original imagery and evidence services. Run database and container smoke tests and rehearse rollback. Browser fixtures and simulated delivery receipts do not certify those integrations.

## Guide imports

Published climbs and places use the standard Explorer hierarchy, search and
map filters. A climb can be listed under a located boulder without a point
of its own. The reader shows the owner receipt for a delivered index and
keeps held entries available for review. Old guides query parameters no
longer enable a separate layer.

## Exploring nested places

Explore opens the list as a hierarchy. Country and subdivision follow the map boundaries at each top-level place's recorded point. For guide regions without a point, RockExplorer also keeps reviewed coverage by canonical region ID in `guide-regions.ts`. Check the guide areas against the same NUTS edition as the map when adding an entry. This groups a region for browsing without supplying coordinates or assigning unrelated records with a similar name. Climbing regions keep their own identity and children. Geographic groups sum the matching counts from all top-level pages. Expanding one of these groups needs no climbing record request. A missing country or subdivision has its own group. If the boundary files are unavailable offline, the list shows saved places directly. A list scoped to a specific place starts there. Use the arrow beside a place to reveal its children, select its name to open details, or choose the map button for a located place. Each branch loads its own pages. Flat list keeps the full path with each result. A text search starts ranked by relevance. Climb filters also offer Sectors and Climbs views. A hierarchy with up to three matching climbs opens automatically.

Country and subdivision markers use the same authorized outline as the hierarchy. A top-level place, climbing gym, search area or lead contributes one entry. Climb matches are reported separately. Country markers open as their boundaries fit the map, by zoom 7 at the latest. Subdivisions switch together at zoom 8 to local markers and nearby groups. Opening a record keeps the geographic overview in place. Only the selected record with a known position can appear alongside it. An unlocated area or sector appears as a dotted marker for browsing once its parent opens. Each level follows its immediate parent even when several levels share the same guide anchor. Select a marker to zoom in, then switch to List to see the expanded branch. The map button alongside a subdivision opens its local markers. The flag and subdivision symbols come from `geographicMarkers` in the presentation registry.

Each geographic marker shows one compact count. The climb total counts mixed routes once. The 24-pixel ring shows the discipline mix. Filtering replaces the ring and total with the number of matches. Where there is no climb total, an icon identifies the category being counted. The tooltip and List keep the exact breakdown. Labels keep a 44-pixel tap target and leave room for nearby dots and connecting lines. Nearby labels face away from one another where space permits. Each area keeps its label placement across zoom, pan and data refreshes for as long as it fits. If an obstruction forces it to change sides, the label fades in at the new position unless reduced motion is enabled. When two anchors coincide, the higher-priority marker stays visible until zooming separates them.

For RockDev viewers the default hierarchy includes visible discovery layers. The lead service applies the marker filters before counting and only sends lead rows when a branch is opened. `GET /v1/rockdev/leads/geography` accepts the map query and the active lead families. Supply `branch` and the optional `after` cursor to read 50 entries at a time. If more than 100,000 leads match, narrow the search. Partial totals are never presented as complete. The separate Leads tab keeps its sorting controls.

Country flags use regional indicator pairs with a locally bundled [Twemoji Country Flags](https://github.com/talkjs/country-flag-emoji-polyfill) font, version 0.1.10. The web shell caches this font in assets. Its attribution and license are in `public/licenses/twemoji-country-flags.txt`.

Select Bouldering, Roped or Deep-water solo to set a grade range. Conditions stay with their grades on route cards and in saved guides. At least one option must meet both bounds. A route without an unconditional grade has no overall sorting grade. Deep-water solos have their own share in the discipline mix and stay outside roped protection filters. The lower end of a recorded grade range determines its rank. Quality thresholds use RockExplorer's three-star scale. An explicit zero counts as rated. A source score without a known scale appears under Rated and keeps its printed star count. The nearest stated rock type on the climb's path supplies geology. Wall angle, movement, holds, landing and required characteristics apply to the climb itself. Alternatives within angle, movement or holds match any selected value. A climb must meet all required characteristics and each selected filter group.

The owner handles `outline=true` before pagination and returns only the requested level. The saved-area reader uses the same branch and characteristic functions. Deploy the compatible climbing owner and RockDB API before enabling the updated web client. Earlier strict query readers reject the additional fields.

## Automatic photo lighting

The gallery requests the `photo-v1` derivative of eligible photos by default. After authorization and byte verification, the RockDB API measures the source on first delivery. New imports and previously stored photos use the same path. A bounded in-memory cache shares concurrent work by recipe and input digests. Eviction or restart causes a fresh render from the source. There is no bulk rewrite, scheduled scan or change to the original hash. The original lighting control is independent of route visibility.

The recipe weights the centre, reduces the influence of bright sky and printed ink, and uses median CIE L* and the 5th–95th percentile spread. Target ranges are 50–55 and 60–80 respectively. Exposure is capped at ±1.5 stops even when this leaves a dark scan below target. Flat images and photos already in range pass through. The API limits display copies to a 2400 pixel long edge. Original lighting retains the full source. Transparent, unsupported or oversized inputs and busy or failed renders fall back to the original.

Keep maps, original page rasters, source comparisons and illustrations on their original URLs. Measure panel boundaries on original pixels. Multi-panel crops and unpaired topos retain the source. For paired native topos, authorize both inputs, compute the curve on the background and preserve differing pixels including label edges. Printed red and yellow ink has only a colour mask and can lose contrast against brighter rock.

Offline packs verify the original digest first. When capacity permits, the vault also stores the adjusted image after checking its source and separate content digest. Existing packs fall back to source until refreshed. New guidebook builds apply the same recipe to frozen photo inputs before print conversion. Existing guidebooks and authored layers stay unchanged.

Deploy the API and pinned web client together. If the recipe changes, update the version in the gallery, API and service worker, refresh the worker and Explorer pins, and increment the automatic pack version. Neither raw asset routes nor source receipts should trade their original digest for a derivative digest.

The browser suite shares one Chromium process per compatible group of tests.
Each journey gets a new context. Contributions and offline checks retain their
own launch options. Run `node --test tests/chromium.test.mjs` to exercise
isolation and failure cleanup. Individual test files still run directly.
