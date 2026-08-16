# ADR 0003: Mergin and Rockdev ownership

Status: provisional pending the isolated CE acceptance exercise

## Decision

Mergin Maps CE owns the field-editable QGIS project. A version-aware reconciler
treats its changes as untrusted intake and appends accepted events to Rockdev.
Rockdev does not write field facts back to Mergin in the first release.

The first adapter is pinned to Mergin Maps CE 2025.7.3. It accepts only
finalized, project-scoped version companions in strict sequential order. The
Mergin author is resolved through an active, project-specific account
projection; callers cannot assert a Topomare user ID. Exact replay is
idempotent, version gaps and changed replays fail closed, and source deletes
are quarantined rather than interpreted as Rockdev deletion.

Stock CE users receive centrally provisioned, Mergin-only application
credentials. No forward-auth or shared-account SSO imitation will be built. If
that permanent experience is unacceptable, implementation stops for an EE or
maintained-fork decision.

Mergin attachments are submissions; protected Rockdev media is authoritative
for deletion policy and topo creation.

All permissions, state transitions, deletion decisions, catalog proposals, and
protected-media writes remain in Rockdev. Mergin project permissions are not
treated as authorization for those actions.
