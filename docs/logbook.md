# Logbook, beta videos, community grades and quality

RockDB owns account-scoped community data in the `community` schema
(migration 035). Platform authorizes every request first. Ownership is the
opaque Platform user ID; display names are presentation snapshots only.
Nothing here changes a delivered catalog fact.

## Logbook entries

An entry is an **ascent** (style, optional suggested grade, "soft / about
right / hard" feel, stars, tags), an **attempt** (tries, high point, note) or a
**beta demo**. Visibility is PRIVATE, MEMBERS (default) or PUBLIC. A private
ascent counts in the grade vote only when its owner opts in, and then only
anonymously.

Clients create entries with their own UUIDs (`PUT /v1/logbook/entries/:id`,
`version: 0`). Replaying an identical create returns the stored entry, which
makes offline queues safe; any other change needs the current version.
`climb_ref` keeps the identity the entry was logged against; reads follow the
Rockdev source binding, so a later binding keeps every entry. Entries whose
climb is withdrawn stay in the owner's logbook, marked "no longer listed".
Deletion is immediate for readers and purged after a 30-day quarantine.

## Entry videos

Videos belong to an entry, never directly to a climb, and are never more
visible than their entry. The browser uploads 8 MiB chunks through the API (the
edge limits request bodies), up to 1 GiB and 180 seconds. The media service
stages chunks; the `video-worker` container (media image, no network, no
secrets) re-encodes to H.264/AAC MP4 with the longest side ≤ 1280 px and ≤ 30
fps, drops all container metadata (GPS, device, time), extracts a poster and
deletes the original. Only processed outputs enter
`community/objects/<sha256>` on the media volume. Uploads are refused when less
than 10 GiB is free. Per account: two uploads in progress, six videos per
entry, 8 GiB in total.

Playback goes through `GET /v1/logbook/videos/:id/stream` (HTTP ranges) after
authorization. Viewers can report a video. Curators can hide it; hidden videos
remain visible to their owner and curators.

## Official RockDB beta

A curator (`catalog.community.curate`, bound in Platform to the Catalog curator
and admin roles) can pick one video per climb as official beta. Only processed,
non-hidden, non-private videos whose uploader allowed featuring are eligible.
Selections are append-only revisions with audit events. The slot clears
automatically, with a recorded revision, when the owner deletes the video or
its entry, withdraws consent, or a curator hides it.

## Community grades

Each climber has one vote per climb: the suggested grade of their most recent
eligible ascent, in the climb's own scale (Font for problems, French for
routes; other scales are not counted). The consensus is the median, with an
even split resolved toward the guidebook grade.

- Below 5 votes the guidebook grade is shown, with the vote count.
- At 5 votes the consensus becomes the displayed grade.
- A later change needs the new median to hold for 2 more votes and 7 days.
- The distribution, feel and tags are withheld below 5 votes.

