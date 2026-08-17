import type { FastifyReply, FastifyRequest } from "fastify";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import type { DatabasePool } from "./database.js";
import type { WebAuthService, WebSessionPrincipal } from "./web-auth-service.js";

export interface VerifiedOidcIdentity {
  issuer: string;
  subject: string;
}

export interface IdentityVerifier {
  verify(token: string): Promise<VerifiedOidcIdentity>;
}

export interface VerifiedServiceIdentity {
  issuer: string;
  clientId: string;
}

export interface ServiceIdentityVerifier {
  verify(token: string): Promise<VerifiedServiceIdentity>;
}

export interface TopomarePrincipal {
  userId: string;
  displayName: string;
  oidcIssuer: string;
  oidcSubject: string;
  authenticationMethod: "BEARER" | "SESSION";
}

declare module "fastify" {
  interface FastifyRequest {
    topomarePrincipal?: TopomarePrincipal;
  }
}

export class OidcIdentityVerifier implements IdentityVerifier {
  readonly #issuer: string;
  readonly #audience: string;
  readonly #jwks: ReturnType<typeof createRemoteJWKSet>;

  constructor(issuer: string, audience: string) {
    this.#issuer = issuer.replace(/\/$/u, "");
    this.#audience = audience;
    this.#jwks = createRemoteJWKSet(new URL(`${this.#issuer}/protocol/openid-connect/certs`));
  }

  async verify(token: string): Promise<VerifiedOidcIdentity> {
    const verified = await jwtVerify(token, this.#jwks, {
      issuer: this.#issuer,
      audience: this.#audience,
      algorithms: ["RS256", "PS256", "ES256"],
    });

    if (!verified.payload.sub || !verified.payload.iss) {
      throw new Error("OIDC token lacks issuer or subject");
    }

    return { issuer: verified.payload.iss, subject: verified.payload.sub };
  }
}

const TOPOMARE_API_AUDIENCE = "topomare-api";

export class OidcServiceIdentityVerifier implements ServiceIdentityVerifier {
  readonly #issuer: string;
  readonly #clientId: string;
  readonly #jwks: JWTVerifyGetKey;

  constructor(issuer: string, clientId: string, jwks?: JWTVerifyGetKey) {
    const canonicalIssuer = new URL(issuer).href.replace(/\/$/u, "");
    if (issuer !== canonicalIssuer) {
      throw new Error("service identity issuer must use its canonical URL form");
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,254}$/u.test(clientId)) {
      throw new Error("service identity client ID is invalid");
    }
    this.#issuer = canonicalIssuer;
    this.#clientId = clientId;
    this.#jwks =
      jwks ?? createRemoteJWKSet(new URL(`${this.#issuer}/protocol/openid-connect/certs`));
  }

  async verify(token: string): Promise<VerifiedServiceIdentity> {
    const verified = await jwtVerify(token, this.#jwks, {
      issuer: this.#issuer,
      audience: TOPOMARE_API_AUDIENCE,
      algorithms: ["RS256"],
      requiredClaims: ["iss", "sub", "aud", "iat", "exp"],
    });

    const { payload } = verified;
    if (payload.iss !== this.#issuer || typeof payload.sub !== "string" || payload.sub.length === 0) {
      throw new Error("service token lacks its exact issuer or subject");
    }
    if (
      payload.aud !== TOPOMARE_API_AUDIENCE &&
      !(
        Array.isArray(payload.aud) &&
        payload.aud.length === 1 &&
        payload.aud[0] === TOPOMARE_API_AUDIENCE
      )
    ) {
      throw new Error("service token audience is not exactly the Topomare API");
    }

    const azp = payload.azp;
    const clientId = payload.client_id;
    if (azp !== undefined && (typeof azp !== "string" || azp.length === 0)) {
      throw new Error("service token azp claim is invalid");
    }
    if (clientId !== undefined && (typeof clientId !== "string" || clientId.length === 0)) {
      throw new Error("service token client_id claim is invalid");
    }
    if (azp === undefined && clientId === undefined) {
      throw new Error("service token lacks an authorized party");
    }
    if (azp !== undefined && clientId !== undefined && azp !== clientId) {
      throw new Error("service token has ambiguous authorized parties");
    }
    const authorizedParty = azp ?? clientId;
    if (authorizedParty !== this.#clientId) {
      throw new Error("service token was issued to the wrong authorized party");
    }

    return { issuer: payload.iss, clientId: authorizedParty };
  }
}

function bearerToken(request: FastifyRequest): string | undefined {
  const authorization = request.headers.authorization;
  if (!authorization?.startsWith("Bearer ")) {
    return undefined;
  }
  const token = authorization.slice("Bearer ".length).trim();
  return token.length > 0 ? token : undefined;
}

export function createRequirePrincipal(
  pool: DatabasePool,
  verifier: IdentityVerifier,
  webAuth?: WebAuthService,
) {
  return async function requirePrincipal(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const token = bearerToken(request);
    if (!token && webAuth) {
      const application = webAuth.applicationForHost(request.headers.host);
      if (application) {
        const cookieName = webAuth.cookieNames(application).session;
        const session = await webAuth.resolveSession(request.headers.host, request.cookies[cookieName]);
        if (session) {
          request.topomarePrincipal = session;
          return;
        }
      }
    }
    if (!token) {
      await reply.code(401).send({ error: "authentication_required" });
      return;
    }

    let identity: VerifiedOidcIdentity;
    try {
      identity = await verifier.verify(token);
    } catch {
      await reply.code(401).send({ error: "invalid_token" });
      return;
    }

    const result = await pool.query<{
      user_id: string;
      display_name: string;
      status: string;
    }>(
      `
        SELECT users.id AS user_id, users.display_name, users.status
        FROM iam.external_identities AS identities
        JOIN iam.users AS users ON users.id = identities.user_id
        WHERE identities.provider = 'keycloak'
          AND identities.provider_namespace = $1
          AND identities.provider_subject = $2
      `,
      [identity.issuer, identity.subject],
    );

    const user = result.rows[0];
    if (!user) {
      await reply.code(403).send({ error: "identity_not_linked" });
      return;
    }
    if (user.status !== "ACTIVE") {
      await reply.code(403).send({ error: "account_inactive" });
      return;
    }

    request.topomarePrincipal = {
      userId: user.user_id,
      displayName: user.display_name,
      oidcIssuer: identity.issuer,
      oidcSubject: identity.subject,
      authenticationMethod: "BEARER",
    };
  };
}

export function createRequireServiceIdentity(verifier: ServiceIdentityVerifier) {
  return async function requireServiceIdentity(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<void> {
    const token = bearerToken(request);
    if (!token) {
      await reply.code(401).send({ error: "service_authentication_required" });
      return;
    }

    try {
      await verifier.verify(token);
    } catch {
      await reply.code(401).send({ error: "invalid_service_token" });
    }
  };
}

export function isWebSessionPrincipal(principal: TopomarePrincipal): principal is WebSessionPrincipal {
  return principal.authenticationMethod === "SESSION";
}

export function requireResolvedPrincipal(request: FastifyRequest): TopomarePrincipal {
  if (!request.topomarePrincipal) {
    throw new Error("route used without principal pre-handler");
  }
  return request.topomarePrincipal;
}
