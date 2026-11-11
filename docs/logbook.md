# Logbook, beta videos and community grades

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
