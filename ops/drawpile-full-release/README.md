# Drawpile full-release gate

This target is the fail-closed assembly contract for the complete no-shim
Drawpile and topo-media release. It does not start a container, alter a route,
or make an incomplete candidate deployable. Keep
`rockdevdraw.topomare.de` closed until `scripts/validate.sh` accepts one
owner-private release manifest and all thirteen independently reviewed evidence
receipts.

## Current audited state

The following facts were observed on 2026-08-20 without changing runtime state:

- Central has zero drawing documents, topo lines, export jobs, export bundles,
  export artifacts, and Drawpile adapter executions.
- The legacy private Drawpile 2.3.0 server has zero session files and no host
  port. Its latest quiesced backup archive passed its recorded SHA-256.
- That legacy server is the official stock image, uses the old state/runtime
  identity, and has two non-Topomare accounts with broad host/web flags. It is
  migration input only, not a release candidate.
- Central migration 027 enforces the digest-derived source-CAS object key for
  every immutable PNG export artifact.
- Drawpile fork commit `0a0b6fe3e592aac7ada8882614a94b4eaa73bb3b`
  fixes the self-host browser source to one native ULID, exact same-origin
  WebSocket/auth paths, source-bound messages, and no password or endpoint
  override. The source test and an esbuild bundle check pass.

The release is still blocked. No reviewed Emscripten artifact inventory exists;
the durable server/native/command-agent candidates are only local images; the
source-controlled disjoint command-agent network seam is not yet live-rehearsed;
there is no export
verifier/producer, export-job claimant, signed replay bundle, or real
`DRAWPILE_EXPORT_WRITE` receipt producer; and no coordinated restore or live
browser/origin acceptance has run. The tracked example records this honestly
with `NOT_ACCEPTED` and `MISSING` values.

## Exact private deployment and rehearsal sequence

1. Keep the public HTTP client and WebSocket routes at `404` (or a deliberate
   unconditional WebSocket `503`) and stop new legacy authoring. Verify again
   that both legacy session files and Central Drawpile rows are zero. Preserve
   the legacy state and environment in a new quiesced, encrypted snapshot; do
   not delete or normalize its two accounts.
2. Build the exact Drawpile fork from upstream tag `2.3.0`, run
   `browser-policy.sh` and the complete native durability wrapper, and publish
   separate server and native images to `ghcr.io/batestinha/*@sha256:...`.
   Build and publish the command agent and outbox worker from the same recorded
   source epoch. Inspect each immutable image ID, size and nonroot user.
3. Build the Emscripten client with the pinned Qt/Emscripten toolchain. Inventory
   every entry, bundled script, worker, WASM, asset bundle, stylesheet, icon,
   lazy/data artifact, handoff page and deployment-manifest byte. Serve them
   only from `https://rockdevdraw.topomare.de`, with exactly one
   `connect-src 'self'`, while the WebSocket remains `503`.
4. Deploy the matching Central signer/identity route and browser handoff.
   Validate the signer contract, Ed25519 public-key fingerprint, session and
   CSRF cookies, and credential-free `401` denial without enabling the public
   WebSocket.
5. Restore the empty/fresh target into new preowned `10001:10001` Drawpile and
   command-agent state roots. Start the durable server fork on its internal
   bridge, configure external-auth-only policy, and provision exactly one
   unlocked `topomare-agent` account with `HOST,PERSIST,WEBSESSION`. Prove that
   the worker can reach only the command-agent HTTPS listener—not the server's
   WebSocket or administration listeners.
6. Start the command agent, then the outbox worker. In an isolated release
   database, create one disposable photo/document and route. Exercise
   provision and route success, exact replays, every documented crash cut,
   server SIGKILL/remove/recreate, wrong certificate/account/policy negatives,
   and durable receipt reconciliation.
7. Deploy the missing export agent/verifier only after its database claimant
   uses least-privilege security-definer functions. Freeze one exact history
   cut; retain and hash raw history; ACL-filter and replay it; verify the PHOTO
   pixel digest, bottom/locked layer, exact active line mapping, denied messages
   and zero annotations/untrusted put-image commands; sign and record the
   immutable bundle and all required artifacts.
