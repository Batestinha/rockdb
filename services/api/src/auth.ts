import type { FastifyReply, FastifyRequest } from "fastify";
import { createRemoteJWKSet, jwtVerify } from "jose";
import type { DatabasePool } from "./database.js";
import type { WebAuthService, WebSessionPrincipal } from "./web-auth-service.js";

export interface VerifiedOidcIdentity {
  issuer: string;
  subject: string;
}

export interface IdentityVerifier {
  verify(token: string): Promise<VerifiedOidcIdentity>;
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

export function isWebSessionPrincipal(principal: TopomarePrincipal): principal is WebSessionPrincipal {
  return principal.authenticationMethod === "SESSION";
}

export function requireResolvedPrincipal(request: FastifyRequest): TopomarePrincipal {
  if (!request.topomarePrincipal) {
    throw new Error("route used without principal pre-handler");
  }
  return request.topomarePrincipal;
}
