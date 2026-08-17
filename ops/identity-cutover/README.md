# Identity cutover operator package

This directory and `@topomare/migration-tools` implement the one-shot,
no-compatibility identity migration boundary. They do **not** migrate a live
account merely by being deployed. A live cutover remains forbidden until the
coordinated source freeze, WABP evidence exporter, Piwigo subject-only adapter,
and replacement runtimes are all present in one reviewed release set.

The migration preserves each legacy Piwigo numeric user ID, but credentials,
account lifecycle, and application grants move to Topomare IAM. Email,
username, phone number, WhatsApp JID, and display name are evidence for manual
reconciliation only; none is a cross-service identity key.

## Immutable artifact chain

Every private artifact must be a regular owner-owned file in an owner-private
directory. The supplied CLIs reject symlinks, loose modes, noncanonical input,
overwrites, unknown fields, and secret values on the command line. They write
canonical JSON as mode `0600` without printing its contents.

The chain is:

1. Freeze Keycloak, Piwigo, WABP PostgreSQL, and every WABP gallery SQLite
   store at one coordinated epoch.
2. Produce independently verified snapshot receipts for all four sources.
3. Create one canonical capture-epoch manifest. Its byte SHA-256, never a
   caller-supplied substitute, is embedded in every evidence artifact.
4. Export Keycloak and Piwigo evidence while the freeze is still in force.
   Export WABP evidence with the matching WABP one-shot tool.
5. Create and independently review the explicit operator mapping. Mapping a
   Piwigo ID to a Keycloak subject is an authorization decision and requires
   two-person/dual-record review; it must never be inferred from PII.
6. Compose the ledger and private reconciliation report, then review both.
7. Sign and verify the exact ledger, mapping, report, manifest, evidence
   digests, namespaces, sole console owner, and signing-key fingerprint.
8. Dry-run through the dedicated migration login. Approve the resulting plan
   SHA-256, then apply that exact plan and revoke the login immediately.

The signed ledger is v2-only. There is no v1 reader, dual write, fallback
lookup, dormant legacy endpoint, or reverse migration in the target runtime.

## Capture epoch

Build the tool first, create a private working directory with mode `0700`, and
invoke the manifest command with explicit values from the frozen-source
runbook:

```sh
npm --workspace @topomare/migration-tools run build

node packages/migration-tools/dist/capture-epoch-manifest-cli.js \
  --capture-epoch-uuid '00000000-0000-7000-8000-000000000000' \
  --writes-frozen-at 'YYYY-MM-DDTHH:MM:SS.mmmZ' \
  --keycloak-realm-snapshot-sha256 '<lowercase-sha256>' \
  --piwigo-database-snapshot-sha256 '<lowercase-sha256>' \
  --wabp-postgres-snapshot-sha256 '<lowercase-sha256>' \
  --wabp-gallery-store-set-snapshot-sha256 '<lowercase-sha256>' \
  --artifact '/private/cutover/capture-epoch.json'
```

There is no `--capture-epoch-sha256` option. Export, compose, sign, verify, and
import all require the actual manifest file and recompute its digest.

## Evidence export

Keycloak export requires an owner-private bearer-token file. The reader proves
the exact issuer, closed self-registration, absence of federation/legacy IdPs,
stable subject enumeration, credential-type evidence, and exactly one
`platform-operator-bootstrap` subject.

```sh
node packages/migration-tools/dist/export-cli.js keycloak \
  --capture-epoch-manifest '/private/cutover/capture-epoch.json' \
  --issuer 'https://accounts.example.invalid/realms/topomare' \
  --admin-base-url 'https://keycloak-admin.example.invalid' \
  --admin-token-file '/private/cutover/keycloak-admin-token' \
  --artifact '/private/cutover/keycloak-evidence.json'
```

Piwigo export requires the verified frozen MariaDB source, an explicit table
prefix/time zone/provider namespace, and the same private join key used by the
WABP exporter. The reader takes one mixed-engine snapshot using a global read
lock and fails closed if the source principal cannot acquire it; it never
falls back to inconsistent reads.

```sh
node packages/migration-tools/dist/export-cli.js piwigo \
  --capture-epoch-manifest '/private/cutover/capture-epoch.json' \
  --provider-namespace 'piwigo-production' \
  --database-url-file '/private/cutover/piwigo-database-url' \
  --table-prefix 'piwigo_' \
  --source-time-zone 'Europe/Lisbon' \
  --wabp-join-key-file '/private/cutover/wabp-piwigo-join-key.hex' \
  --artifact '/private/cutover/piwigo-evidence.json'
```

