import { createHash, randomUUID } from "node:crypto";
import type { CatalogMediaCopyRequestV1 } from "@topomare/rockdb-contracts";
import { decodeImageEvidence } from "../../src/decoder.js";
import { KNOWN_ANSWER_PNG_BASE64 } from "./decoder-fixtures.js";

export async function catalogCopyFixture() {
  const bytes = Buffer.from(KNOWN_ANSWER_PNG_BASE64, "base64");
  const decoded = await decodeImageEvidence(bytes, 100);
  const digest = createHash("sha256").update(bytes).digest("hex");
  const request: CatalogMediaCopyRequestV1 = {
    schemaVersion: 1, requestId: randomUUID(), proposalId: randomUUID(), topoLocalRef: "queued-test",
    source: {
      kind: "ROCKDEV_PHOTO", protectedPhotoId: randomUUID(), blobId: randomUUID(),
      sourceLocator: { kind: "DIRECT_PROTECTED_UPLOAD", uploadId: randomUUID() },
      objectKey: `protected/sha256/${digest.slice(0, 2)}/${digest}`,
      sha256: digest, byteSize: bytes.length, ...decoded,
    },
  };
  return { request, source: { bytes, ...decoded } };
}
