# WABP private-user JID canonicalization v1

The identity-migration join-token boundary uses the immutable contract identifier
`topomare.identity-migration.wabp-private-user-jid-canonicalization.v1`.

The contract accepts only these exact ASCII forms:

- 7–15 decimal digits followed by `@s.whatsapp.net`; output uses the same digits
  followed by `@c.us`.
- 7–15 decimal digits followed by `@c.us`; output is unchanged.
- 1–30 decimal digits followed by `@lid`; output is unchanged.

All other values fail closed. In particular, v1 does not trim whitespace, fold
case, normalize Unicode, parse phone numbers, strip device suffixes, or accept
group/broadcast JIDs. Canonical output is idempotent: applying v1 to its output
must return the same bytes.

The normative cross-repository vectors are
[`test/fixtures/wabp-private-user-jid-canonicalization-v1.json`](test/fixtures/wabp-private-user-jid-canonicalization-v1.json).
The central Piwigo evidence producer and the later WABP evidence producer must
both pass every accepted and rejected vector before evidence from them may be
composed. Any semantic change requires a v2 contract, implementation, and
fixture; the v1 fixture must not be edited in place after cutover use.
