import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import * as oidc from "openid-client";
import type { DatabasePool } from "./database.js";
import type { TopomarePrincipal } from "./auth.js";
import type { WebApplicationConfig } from "./config.js";
import { z } from "zod";

export interface WebSessionPrincipal extends TopomarePrincipal {
  authenticationMethod: "SESSION";
  applicationKey: string;
  sessionSha256: string;
  csrfSha256: string;
}

export interface CompletedLogin {
  application: WebApplicationConfig;
  sessionToken: string;
  csrfToken: string;
  returnTo: string;
}

export interface BegunLogin {
  authorizationUrl: URL;
  browserNonce: string;
}

interface LoginTransactionRow {
  application_key: string;
  request_origin: string;
  code_verifier: string;
  nonce: string;
  return_to: string;
}

interface SessionRow {
  session_sha256: string;
  csrf_sha256: string;
  application_key: string;
  user_id: string;
  display_name: string;
  status: string;
  provider_namespace: string;
  provider_subject: string;
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function randomToken(): string {
  return randomBytes(32).toString("base64url");
}

const ReturnToSchema = z
  .string()
  .max(2_048)
  .refine((value) => !/[\u0000-\u001f\u007f]/u.test(value), "returnTo contains control characters");

function safeReturnTo(value: string | undefined, origin: string): string {
  if (!value) {
    return "/";
  }
  const parsed = ReturnToSchema.parse(value);
  if (!parsed.startsWith("/") || parsed.startsWith("//") || parsed.includes("\\")) {
    throw new Error("returnTo must be an absolute path on the current host");
  }
  const resolved = new URL(parsed, origin);
  if (resolved.origin !== origin) {
    throw new Error("returnTo must remain on the current host");
  }
  return `${resolved.pathname}${resolved.search}${resolved.hash}`;
}

export class WebAuthService {
  readonly #applications: Map<string, WebApplicationConfig>;
  readonly #applicationsByHost: Map<string, WebApplicationConfig>;
  readonly #oidcConfigurations = new Map<string, Promise<oidc.Configuration>>();

  constructor(
    private readonly pool: DatabasePool,
    private readonly issuer: string,
    applications: WebApplicationConfig[],
    private readonly idleSeconds: number,
    private readonly absoluteSeconds: number,
  ) {
    this.issuer = issuer.replace(/\/$/u, "");
    this.#applications = new Map(applications.map((app) => [app.applicationKey, app]));
    this.#applicationsByHost = new Map(applications.map((app) => [new URL(app.origin).host, app]));
    const cookieHostnames = new Set(applications.map((app) => new URL(app.origin).hostname));
    if (
      this.#applications.size !== applications.length ||
      this.#applicationsByHost.size !== applications.length ||
      cookieHostnames.size !== applications.length
    ) {
      throw new Error("web authentication applications must use unique keys and cookie hostnames");
    }
  }

  applicationForHost(host: string | undefined): WebApplicationConfig | undefined {
    return host ? this.#applicationsByHost.get(host.toLowerCase()) : undefined;
  }

  cookieNames(application: WebApplicationConfig): {
    session: string;
    csrf: string;
    login: string;
    secure: boolean;
  } {
    const secure = new URL(application.origin).protocol === "https:";
    return {
      session: secure ? "__Host-topomare-session" : "topomare_session",
      csrf: secure ? "__Host-topomare-csrf" : "topomare_csrf",
      login: secure ? "__Host-topomare-login" : "topomare_login",
      secure,
    };
  }

