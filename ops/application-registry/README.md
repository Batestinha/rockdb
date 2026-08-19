# Application registry environment contract

`iam.applications` is reconciled from one complete, versioned declaration. The
declaration must list every application row created by the database migrations;
omitting or adding a key fails closed. The reconciler updates only drifted
fields and records one immutable audit event in the same transaction.

Copy `applications.example.json` to a deployment-owned secret/configuration
location and enable an application only after its protected endpoint is ready.
The tracked declaration already contains the approved production launch
origins; changing one requires a reviewed contract change rather than a
deployment-local substitution.
For the intended Topomare production release, the operator-console origin is
`https://wabp.topomare.de`. Its Tailscale origin is an alternate browser
origin for the same application and is not the hub launch URL. The browser-auth
environment contract must configure exactly that canonical origin plus one
exact HTTPS `*.ts.net` origin; only the canonical origin belongs in
`iam.applications.launch_url`.

Climbing-ingest follows the same registry split: only
`https://rockingest.topomare.de` is its launch URL. Its one required exact HTTPS
`*.ts.net` alternate is an identity/session endpoint configuration, not a
second application row or registry launch URL.

Rockdev likewise remains one internal application row launched at
`https://rockdev.topomare.de`. Its Mergin project
(`https://rockdevmap.topomare.de/projects/topomare/rockdev`), protected media
(`https://rockdevphotos.topomare.de`), and Drawpile client
(`https://rockdevdraw.topomare.de`) are technical origins, not additional
application keys. The Drawpile origin shares the Rockdev OIDC client but owns
an independent host-only browser session.

Apply the declaration only after migrations:

```bash
TOPOMARE_DATABASE_URL=postgresql://... \
  npm run iam:reconcile-applications -- \
  --registry /deployment/config/applications.v1.json
```

The command prints the canonical registry SHA-256, changed and unchanged keys,
and audit-event ID. The database URL and deployment registry are environment
contract values and must not be baked into an image or committed with secrets.
