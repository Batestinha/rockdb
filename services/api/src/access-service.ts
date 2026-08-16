import type { AccessDecision, LaunchableApplication } from "@topomare/contracts";
import type { DatabasePool } from "./database.js";

interface AccessRow {
  id: string;
  effect: "ALLOW" | "DENY";
}

export class AccessService {
  constructor(private readonly pool: DatabasePool) {}

  async check(input: {
    userId: string;
    applicationKey: string;
    permissionKey: string;
    resourceType?: string;
    resourceId?: string;
  }): Promise<AccessDecision> {
    const application = await this.pool.query<{ enabled: boolean; status: string }>(
      `
        SELECT applications.enabled, users.status
        FROM iam.users AS users
        CROSS JOIN iam.applications AS applications
        WHERE users.id = $1 AND applications.key = $2
      `,
      [input.userId, input.applicationKey],
    );
    const subject = application.rows[0];
    if (!subject || subject.status !== "ACTIVE") {
      return { allowed: false, reason: "ACCOUNT_INACTIVE", matchingGrantIds: [] };
    }
    if (!subject.enabled) {
      return { allowed: false, reason: "SERVICE_DISABLED", matchingGrantIds: [] };
    }

    const resourceType = input.resourceType ?? null;
    const resourceId = input.resourceId ?? null;
    if ((resourceType === null) !== (resourceId === null)) {
      throw new Error("resourceType and resourceId must be provided together");
    }

    const result = await this.pool.query<AccessRow>(
      `
        WITH effective_principals AS (
          SELECT $1::uuid AS id
          UNION
          SELECT memberships.group_id
          FROM iam.group_memberships AS memberships
          WHERE memberships.user_id = $1
        ), matching_role_grants AS (
          SELECT grants.id::text, grants.effect
          FROM iam.role_grants AS grants
          JOIN effective_principals AS principals ON principals.id = grants.principal_id
          JOIN iam.roles AS roles ON roles.id = grants.role_id
          JOIN iam.role_permissions AS permissions ON permissions.role_id = roles.id
          WHERE roles.application_key = $2
            AND permissions.permission_key = $3
            AND (grants.expires_at IS NULL OR grants.expires_at > clock_timestamp())
            AND (
              ($4::text IS NULL AND grants.resource_type IS NULL)
              OR
              ($4::text IS NOT NULL AND (
                grants.resource_type IS NULL
                OR (grants.resource_type = $4 AND grants.resource_id = $5)
              ))
            )
        ), matching_overrides AS (
          SELECT overrides.id::text, overrides.effect
          FROM iam.permission_overrides AS overrides
          JOIN effective_principals AS principals ON principals.id = overrides.principal_id
          WHERE overrides.application_key = $2
            AND overrides.permission_key = $3
            AND (overrides.expires_at IS NULL OR overrides.expires_at > clock_timestamp())
            AND (
              ($4::text IS NULL AND overrides.resource_type IS NULL)
              OR
              ($4::text IS NOT NULL AND (
                overrides.resource_type IS NULL
                OR (overrides.resource_type = $4 AND overrides.resource_id = $5)
              ))
            )
        )
        SELECT id, effect FROM matching_role_grants
        UNION ALL
        SELECT id, effect FROM matching_overrides
      `,
      [input.userId, input.applicationKey, input.permissionKey, resourceType, resourceId],
    );

    const denied = result.rows.filter((row) => row.effect === "DENY");
    if (denied.length > 0) {
      return {
        allowed: false,
        reason: "EXPLICIT_DENY",
        matchingGrantIds: denied.map((row) => row.id),
      };
    }
    const allowed = result.rows.filter((row) => row.effect === "ALLOW");
    if (allowed.length > 0) {
      return {
        allowed: true,
        reason: "ALLOWED",
        matchingGrantIds: allowed.map((row) => row.id),
      };
    }
    return { allowed: false, reason: "DEFAULT_DENY", matchingGrantIds: [] };
  }

  async launchableApplications(userId: string): Promise<LaunchableApplication[]> {
    const applications = await this.pool.query<{
      key: string;
      label: string;
      launch_url: string;
      sort_order: number;
      auto_redirect_eligible: boolean;
    }>(
      `
        SELECT key, label, launch_url, sort_order, auto_redirect_eligible
        FROM iam.applications
        WHERE enabled = true AND launch_url IS NOT NULL
        ORDER BY sort_order, key
      `,
    );

    const launchable: LaunchableApplication[] = [];
    for (const application of applications.rows) {
      const decision = await this.check({
        userId,
        applicationKey: application.key,
        permissionKey: "app.launch",
      });
      if (decision.allowed) {
        launchable.push({
          key: application.key,
          label: application.label,
          launchUrl: application.launch_url,
          sortOrder: application.sort_order,
          autoRedirectEligible: application.auto_redirect_eligible,
        });
      }
    }
    return launchable;
  }
}

