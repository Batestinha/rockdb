# Mergin account and project provisioning

This is an operator-only release procedure. It is not an API route, worker
loop, or runtime fallback. The tool supports only the pinned Mergin Maps CE
2025.7.3 transport and verifies the server-reported 2025.6.2 build identity
before reading or changing provisioning state.

## Inputs

Copy `provisioning-manifest.example.json` outside the checkout and declare the
complete account, project, and membership set for one provider namespace. The
manifest is strict: unknown fields, duplicate identities, omitted database
projections, active memberships for disabled accounts, and lifecycle states
without their required reasons fail closed.

For a deployment manifest, `providerNamespace` must exactly equal
`TOPOMARE_MERGIN_PROVIDER_NAMESPACE`, and `workspaceName` must exactly equal
`MERGIN_GLOBAL_WORKSPACE` from that deployment's reviewed Mergin environment.
The checked-in examples therefore use `topomare-ce` and `topomare`; a mismatch
would make the intake worker ignore the registration or make CE workspace
verification fail.

The production provider origin is `https://rockdevmap.topomare.de`; the
provisioned workspace/project path therefore resolves to the reviewed Rockdev
URL `https://rockdevmap.topomare.de/projects/topomare/rockdev`.

Create every credential file before running the tool. Each path must be
absolute, a regular non-symlink, and mode `0600`. The files are strict JSON:

```json
{"databaseUrl":"postgresql://OWNER:REDACTED@database.example.invalid/topomare"}
```

```json
{"databaseUrl":"postgresql://topomare_mergin_auditor:REDACTED@192.0.2.10:5432/mergin","expectedDatabase":"mergin","expectedUser":"topomare_mergin_auditor","expectedServerAddress":"192.0.2.10","expectedServerPort":5432}
```

```json
{"login":"mergin-release-operator","password":"REDACTED"}
```

```json
{"password":"REDACTED-ACCOUNT-PASSWORD"}
```

The first database credential must be the reviewed Topomare
migration/operator owner, never a runtime or Mergin intake-worker login. The
separate CE audit credential is read-only: it has column-level `SELECT` only on
the pinned CE user, project, and direct-ACL identity columns, and no DML,
sequence, object ownership, role membership, schema/database creation, or
temporary-table authority. The tool verifies that role, endpoint, and exact
fresh-init CE 2025.7.3 schema before reading every CE user (including inactive
administrators and non-managed accounts), every project, and every active or
inactive ACL row in one repeatable-read, read-only transaction.
HTTP collaborator lists omit inactive ACL rows. The read-only database is the
completeness authority for direct ACLs (including inactive users); HTTP is the
completeness authority for active inherited workspace access and cross-checks
active direct-ACL identities.

The CE operator must be the active global administrator and exact owner of the
declared workspace. Its project access remains workspace-inherited
(`project_role=null`), with no row in `project_member`.
The server compatibility check also requires `global_admin`, `global_read`, and
`global_write` to be false.
That workspace must not grant inherited project access to another owner,
administrator, writer, editor, or reader: CE reports those workspace members as
project collaborators, and the tool fails rather than accepting an undeclared
effective reader or writer. Provisioned field accounts are workspace guests
with explicit project roles.
Account password files are independent; no account credential is placed in the
manifest, process arguments, output, or audit detail. CE operator and account
passwords must each contain at least 32 characters.

For Topomare user UUID `00000000-0000-4000-8000-000000000002`, the only valid
CE username is `tm-00000000000040008000000000000002`. Both the TypeScript and
database boundaries derive it from that UUID. The tool also uses the synthetic
non-identity email `<derived-username>@example.com`; `example.com` is reserved
for documentation and is accepted by the pinned CE email validator, while the
special-use `.invalid` domain is not. The tool never uses a person's email,
display name, phone number, or another external identifier.

## Run order

Apply migration 025 and take the coordinated pre-change backups first. Then
run all three modes from the same reviewed commit:

