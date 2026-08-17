# Drawpile outbox worker operations

## Release gate

Do not start this worker until all of the following belong to the same reviewed
release epoch:

1. central migration 021 is applied and the dedicated
   `provision-database-access.sql` has granted only the four Drawpile worker
   functions to `topomare_drawpile_worker`;
2. the protected-media gateway accepts the worker's dedicated token and issues
   exact short-lived read authorizations for content-addressed objects;
3. the private companion reports Drawpile release `2.3.0`, protocol `25.1`,
   both exact command topics, native-protocol session creation, immutable
   key/payload-digest idempotency, disabled automatic history reset, operator-
   only `PHOTO` writes and authenticated route-layer brush policy, and owns one
   separately provisioned internal `HOST`+`PERSIST` account with exact
   per-session or enduring operator authority;
4. the companion durably reconciles an existing idempotency key before it
   executes a command again, including after its own restart;
5. the Drawpile server policy, self-host browser, signer, exact-Origin gateway,
   external-auth-only human-user policy and connected-user drain described in
   `ops/drawpile` pass together;
6. all three secret files and the environment are in root-owned mode-`0700`
   directories, regular non-symlink mode-`0600`, with the numeric worker owner
   required by the target, and the mandatory Compose wrapper has applied and
   verified their explicit SELinux bind labels; and
7. the exclusive build-provenance manifest matches the clean source commit,
   tree, build base and locally inspected immutable deployment image, while
   `scripts/validate.sh`, the empty-database integration suite and rebuilt
   image/mounted-secret startup smokes pass for the committed release.

The worker starts by fetching the authenticated command-agent contract. A
missing, redirected, extra-field, wrong-version or otherwise different
contract terminates startup; the restart policy may retry, but no command is
claimed first.

## Monitoring

Alert on:

- any container restart after it has logged `topomare.drawpile.worker.ready`;
- `topomare.drawpile.worker.cycle_failed` events;
- terminal `rockdev.drawpile.command.failed` audit events;
- a `RUNNING` execution older than the configured recovery interval plus two
  polling cycles;
- undelivered Drawpile outbox rows at maximum attempts;
- an increasing count of `agent_contract_mismatch`,
  `command_identity_mismatch` or `drawing_unavailable`; and
- a command-agent/media authorization or coordinated backup older than the
  platform's release threshold.

Routine inspection uses stable fields only:

```sql
SELECT execution.command_topic, execution.state, execution.attempts,
       execution.last_error, execution.last_attempted_at
FROM rockdev.adapter_command_executions AS execution
WHERE execution.adapter_key = 'drawpile'
ORDER BY execution.last_attempted_at DESC NULLS LAST;
```

Do not place raw response bodies, signed read URLs or credentials in incident
records. The durable event and audit ledgers intentionally contain only command
identity digests, native non-secret IDs and stable failure codes.

## Failure and recovery

`agent_unavailable`, `media_gateway_unavailable` and `unexpected_failure` are
retryable with bounded exponential delay. Other codes are permanent. When the
maximum attempt count is reached, a retryable document command becomes terminal
`FAILED`; it is not silently re-queued.

For an `unexpected_failure`, inspect container and database health without
changing the outbox row. If a software correction is needed, ship a reviewed
release that recognizes the same immutable command. Do not edit its payload,
idempotency key or digest. A stale `RUNNING` attempt is automatically reclaimed
after the configured interval; manually changing it to another state is not a
normal recovery procedure.

A permanent failure requires an explicit product decision. Because terminal
document state is immutable, correction means creating a separately reviewed
one-shot repair/migration or a new photo/document workflow, not resetting the
row or enabling a fallback host path.

## Backup and restore

The platform Postgres snapshot and complete Drawpile state snapshot must share
one quiesced epoch. Stop new authoring and hold the public WebSocket at `503`,
stop this worker, wait until no execution is `RUNNING`, stop Drawpile, and take
the coordinated snapshots. Include the worker image digest, target version,
companion release/digest, media-gateway release, and the three secret identities
in restore metadata.

Restore into isolated networks first. Restore the entire database and Drawpile
state, start the media gateway and command companion, verify their exact
contracts, then start this worker. Replayed undelivered commands must return the
same companion result for the stored key/digest. Only after reconciliation and
Drawpile health checks pass may the exact-Origin public route reopen.

## Remaining Drawpile release seams

This worker does not close these separately reviewed milestones:

- the exact native companion image pin, dedicated internal account
  provisioning, derived operator-authority verification, exact custom
  Drawpile server fork/image provenance, live `topomare-durable-sync-v1`
  readiness, and combined provision/route/SIGKILL crash-replay rehearsal (the
  durable outer store is packaged in `ops/drawpile-command-agent`, while
  `/users` drain is not `/accounts` inventory);
- the self-hosted Drawpile browser artifact inventory;
- frozen-history cut, retained raw history, ACL-filtered replay and immutable
  export verifier; or
- coordinated live deployment and restore rehearsal.

No session or topo export becomes Catalog data until those gates and curator
review succeed.