  async beginLogin(application: WebApplicationConfig, returnToInput?: string): Promise<BegunLogin> {
    const returnTo = safeReturnTo(returnToInput, application.origin);
    const state = oidc.randomState();
    const browserNonce = randomToken();
    const nonce = oidc.randomNonce();
    const codeVerifier = oidc.randomPKCECodeVerifier();
    const codeChallenge = await oidc.calculatePKCECodeChallenge(codeVerifier);
    const redirectUri = `${application.origin}/api/v1/auth/callback`;

    await this.pool.query(
      `
        DELETE FROM iam.oidc_login_transactions
        WHERE expires_at <= clock_timestamp()
      `,
    );
    await this.pool.query(
      `
        INSERT INTO iam.oidc_login_transactions (
          state_sha256, browser_nonce_sha256, application_key, request_origin, code_verifier,
          nonce, return_to, expires_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, clock_timestamp() + interval '10 minutes')
      `,
      [
        sha256(state),
        sha256(browserNonce),
        application.applicationKey,
        application.origin,
        codeVerifier,
        nonce,
        returnTo,
      ],
    );

    return {
      authorizationUrl: oidc.buildAuthorizationUrl(await this.oidcConfiguration(application), {
        redirect_uri: redirectUri,
        response_type: "code",
        scope: "openid",
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
        state,
        nonce,
      }),
      browserNonce,
    };
  }

  async completeLogin(
    application: WebApplicationConfig,
    callbackUrl: URL,
    state: string,
    browserNonce: string,
  ): Promise<CompletedLogin> {
    const transactionResult = await this.pool.query<LoginTransactionRow>(
      `
        DELETE FROM iam.oidc_login_transactions
        WHERE state_sha256 = $1
          AND application_key = $2
          AND request_origin = $3
          AND browser_nonce_sha256 = $4
          AND expires_at > clock_timestamp()
        RETURNING application_key, request_origin, code_verifier, nonce, return_to
      `,
      [sha256(state), application.applicationKey, application.origin, sha256(browserNonce)],
    );
    const transaction = transactionResult.rows[0];
    if (!transaction) {
      throw new Error("login transaction is invalid, expired, or already used");
    }

    const tokens = await oidc.authorizationCodeGrant(
      await this.oidcConfiguration(application),
      callbackUrl,
      {
        pkceCodeVerifier: transaction.code_verifier,
        expectedState: state,
        expectedNonce: transaction.nonce,
      },
    );
    const claims = tokens.claims();
    if (!claims?.iss || !claims.sub) {
      throw new Error("OIDC response lacks issuer or subject");
    }
    if (claims.iss !== this.issuer) {
      throw new Error("OIDC response issuer does not match the configured issuer");
    }

    const sessionToken = randomToken();
    const csrfToken = randomToken();
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const userResult = await client.query<{ id: string; status: string; identity_id: string }>(
        `
          SELECT users.id, users.status, identities.id AS identity_id
          FROM iam.external_identities AS identities
          JOIN iam.users AS users ON users.id = identities.user_id
          WHERE identities.provider = 'keycloak'
            AND identities.provider_namespace = $1
            AND identities.provider_subject = $2
          FOR UPDATE OF identities, users
        `,
        [claims.iss, claims.sub],
      );
      const user = userResult.rows[0];
      if (!user) {
        throw new Error("OIDC identity is not linked to a Topomare account");
      }
      if (user.status !== "ACTIVE") {
        throw new Error("Topomare account is not active");
      }
      await client.query(
        `
          INSERT INTO iam.web_sessions (
            session_sha256, csrf_sha256, user_id, external_identity_id, application_key, request_origin,
            oidc_session_id, idle_expires_at, absolute_expires_at
          ) VALUES (
            $1, $2, $3, $4, $5, $6, $7,
            clock_timestamp() + ($8::integer * interval '1 second'),
            clock_timestamp() + ($9::integer * interval '1 second')
          )
        `,
        [
          sha256(sessionToken),
          sha256(csrfToken),
          user.id,
          user.identity_id,
          application.applicationKey,
          application.origin,
          typeof claims.sid === "string" ? claims.sid : null,
          this.idleSeconds,
          this.absoluteSeconds,
        ],
      );

      await client.query(
        `
          INSERT INTO audit.events (
            actor_user_id, action, target_type, target_id, detail
          ) VALUES ($1, 'iam.session.created', 'iam.web_session', $2, $3::jsonb)
        `,
        [
          user.id,
          sha256(sessionToken),
          JSON.stringify({ applicationKey: application.applicationKey, origin: application.origin }),
        ],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }

    return {
      application,
      sessionToken,
      csrfToken,
      returnTo: transaction.return_to,
    };
  }