The Piwigo artifact contains private usernames and email addresses for
collision review. It must never be written to stdout, logs, a runtime image,
or a shared artifact store. Password hashes, sessions, reset keys, OTPs, and
trusted-device tokens are deliberately absent.

The WABP exporter must bind the same manifest, stable `WaIdentity.id` and
`Scope.id` values, the same canonical JID/HMAC join contract, all account and
authorization provenance, and the complete gallery-store set. Until that
exporter is committed and its digest is independently verified, composition
is not an executable production step.

## Operator mapping and composition

The operator mapping is strict schema v1 and must cover every human Piwigo
account, every Keycloak enrollment subject, every retained WABP identity, and
every unresolved WABP alias exactly once. It records lifecycle decisions,
gallery-role decisions, the sole console-owner UUID, and the same capture
manifest digest. Retirements/demotions/suspensions require explicit reasons.

The composer rejects open Piwigo or Keycloak registration, identity or scope
gaps, role elevation above source evidence, incomplete ACTIVE enrollment,
multiple console owners, mismatched capture epochs, mismatched join contracts,
and noncanonical bytes.

```sh
node packages/migration-tools/dist/identity-ledger-composer-cli.js \
  --capture-epoch-manifest '/private/cutover/capture-epoch.json' \
  --oidc-enrollment '/private/cutover/keycloak-evidence.json' \
  --piwigo-evidence '/private/cutover/piwigo-evidence.json' \
  --wabp-evidence '/private/cutover/wabp-evidence.json' \
  --operator-mapping '/private/cutover/operator-mapping.json' \
  --ledger-output '/private/cutover/identity-ledger-v2.json' \
  --reconciliation-report-output '/private/cutover/reconciliation-report.json'
```

Review the reconciliation report against the source receipts and operator
decisions before signing. In particular, verify preserved numeric Piwigo IDs,
pending/active/unclaimed/suspended states, Community-derived gallery roles,
all category ownership evidence, finalized WABP links, and the exact sole
owner of `operator_console.full`.

## Sign, verify, dry-run, and apply

The sign/verify/import commands all require the actual manifest, mapping, and
reconciliation report. A detached Ed25519 signature alone is insufficient if
those reviewed private artifacts do not match the ledger composition hashes.

```sh
node packages/migration-tools/dist/cli.js sign \
  --capture-epoch-manifest '/private/cutover/capture-epoch.json' \
  --ledger '/private/cutover/identity-ledger-v2.json' \
  --operator-mapping '/private/cutover/operator-mapping.json' \
  --reconciliation-report '/private/cutover/reconciliation-report.json' \
  --private-key '/private/cutover/ledger-signing-key.pem' \
  --key-id '<immutable-key-id>' \
  --signature '/private/cutover/identity-ledger-v2.signature.json'

node packages/migration-tools/dist/cli.js verify \
  --capture-epoch-manifest '/private/cutover/capture-epoch.json' \
  --ledger '/private/cutover/identity-ledger-v2.json' \
  --operator-mapping '/private/cutover/operator-mapping.json' \
  --reconciliation-report '/private/cutover/reconciliation-report.json' \
  --signature '/private/cutover/identity-ledger-v2.signature.json' \
  --public-key '/private/cutover/ledger-signing-key.public.pem'
```

Create a strict expectations file containing the reviewed issuer, key ID,
public-key SPKI SHA-256, all three evidence digests, Piwigo/WABP namespaces,
sole console-owner UUID, capture/mapping/report hashes, and join-token
contract. Migration 016 must already be installed while the singleton receipt
table is empty.

```sh
TOPOMARE_IDENTITY_MIGRATION_DATABASE_URL='<dedicated-cutover-url>' \
node packages/migration-tools/dist/cli.js import --dry-run \
  --capture-epoch-manifest '/private/cutover/capture-epoch.json' \
  --ledger '/private/cutover/identity-ledger-v2.json' \
  --operator-mapping '/private/cutover/operator-mapping.json' \
  --reconciliation-report '/private/cutover/reconciliation-report.json' \
  --signature '/private/cutover/identity-ledger-v2.signature.json' \
  --public-key '/private/cutover/ledger-signing-key.public.pem' \
  --expectations '/private/cutover/import-expectations.json' \
  --report '/private/cutover/dry-run-report.json'

TOPOMARE_IDENTITY_MIGRATION_DATABASE_URL='<dedicated-cutover-url>' \
node packages/migration-tools/dist/cli.js import --apply \
  --expected-plan-sha256 '<approved-dry-run-plan-sha256>' \
  --capture-epoch-manifest '/private/cutover/capture-epoch.json' \
  --ledger '/private/cutover/identity-ledger-v2.json' \
  --operator-mapping '/private/cutover/operator-mapping.json' \
  --reconciliation-report '/private/cutover/reconciliation-report.json' \
  --signature '/private/cutover/identity-ledger-v2.signature.json' \
  --public-key '/private/cutover/ledger-signing-key.public.pem' \
  --expectations '/private/cutover/import-expectations.json' \
  --report '/private/cutover/apply-report.json'
```

