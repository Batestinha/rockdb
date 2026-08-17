# Drawpile outbox worker target

This directory is the production-shaped, pre-cutover runtime for the central
Rockdev-to-Drawpile command worker. It consumes only
`drawpile.document.provision` and `drawpile.route_layer.create`, obtains a
short-lived protected-background read authorization, sends one exact command
to the private Drawpile protocol companion, and reconciles the returned native
session or layer identifier through database-owned functions.

It is not a Drawpile server and it is not the protocol companion. Review of the
pinned Drawpile 2.3.0 source established that its administration HTTP API can
list, configure, message, close and moderate existing sessions, but cannot
create a session or add a canvas layer. Those operations are native protocol
commands. Consequently, this worker refuses to start until a private companion
publishes the exact `topomare-drawpile-command-agent` contract for Drawpile
2.3.0/protocol 25.1. There is no administrative-API emulation, guest host,
password account, template fallback, or direct state-file mutation.
The release-blocked candidate for that boundary lives in
`ops/drawpile-command-agent`. It durably verifies command identity and invokes
the native image, which must provision and exclusively control its dedicated
Drawpile internal `HOST`+`PERSIST` account and derived session operator
authority. Its live readiness also requires the Topomare 2.3.0 server fork's
credential-free `topomare-durable-sync-v1` greeting; command success requires
that fork's operator-only disk-sync acknowledgement. Neither this worker nor
the official image pinned by the current standalone `ops/drawpile` server
scaffold provides that durable command boundary.

## Durable command model

Migration 021 owns the state transition boundary:

- one outbox row maps to one immutable idempotency key and one SHA-256 of the
  PostgreSQL `jsonb` payload;
- claims use row locking with `SKIP LOCKED`, bounded exponential retry, and
  recovery of a stale `RUNNING` attempt;
- the companion must key its durable result by the same idempotency key and
  payload digest, so a crash after remote acceptance is safe to replay;
- each claim, failure and success is append-only evidence in
  `rockdev.drawpile_command_events`;
- document provisioning changes `PENDING_PROVISION` to `ACTIVE` atomically
  with the native lower-case session ULID, locked `PHOTO` layer ID, execution
  receipt, delivered outbox row and audit event;
- a route-layer success assigns its numeric Drawpile layer ID once, only while
  the document is active/editable and the semantic line is still active; and
- permanent/exhausted document failures use one stable failure code and move
  the document to terminal `FAILED`. Upstream bodies, URLs, credentials and
  exception messages are never persisted.

The runtime database role has no direct update grant for the execution,
document, line or outbox tables. It can invoke only the reviewed security-
definer claim/reconciliation functions. Those functions re-check command
identity and current media/site/document state while holding row locks.

## Network and secret boundary

The container has no published port, Docker socket or general egress network.
It attaches to three explicit external networks:

1. the central platform database network;
2. the private TLS Drawpile command-agent network; and
3. the private TLS protected-media gateway network.

Each service must present the exact non-reserved HTTPS origin configured in
`.env`, normally through a network alias covered by its certificate. The
database URL, command-agent token and media-gateway token are three independent
mode-`0600` read-only files. The command agent and media gateway must not share
a token.

## Assemble, verify, and deploy

Copy `.env.example` to `.env`, replace the zero-digest custom image, reserved
origins and example secret paths, then protect it with mode `0600`. The tracked
example intentionally cannot validate as a release.

Build from a committed clean tree. The build creates a mode-`0600` manifest
exclusively, binding the exact source commit/tree, build base and resulting
single worker image ID; an existing manifest is never overwritten:

```bash
TOPOMARE_DRAWPILE_WORKER_ENV_FILE=/etc/topomare/drawpile-worker/runtime.env \
  ops/drawpile-worker/scripts/build-worker-image.sh
```

Push the candidate, record its immutable registry digest in the deployment
environment, then validate without starting a service:

```bash
TOPOMARE_DRAWPILE_WORKER_ENV_FILE=/etc/topomare/drawpile-worker/runtime.env \
  ops/drawpile-worker/scripts/validate.sh
```

Validation runs the rebuilt image smoke with no network and a read-only root.
Only after the database migration/grants, media gateway and exact command-agent
contract are ready may an operator start the worker. The wrapper is mandatory:
it validates the file-backed inputs, explicitly prelabels the three secret bind
sources for SELinux, and then invokes Compose because long-syntax `selinux: z`
is not reliably forwarded by the production container engine:

```bash
TOPOMARE_DRAWPILE_WORKER_ENV_FILE=/etc/topomare/drawpile-worker/runtime.env \
  ops/drawpile-worker/scripts/compose.sh up -d
```

This target remains pre-cutover and has not been deployed by repository tests.
See [OPERATIONS.md](OPERATIONS.md) for release, monitoring and recovery gates.
