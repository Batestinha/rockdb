import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { canonicalJson } from "@topomare/rockdb-contracts";

export function sha256Hex(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

export function capabilityMac(
  key: Buffer,
  domain: string,
  payload: unknown,
): string {
  return createHmac("sha256", key)
    .update(`${domain}\n${canonicalJson(payload)}`, "utf8")
    .digest("base64url");
}

export function constantTimeTextEqual(left: string, right: string): boolean {
  const leftDigest = createHash("sha256").update(left, "utf8").digest();
  const rightDigest = createHash("sha256").update(right, "utf8").digest();
  return timingSafeEqual(leftDigest, rightDigest);
}