Migration 025 refuses provisional account, project, or membership rows because
their upstream identities and lifecycle audits cannot be reconstructed without
inventing provenance. Export and explicitly map any such pre-release state
before retrying; there is no automatic legacy adoption. It also refuses a
matching CE account, project, or ACL that has no ledger-backed Topomare row and
no unresolved migration-025 operation. Resolve that condition through a
separately reviewed offline cleanup/cutover evidence step before using this
tool.

```bash
npm run mergin:provision -- \
  --manifest /deployment/config/mergin-provisioning.v1.json --dry-run

npm run mergin:provision -- \
  --manifest /deployment/config/mergin-provisioning.v1.json --apply

npm run mergin:provision -- \
  --manifest /deployment/config/mergin-provisioning.v1.json --check
```

`--dry-run` authenticates and inspects CE plus Topomare but performs no writes.
`--apply` creates missing active accounts and native empty private projects,
requires the sole operator to remain the inherited workspace owner with no
direct project ACL, applies exact direct field-account roles, then records the verified upstream
numeric account IDs and project UUIDs in one serializable Topomare transaction.
Projects are registered disabled and activated only after every active account
and membership projection is complete. Every CE mutation is preceded by a
sealed durable operation intent, so an interrupted migration-025 run can be
retried or safely compensated. An otherwise matching CE identity without that
ledger evidence is not adopted; path reuse, UUID drift, role drift, unexpected
inherited or direct collaborators, and changed secret references fail closed.
`--check` requires no pending action and re-reads both authorities.

For removal, change a membership to `"revoked"` with a stable reason before
changing its account to `"disabled"` with a separate stable reason. Apply
removes the upstream collaborator before recording the one-way local
revocation, and disables the upstream login before recording account
disablement. An account with any active projected membership cannot be
disabled. A project can similarly move to `"disabled"` with a reason; its CE
history is retained and Topomare intake is stopped. The milestone deliberately
has no delete, rename, role-update, reactivation, shared-account, or fallback
path.

## Required disposable release gate

Before production, exercise this exact commit against fresh disposable
Topomare and pinned CE stores on an internal network with only a temporary
loopback forwarder. Run the checked-in gate from a clean checkout. The PostGIS
image must already be cached and supplied by exact digest; the gate never pulls
or accepts a mutable tag:

```bash
TOPOMARE_MERGIN_GATE_POSTGIS_IMAGE='postgis/postgis:16-3.4@sha256:REVIEWED_64_HEX_DIGEST' \
MERGIN_PROVISIONING_GATE_REPORT_PATH=/absolute/path/mergin-provisioning-gate.json \
./ops/mergin-production/provisioning-gate/run.sh
```

The report path is optional, absolute, and must not already exist. When set,
it must be outside the checkout; the gate creates it exactly once with mode
`0600` and never follows or overwrites an existing destination. The runner
executes from a private, non-writable archive of the captured Git commit plus
an integrity-checked `npm ci --offline --ignore-scripts` install from the
archived lock plus the explicit snapshot-local contracts build (never from the
checkout's `node_modules`), and aborts if the original checkout changes before
final attestation. The gate must:

1. migrate an empty Topomare database through 025 and create one active
   Rockdev administrator plus two ordinary Topomare users;
2. start the already pinned CE 2025.7.3 images and create only the CE operator;
3. run dry-run, apply, check for a private native-v0 project with two distinct
   UUID-derived accounts and writer/reader memberships;
4. rerun apply and prove account/project/membership/audit counts are unchanged;
5. push one version as the writer and prove its immutable CE author is the
   exact projected username; authenticate and download as the reader, then
   prove CE rejects that reader's push without creating another version;
6. revoke one membership and disable its account with reasons, prove its login
   fails and the other account still syncs, then disable the project and prove
   polling cannot advance;
7. run check again, verify the upstream numeric IDs/project UUID equal the
   Topomare rows and audits, and destroy only the uniquely named disposable
   containers, volumes, network, credentials, and database.

Do not substitute the existing sync/history acceptance: it proves native
versions and restore fidelity, but it bootstraps users by CLI and therefore
does not cover this operator transport or the cross-authority commit boundary.
