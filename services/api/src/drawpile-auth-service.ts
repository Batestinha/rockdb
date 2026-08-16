import { createHash, createPrivateKey, createPublicKey, sign, type KeyObject } from "node:crypto";
import {
  canonicalJson,
  DrawpileExternalAuthContractSchema,
  DrawpileIdentityResponseSchema,
  DrawpileExternalAuthRequestSchema,
  type DrawpileExternalAuthContract,
  type DrawpileIdentityResponse,
  type DrawpileExternalAuthResponse,
  DrawpileGroupSchema,
  DrawpileKeyIdSchema,
  UuidSchema,
  type DrawpileExternalAuthRequest,
} from "@topomare/contracts";
import type { PoolClient } from "pg";
import type { DatabasePool } from "./database.js";

export { DrawpileExternalAuthRequestSchema };
export type { DrawpileExternalAuthRequest };

export type { DrawpileExternalAuthResponse };

export class DrawpileExternalAuthError extends Error {
  constructor(
    readonly code: "invalid_request" | "access_denied" | "signing_failed",
    message: string,
  ) {
    super(message);
  }
}

interface SubjectAccessRow {
  status: string;
  application_enabled: boolean;
  drawpile_alias: string | null;
  launch_denied: boolean;
  launch_allowed: boolean;
  topo_denied: boolean;
  topo_allowed: boolean;
}

type DrawpileAuditStatus =
  | DrawpileExternalAuthResponse["status"]
  | "invalid"
  | "signing_failed";

export class DrawpileTokenSigner {
  readonly #privateKey: KeyObject;
  readonly publicKeySha256: string;

