# ADR 0007: Catalog media copy ledger

## Status

Accepted for the Central release. Physical source production and release
rehearsal remain separate gates.

## Decision

The media gateway owns a Catalog-only append-only content-addressed namespace
under `catalog/sha256/<prefix>/<sha256>`. Catalog publication never points at
the source-image namespace. Each copy is preceded by an immutable canonical
`CatalogMediaCopyRequestV1` in `catalog/copy-requests/`; completion creates one
immutable `CatalogMediaCopyReceiptV1` in `catalog/copy-receipts/`. Files are
mode-private and published without overwrite through a synced temporary file,
an exclusive hard link, and parent-directory synchronization.

`POST /v1/catalog-media/copies/:requestId` requires the dedicated
`CATALOG_COPY` bearer token. That token is distinct from the
`CATALOG_SOURCE_READ` token and cannot call the source-read route. The copy
handler internally applies the same exact receipt-bound source-read contract:
it loads the canonical source request and receipt, verifies their binding,
rehashes and re-decodes the retained source, copies it, then re-reads, rehashes,
and independently re-decodes the destination before publishing the receipt.
There is no filesystem fallback and no input path becomes a local path.

The source identity is explicit and is part of the producer handoff:

- a `ROCKDEV_PHOTO` copy carries exactly one discriminated source locator:
  `DIRECT_PROTECTED_UPLOAD` names the immutable direct upload intent UUID,
  while `MERGIN_IMPORT` names the completed attachment-import request UUID
  and requires that UUID to equal the protected-photo UUID;
- a `DRAWPILE_TOPO_PNG` copy requires a `DRAWPILE_EXPORT_WRITE` source request
  whose request UUID is the export-artifact UUID.

For a direct photo, the gateway loads only the finalized record named by the
upload locator, revalidates its protected content-addressed object and decoded
pixel evidence, and requires every field to equal the copy request. It never
invents a source-image receipt. For a Mergin photo, the existing receipt-bound
source-CAS read remains mandatory. The API derives either locator from the
immutable photo submission plus a completed upload intent or completed Mergin
attachment-import row. It never tries one authority and falls back to the
other when evidence is absent. A missing exact producer checkpoint leaves the
copy request durably retained and fails closed. Migration 028 refuses any
pre-028 Catalog media checkpoint because adding a locator would change its
immutable request digest rather than safely upgrading it in place.

The Drawpile rule does not create a producer. Until the exact export receipt
exists, the copy request is durably retained but the operation fails closed
with `catalog_source_receipt_required`.

A `DRAWPILE_TOPO_PNG` request accepts only the canonical source-CAS key
`sha256/<first-two-digest-characters>/<sha256>`, exactly matching its artifact
digest. The API rejects a noncanonical database value before invoking the copy
boundary and does not normalize it, so migration 022's exact request equality
is preserved. Migration 027 must preflight all existing
`rockdev.drawing_export_artifacts` rows of kind `PNG`, fail on any noncanonical
row, and enforce this digest-derived key constraint before the importer is
enabled. It must not rewrite immutable artifact evidence in place.

## Replay, crashes, and the database checkpoint

The deterministic API request UUID survives a database failure after the
external copy. An exact retry revalidates the source and destination and returns
the byte-identical original receipt. Reusing the UUID with changed request
content conflicts. Copy request IDs use canonical lowercase UUID text with
versions 1 through 8; uppercase, nil, and unsupported versions are rejected
before any ledger record is created. Request-only and request-plus-object crash
states resume; an object or receipt is never overwritten.

Migration 022 needs no schema change for this replay. Its immutable
`catalog.media_import_asset_verifications` row already stores the exact copy
request, request digest, receipt, and receipt digest. The API can therefore
checkpoint the stable gateway replay in a later transaction. A completed copy
whose transaction never commits remains unreferenced and is not deleted by the
request path.

`POST /v1/catalog-media/inventory` accepts at most 25 exact copy requests. It
classifies the corresponding source request, source receipt, copy request,
copy receipt, and physical object. A caller may also provide the existing
`catalog.media_assets` and `catalog.media_import_asset_verifications` evidence;
the gateway reports whether it is absent, matching, conflicting, or not
supplied. Inventory never discovers broadly, promotes an object, mutates a
database, quarantines, or deletes.

## Environment contract

The API receives a private copy of the Catalog-copy token and the gateway
receives a separately owned private copy with the same value. The deployment
validator requires separate files and inodes. The gateway's source-read token
has a different file, inode, and value.

```text
TOPOMARE_CATALOG_MEDIA_GATEWAY_CONTROL_ORIGIN=http://media-gateway:59090
TOPOMARE_CATALOG_MEDIA_GATEWAY_COPY_TOKEN_FILE=/path/to/api-owned-copy-token
TOPOMARE_CATALOG_MEDIA_GATEWAY_TIMEOUT_MS=10000
TOPOMARE_MEDIA_GATEWAY_CATALOG_COPY_TOKEN_FILE=/path/to/gateway-owned-copy-token
TOPOMARE_MEDIA_GATEWAY_CATALOG_COPY_VERIFIER_ID=media-gateway-catalog-copy-v1
TOPOMARE_MEDIA_GATEWAY_MAX_CONCURRENT_CATALOG_COPIES=2
```

The paths above are examples. Production pins the control origin to the exact
container service endpoint shown. Protected-photo and Catalog-copy API clients
must use that same control origin, but keep distinct tokens. The gateway still
mints browser capabilities only at the separate exact public origin
`https://rockdevphotos.topomare.de`. Control traffic runs on the dedicated
internal network; it does not use public DNS or a host-gateway mapping.
