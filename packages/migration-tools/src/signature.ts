import { createHash, createPublicKey, KeyObject, sign, verify } from "node:crypto";
import {
  canonicalJson,
  IdentityLedgerSigningKeyIdSchema,
  IdentityMigrationLedgerV2Schema,
  type IdentityMigrationLedgerV2,
} from "@topomare/contracts";
import { z } from "zod";

export const DetachedLedgerSignatureSchema = z
  .object({
    algorithm: z.literal("Ed25519"),
    keyId: IdentityLedgerSigningKeyIdSchema,
    contentSha256: z.string().regex(/^[a-f0-9]{64}$/u),
    signatureBase64: z
      .string()
      .length(88)
      .regex(/^[A-Za-z0-9+/]{86}==$/u, "expected base64 for a 64-byte Ed25519 signature")
      .refine(
        (value) => Buffer.from(value, "base64").toString("base64") === value,
        "expected canonical base64 for a 64-byte Ed25519 signature",
      ),
  })
  .strict();
export type DetachedLedgerSignature = z.infer<typeof DetachedLedgerSignatureSchema>;

export function publicKeySpkiSha256(key: KeyObject | string | Buffer): string {
  const publicKey = key instanceof KeyObject && key.type === "public" ? key : createPublicKey(key);
  const spki = publicKey.export({ type: "spki", format: "der" });
  return createHash("sha256").update(spki).digest("hex");
}

export function parseLedger(input: unknown): IdentityMigrationLedgerV2 {
  return IdentityMigrationLedgerV2Schema.parse(input);
}

export function ledgerBytes(ledger: IdentityMigrationLedgerV2): Buffer {
  return Buffer.from(canonicalJson(ledger), "utf8");
}

function signedMetadataBytes(input: {
  algorithm: "Ed25519";
  keyId: string;
  contentSha256: string;
}): Buffer {
  return Buffer.from(
    `topomare.identity-ledger-signature.v2\n${canonicalJson(input)}`,
    "utf8",
  );
}

export function signLedger(
  ledger: IdentityMigrationLedgerV2,
  privateKey: KeyObject | string | Buffer,
  keyId: string,
): DetachedLedgerSignature {
  const parsedKeyId = IdentityLedgerSigningKeyIdSchema.parse(keyId);
  const bytes = ledgerBytes(ledger);
  const metadata = {
    algorithm: "Ed25519",
    keyId: parsedKeyId,
    contentSha256: createHash("sha256").update(bytes).digest("hex"),
  } as const;
  return {
    ...metadata,
    signatureBase64: sign(null, signedMetadataBytes(metadata), privateKey).toString("base64"),
  };
}

export function verifyLedgerSignature(
  ledger: IdentityMigrationLedgerV2,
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