8. Have that producer PUT the verified PNG through only
   `DRAWPILE_EXPORT_WRITE`, using the export artifact UUID as its deterministic
   request ID and the exact `SourceImageWriteRequestV1` binding. Reconcile the
   returned `SourceImageReceiptV1`; require the gateway-derived PNG metadata
   and `sha256/<prefix>/<digest>` object key before inserting the immutable
   artifact row. Exercise exact retry, changed-binding conflict, timeout after
   acceptance, and receipt recovery.
9. Enable Catalog media import only in the isolated rehearsal. Copy the receipt-
   bound source through `CATALOG_COPY`, verify the destination receipt and
   migration-027 constraint, then prove orphan-object inventory reports no
   unexplained request, receipt, bytes-only, source, or destination objects.
10. Quiesce worker, exporter and authoring; snapshot Central Postgres, Keycloak,
    complete Drawpile state/command receipts, and media-gateway storage as one
    epoch. Restore the whole epoch on isolated networks and repeat readiness,
    one export receipt reconciliation, Catalog copy, and inventory. Partial
    database/session/object restores are forbidden.
11. Fill a new mode-`0600` release manifest with exact clean-tree commits,
    GHCR digests, local image identities, browser manifest, snapshot epoch, and
    the thirteen distinct mode-`0600` evidence receipts. Obtain explicit final
    reviewer acceptance and run `scripts/validate.sh`.
12. Only after validation succeeds, replace the WebSocket `503` with the
    exact-Origin proxy that strips inbound `X-Real-IP` and writes its trusted
    transport-derived value. Run the live negative matrix, open the client
    route, and monitor command/export queues, receipt conflicts, restarts,
    storage, backup age and gateway inventory.

Rollback closes both public routes, stops all Drawpile writers, preserves the
failed epoch, and restores the entire preceding coordinated release and
snapshot. It never enables the stock client, guest/password login, an old
account, dual writes, or a filesystem/Catalog fallback.

## Unavoidable manual acceptance

Automation cannot honestly replace four checks:

1. A reviewer must use fresh Chrome/Chromium and Firefox profiles to sign in
   with MFA, join the native ULID, draw a route, log out, and verify wrong-user,
   revoked-grant, expired-session, hostile-origin and cross-host denial.
2. A curator must visually compare the protected photo, locked bottom PHOTO
   layer, semantic route layer and verified PNG at native resolution, then
   approve the line mapping. Pixel digests remain authoritative; the visual
   check catches a semantically wrong but internally consistent test fixture.
3. The gateway owner must inspect and test the deployed trusted-proxy chain to
   prove inbound `X-Real-IP` is discarded and the transport-derived value is
   the only value Drawpile receives.
4. A release reviewer must approve the isolated coordinated restore evidence
   and the final manifest before the public route changes. Merely filling
   `ACCEPTED` in JSON is not approval.

## Validation

Copy `release-manifest.example.json` and `evidence-receipt.example.json`
outside the repository, replace every incomplete field, and protect the
manifest and all thirteen receipts with mode `0600`. Keep the manifest's
evidence entries in their existing canonical order. Then run from a clean
Central and Drawpile tree:

```sh
TOPOMARE_DRAWPILE_FULL_RELEASE_MANIFEST=/absolute/release.json \
TOPOMARE_DRAWPILE_SOURCE_REPOSITORY=/absolute/topomare-drawpile-source \
  ops/drawpile-full-release/scripts/validate.sh
```

The validator accepts only immutable `ghcr.io/batestinha/*@sha256:` images,
exact source commits/trees, all fixed origins and gateway contracts, the fresh
empty-state preflight, a coordinated restore identity, thirteen distinct
accepted receipts whose bytes match their hashes, and explicit final approval.
Each receipt is strict JSON bound to its evidence kind, reviewer, timestamp,
Central and Drawpile commits, plus the nonzero SHA-256 of the reviewed raw
evidence. A receipt therefore cannot be relabeled or carried to another source
revision. The validator is read-only.