An apply is allowed only for the plan hash returned by the reviewed dry-run.
The importer re-verifies all bytes inside a serializable, advisory-locked
transaction, rejects any pre-existing authority for mapped users, and records
one immutable receipt, audit event, Piwigo projection, WABP projection, and
deterministically sourced grant set. Exact replay is read-only; divergence
fails closed.

Rollback is a coordinated whole-system restore to the same capture epoch and
image/configuration set. Never run old binaries against the new schemas, keep
a legacy credential verifier, or restore only one source database.

## Identity cutover database roles

The signed identity ledger is verified by the one-shot operator tool, not by
PostgreSQL. Its database credential is therefore a cutover capability and must
never be shared with the API or any other runtime.

This package provisions two deliberately separate roles after migrations 015
and 016 are installed:

- `TOPOMARE_IDENTITY_MIGRATION_DATABASE_ROLE` is a non-owner, non-superuser
  login. It can read the state required to build a locked plan and insert only
  the central users, identities, grants, audit event, immutable receipt, and
  immutable projections required by the importer. Receipt `UPDATE` is granted
  only because PostgreSQL requires it for `SELECT ... FOR UPDATE`; the table's
  immutability trigger rejects actual updates.
- `TOPOMARE_RUNTIME_DATABASE_ROLE` receives `SELECT` only on the identity
  migration receipt and the Piwigo/WABP projection tables. This package does
  not define the runtime's unrelated application privileges.

Neither role may own the protected tables, be a superuser, or participate in
any role membership. Provisioning fails closed if inherited or public
privileges would make the runtime tables writable. Broader runtime privileges
must therefore be granted directly to its dedicated login.

## Provision

Run migrations with a database owner first. Then provide the administrative
connection only to the provisioning process:

```sh
TOPOMARE_IDENTITY_CUTOVER_ADMIN_DATABASE_URL='postgresql://ADMIN@DB/NAME' \
TOPOMARE_IDENTITY_MIGRATION_DATABASE_ROLE='topomare_identity_importer' \
TOPOMARE_RUNTIME_DATABASE_ROLE='topomare_runtime' \
./ops/identity-cutover/provision-database-access.sh
```

Role names are explicit environment inputs and must match
`^[a-z][a-z0-9_]{0,62}$`. There are no legacy variable names or database URL
fallbacks. The script creates missing roles without passwords and preserves an
existing importer's password while re-enabling its login. Configure a unique,
short-lived password, client certificate, or equivalent PostgreSQL credential
through the deployment secret system; never store it in this repository.

Run both the reviewed dry-run and approved apply with the dedicated credential
through `TOPOMARE_IDENTITY_MIGRATION_DATABASE_URL`. The API continues to use
its distinct runtime credential.

## Revoke immediately after apply

After verifying the immutable receipt, audit event, and private import report,
remove the cutover capability:

```sh
TOPOMARE_IDENTITY_CUTOVER_ADMIN_DATABASE_URL='postgresql://ADMIN@DB/NAME' \
TOPOMARE_IDENTITY_MIGRATION_DATABASE_ROLE='topomare_identity_importer' \
./ops/identity-cutover/revoke-database-access.sh
```

Revocation removes all importer object privileges and role memberships, sets
the role to `NOLOGIN`, clears its PostgreSQL password, and terminates remaining
sessions. The role is retained as an auditable name. A coordinated rollback
uses the reviewed release and snapshot epoch; it does not re-enable an old
runtime path. If an operator-approved retry is genuinely required, provision
the role again and issue a new credential.

## Isolated integration contract

The integration harness uses the exact disposable database
`topomare_identity_role_contract_test`. It provisions real LOGIN roles, applies
the signed golden ledger through the non-owner importer, proves the runtime can
read all three protected tables while every `INSERT`, `UPDATE`, `DELETE`, and
`TRUNCATE` fails with SQLSTATE `42501`, revokes the importer, then proves the
login and privileges are gone while runtime reads remain available.

The test-only role passwords are fixed local values and are accepted only with
`TOPOMARE_IDENTITY_ROLE_CONTRACT_TEST_DISPOSABLE=1`, local loopback URLs, the
exact disposable database name, and dedicated `_contract_test` role names.
