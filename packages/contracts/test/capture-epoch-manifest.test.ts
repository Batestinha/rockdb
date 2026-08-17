import { describe, expect, it } from "vitest";
import {
  CaptureEpochManifestV1Schema,
  canonicalJson,
} from "../src/index.js";

const manifest = {
  schemaVersion: 1,
  manifestType: "TOPOMARE_COORDINATED_FREEZE",
  captureEpochUuid: "0198b63a-c716-7ced-a969-7e11f03a9085",
  writesFrozenAt: "2026-08-17T14:15:16.123Z",
  sourceReceipts: {
    keycloakRealmSnapshotSha256: "1".repeat(64),
    piwigoDatabaseSnapshotSha256: "2".repeat(64),
    wabpPostgresSnapshotSha256: "3".repeat(64),
    wabpGalleryStoreSetSnapshotSha256: "4".repeat(64),
  },
} as const;

describe("CaptureEpochManifestV1Schema", () => {
  it("accepts and canonically serializes an exact coordinated-freeze receipt", () => {
    const parsed = CaptureEpochManifestV1Schema.parse(manifest);
    expect(canonicalJson(parsed)).toBe(
      "{\"captureEpochUuid\":\"0198b63a-c716-7ced-a969-7e11f03a9085\",\"manifestType\":\"TOPOMARE_COORDINATED_FREEZE\",\"schemaVersion\":1,\"sourceReceipts\":{\"keycloakRealmSnapshotSha256\":\"1111111111111111111111111111111111111111111111111111111111111111\",\"piwigoDatabaseSnapshotSha256\":\"2222222222222222222222222222222222222222222222222222222222222222\",\"wabpGalleryStoreSetSnapshotSha256\":\"4444444444444444444444444444444444444444444444444444444444444444\",\"wabpPostgresSnapshotSha256\":\"3333333333333333333333333333333333333333333333333333333333333333\"},\"writesFrozenAt\":\"2026-08-17T14:15:16.123Z\"}",
    );
  });

  it("rejects unknown fields, noncanonical instants, bad UUIDs, and bad receipts", () => {
    expect(CaptureEpochManifestV1Schema.safeParse({
      ...manifest,
      compatibilityEpoch: "old",
    }).success).toBe(false);
    expect(CaptureEpochManifestV1Schema.safeParse({
      ...manifest,
      writesFrozenAt: "2026-08-17T14:15:16Z",
    }).success).toBe(false);
    expect(CaptureEpochManifestV1Schema.safeParse({
      ...manifest,
      captureEpochUuid: "epoch-one",
    }).success).toBe(false);
    expect(CaptureEpochManifestV1Schema.safeParse({
      ...manifest,
      sourceReceipts: {
        ...manifest.sourceReceipts,
        wabpPostgresSnapshotSha256: "ABC",
      },
    }).success).toBe(false);
  });
});