  constructor(
    privateKey: string | Buffer | KeyObject,
    readonly keyId: string,
  ) {
    if (typeof privateKey === "string" || Buffer.isBuffer(privateKey)) {
      this.#privateKey = createPrivateKey(privateKey);
    } else {
      this.#privateKey = privateKey;
    }
    if (this.#privateKey.type !== "private" || this.#privateKey.asymmetricKeyType !== "ed25519") {
      throw new Error("Drawpile token signing key must be an Ed25519 private key");
    }
    DrawpileKeyIdSchema.parse(keyId);
    const publicJwk = createPublicKey(this.#privateKey).export({ format: "jwk" });
    if (typeof publicJwk.x !== "string") {
      throw new Error("Drawpile Ed25519 public key export did not contain key material");
    }
    const rawPublicKey = Buffer.from(publicJwk.x, "base64url");
    if (rawPublicKey.length !== 32) {
      throw new Error("Drawpile Ed25519 public key must contain 32 raw bytes");
    }
    this.publicKeySha256 = createHash("sha256").update(rawPublicKey).digest("hex");
  }

  sign(input: {
    userId: string;
    username: string;
    nonce: string;
    group: string;
    issuedAt: number;
  }): string {
    const payload = canonicalJson({
      flags: ["WEB"],
      group: input.group,
      iat: input.issuedAt,
      nonce: input.nonce,
      uid: input.userId,
      username: input.username,
    });
    const encodedPayload = Buffer.from(payload, "utf8").toString("base64");
    const signedContent = `1.${encodedPayload}`;
    const signature = sign(null, Buffer.from(signedContent, "utf8"), this.#privateKey);
    return `${signedContent}.${signature.toString("base64")}`;
  }
}

export class DrawpileExternalAuthService {
  readonly #group: string;

  constructor(
    private readonly pool: DatabasePool,
    private readonly signer: DrawpileTokenSigner,
    private readonly configuration: { group: string; origin: string },
    private readonly now: () => number = () => Date.now(),
  ) {
    this.#group = DrawpileGroupSchema.parse(configuration.group);
    const origin = new URL(configuration.origin);
    if (origin.origin !== configuration.origin) {
      throw new Error("Drawpile external-auth origin must be canonical");
    }
  }

  publicContract(): DrawpileExternalAuthContract {
    return DrawpileExternalAuthContractSchema.parse({
      schemaVersion: 1,
      service: "topomare-drawpile-extauth",
      route: "/v1/drawpile/auth",
      origin: this.configuration.origin,
      group: this.#group,
      keyId: this.signer.keyId,
      publicKeySha256: this.signer.publicKeySha256,
      credentialMode: "same-origin-session",
      csrfProtected: true,
      tokenVersion: 1,
      tokenFlags: ["WEB"],
      requestFields: ["username", "nonce", "group"],
    });
  }

  async identity(userIdInput: string): Promise<DrawpileIdentityResponse> {
    const userId = UuidSchema.parse(userIdInput);
    const client = await this.pool.connect();
    let transactionOpen = false;
    try {
      await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      transactionOpen = true;
      const access = await this.resolveAccess(client, userId);
      if (!access) {
        throw new DrawpileExternalAuthError(
          "access_denied",
          "Drawpile authentication subject does not exist",
        );
      }
      const denialReason = this.accessDenialReason(access);
      if (denialReason) {
        await this.recordIdentityDenial(client, userId, denialReason);
        await client.query("COMMIT");
        transactionOpen = false;
        throw new DrawpileExternalAuthError(
          "access_denied",
          "Drawpile identity is unavailable for this Topomare account",
        );
      }
      if (!access.drawpile_alias) {
        await this.recordIdentityDenial(client, userId, "IDENTITY_ALIAS_MISSING");
        await client.query("COMMIT");
        transactionOpen = false;
        throw new DrawpileExternalAuthError(
          "access_denied",
          "Drawpile identity has not been explicitly provisioned",
        );
      }
      await client.query("COMMIT");
      transactionOpen = false;
      return DrawpileIdentityResponseSchema.parse({ username: access.drawpile_alias });
    } catch (error) {
      if (transactionOpen) await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async authenticate(
    userIdInput: string,
    requestInput: unknown,
  ): Promise<DrawpileExternalAuthResponse> {
    const userId = UuidSchema.parse(userIdInput);
    const parsedRequest = DrawpileExternalAuthRequestSchema.safeParse(requestInput);

    const client = await this.pool.connect();
    let transactionOpen = false;
    try {
      await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      transactionOpen = true;
      const access = await this.resolveAccess(client, userId);
      if (!access) {
        throw new DrawpileExternalAuthError(
          "invalid_request",
          "Drawpile authentication subject does not exist",
        );
      }
      if (!parsedRequest.success) {
        await this.recordDecision(client, userId, "invalid", "INVALID_REQUEST_SCHEMA");
        await client.query("COMMIT");
        transactionOpen = false;
        throw new DrawpileExternalAuthError(
          "invalid_request",
          "Drawpile authentication request does not match the pinned protocol",
        );
      }
      const request = parsedRequest.data;
      const identityMatches =
        request.group === this.#group && request.username === access.drawpile_alias;
      if (!identityMatches) {
        await this.recordDecision(client, userId, "invalid", "IDENTITY_OR_GROUP_MISMATCH");
        await client.query("COMMIT");
        transactionOpen = false;
        throw new DrawpileExternalAuthError(
          "invalid_request",
          "Drawpile authentication identity or group does not match the current session",
        );
      }
      if (access.status !== "ACTIVE") {
        await this.recordDecision(client, userId, "banned", "ACCOUNT_INACTIVE");
        await client.query("COMMIT");
        transactionOpen = false;
        return { status: "banned" };
      }
      if (!access.application_enabled) {
        await this.recordDecision(client, userId, "outgroup", "SERVICE_DISABLED");
        await client.query("COMMIT");
        transactionOpen = false;
        return { status: "outgroup", ingroup: this.#group };
      }
      if (access.launch_denied || !access.launch_allowed) {
        await this.recordDecision(
          client,
          userId,
          "outgroup",
          access.launch_denied ? "APPLICATION_LAUNCH_DENIED" : "APPLICATION_LAUNCH_NOT_GRANTED",
        );
        await client.query("COMMIT");
        transactionOpen = false;
        return { status: "outgroup", ingroup: this.#group };
      }
      if (access.topo_denied || !access.topo_allowed) {
        await this.recordDecision(
          client,
          userId,
          "outgroup",
          access.topo_denied ? "EXPLICIT_DENY" : "DEFAULT_DENY",
        );
        await client.query("COMMIT");
        transactionOpen = false;
        return { status: "outgroup", ingroup: this.#group };
      }

      let token: string;
      try {
        token = this.signer.sign({
          userId,
          username: request.username,
          nonce: request.nonce,
          group: request.group,
          issuedAt: Math.floor(this.now() / 1_000),
        });
      } catch {
        await this.recordDecision(client, userId, "signing_failed", "SIGNING_FAILED");
        await client.query("COMMIT");
        transactionOpen = false;
        throw new DrawpileExternalAuthError("signing_failed", "Drawpile login token signing failed");
      }
      await this.recordDecision(client, userId, "auth", "ALLOWED");
      await client.query("COMMIT");
      transactionOpen = false;
      return { status: "auth", token };
    } catch (error) {
      if (transactionOpen) await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  private async resolveAccess(
    client: PoolClient,
    userId: string,
  ): Promise<SubjectAccessRow | undefined> {
    const result = await client.query<SubjectAccessRow>(
      `
        WITH subject AS (
          SELECT users.status,
                 applications.enabled AS application_enabled,
                 aliases.alias AS drawpile_alias
          FROM iam.users AS users
          CROSS JOIN iam.applications AS applications
          LEFT JOIN rockdev.drawpile_identity_aliases AS aliases
            ON aliases.user_id = users.id
          WHERE users.id = $1 AND applications.key = 'rockdev'
        ), effective_principals AS (
          SELECT $1::uuid AS id
          UNION
          SELECT memberships.group_id
          FROM iam.group_memberships AS memberships
          WHERE memberships.user_id = $1
        ), effects AS (
          SELECT permissions.permission_key, grants.effect
          FROM iam.role_grants AS grants
          JOIN effective_principals AS principals ON principals.id = grants.principal_id
          JOIN iam.roles AS roles ON roles.id = grants.role_id
          JOIN iam.role_permissions AS permissions ON permissions.role_id = roles.id
          WHERE roles.application_key = 'rockdev'
            AND permissions.permission_key IN ('app.launch', 'rockdev.topo.draw')
            AND grants.resource_type IS NULL
            AND (grants.expires_at IS NULL OR grants.expires_at > clock_timestamp())
          UNION ALL
          SELECT overrides.permission_key, overrides.effect
          FROM iam.permission_overrides AS overrides
          JOIN effective_principals AS principals ON principals.id = overrides.principal_id
          WHERE overrides.application_key = 'rockdev'
            AND overrides.permission_key IN ('app.launch', 'rockdev.topo.draw')
            AND overrides.resource_type IS NULL
            AND (overrides.expires_at IS NULL OR overrides.expires_at > clock_timestamp())
        )
        SELECT subject.status,
               subject.application_enabled,
               subject.drawpile_alias,
               coalesce(
                 bool_or(effects.effect = 'DENY') FILTER (
                   WHERE effects.permission_key = 'app.launch'
                 ),
                 false
               ) AS launch_denied,
               coalesce(
                 bool_or(effects.effect = 'ALLOW') FILTER (
                   WHERE effects.permission_key = 'app.launch'
                 ),
                 false
               ) AS launch_allowed,
               coalesce(
                 bool_or(effects.effect = 'DENY') FILTER (
                   WHERE effects.permission_key = 'rockdev.topo.draw'
                 ),
                 false
               ) AS topo_denied,
               coalesce(
                 bool_or(effects.effect = 'ALLOW') FILTER (
                   WHERE effects.permission_key = 'rockdev.topo.draw'
                 ),
                 false
               ) AS topo_allowed
        FROM subject
        LEFT JOIN effects ON true
        GROUP BY subject.status, subject.application_enabled, subject.drawpile_alias
      `,
      [userId],
    );
    return result.rows[0];
  }

  private accessDenialReason(access: SubjectAccessRow): string | undefined {
    if (access.status !== "ACTIVE") return "ACCOUNT_INACTIVE";
    if (!access.application_enabled) return "SERVICE_DISABLED";
    if (access.launch_denied) return "APPLICATION_LAUNCH_DENIED";
    if (!access.launch_allowed) return "APPLICATION_LAUNCH_NOT_GRANTED";
    if (access.topo_denied) return "EXPLICIT_DENY";
    if (!access.topo_allowed) return "DEFAULT_DENY";
    return undefined;
  }

  private async recordDecision(
    client: PoolClient,
    userId: string,
    status: DrawpileAuditStatus,
    reason: string,
  ): Promise<void> {
    await client.query(
      `
        INSERT INTO audit.events (actor_user_id, action, target_type, target_id, detail)
        VALUES ($1::uuid, $2, 'drawpile.identity', $1::uuid::text, $3::jsonb)
      `,
      [
        userId,
        status === "auth" ? "drawpile.external_auth.issued" : "drawpile.external_auth.denied",
        JSON.stringify({ status, reason, group: this.#group, keyId: this.signer.keyId }),
      ],
    );
  }

  private async recordIdentityDenial(
    client: PoolClient,
    userId: string,
    reason: string,
  ): Promise<void> {
    await client.query(
      `
        INSERT INTO audit.events (actor_user_id, action, target_type, target_id, detail)
        VALUES (
          $1::uuid,
          'drawpile.identity.access_denied',
          'drawpile.identity',
          $1::uuid::text,
          $2::jsonb
        )
      `,
      [
        userId,
        JSON.stringify({
          phase: "IDENTITY_PREFLIGHT",
          reason,
          group: this.#group,
        }),
      ],
    );
  }
}
