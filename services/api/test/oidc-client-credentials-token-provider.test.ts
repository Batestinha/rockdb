import { describe, expect, it, vi } from "vitest";
import { OidcClientCredentialsTokenProvider } from "../src/oidc-client-credentials-token-provider.js";

const ISSUER = "https://identity.example.test/realms/topomare";
const AUDIENCE = "topomare-api";
const CLIENT_ID = "topomare-rockdb-api-service";
const CLIENT_SECRET = "client+/secret-that-is-long-enough-for-testing==";
const START = new Date("2026-08-20T12:00:00.000Z");

describe("OIDC client-credentials access-token provider", () => {
  it("single-flights acquisition, validates the service JWT, and refreshes early", async () => {
    let now = START;
    const fetchImplementation = vi.fn<typeof fetch>(async (_url, init) => {
      const nowSeconds = Math.floor(now.getTime() / 1_000);
      const body = new URLSearchParams(String(init?.body));
      expect(body.get("grant_type")).toBe("client_credentials");
      expect(body.get("client_id")).toBe(CLIENT_ID);
      expect(body.get("client_secret")).toBe(CLIENT_SECRET);
      return tokenResponse(
        serviceJwt({
          iss: ISSUER,
          sub: `service-account-${CLIENT_ID}`,
          aud: AUDIENCE,
          azp: CLIENT_ID,
          client_id: CLIENT_ID,
          iat: nowSeconds,
          exp: nowSeconds + 300,
        }),
        300,
      );
    });
    const provider = new OidcClientCredentialsTokenProvider({
      issuer: ISSUER,
      audience: AUDIENCE,
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
      timeoutMs: 1_000,
      fetchImplementation,
      now: () => now,
    });

    const [first, concurrent] = await Promise.all([
      provider.getToken(),
      provider.getToken(),
    ]);
    expect(concurrent).toBe(first);
    expect(fetchImplementation).toHaveBeenCalledOnce();
    expect(fetchImplementation.mock.calls[0]?.[0]).toBe(
      `${ISSUER}/protocol/openid-connect/token`,
    );

    now = new Date(START.getTime() + 250_000);
    await expect(provider.getToken()).resolves.toBe(first);
    expect(fetchImplementation).toHaveBeenCalledOnce();

    now = new Date(START.getTime() + 271_000);
    const refreshed = await provider.getToken();
    expect(refreshed).not.toBe("");
    expect(fetchImplementation).toHaveBeenCalledTimes(2);
  });

  it("rejects tokens with the wrong issuer, audience, party, or algorithm", async () => {
    const nowSeconds = Math.floor(START.getTime() / 1_000);
    const valid = {
      iss: ISSUER,
      sub: `service-account-${CLIENT_ID}`,
      aud: AUDIENCE,
      azp: CLIENT_ID,
      client_id: CLIENT_ID,
      iat: nowSeconds,
      exp: nowSeconds + 300,
    };
    const invalidTokens = [
      serviceJwt({ ...valid, iss: "https://identity.example.test/realms/other" }),
      serviceJwt({ ...valid, aud: [AUDIENCE, "account"] }),
      serviceJwt({ ...valid, azp: "another-client", client_id: "another-client" }),
      serviceJwt(valid, "HS256"),
    ];

    for (const accessToken of invalidTokens) {
      const provider = tokenProvider(
        async () => tokenResponse(accessToken, 300),
        () => START,
      );
      await expect(provider.getToken()).rejects.toThrow(/OIDC access token/u);
    }
  });

  it("fails closed for endpoint errors and malformed or oversized responses", async () => {
    const unavailable = tokenProvider(
      async () => new Response("unavailable", { status: 503 }),
      () => START,
    );
    await expect(unavailable.getToken()).rejects.toThrow(/returned 503/u);

    const malformed = tokenProvider(
      async () =>
        new Response("not-json", {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      () => START,
    );
    await expect(malformed.getToken()).rejects.toThrow(/malformed/u);

    const oversized = tokenProvider(
      async () =>
        new Response(JSON.stringify({ value: "x".repeat(20_000) }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      () => START,
    );
    await expect(oversized.getToken()).rejects.toThrow(/exceeds its bound/u);
  });
});

function tokenProvider(
  fetchImplementation: typeof fetch,
  now: () => Date,
): OidcClientCredentialsTokenProvider {
  return new OidcClientCredentialsTokenProvider({
    issuer: ISSUER,
    audience: AUDIENCE,
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    timeoutMs: 1_000,
    fetchImplementation,
    now,
  });
}

function serviceJwt(payload: object, algorithm = "RS256"): string {
  const encode = (value: object) =>
    Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
  return `${encode({ alg: algorithm, typ: "JWT" })}.${encode(payload)}.${"s".repeat(128)}`;
}

function tokenResponse(accessToken: string, expiresIn: number): Response {
  return new Response(
    JSON.stringify({
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: expiresIn,
      scope: "openid",
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}