  async resolveSession(host: string | undefined, token: string | undefined): Promise<WebSessionPrincipal | undefined> {
    const application = this.applicationForHost(host);
    if (!application || !token) {
      return undefined;
    }

    const result = await this.pool.query<SessionRow>(
      `
        UPDATE iam.web_sessions AS sessions
        SET last_seen_at = clock_timestamp(),
            idle_expires_at = LEAST(
              sessions.absolute_expires_at,
              clock_timestamp() + ($4::integer * interval '1 second')
            )
        FROM iam.users AS users, iam.external_identities AS identities
        WHERE sessions.session_sha256 = $1
          AND sessions.application_key = $2
          AND sessions.request_origin = $3
          AND sessions.user_id = users.id
          AND sessions.external_identity_id = identities.id
          AND identities.user_id = sessions.user_id
          AND identities.provider = 'keycloak'
          AND identities.provider_namespace = $5
          AND sessions.revoked_at IS NULL
          AND sessions.idle_expires_at > clock_timestamp()
          AND sessions.absolute_expires_at > clock_timestamp()
          AND users.status = 'ACTIVE'
        RETURNING sessions.session_sha256, sessions.csrf_sha256,
                  sessions.application_key, users.id AS user_id,
                  users.display_name, users.status,
                  identities.provider_namespace, identities.provider_subject
      `,
      [sha256(token), application.applicationKey, application.origin, this.idleSeconds, this.issuer],
    );
    const session = result.rows[0];
    if (!session) {
      return undefined;
    }

    return {
      userId: session.user_id,
      displayName: session.display_name,
      oidcIssuer: session.provider_namespace,
      oidcSubject: session.provider_subject,
      authenticationMethod: "SESSION",
      applicationKey: session.application_key,
      sessionSha256: session.session_sha256,
      csrfSha256: session.csrf_sha256,
    };
  }

  csrfMatches(principal: WebSessionPrincipal, cookieToken: string | undefined, headerToken: string | undefined): boolean {
    if (!cookieToken || !headerToken) {
      return false;
    }
    const cookieBytes = Buffer.from(cookieToken);
    const headerBytes = Buffer.from(headerToken);
    if (cookieBytes.length !== headerBytes.length || !timingSafeEqual(cookieBytes, headerBytes)) {
      return false;
    }
    return timingSafeEqual(Buffer.from(sha256(headerToken)), Buffer.from(principal.csrfSha256));
  }

  async revokeSession(principal: WebSessionPrincipal, reason: string): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const revoked = await client.query(
        `
          UPDATE iam.web_sessions
          SET revoked_at = clock_timestamp(),
              revocation_reason = $2
          WHERE session_sha256 = $1
            AND user_id = $3
            AND revoked_at IS NULL
          RETURNING session_sha256
        `,
        [principal.sessionSha256, reason, principal.userId],
      );
      if ((revoked.rowCount ?? 0) > 0) {
        await client.query(
          `
            INSERT INTO audit.events (
              actor_user_id, action, target_type, target_id, detail
            ) VALUES ($1, 'iam.session.revoked', 'iam.web_session', $2, $3::jsonb)
          `,
          [principal.userId, principal.sessionSha256, JSON.stringify({ reason })],
        );
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  private oidcConfiguration(application: WebApplicationConfig): Promise<oidc.Configuration> {
    let configuration = this.#oidcConfigurations.get(application.applicationKey);
    if (!configuration) {
      configuration = oidc.discovery(
        new URL(this.issuer),
        application.oidcClientId,
        { client_secret: application.oidcClientSecret },
        oidc.ClientSecretPost(application.oidcClientSecret),
      );
      this.#oidcConfigurations.set(application.applicationKey, configuration);
    }
    return configuration;
  }
}
