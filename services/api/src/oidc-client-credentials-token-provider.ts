import { z } from "zod";
import { readBoundedResponseText } from "./bounded-response.js";

const ACCESS_TOKEN_MAXIMUM_BYTES = 8_192;
const TOKEN_RESPONSE_MAXIMUM_BYTES = 16_384;
const MAXIMUM_TOKEN_LIFETIME_SECONDS = 3_600;

const TokenResponseSchema = z
  .object({
    access_token: z.string().min(128).max(ACCESS_TOKEN_MAXIMUM_BYTES),
    token_type: z.literal("Bearer"),
    expires_in: z.coerce
      .number()
      .int()
      .min(5)
      .max(MAXIMUM_TOKEN_LIFETIME_SECONDS),
  })
  .passthrough();

interface CachedToken {
  value: string;
  refreshAtMs: number;
}

interface JwtPayload {
  iss?: unknown;
  sub?: unknown;
  aud?: unknown;
  azp?: unknown;
  client_id?: unknown;
  iat?: unknown;
  exp?: unknown;
}

export interface BearerTokenProvider {
  getToken(): Promise<string>;
}

export class OidcClientCredentialsTokenProvider
  implements BearerTokenProvider
{
  readonly #issuer: string;
  readonly #tokenEndpoint: string;
  readonly #clientId: string;
  readonly #clientSecret: string;
  readonly #audience: string;
  readonly #timeoutMs: number;
  readonly #fetchImplementation: typeof fetch;
  readonly #now: () => Date;
  #cached?: CachedToken;
  #inFlight: Promise<string> | undefined;

  constructor(input: {
    issuer: string;
    audience: string;
    clientId: string;
    clientSecret: string;
    timeoutMs: number;
    fetchImplementation?: typeof fetch;
    now?: () => Date;
  }) {
    const issuer = new URL(input.issuer).href.replace(/\/$/u, "");
    if (issuer !== input.issuer) {
      throw new Error("OIDC issuer must use its canonical URL form");
    }
    if (input.audience !== "topomare-api") {
      throw new Error("OIDC service audience must be topomare-api");
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,254}$/u.test(input.clientId)) {
      throw new Error("OIDC service client ID is invalid");
    }
    if (input.clientId === input.audience) {
      throw new Error("OIDC service client ID must differ from its audience");
    }
    if (!/^[A-Za-z0-9+/=._~-]{32,512}$/u.test(input.clientSecret)) {
      throw new Error("OIDC service client secret is invalid");
    }
    if (
      !Number.isInteger(input.timeoutMs) ||
      input.timeoutMs < 250 ||
      input.timeoutMs > 30_000
    ) {
      throw new Error("OIDC token timeout must be from 250 to 30000 milliseconds");
    }
    this.#issuer = issuer;
    this.#tokenEndpoint = `${issuer}/protocol/openid-connect/token`;
    this.#clientId = input.clientId;
    this.#clientSecret = input.clientSecret;
    this.#audience = input.audience;
    this.#timeoutMs = input.timeoutMs;
    this.#fetchImplementation = input.fetchImplementation ?? fetch;
    this.#now = input.now ?? (() => new Date());
  }

  async getToken(): Promise<string> {
    const nowMs = this.#currentTime();
    if (this.#cached && nowMs < this.#cached.refreshAtMs) {
      return this.#cached.value;
    }
    if (this.#inFlight) return this.#inFlight;

    const request = this.#requestToken();
    this.#inFlight = request;
    try {
      return await request;
    } finally {
      if (this.#inFlight === request) this.#inFlight = undefined;
    }
  }

  async #requestToken(): Promise<string> {
    let response: Response;
    try {
      response = await this.#fetchImplementation(this.#tokenEndpoint, {
        method: "POST",
        redirect: "error",
        headers: {
          accept: "application/json",
          "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          grant_type: "client_credentials",
          client_id: this.#clientId,
          client_secret: this.#clientSecret,
        }).toString(),
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch {
      throw new Error("OIDC token endpoint could not be reached");
    }
    if (!response.ok) {
      throw new Error(`OIDC token endpoint returned ${response.status}`);
    }
    if (
      response.headers.get("content-type")?.split(";", 1)[0]?.trim() !==
      "application/json"
    ) {
      throw new Error("OIDC token endpoint returned non-JSON");
    }

    let body: z.infer<typeof TokenResponseSchema>;
    try {
      const text = await readBoundedResponseText(
        response,
        TOKEN_RESPONSE_MAXIMUM_BYTES,
      );
      body = TokenResponseSchema.parse(JSON.parse(text));
    } catch {
      throw new Error("OIDC token response is malformed or exceeds its bound");
    }

    const nowMs = this.#currentTime();
    const jwtExpiryMs = validateJwtClaims({
      token: body.access_token,
      issuer: this.#issuer,
      audience: this.#audience,
      clientId: this.#clientId,
      nowMs,
    });
    const responseExpiryMs = nowMs + body.expires_in * 1_000;
    const expiresAtMs = Math.min(jwtExpiryMs, responseExpiryMs);
    const remainingMs = expiresAtMs - nowMs;
    if (remainingMs < 5_000) {
      throw new Error("OIDC token has insufficient remaining lifetime");
    }
    const refreshSkewMs = Math.min(
      30_000,
      Math.max(1_000, Math.floor(remainingMs / 10)),
    );
    this.#cached = {
      value: body.access_token,
      refreshAtMs: expiresAtMs - refreshSkewMs,
    };
    return body.access_token;
  }

  #currentTime(): number {
    const value = this.#now().getTime();
    if (!Number.isFinite(value)) throw new Error("OIDC token clock is invalid");
    return value;
  }
}