Curators can lock the grade, unlock it, reset after a change ("hold broke on
date": earlier ascents stop counting) and ignore a vote. These controls and
every displayed-grade change are append-only.

`community.displayed_grades` is joined into the explorer item query, so map,
list, search, sort, collection filters, frozen editions, guidebooks and
offline packs all use the displayed grade. Items carry `details.gradeValue`
(displayed), `details.officialGradeValue`, `details.gradeSource` and
`details.communityVotes`. The API recomputes on every vote change and every
2.5 minutes for stability timers, rebinding and withdrawals.

## Operations

- Migration 035 must run before this API image starts.
- Production adds the `video-worker` service; it uses the media image, which
  now contains ffmpeg.
- Platform must ship migration 085 and the integration-catalogue entries for
  the `/v1/logbook/*` and `/v1/community/*` routes first, or the gateway
  rejects them.

## Roped entries

Migration 052 adds optional roped metadata without rewriting historical entries. Route/pitch logs can record complete or partial completion, lead/follow/alternating role and explicit per-pitch details. Partial entries do not vote on whole-route grades or count as complete ascents. A complete entry with pitch details must include every pitch of an explicitly complete recorded sequence.

Legacy defaults preserve queued-entry payload hashes. Reads reauthorize every referenced pitch and omit hidden IDs while retaining the owner's private stored log. Official French ranges stay intact when no community override applies. Community entries never change the canonical route.

## Community quality

Migration 053 separates an explicit 0/3 rating from an unrated entry. Stars rate
the climb, independently of difficulty or the climber's achievement. An unrated
new repeat leaves the earlier opinion in place. Editing a rated entry to unrated,
changing it to an attempt/partial ascent, or deleting it withdraws that opinion.
The latest explicitly rated opinion or withdrawal wins per climber and canonical
climb, ordered by ascent date, rating-change time and entry UUID. Backdated imports
therefore do not replace a later opinion. Alias merges count each climber once.
Withdrawal tombstones clear the star value and prevent older opinions from silently resurfacing.

Only complete ascents contribute. A private opinion contributes only with the new
`countPrivateQualityVote` consent; existing anonymous grade consent is unchanged.
The old null values remain unknown. Historical non-null ratings are retained, with
private quality participation initially disabled. Below five distinct raters only
the count is exposed. From five raters the API exposes the mean and 0–3 histogram.
This is calculation version 1; there is no inferred classic designation, adjusted
ranking score or invented confidence percentage. Authored QUALITY stays separate,
including an unknown `outOf` and the owner's evidence/provenance.

## Community changes and consumer bootstrap

RockDB owns `community.outbox`. The historical `catalog.outbox` and audit ledger
retain their original purposes. No WABP plugin or WhatsApp delivery is implemented.
The authenticated routes require Platform `catalog.view`; names identify consumer
checkpoints within the caller's opaque account, never another account's authority.

1. Read `GET /v1/community/snapshot?kind=CLIMBS` and `kind=LOGBOOK`, retaining the
   first response's `through` watermark. Pass that same `through` and each `next`
   as `after` on subsequent pages (maximum 100 items). Use the same watermark for
   both kinds. An empty page can still have a continuation because access is checked.
   These are current projections, not frozen historical records. Replay from the
   watermark after pagination to converge over concurrent additions/edits/deletions.
2. `POST /v1/community/consumers/:name` with `{through}` creates or explicitly
   resets that caller's checkpoint after bootstrap. Names match
   `[a-z][a-z0-9._-]{0,63}`; there may be at most 100 per account.
3. `GET /v1/community/changes?consumer=:name` returns a bounded page after the
   acknowledged cursor. An optional `after` permits replay. Save effects durably,
   then `PUT /v1/community/consumers/:name` with the returned `{through}`.
   Acknowledgement cannot exceed an offered page and never moves backwards.
4. Retry delivery by event ID. Delivery is at least once. Every event has schema
   version 1, a stable UUID, sequence, subject/climb IDs, a revision, occurrence
   time, and an ascent date for logbook changes. Revisions belong to each event
   family (entry, grade summary, quality summary or owner record).

`GET /v1/community/state?id=...` supplies the current authorized grade, community
quality, authored quality and provenance. Events are invalidations; re-read current
state before acting rather than interpreting an old event as current permission.
`GET /v1/logbook/entries/:id` reads the caller's current entry directly; deleted
entries and another caller's entries both return 404. Consumers can therefore
resolve a personal event without scanning an entire historical logbook.
The feed includes entry created/updated/deleted, grade changed, quality changed,
and owner-source changed. It carries no notes, media, individual grade votes or
rating history. Personal events and logbook snapshots are restricted to the
authenticated owner. Community aggregation consent does not grant announcement
permission. A future WABP integration must use a reviewed Platform authorization
boundary and separately define sharing; a consumer name is not a service credential.

An inaccessible/withdrawn climb is omitted and `invalidateClimbs` is set, without
disclosing its ID. Consumers must discard cached climb projections and rebuild an
authorized snapshot in that case. Authorization failures fail the request closed.
Events expire after 30 days in bounded batches of 1,000 per existing retention
pass; inactive checkpoints expire after 90 days. `410 community_resync_required`
means the cursor predates the retained floor and requires bootstrap. Historical
snapshot entries are baseline data, not new-ascent notifications.

The outbox row and business change commit together. Writers take one transaction
advisory lock before other community locks and increment a transactional clock;
a later commit cannot publish a cursor past an unfinished earlier writer. Rollback
also rolls back the clock. Unchanged recomputations emit nothing. The read API
serves persisted rows directly, so no new polling delivery worker or broker is
required. Source changes arrive through Rockexplorer's credential-only V2 replica;
its cursor, cache update and source event commit together. Community recalculation
then emits any derived grade/quality change in its own transaction.

Deploy the additive owner V2 endpoint and shared package first (V1 remains
compatible), then Platform's route catalogue, migrations 053–055 and RockDB API/web.
For the first migration, stop the old RockDB API and its replica worker before
migration 053, and keep writes paused until the new API is active. The previous
API neither maintains opinions nor fills the V2 cache; it must not advance the
reset replica cursor or accept writes during the backfill/activation gap.
The two secondary indexes use explicit, single-statement concurrent migrations;
failed index builds can be retried without rewriting applied migrations.
Migration 053 resets only the disposable community replica cursor to bootstrap
existing authored quality. Keep source claims, legacy outbox and audit history.
Run quality integration tests against an isolated migrated database using
`ROCKDB_QUALITY_TEST_DATABASE_URL`; no production account or WABP is required.
