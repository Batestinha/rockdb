import { generateKeyPairSync } from "node:crypto";
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  parseLedger,
  publicKeySpkiSha256,
  signLedger,
  verifyLedgerSignature,
} from "../src/signature.js";

const ledger = parseLedger({
  version: 2,
  issuer: "https://accounts.topomare.test/realms/topomare",
  providerNamespaces: {
    oidc: "https://accounts.topomare.test/realms/topomare",
    piwigo: "topomare-piwigo-production",
    wabp: "topomare-wabp-production",
  },
  generatedAt: "2026-08-16T10:00:00+00:00",
  operatorConsoleOwnerTopomareUserId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a",
  rows: [
    {
      topomareUserId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a",
      displayName: "Test Climber",
      locale: "pt-PT",
      accountState: "ACTIVE",
      oidcIdentity: {
        providerNamespace: "https://accounts.topomare.test/realms/topomare",
        providerSubject: "keycloak-subject",
      },
      piwigoIdentity: {
        providerNamespace: "topomare-piwigo-production",
        providerSubject: 2,
      },
      wabpIdentities: [],
      wabpScopeLinks: [],
      grants: [
        { applicationKey: "gallery", roleKey: "viewer" },
        { applicationKey: "operator-console", roleKey: "platform-operator" },
      ],
    },
  ],
  evidenceDigests: {
    oidcEnrollment: "c".repeat(64),
    piwigo: "a".repeat(64),
    wabp: "b".repeat(64),
  },
  composition: {
    captureEpochSha256: "9".repeat(64),
    operatorMappingSha256: "d".repeat(64),
    reconciliationReportSha256: "e".repeat(64),
    joinToken: {
      algorithm: "HMAC-SHA-256",
      domain: "topomare.identity-migration.wabp-piwigo-join.v1",
    },
  },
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

  it("derives one stable fingerprint from equivalent Ed25519 public-key encodings", () => {
    const { publicKey } = generateKeyPairSync("ed25519");
    const pem = publicKey.export({ type: "spki", format: "pem" });
    expect(publicKeySpkiSha256(publicKey)).toMatch(/^[a-f0-9]{64}$/u);
    expect(publicKeySpkiSha256(pem)).toBe(publicKeySpkiSha256(publicKey));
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

    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    const lastDataCharacter = detached.signatureBase64[85]!;
    const nonCanonicalCharacter = alphabet[(alphabet.indexOf(lastDataCharacter) + 1) % 64]!;
    const aliasedBase64 =
      `${detached.signatureBase64.slice(0, 85)}${nonCanonicalCharacter}==`;
    expect(Buffer.from(aliasedBase64, "base64")).toEqual(
      Buffer.from(detached.signatureBase64, "base64"),
    );
    expect(() => verifyLedgerSignature(
      ledger,
      { ...detached, signatureBase64: aliasedBase64 },
      signer.publicKey,
    )).toThrow(/canonical base64/u);
  });

  it("verifies the v2 CUID golden fixture", async () => {
    const fixtureBase = new URL("./fixtures/", import.meta.url);
    const goldenLedger = parseLedger(
      JSON.parse(
        await readFile(new URL("identity-ledger-cuid-v2.json", fixtureBase), "utf8"),
      ),
    );
    const signature = JSON.parse(
      await readFile(
        new URL("identity-ledger-cuid-v2.signature.json", fixtureBase),
        "utf8",
      ),
    );
    const publicKey = await readFile(
      new URL("identity-ledger-cuid-v2.public.pem", fixtureBase),
      "utf8",
    );

    expect(goldenLedger.rows[0]?.wabpIdentities).toEqual([{
      providerNamespace: "topomare-wabp-production",
      providerSubject: "cm4waidentity0001abcdefghij",
    }]);
    expect(verifyLedgerSignature(goldenLedger, signature, publicKey)).toEqual(signature);
  });
});
