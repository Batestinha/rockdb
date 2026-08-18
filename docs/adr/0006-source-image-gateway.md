# ADR 0006: shared immutable source-image gateway

## Status

Accepted as an infrastructure milestone. Mergin attachment reconciliation,
Drawpile export production, and the Catalog copy agent are separate release
gates and are not enabled by this change.

## Decision

The media gateway owns a second, append-only image namespace for machine-produced
source images. It is physically separate from protected Rockdev objects because
the protected-media retention workflow has no source-reference ledger and must
never be able to delete an accepted Mergin attachment or Drawpile export.

The two write authorities are independent:

- `MERGIN_IMPORT` writes an attachment bound to the immutable provider namespace,
  upstream project UUID, project path and version, full-manifest SHA-256, relative
  file path, manifest SHA-1, and manifest byte size.
- `DRAWPILE_EXPORT_WRITE` writes a PNG bound to the drawing, bundle and artifact UUIDs,
  frozen session/reset/history position, bundle and manifest SHA-256 values, and
  line-mapping SHA-256.

Each authority has its own private bearer-token file. A third, distinct
`CATALOG_SOURCE_READ` token can read and inventory accepted sources but cannot
write either kind. `CATALOG_COPY` invokes only destination-copy and bounded
copy-inventory routes; it cannot invoke source-read directly. The existing
protected-media API and retention credentials authorize none of these routes.
All six gateway-authority token values, files, and inodes must be distinct.
Separately owned client copies required by the
protected-media API and retention workflow remain unchanged.

Writers send a raw `application/octet-stream` body to the authority-specific
`PUT /v1/source-images/.../:requestId` route. The
`x-topomare-source-request` header is unpadded base64url of the exact canonical
JSON `SourceImageWriteRequestV1`; noncanonical JSON is rejected. Request UUIDs
are lowercase, deterministic caller-owned idempotency keys, scoped by writer
authority. The gateway checks the path and authority echoes, byte size and
SHA-256, and (for Mergin) the historical manifest SHA-1 and size before accepting
the request. File names and source paths never become local filesystem paths.

The gateway then independently decodes the bytes through the release-pinned
pixel decoder. It derives MIME type, dimensions, canonical pixels, and decoder
digest rather than accepting those properties from a producer. Drawpile source
artifacts must decode as PNG. The existing byte and pixel limits also apply.

## Durability and replay

Within the private gateway data root, source state is published in this order:

1. the canonical request under `source-images/requests/<authority>/`;
2. immutable bytes under `source-images/objects/sha256/<prefix>/<digest>` and
   their independently derived metadata; and
3. the stable receipt under `source-images/receipts/<authority>/`.

Every file is mode-private and published by an exclusive link from a synced
temporary file, followed by parent-directory synchronization. Existing files
are never overwritten. A restart resumes request-only, bytes-only, or
object-without-receipt states. An exact retry re-reads, rehashes, and re-decodes
the retained object before returning the original receipt. Reusing one
authority/request UUID with changed binding or bytes conflicts. The gateway
removes only strictly named crash-temporary files; this namespace has no delete
route.

Catalog's copy agent applies `POST /v1/source-images/read` semantics internally
with the exact receipt identity. The result is reverified source bytes, never a storage
path or credential. `POST /v1/source-images/inventory` accepts at most 25 exact
request, receipt, or digest checks and reports `ABSENT`, `PRESENT`, `BYTES_ONLY`,
or `VERIFIED` without changing state. Broad discovery, retention, database
checkpoints, Mergin polling, and Drawpile export production remain outside this
primitive. Catalog destination copying is specified separately by ADR 0007.

## Environment contract

In addition to the existing media-gateway settings, deployment supplies private
mode-0600 files through:

```text
TOPOMARE_MEDIA_GATEWAY_MERGIN_IMPORT_TOKEN_FILE=/path/to/mergin-import-token
TOPOMARE_MEDIA_GATEWAY_DRAWPILE_EXPORT_WRITE_TOKEN_FILE=/path/to/drawpile-export-write-token
TOPOMARE_MEDIA_GATEWAY_CATALOG_SOURCE_READ_TOKEN_FILE=/path/to/catalog-source-read-token
TOPOMARE_MEDIA_GATEWAY_CATALOG_COPY_TOKEN_FILE=/path/to/catalog-copy-token
TOPOMARE_MEDIA_GATEWAY_MAX_CONCURRENT_SOURCE_WRITES=2
TOPOMARE_MEDIA_GATEWAY_MAX_CONCURRENT_SOURCE_READS=4
```

The paths are examples only. The storage root remains the existing normalized,
private `TOPOMARE_MEDIA_GATEWAY_DATA_ROOT` and is included in the coordinated
snapshot and rollback epoch.
