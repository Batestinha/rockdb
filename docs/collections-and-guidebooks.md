# Personal collections and guidebooks

RockDB owns account-scoped collection definitions and frozen editions. Platform
still authorizes every request, including downloads, before RockDB resolves
ownership or reads content. Collection ownership is the opaque Platform user ID;
there are no local users, sessions, grants or bearer credentials.

Open **Downloads → Collections and guidebooks**. Select any combination of regions,
areas, sectors and boulders, name the collection, and add conditions or nested
ALL/ANY/NOT groups. Font grades use ordered grades including plus grades. A lower
bound may be exclusive; both ends of a range may be inclusive. Characteristics
are direct unless an ancestor criterion is explicitly selected. Absence of the
direct tidal-dependency tag satisfies “absent”. Positive rating predicates never
match missing or stale ratings. Conjunctive approach predicates intersect their
route witnesses, so different routes cannot supply different required ratings.
Results identify the matching route.

Preparing an edition runs in the background against a repeatable-read catalog
snapshot. It resolves aliases and authorization before selection, unions
selected descendants, includes ancestor and explicitly linked access context,
and emits immutable hash-verified chunks. Chunks are bounded to 4 MiB and normal
pages to 250 items; the whole edition supports up to 100,000 items / 256 MiB.
It never silently truncates at the former 5,000-item limit. Every READY media
binding is verified into RockDB-owned content-addressed storage before the
edition becomes ready. Content changes after that point cannot change its
chunks, media bindings, counts or guidebooks.

An offline download contains all authorized descendants in the edition,
independently of the print filter. The browser retains verified chunks and the
frozen download plan encrypted under the existing account/device AES-GCM vault.
The existing PIN, signed 30-day permit, revocation checks and legacy packs remain
supported. A resumed download uses the retained plan. A complete older pack is
never overwritten by an incomplete refresh. Separate selected areas produce
separate tile extents, search regions and navigation selections. Coverage gaps
and excluded online-only layers are reported before download; the device quota
and the 1 GiB pack bound are checked before writing assets.

A5, A4 and BOTH PDF requests use exactly one frozen edition. The bounded online
worker shares the heavy collection-job lock, runs one Chromium renderer, blocks
browser network requests and includes only escaped recorded content and verified
inline images/fonts. A job is limited to 15 minutes, 5,000 selected problems,
192 MiB of selected image input, 2,000 pages and 64 MiB per output. Cancellation
closes the browser and prevents publication. Both outputs become visible in one
transaction. A failed refresh leaves earlier outputs available.

The guide uses white pages, restrained green headings, bundled Noto Sans at
10 pt A5 / 11 pt A4, continuous boulder sections, repeated continued headings,
page references, clickable contents/indexes, PDF bookmarks and tagged text.
Verified topo images lead each boulder section. A topo must match its document,
rendered revision, SHA-256 and current frozen problem numbers. Its complete legend
marks unselected lines, while only selected problems receive full entries. A
reference photo is explicitly labelled when no matching topo is available.
Maps are coordinate maps drawn from frozen place, parking and approach geometry;
they do not invent missing access geometry. Interface labels follow the chosen
language; recorded names, descriptions and provenance are unchanged.

Definitions and editions remain until explicit owner deletion. Deletion removes
access immediately and records an audit event with a 30-day quarantine deadline.
The bounded, security-definer retention function can purge frozen DB payloads
only after that deadline and records payload identities before deletion. Shared
content-addressed media remains governed by its separate media reconciliation
and recovery policy. Immutable audit events remain retained.

Migrations 033 and 034 must run before starting this API image. The API image
contains Chromium, Playwright Core, the shared Rockexplorer topo model and bundled
fonts; production containers use immutable image digests, not host source mounts.
