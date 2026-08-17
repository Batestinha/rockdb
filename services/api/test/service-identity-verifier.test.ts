import { generateKeyPairSync } from "node:crypto";
import {
  SignJWT,
  createLocalJWKSet,
  exportJWK,
  type JWTPayload,
  type KeyLike,
} from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { OidcServiceIdentityVerifier } from "../src/auth.js";

const issuer = "https://accounts.service-identity.test.invalid/realms/topomare";
const serviceClientId = "topomare-wabp-gallery-service";
const audience = "topomare-api";

let rsaPrivateKey: KeyLike;
let ecPrivateKey: KeyLike;
let verifier: OidcServiceIdentityVerifier;

beforeAll(async () => {
  const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const ec = generateKeyPairSync("ec", { namedCurve: "P-256" });
  rsaPrivateKey = rsa.privateKey;
  ecPrivateKey = ec.privateKey;
  const rsaJwk = await exportJWK(rsa.publicKey);
  const ecJwk = await exportJWK(ec.publicKey);
  rsaJwk.kid = "rsa-test";
  rsaJwk.alg = "RS256";
  ecJwk.kid = "ec-test";
  ecJwk.alg = "ES256";
  verifier = new OidcServiceIdentityVerifier(
    issuer,
    serviceClientId,
    createLocalJWKSet({ keys: [rsaJwk, ecJwk] }),
  );
});

async function signedToken(
  claims: JWTPayload,
  input: {
    tokenIssuer?: string;
    tokenAudience?: string | string[];
    algorithm?: "RS256" | "ES256";
    includeLifetime?: boolean;
  } = {},
): Promise<string> {
  const algorithm = input.algorithm ?? "RS256";
  let signer = new SignJWT(claims)
    .setProtectedHeader({ alg: algorithm, kid: algorithm === "RS256" ? "rsa-test" : "ec-test" })
    .setIssuer(input.tokenIssuer ?? issuer)
    .setAudience(input.tokenAudience ?? audience)
    .setSubject("opaque-keycloak-service-account-subject");
  if (input.includeLifetime !== false) {
    signer = signer.setIssuedAt().setExpirationTime("5m");
  }
  return signer.sign(algorithm === "RS256" ? rsaPrivateKey : ecPrivateKey);
}

describe("WABP Gallery service identity verifier", () => {
  it("requires canonical configured issuer and stable client identifier inputs", () => {
    const keySet = createLocalJWKSet({ keys: [] });
    expect(
      () => new OidcServiceIdentityVerifier(`${issuer}/`, serviceClientId, keySet),
    ).toThrow(/canonical URL form/u);
    expect(
      () => new OidcServiceIdentityVerifier(issuer, "client with spaces", keySet),
    ).toThrow(/client ID is invalid/u);
  });

  it("accepts the exact service through azp, client_id, or equal dual claims", async () => {
    for (const claims of [
      { azp: serviceClientId },
      { client_id: serviceClientId },
      { azp: serviceClientId, client_id: serviceClientId },
    ]) {
      await expect(verifier.verify(await signedToken(claims))).resolves.toEqual({
        issuer,
        clientId: serviceClientId,
      });
    }
  });

  it("rejects wrong issuer, non-exact audience, and every non-RS256 algorithm", async () => {
    await expect(
      verifier.verify(
        await signedToken(
          { azp: serviceClientId },
          { tokenIssuer: "https://wrong.test.invalid/realms/topomare" },
        ),
      ),
    ).rejects.toThrow();
    await expect(
      verifier.verify(
        await signedToken({ azp: serviceClientId }, { tokenAudience: "wrong-api" }),
      ),
    ).rejects.toThrow();
    await expect(
      verifier.verify(
        await signedToken(
          { azp: serviceClientId },
          { tokenAudience: [audience, "another-audience"] },
        ),
      ),
    ).rejects.toThrow(/audience/u);
    await expect(
      verifier.verify(
        await signedToken({ azp: serviceClientId }, { algorithm: "ES256" }),
      ),
    ).rejects.toThrow();
  });

  it("rejects missing, malformed, ambiguous, wrong, and human authorized parties", async () => {
    for (const claims of [
      {},
      { azp: [serviceClientId] },
      { client_id: [serviceClientId] },
      { azp: serviceClientId, client_id: "another-client" },
      { azp: "another-service" },
      { azp: "topomare-gallery" },
    ]) {
      await expect(verifier.verify(await signedToken(claims))).rejects.toThrow();
    }
    await expect(
      verifier.verify(
        await signedToken({ azp: serviceClientId }, { includeLifetime: false }),
      ),
    ).rejects.toThrow();
  });
});
