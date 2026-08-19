import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  CLIMBING_INGEST_APPLICATION_KEY,
  CLIMBING_INGEST_CANONICAL_ORIGIN,
  CLIMBING_INGEST_SESSION_REQUIRED_PERMISSIONS,
  ClimbingIngestOriginSchema,
  OPERATOR_CONSOLE_APPLICATION_KEY,
  OPERATOR_CONSOLE_REQUIRED_PERMISSIONS,
  OperatorConsoleOriginSchema,
  ROCKDEV_DRAWPILE_CANONICAL_ORIGIN,
  UuidSchema,
  WABP_CONSOLE_CANONICAL_ORIGIN,
  TOPOMARE_SECURE_CSRF_COOKIE_NAME,
  TOPOMARE_SECURE_LOGIN_COOKIE_NAME,
  TOPOMARE_SECURE_SESSION_COOKIE_NAME,
} from "@topomare/contracts";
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

interface PolicySessionResolutionRow extends SessionRow {
  policy_authorized: boolean;
}

interface LoginUserRow {
  id: string;
  status: string;
  identity_id: string;
  exact_user_authorized: boolean;
  permissions_authorized: boolean;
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

function isTailscaleOrigin(
  origin: string,
  schema: typeof OperatorConsoleOriginSchema | typeof ClimbingIngestOriginSchema,
): boolean {
  if (!schema.safeParse(origin).success) {
    return false;
  }
  const labels = new URL(origin).hostname.toLowerCase().split(".");
  return (
    labels.length >= 4 &&
    labels.at(-2) === "ts" &&
    labels.at(-1) === "net" &&
    labels
      .slice(0, -2)
      .every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(label))
  );
}

function validateApplicationEndpoints(applications: WebApplicationConfig[]): void {
  const cookieHostnames = new Set<string>();
  const grouped = new Map<string, WebApplicationConfig[]>();
  const clients = new Map<string, WebApplicationConfig>();

  for (const application of applications) {
    const cookieHostname = new URL(application.origin).hostname.toLowerCase();
    if (cookieHostnames.has(cookieHostname)) {
      throw new Error("web authentication applications must use unique cookie hostnames");
    }
    cookieHostnames.add(cookieHostname);
    grouped.set(application.applicationKey, [
      ...(grouped.get(application.applicationKey) ?? []),
      application,
    ]);

    const existingClient = clients.get(application.oidcClientId);
    if (
      existingClient &&
      (existingClient.applicationKey !== application.applicationKey ||
        existingClient.oidcClientSecret !== application.oidcClientSecret)
    ) {
      throw new Error("an OIDC browser client cannot be shared by different applications");
    }
    clients.set(application.oidcClientId, application);

    if (
      application.applicationKey !== OPERATOR_CONSOLE_APPLICATION_KEY &&
      application.applicationKey !== CLIMBING_INGEST_APPLICATION_KEY &&
      application.sessionAuthorization !== undefined
    ) {
      throw new Error(
        "only explicitly constrained web applications may configure a session policy",
      );
    }
  }

  for (const [applicationKey, endpoints] of grouped) {
    if (
      applicationKey !== OPERATOR_CONSOLE_APPLICATION_KEY &&
      applicationKey !== CLIMBING_INGEST_APPLICATION_KEY &&
      applicationKey !== "rockdev" &&
      endpoints.length !== 1
    ) {
      throw new Error("only explicitly constrained applications may use multiple browser origins");
    }
  }

  const rockdevEndpoints = grouped.get("rockdev");
  if (rockdevEndpoints && rockdevEndpoints.length > 1) {
    const drawpile = rockdevEndpoints.find(
      (application) => application.origin === ROCKDEV_DRAWPILE_CANONICAL_ORIGIN,
    );
    const primary = rockdevEndpoints.find(
      (application) => application.origin !== ROCKDEV_DRAWPILE_CANONICAL_ORIGIN,
    );
    if (
      rockdevEndpoints.length !== 2 ||
      !drawpile ||
      !primary ||
      drawpile.oidcClientId !== primary.oidcClientId ||
      drawpile.oidcClientSecret !== primary.oidcClientSecret
    ) {
      throw new Error(
        "Rockdev multi-origin authentication requires its primary and exact Drawpile origins on one OIDC client",
      );
    }
  }

  const consoleEndpoints = grouped.get(OPERATOR_CONSOLE_APPLICATION_KEY);
  if (consoleEndpoints) {
    if (consoleEndpoints.length !== 2) {
      throw new Error("operator-console authentication requires exactly two browser origins");
    }
    const canonical = consoleEndpoints.find(
      (application) => application.origin === WABP_CONSOLE_CANONICAL_ORIGIN,
    );
    const alternate = consoleEndpoints.find(
      (application) => application.origin !== WABP_CONSOLE_CANONICAL_ORIGIN,
    );
    if (
      !canonical ||
      !alternate ||
      !isTailscaleOrigin(alternate.origin, OperatorConsoleOriginSchema)
    ) {
      throw new Error(
        "operator-console authentication requires its exact canonical and Tailscale origins",
      );
    }
    if (
      canonical.oidcClientId !== alternate.oidcClientId ||
      canonical.oidcClientSecret !== alternate.oidcClientSecret
    ) {
      throw new Error("operator-console origins must use one exact OIDC client");
    }

    const ownerIds = new Set<string>();
    for (const endpoint of consoleEndpoints) {
      const policy = endpoint.sessionAuthorization;
      if (
        !policy ||
        !UuidSchema.safeParse(policy.exactUserId).success ||
        policy.requiredPermissions.length !== OPERATOR_CONSOLE_REQUIRED_PERMISSIONS.length ||
        !policy.requiredPermissions.every(
          (permission, index) => permission === OPERATOR_CONSOLE_REQUIRED_PERMISSIONS[index],
        )
      ) {
        throw new Error(
          "operator-console sessions require the exact owner, app.launch, and operator_console.full",
        );
      }
      ownerIds.add(policy.exactUserId!);
    }
    if (ownerIds.size !== 1) {
      throw new Error("operator-console origins must use the same exact owner UUID");
    }
  }

  const climbingIngestEndpoints = grouped.get(CLIMBING_INGEST_APPLICATION_KEY);
  if (climbingIngestEndpoints) {
    if (climbingIngestEndpoints.length !== 2) {
      throw new Error("climbing-ingest authentication requires exactly two browser origins");
    }
    const canonical = climbingIngestEndpoints.find(
      (application) => application.origin === CLIMBING_INGEST_CANONICAL_ORIGIN,
    );
    const alternate = climbingIngestEndpoints.find(
      (application) => application.origin !== CLIMBING_INGEST_CANONICAL_ORIGIN,
    );
    if (
      !canonical ||
      !alternate ||
      !isTailscaleOrigin(alternate.origin, ClimbingIngestOriginSchema)
    ) {
      throw new Error(
        "climbing-ingest authentication requires its exact canonical and Tailscale origins",
      );
    }
    if (
      canonical.oidcClientId !== alternate.oidcClientId ||
      canonical.oidcClientSecret !== alternate.oidcClientSecret
    ) {
      throw new Error("climbing-ingest origins must use one exact OIDC client");
    }
    for (const endpoint of climbingIngestEndpoints) {
      const policy = endpoint.sessionAuthorization;
      if (
        !policy ||
        policy.exactUserId !== undefined ||
        policy.requiredPermissions.length !==
          CLIMBING_INGEST_SESSION_REQUIRED_PERMISSIONS.length ||
        !policy.requiredPermissions.every(
          (permission, index) =>
            permission === CLIMBING_INGEST_SESSION_REQUIRED_PERMISSIONS[index],
        )
      ) {
        throw new Error(
          "climbing-ingest sessions require ACTIVE enabled-app climbing_ingest.submit access",
        );
      }
    }
  }
}

