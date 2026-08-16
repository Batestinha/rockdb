# Topomare Platform Repository Rules

## Purpose and boundaries

This repository owns the Topomare identity-facing application layer, canonical
climbing catalog, Rockdev accepted ledger, and their public APIs. It does not
own Piwigo internals, WABP runtime state, Mergin project storage, Drawpile
canvases, or climbing-source extraction.

The canonical boundaries are:

- Keycloak verifies credentials and issues OIDC identities.
- `iam` owns Topomare users, application grants, and external-identity links.
- `catalog` is the only owner of published climbing entities.
- `rockdev` owns accepted development observations and protected working media.
- ingestion and Rockdev submit versioned catalog proposals through the API;
  they never write catalog tables directly.
- Mergin observations are untrusted intake until reconciled into `rockdev`.
- Drawpile is an authoring tool; only verified immutable exports enter catalog.

## No legacy shims

- Do not add dual-authentication, dual-write, read-through, fallback lookup,
  runtime schema detection, deprecated route aliases, or shared-account modes.
- Do not use email, phone number, display name, Piwigo ID, Mergin username, or
  WhatsApp JID as a cross-service identity. Link them explicitly to an opaque
  `topomare_user_id`.
- Migration programs are one-shot operator tools and must not ship in runtime
  images.
- Roll back by restoring one coordinated release and snapshot epoch. Do not
  keep old runtime paths in new code for rollback.
- Permanent adapters for OIDC, Mergin intake, Piwigo projection, WABP service
  calls, and Drawpile external authentication are target architecture, not
  compatibility layers.

## Data safety

- Database migrations are append-only after deployment. Never edit an applied
  migration; add a new one.
- Preserve source provenance and catalog version history. Automated matching
  may suggest a merge but cannot perform one without an explicit curator
  decision.
- Do not reset Postgres, Keycloak, object storage, Mergin, or Drawpile volumes.
- Physical media deletion must use an audited outbox and retention delay.
- Permission filtering happens before search, ranking, facets, or counts.
- Secrets, hostnames, ports, bind addresses, storage roots, image references,
  and upstream URLs belong to the environment contract. Examples must use
  placeholders or clearly marked local-development values.

## Implementation and verification

- Use Node.js 22+, TypeScript strict mode, Zod at external boundaries, and
  parameterized SQL.
- Keep handlers small; domain rules belong in services and database
  transactions.
- Administrative and security-sensitive actions require audit events.
- Frontends use React, Ant Design, Lucide icons, and accessible named controls.
  Do not expose raw JSON as a normal editing workflow.
- Add search/filtering for any collection larger than a small screen.
- Tests must not depend on production services or live user accounts.
- Before handoff run formatting/linting, typecheck, unit tests, integration
  tests, migration tests from an empty database, and rebuilt-container smoke
  tests for every changed image.
- Commit meaningful milestones and check `git status` after each commit.

