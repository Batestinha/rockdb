import {
  CaptureEpochManifestV1Schema,
  canonicalJson,
  type CaptureEpochManifestV1,
} from "@topomare/contracts";
import {
  readPrivateCanonicalArtifact,
  type SecureArtifactReadResult,
} from "./secure-artifact-writer.js";

export const MAXIMUM_CAPTURE_EPOCH_MANIFEST_BYTES = 64 * 1024;

export interface ReadCaptureEpochManifestResult
  extends SecureArtifactReadResult {
  manifest: CaptureEpochManifestV1;
}

/**
 * Read and validate the exact owner-private canonical bytes that define a
 * coordinated capture epoch. The returned sha256, not a CLI-provided digest,
 * is the only value that may be bound into derived migration artifacts.
 */
export async function readCaptureEpochManifest(
  path: string,
): Promise<ReadCaptureEpochManifestResult> {
  const artifact = await readPrivateCanonicalArtifact({
    path,
    maximumBytes: MAXIMUM_CAPTURE_EPOCH_MANIFEST_BYTES,
  });
  let input: unknown;
  try {
    input = JSON.parse(artifact.canonicalPayload);
  } catch {
    throw invalidManifest();
  }

  const parsed = CaptureEpochManifestV1Schema.safeParse(input);
  if (!parsed.success || canonicalJson(parsed.data) !== artifact.canonicalPayload) {
    throw invalidManifest();
  }
  return { ...artifact, manifest: parsed.data };
}

export function assertCaptureEpochBindings(
  manifestSha256: string,
  bindings: readonly string[],
): void {
  if (bindings.length === 0 || bindings.some((value) => value !== manifestSha256)) {
    throw new Error("capture epoch manifest does not match reviewed artifacts");
  }
}

function invalidManifest(): Error {
  return new Error("capture epoch manifest is invalid or noncanonical");
}