export class WebAuthService {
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
    validateApplicationEndpoints(applications);
    this.#applicationsByHost = new Map(applications.map((app) => [new URL(app.origin).host, app]));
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
      session: secure ? TOPOMARE_SECURE_SESSION_COOKIE_NAME : "topomare_session",
      csrf: secure ? TOPOMARE_SECURE_CSRF_COOKIE_NAME : "topomare_csrf",
      login: secure ? TOPOMARE_SECURE_LOGIN_COOKIE_NAME : "topomare_login",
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
      const policy = application.sessionAuthorization;
      const userResult = await client.query<LoginUserRow>(
        `
          SELECT users.id, users.status, identities.id AS identity_id,
                 ($3::uuid IS NULL OR users.id = $3) AS exact_user_authorized,
                 NOT EXISTS (
                   SELECT 1
                   FROM unnest($4::text[]) AS required(permission_key)
                   WHERE NOT iam.has_effective_global_permission(
                     users.id,
                     $5,
                     required.permission_key
                   )
                 ) AS permissions_authorized
          FROM iam.external_identities AS identities
          JOIN iam.users AS users ON users.id = identities.user_id
          WHERE identities.provider = 'keycloak'
            AND identities.provider_namespace = $1
            AND identities.provider_subject = $2
          FOR UPDATE OF identities, users
        `,
        [
          claims.iss,
          claims.sub,
          policy?.exactUserId ?? null,
          policy?.requiredPermissions ?? [],
          application.applicationKey,
        ],
      );
      const user = userResult.rows[0];
      if (!user) {
        throw new Error("OIDC identity is not linked to a Topomare account");
      }
      if (user.status !== "ACTIVE") {
        throw new Error("Topomare account is not active");
      }
      if (!user.exact_user_authorized || !user.permissions_authorized) {
        throw new Error("Topomare account is not authorized for this application session");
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

    const sessionSha256 = sha256(token);
    if (application.sessionAuthorization) {
      return this.resolvePolicySession(application, sessionSha256);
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
      [
        sessionSha256,
        application.applicationKey,
        application.origin,
        this.idleSeconds,
        this.issuer,
      ],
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

  private async resolvePolicySession(
    application: WebApplicationConfig,
    sessionSha256: string,
  ): Promise<WebSessionPrincipal | undefined> {
    const policy = application.sessionAuthorization;
    if (!policy) {
      throw new Error("policy session resolution requires an application policy");
    }

    const result = await this.pool.query<PolicySessionResolutionRow>(
      `
        WITH candidate AS MATERIALIZED (
          SELECT sessions.session_sha256, sessions.csrf_sha256,
                 sessions.application_key, sessions.user_id,
                 users.display_name, users.status,
                 identities.provider_namespace, identities.provider_subject,
                 users.status = 'ACTIVE'
                   AND identities.user_id = sessions.user_id
                   AND identities.provider = 'keycloak'
                   AND identities.provider_namespace = $5
                   AND ($6::uuid IS NULL OR users.id = $6)
                   AND NOT EXISTS (
                     SELECT 1
                     FROM unnest($7::text[]) AS required(permission_key)
                     WHERE NOT iam.has_effective_global_permission(
                       users.id,
                       sessions.application_key,
                       required.permission_key
                     )
                   ) AS policy_authorized
          FROM iam.web_sessions AS sessions
          JOIN iam.users AS users ON users.id = sessions.user_id
          JOIN iam.external_identities AS identities
            ON identities.id = sessions.external_identity_id
          WHERE sessions.session_sha256 = $1
            AND sessions.application_key = $2
            AND sessions.request_origin = $3
            AND sessions.revoked_at IS NULL
            AND sessions.idle_expires_at > clock_timestamp()
            AND sessions.absolute_expires_at > clock_timestamp()
        ), resolved AS (
          UPDATE iam.web_sessions AS sessions
          SET last_seen_at = CASE
                WHEN candidate.policy_authorized THEN clock_timestamp()
                ELSE sessions.last_seen_at
              END,
              idle_expires_at = CASE
                WHEN candidate.policy_authorized THEN LEAST(
                  sessions.absolute_expires_at,
                  clock_timestamp() + ($4::integer * interval '1 second')
                )
                ELSE sessions.idle_expires_at
              END,
              revoked_at = CASE
                WHEN candidate.policy_authorized THEN sessions.revoked_at
                ELSE clock_timestamp()
              END,
              revocation_reason = CASE
                WHEN candidate.policy_authorized THEN sessions.revocation_reason
                ELSE 'application_authorization_revoked'
              END
          FROM candidate
          WHERE sessions.session_sha256 = candidate.session_sha256
            AND sessions.revoked_at IS NULL
          RETURNING candidate.session_sha256, candidate.csrf_sha256,
                    candidate.application_key, candidate.user_id,
                    candidate.display_name, candidate.status,
                    candidate.provider_namespace, candidate.provider_subject,
                    candidate.policy_authorized
        ), audit_event AS (
          INSERT INTO audit.events (
            actor_user_id, action, target_type, target_id, detail
          )
          SELECT resolved.user_id, 'iam.session.revoked', 'iam.web_session',
                 resolved.session_sha256, $8::jsonb
          FROM resolved
          WHERE NOT resolved.policy_authorized
          RETURNING id
        )
        SELECT resolved.session_sha256, resolved.csrf_sha256,
               resolved.application_key, resolved.user_id,
               resolved.display_name, resolved.status,
               resolved.provider_namespace, resolved.provider_subject,
               resolved.policy_authorized
        FROM resolved
        CROSS JOIN (SELECT count(*) FROM audit_event) AS completed_audit
        WHERE resolved.policy_authorized
      `,
      [
        sessionSha256,
        application.applicationKey,
        application.origin,
        this.idleSeconds,
        this.issuer,
        policy.exactUserId,
        policy.requiredPermissions,
        JSON.stringify({
          reason: "application_authorization_revoked",
          applicationKey: application.applicationKey,
          origin: application.origin,
        }),
      ],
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

  private oidcConfiguration(application: WebApplicationConfig): Promise<oidc.Configuration> {
    let configuration = this.#oidcConfigurations.get(application.oidcClientId);
    if (!configuration) {
      configuration = oidc.discovery(
        new URL(this.issuer),
        application.oidcClientId,
        { client_secret: application.oidcClientSecret },
        oidc.ClientSecretPost(application.oidcClientSecret),
      );
      this.#oidcConfigurations.set(application.oidcClientId, configuration);
    }
    return configuration;
  }
}
