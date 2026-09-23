import { randomUUID } from "node:crypto";
import type { RockdevCatalogEvidenceRequestV1 } from "@topomare/rockdb-contracts";

export function rockdevEvidenceBody(request: RockdevCatalogEvidenceRequestV1, now = new Date("2026-08-20T12:00:00.000Z")) {
  const photoDigest = "2".repeat(64);
  const exportDigest = "3".repeat(64);
  return {
    schemaVersion: 1 as const,
    contract: "topomare.rockdev.catalog-evidence.v1" as const,
    requestId: request.requestId,
    proposalId: request.proposalId,
    proposalPayloadSha256: request.proposalPayloadSha256,
    generatedAt: new Date(now.getTime() - 60_000).toISOString(),
    expiresAt: new Date(now.getTime() + 240_000).toISOString(),
    topos: [{
      localRef: "topo-1",
      sourceSnapshotId: randomUUID(),
      photoSource: {
        kind: "ROCKDEV_PHOTO" as const,
        protectedPhotoId: randomUUID(),
        blobId: randomUUID(),
        sourceLocator: { kind: "DIRECT_PROTECTED_UPLOAD" as const, uploadId: randomUUID() },
        objectKey: `protected/sha256/${photoDigest.slice(0, 2)}/${photoDigest}`,
        sha256: photoDigest,
        byteSize: 1024,
        mimeType: "image/png" as const,
        width: 20,
        height: 10,
        canonicalPixelSha256: "4".repeat(64),
        pixelDecoderSha256: "5".repeat(64),
      },
      exportSource: {
        kind: "DRAWPILE_TOPO_PNG" as const,
        drawingDocumentId: randomUUID(),
        drawingExportBundleId: randomUUID(),
        exportArtifactId: randomUUID(),
        objectKey: `sha256/${exportDigest.slice(0, 2)}/${exportDigest}`,
        sha256: exportDigest,
        byteSize: 2048,
        mimeType: "image/png" as const,
        exportBundleSha256: "6".repeat(64),
        exportManifestSha256: "7".repeat(64),
        lineMappingSha256: "8".repeat(64),
      },
      lines: [{
        rockdevLineId: randomUUID(),
        semanticLayerId: "line-1",
        drawpileLayerId: 1,
        problem: { kind: "SOURCE" as const, localRef: "problem-1" },
        label: "Problem 1",
        sortOrder: 0,
      }],
      lineMappingSha256: "8".repeat(64),
    }],
  };
}