function validateJwtClaims(input: {
  token: string;
  issuer: string;
  audience: string;
  clientId: string;
  nowMs: number;
}): number {
  if (
    input.token.length > ACCESS_TOKEN_MAXIMUM_BYTES ||
    !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/u.test(input.token)
  ) {
    throw new Error("OIDC access token is not a bounded JWT");
  }
  const [headerPart, payloadPart] = input.token.split(".");
  const header = decodeJwtPart(headerPart) as { alg?: unknown };
  const payload = decodeJwtPart(payloadPart) as JwtPayload;
  if (header.alg !== "RS256") {
    throw new Error("OIDC access token algorithm is not RS256");
  }
  if (
    payload.iss !== input.issuer ||
    typeof payload.sub !== "string" ||
    payload.sub.length === 0
  ) {
    throw new Error("OIDC access token issuer or subject is invalid");
  }
  if (
    payload.aud !== input.audience &&
    !(
      Array.isArray(payload.aud) &&
      payload.aud.length === 1 &&
      payload.aud[0] === input.audience
    )
  ) {
    throw new Error("OIDC access token audience is invalid");
  }
  const azp = payload.azp;
  const clientId = payload.client_id;
  if (
    (azp !== undefined && typeof azp !== "string") ||
    (clientId !== undefined && typeof clientId !== "string") ||
    (azp === undefined && clientId === undefined) ||
    (azp !== undefined && clientId !== undefined && azp !== clientId) ||
    (azp ?? clientId) !== input.clientId
  ) {
    throw new Error("OIDC access token authorized party is invalid");
  }
  if (
    !Number.isInteger(payload.iat) ||
    !Number.isInteger(payload.exp) ||
    (payload.iat as number) > Math.floor(input.nowMs / 1_000) + 30 ||
    (payload.exp as number) <= Math.floor(input.nowMs / 1_000) ||
    (payload.exp as number) <= (payload.iat as number) ||
    (payload.exp as number) - (payload.iat as number) >
      MAXIMUM_TOKEN_LIFETIME_SECONDS
  ) {
    throw new Error("OIDC access token lifetime is invalid");
  }
  return (payload.exp as number) * 1_000;
}

function decodeJwtPart(value: string | undefined): unknown {
  if (!value || value.length > 8_192) {
    throw new Error("OIDC access token segment is invalid");
  }
  try {
    const text = Buffer.from(value, "base64url").toString("utf8");
    const decoded = JSON.parse(text) as unknown;
    if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) {
      throw new Error("not an object");
    }
    return decoded;
  } catch {
    throw new Error("OIDC access token segment is invalid");
  }
}
