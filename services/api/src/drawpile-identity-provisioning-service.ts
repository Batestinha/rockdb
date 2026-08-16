import { UuidSchema } from "@topomare/contracts";
import type { PoolClient } from "pg";
import type { DatabasePool } from "./database.js";

interface EligibleIdentityRow {
  user_id: string;
  alias: string | null;
}

interface ProvisionerAuthorizationRow {
  active: boolean;
  application_enabled: boolean;
  allowed: boolean;
  denied: boolean;
}

export interface DrawpileIdentityProvisioningReport {
  eligibleCount: number;
  existingCount: number;
  created: Array<{ userId: string; alias: string }>;
  missingUserIds: string[];
}

export class DrawpileIdentityProvisioningError extends Error {}

export class DrawpileIdentityProvisioningService {
  constructor(private readonly pool: DatabasePool) {}

  async inspect(): Promise<DrawpileIdentityProvisioningReport> {
    const result = await this.pool.query<EligibleIdentityRow>(this.eligibleIdentitySql());
    return this.report(result.rows, []);
  }

  async assertComplete(): Promise<DrawpileIdentityProvisioningReport> {
    const report = await this.inspect();
    if (report.missingUserIds.length > 0) {
      throw new DrawpileIdentityProvisioningError(
        `${report.missingUserIds.length} eligible Drawpile identities are not provisioned`,
      );
    }
    return report;
  }

  async provisionEligible(provisionerUserIdInput: string): Promise<DrawpileIdentityProvisioningReport> {
    const provisionerUserId = UuidSchema.parse(provisionerUserIdInput);
    const client = await this.pool.connect();
    let transactionOpen = false;
    try {
      await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      transactionOpen = true;
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('rockdev.drawpile-identity-provisioning.v1', 0))",
      );
      await this.requireAuthorizedProvisioner(client, provisionerUserId);

      const before = await client.query<EligibleIdentityRow>(this.eligibleIdentitySql());
      const created: Array<{ userId: string; alias: string }> = [];
      for (const row of before.rows) {
        if (row.alias !== null) continue;
        const provisioned = await client.query<{ alias: string }>(
          "SELECT rockdev.provision_drawpile_identity_alias($1::uuid, $2::uuid) AS alias",
          [row.user_id, provisionerUserId],
        );
        const alias = provisioned.rows[0]?.alias;
        if (!alias) {
          throw new DrawpileIdentityProvisioningError(
            `Drawpile identity provisioning returned no alias for ${row.user_id}`,
          );
        }
        created.push({ userId: row.user_id, alias });
      }

