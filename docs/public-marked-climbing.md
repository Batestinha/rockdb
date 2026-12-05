# Public marked climbing reads

RockDB accepts `MARKED_PENDING` as a public owner state. It shows each displayed unverified value with its own reason and any source note. The owner supplies those marks with the current record and with any displayed names copied into its ancestry. The legacy `PENDING` state remains hidden. Search, detail, map, download and cached-view paths use the same public-record safeguard. If required marks conflict with each other or the named cliff fails to match the climb's parent, the affected record is withheld.

The mark on `climb.rockId` belongs to the climb-to-cliff association. Opening a marked climb shows the named cliff and reason in the map context. The cliff may have an independent point, or it may be unlocated. RockDB never derives the climb's position from that association.

A source-backed pending line is visible in the list, details, photos and field-guide export. When the source identifies an original photo, the reader withholds artwork containing the pending line on that photo. The source photo can remain available. Verified artwork from another identified original can still be shown. An unscoped source hold covers all artwork for the affected climb. Cached views report the owner state from their saved snapshot; reconnect for current owner decisions.

Catalog relays `GET /v1/climbing/climb-delivery-capabilities` to the owner using the existing Rockingest producer bearer boundary. The response is non-cacheable. Browser sessions and unknown bearer credentials cannot use it, and an unavailable owner relay supplies no affirmative capability.

## Reader-first release

Pin the reviewed Rockexplorer artifact and verify its integrity before building RockDB. Record the app revision, package digest, deployed image identity, and browser receipts on both desktop and mobile. Exercise a marked climb with a separately positioned cliff, a legacy hidden pending record, and a pending photo alongside a verified photo. Validate the authenticated capability relay. Enable the producer only after compatible readers and the owner have been independently confirmed. For rollback, stop new marked delivery first and keep a compatible reader for already published marked values. An older reader is safe to restore only after the owner proves that its compatibility projection withholds unsupported values.
