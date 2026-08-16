# ADR 0003: Mergin and Rockdev ownership

Status: provisional pending the isolated CE acceptance exercise

## Decision

Mergin Maps CE owns the field-editable QGIS project. A version-aware reconciler
treats its changes as untrusted intake and appends accepted events to Rockdev.
Rockdev does not write field facts back to Mergin in the first release.

Stock CE users receive centrally provisioned, Mergin-only application
credentials. No forward-auth or shared-account SSO imitation will be built. If
that permanent experience is unacceptable, implementation stops for an EE or
maintained-fork decision.

Mergin attachments are submissions; protected Rockdev media is authoritative
for deletion policy and topo creation.

