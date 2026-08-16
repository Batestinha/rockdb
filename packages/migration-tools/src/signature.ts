import { createHash, sign, verify } from "node:crypto";
import type { KeyObject } from "node:crypto";
import {
  canonicalJson,
  IdentityMigrationLedgerV1Schema,
  type IdentityMigrationLedgerV1,
} from "@topomare/contracts";
import { z } from "zod";

export const DetachedLedgerSignatureSchema = z
  .object({
    algorithm: z.literal("Ed25519"),
    keyId: z.string().min(1).max(255),
    contentSha256: z.string().regex(/^[a-f0-9]{64}$/u),
    signatureBase64: z
      .string()
      .length(88)
      .regex(/^[A-Za-z0-9+/]{86}==$/u, "expected canonical base64 for a 64-byte Ed25519 signature"),
  })
  .strict();
export type DetachedLedgerSignature = z.infer<typeof DetachedLedgerSignatureSchema>;

export function parseLedger(input: unknown): IdentityMigrationLedgerV1 {
  return IdentityMigrationLedgerV1Schema.parse(input);
}

export function ledgerBytes(ledger: IdentityMigrationLedgerV1): Buffer {
  return Buffer.from(canonicalJson(ledger), "utf8");
}

function signedMetadataBytes(input: {
  algorithm: "Ed25519";
  keyId: string;
  contentSha256: string;
}): Buffer {
  return Buffer.from(
    `topomare.identity-ledger-signature.v1\n${canonicalJson(input)}`,
    "utf8",
  );
}

export function signLedger(
  ledger: IdentityMigrationLedgerV1,
  privateKey: KeyObject | string | Buffer,
  keyId: string,
): DetachedLedgerSignature {
  if (!keyId || keyId.length > 255) {
    throw new Error("keyId must contain 1 to 255 characters");
  }
  const bytes = ledgerBytes(ledger);
  const metadata = {
    algorithm: "Ed25519",
    keyId,
    contentSha256: createHash("sha256").update(bytes).digest("hex"),
  } as const;
  return {
    ...metadata,
    signatureBase64: sign(null, signedMetadataBytes(metadata), privateKey).toString("base64"),
  };
}

export function verifyLedgerSignature(
  ledger: IdentityMigrationLedgerV1,
  signatureInput: unknown,
  publicKey: KeyObject | string | Buffer,
): DetachedLedgerSignature {
  const signature = DetachedLedgerSignatureSchema.parse(signatureInput);
  const bytes = ledgerBytes(ledger);
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (digest !== signature.contentSha256) {
    throw new Error("ledger digest does not match detached signature metadata");
  }
  const metadata = {
    algorithm: signature.algorithm,
    keyId: signature.keyId,
    contentSha256: signature.contentSha256,
  };
  if (
    !verify(
      null,
      signedMetadataBytes(metadata),
      publicKey,
      Buffer.from(signature.signatureBase64, "base64"),
    )
  ) {
    throw new Error("ledger signature is invalid");
  }
  return signature;
}
