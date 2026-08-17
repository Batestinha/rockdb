import { createHash } from "node:crypto";
import {
  CaptureEpochManifestV1Schema,
  canonicalJson,
} from "@topomare/contracts";

export function captureEpochManifestPayload(input?: {
  captureEpochUuid?: string;
  writesFrozenAt?: string;
  keycloakRealmSnapshotSha256?: string;
}): string {
  return canonicalJson(CaptureEpochManifestV1Schema.parse({
    schemaVersion: 1,
    manifestType: "TOPOMARE_COORDINATED_FREEZE",
    captureEpochUuid:
      input?.captureEpochUuid ?? "0198b63a-c716-7ced-a969-7e11f03a9085",
    writesFrozenAt: input?.writesFrozenAt ?? "2026-08-17T14:15:16.123Z",
    sourceReceipts: {
      keycloakRealmSnapshotSha256:
        input?.keycloakRealmSnapshotSha256 ?? "1".repeat(64),
      piwigoDatabaseSnapshotSha256: "2".repeat(64),
      wabpPostgresSnapshotSha256: "3".repeat(64),
      wabpGalleryStoreSetSnapshotSha256: "4".repeat(64),
    },
  }));
}

export function sha256(payload: string): string {
  return createHash("sha256").update(payload, "utf8").digest("hex");
}
