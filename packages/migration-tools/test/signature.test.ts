import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { parseLedger, signLedger, verifyLedgerSignature } from "../src/signature.js";

const ledger = parseLedger({
  version: 1,
  issuer: "https://accounts.topomare.test/realms/topomare",
  generatedAt: "2026-08-16T10:00:00+00:00",
  rows: [
    {
      topomareUserId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a",
      oidcSubject: "keycloak-subject",
      accountState: "ACTIVE",
      piwigoUserId: 2,
      waIdentityIds: [],
      waScopeLinks: [],
      grants: [],
    },
  ],
  sourceDigests: { piwigo: "a".repeat(64), wabp: "b".repeat(64) },
});

describe("detached identity-ledger signature", () => {
  it("verifies only the canonical ledger bytes", () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const detached = signLedger(ledger, privateKey, "cutover-2026-08");
    expect(verifyLedgerSignature(ledger, detached, publicKey)).toEqual(detached);

    expect(() =>
      verifyLedgerSignature(
        { ...ledger, generatedAt: "2026-08-16T10:00:01+00:00" },
        detached,
        publicKey,
      ),
    ).toThrow(/digest/u);
  });

  it("rejects a signature from a different key", () => {
    const signer = generateKeyPairSync("ed25519");
    const verifier = generateKeyPairSync("ed25519");
    const detached = signLedger(ledger, signer.privateKey, "cutover-2026-08");
    expect(() => verifyLedgerSignature(ledger, detached, verifier.publicKey)).toThrow(/invalid/u);
  });

  it("binds the key identifier and rejects non-canonical signature encoding", () => {
    const signer = generateKeyPairSync("ed25519");
    const detached = signLedger(ledger, signer.privateKey, "cutover-2026-08");
    expect(() =>
      verifyLedgerSignature(
        { ...ledger },
        { ...detached, keyId: "attacker-selected-key" },
        signer.publicKey,
      ),
    ).toThrow(/invalid/u);
    expect(() =>
      verifyLedgerSignature(
        ledger,
        { ...detached, signatureBase64: `${detached.signatureBase64}\n` },
        signer.publicKey,
      ),
    ).toThrow();
  });
});