      const after = await client.query<EligibleIdentityRow>(this.eligibleIdentitySql());
      const report = this.report(after.rows, created);
      if (report.missingUserIds.length > 0) {
        throw new DrawpileIdentityProvisioningError(
          "Drawpile identity provisioning did not close every eligible-user gap",
        );
      }
      await client.query(
        `
          INSERT INTO audit.events (
            actor_user_id, action, target_type, target_id, detail
          ) VALUES (
            $1,
            'drawpile.identity.provisioning_batch',
            'drawpile.identity_set',
            'eligible-rockdev-editors',
            $2::jsonb
          )
        `,
        [
          provisionerUserId,
          JSON.stringify({
            method: "SEQUENCE_V1",
            eligibleCount: report.eligibleCount,
            existingCount: report.existingCount,
            createdCount: report.created.length,
          }),
        ],
      );
      await client.query("COMMIT");
      transactionOpen = false;
      return report;
    } catch (error) {
      if (transactionOpen) await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  private async requireAuthorizedProvisioner(client: PoolClient, userId: string): Promise<void> {
    const result = await client.query<ProvisionerAuthorizationRow>(
      `
        WITH effective_principals AS (
          SELECT $1::uuid AS id
          UNION
          SELECT membership.group_id
          FROM iam.group_memberships AS membership
          WHERE membership.user_id = $1::uuid
        ), effects AS (
          SELECT grant_row.effect
          FROM iam.role_grants AS grant_row
          JOIN effective_principals AS principal ON principal.id = grant_row.principal_id
          JOIN iam.roles AS role_row ON role_row.id = grant_row.role_id
          JOIN iam.role_permissions AS permission_row ON permission_row.role_id = role_row.id
          WHERE role_row.application_key = 'rockdev'
            AND permission_row.permission_key = 'rockdev.admin'
            AND grant_row.resource_type IS NULL
            AND (grant_row.expires_at IS NULL OR grant_row.expires_at > clock_timestamp())
          UNION ALL
          SELECT override_row.effect
          FROM iam.permission_overrides AS override_row
          JOIN effective_principals AS principal ON principal.id = override_row.principal_id
          WHERE override_row.application_key = 'rockdev'
            AND override_row.permission_key = 'rockdev.admin'
            AND override_row.resource_type IS NULL
            AND (override_row.expires_at IS NULL OR override_row.expires_at > clock_timestamp())
        )
        SELECT user_row.status = 'ACTIVE' AS active,
               application.enabled AS application_enabled,
               coalesce(bool_or(effects.effect = 'ALLOW'), false) AS allowed,
               coalesce(bool_or(effects.effect = 'DENY'), false) AS denied
        FROM iam.users AS user_row
        CROSS JOIN iam.applications AS application
        LEFT JOIN effects ON true
        WHERE user_row.id = $1::uuid AND application.key = 'rockdev'
        GROUP BY user_row.status, application.enabled
      `,
      [userId],
    );
    const authorization = result.rows[0];
    if (!authorization?.active) {
      throw new DrawpileIdentityProvisioningError(
        "Drawpile identity provisioner must be an active Topomare user",
      );
    }
    if (!authorization.application_enabled) {
      throw new DrawpileIdentityProvisioningError(
        "Rockdev must be enabled before provisioning Drawpile identities",
      );
    }
    if (authorization.denied || !authorization.allowed) {
      throw new DrawpileIdentityProvisioningError(
        "Drawpile identity provisioner lacks effective rockdev.admin permission",
      );
    }
  }

  private report(
    rows: EligibleIdentityRow[],
    created: Array<{ userId: string; alias: string }>,
  ): DrawpileIdentityProvisioningReport {
    const missingUserIds = rows.filter((row) => row.alias === null).map((row) => row.user_id);
    return {
      eligibleCount: rows.length,
      existingCount: rows.length - missingUserIds.length - created.length,
      created: [...created].sort((left, right) =>
        left.userId < right.userId ? -1 : left.userId > right.userId ? 1 : 0,
      ),
      missingUserIds,
    };
  }

  private eligibleIdentitySql(): string {
    return `
      WITH effective_principals AS (
        SELECT users.id AS user_id, users.id AS principal_id
        FROM iam.users AS users
        WHERE users.status = 'ACTIVE'
        UNION ALL
        SELECT memberships.user_id, memberships.group_id
        FROM iam.group_memberships AS memberships
        JOIN iam.users AS users ON users.id = memberships.user_id
        WHERE users.status = 'ACTIVE'
      ), effects AS (
        SELECT principals.user_id, permissions.permission_key, grants.effect
        FROM effective_principals AS principals
        JOIN iam.role_grants AS grants ON grants.principal_id = principals.principal_id
        JOIN iam.roles AS roles ON roles.id = grants.role_id
        JOIN iam.role_permissions AS permissions ON permissions.role_id = roles.id
        WHERE roles.application_key = 'rockdev'
          AND permissions.permission_key IN ('app.launch', 'rockdev.topo.draw')
          AND grants.resource_type IS NULL
          AND (grants.expires_at IS NULL OR grants.expires_at > clock_timestamp())
        UNION ALL
        SELECT principals.user_id, overrides.permission_key, overrides.effect
        FROM effective_principals AS principals
        JOIN iam.permission_overrides AS overrides
          ON overrides.principal_id = principals.principal_id
        WHERE overrides.application_key = 'rockdev'
          AND overrides.permission_key IN ('app.launch', 'rockdev.topo.draw')
          AND overrides.resource_type IS NULL
          AND (overrides.expires_at IS NULL OR overrides.expires_at > clock_timestamp())
      ), eligible AS (
        SELECT users.id
        FROM iam.users AS users
        JOIN iam.applications AS application
          ON application.key = 'rockdev' AND application.enabled
        LEFT JOIN effects ON effects.user_id = users.id
        WHERE users.status = 'ACTIVE'
        GROUP BY users.id
        HAVING coalesce(
          bool_or(effects.effect = 'ALLOW') FILTER (
            WHERE effects.permission_key = 'app.launch'
          ),
          false
        )
          AND NOT coalesce(
            bool_or(effects.effect = 'DENY') FILTER (
              WHERE effects.permission_key = 'app.launch'
            ),
            false
          )
          AND coalesce(
            bool_or(effects.effect = 'ALLOW') FILTER (
              WHERE effects.permission_key = 'rockdev.topo.draw'
            ),
            false
          )
          AND NOT coalesce(
            bool_or(effects.effect = 'DENY') FILTER (
              WHERE effects.permission_key = 'rockdev.topo.draw'
            ),
            false
          )
      )
      SELECT eligible.id::text AS user_id, aliases.alias
      FROM eligible
      LEFT JOIN rockdev.drawpile_identity_aliases AS aliases ON aliases.user_id = eligible.id
      ORDER BY eligible.id::text
    `;
  }
}
