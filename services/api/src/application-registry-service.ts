import { createHash } from "node:crypto";
import {
  ApplicationRegistryReconciliationResultV1Schema,
  ApplicationRegistryV1Schema,
  canonicalJson,
  type ApplicationRegistryEntryV1,
  type ApplicationRegistryReconciliationResultV1,
} from "@topomare/contracts";
import { z } from "zod";
import type { DatabasePool } from "./database.js";

const RECONCILER_ACTOR = "topomare-application-registry-reconciler";

const ApplicationRowSchema = z
  .object({
    key: z.string().min(1),
    label: z.string(),
    launch_url: z.string().nullable(),
    enabled: z.boolean(),
    auto_redirect_eligible: z.boolean(),
    sort_order: z.number().int(),
  })
  .strict();

const AuditRowSchema = z
  .object({ audit_event_id: z.string().regex(/^[1-9][0-9]*$/u) })
  .strict();

interface RegistryState {
  label: string;
  launchUrl: string | null;
  enabled: boolean;
  autoRedirectEligible: boolean;
  sortOrder: number;
}

interface RegistryChange {
  key: string;
  before: RegistryState;
  after: RegistryState;
}

export class ApplicationRegistryReconciliationError extends Error {
  constructor(
    readonly code:
      | "application_missing"
      | "application_undeclared"
      | "application_update_failed"
      | "audit_write_failed",
    message: string,
  ) {
    super(message);
  }
}

function declaredState(application: ApplicationRegistryEntryV1): RegistryState {
  return {
    label: application.label,
    launchUrl: application.launchUrl,
    enabled: application.enabled,
    autoRedirectEligible: application.autoRedirectEligible,
    sortOrder: application.sortOrder,
  };
}

function storedState(row: z.infer<typeof ApplicationRowSchema>): RegistryState {
  return {
    label: row.label,
    launchUrl: row.launch_url,
    enabled: row.enabled,
    autoRedirectEligible: row.auto_redirect_eligible,
    sortOrder: row.sort_order,
  };
}

function statesEqual(left: RegistryState, right: RegistryState): boolean {
  return (
    left.label === right.label &&
    left.launchUrl === right.launchUrl &&
    left.enabled === right.enabled &&
    left.autoRedirectEligible === right.autoRedirectEligible &&
    left.sortOrder === right.sortOrder
  );
}

function registryDigest(registry: {
  schemaVersion: 1;
  applications: ApplicationRegistryEntryV1[];
}): string {
  return createHash("sha256").update(canonicalJson(registry)).digest("hex");
}

export class ApplicationRegistryService {
  constructor(private readonly pool: Pick<DatabasePool, "connect">) {}

  async reconcile(input: unknown): Promise<ApplicationRegistryReconciliationResultV1> {
    const parsed = ApplicationRegistryV1Schema.parse(input);
    const registry = {
      schemaVersion: parsed.schemaVersion,
      applications: [...parsed.applications].sort((left, right) =>
        left.key < right.key ? -1 : left.key > right.key ? 1 : 0,
      ),
    };
    const registrySha256 = registryDigest(registry);
    const client = await this.pool.connect();
    let transactionStarted = false;

    try {
      await client.query("BEGIN");
      transactionStarted = true;
      const stored = await client.query(
        `
          SELECT key, label, launch_url, enabled, auto_redirect_eligible, sort_order
          FROM iam.applications
          ORDER BY key
          FOR UPDATE
        `,
      );
      const storedApplications = new Map(
        z.array(ApplicationRowSchema).parse(stored.rows).map((row) => [row.key, row]),
      );
      const missingKeys = registry.applications
        .map((application) => application.key)
        .filter((key) => !storedApplications.has(key));
      if (missingKeys.length > 0) {
        throw new ApplicationRegistryReconciliationError(
          "application_missing",
          `declared IAM applications are absent from the migrated schema: ${missingKeys.join(", ")}`,
        );
      }
      const declaredKeys = new Set(
        registry.applications.map((application) => application.key),
      );
      const undeclaredKeys = [...storedApplications.keys()].filter(
        (key) => !declaredKeys.has(key),
      );
      if (undeclaredKeys.length > 0) {
        throw new ApplicationRegistryReconciliationError(
          "application_undeclared",
          `migrated IAM applications are absent from the declaration: ${undeclaredKeys.join(", ")}`,
        );
      }

      const changes: RegistryChange[] = [];
      const unchangedApplicationKeys: string[] = [];
      for (const application of registry.applications) {
        const currentRow = storedApplications.get(application.key);
        if (!currentRow) {
          throw new ApplicationRegistryReconciliationError(
            "application_missing",
            `declared IAM application ${application.key} is absent from the migrated schema`,
          );
        }
        const before = storedState(currentRow);
        const after = declaredState(application);
        if (statesEqual(before, after)) {
          unchangedApplicationKeys.push(application.key);
          continue;
        }

        const update = await client.query(
          `
            UPDATE iam.applications
            SET label = $2,
                launch_url = $3,
                enabled = $4,
                auto_redirect_eligible = $5,
                sort_order = $6
            WHERE key = $1
          `,
          [
            application.key,
            application.label,
            application.launchUrl,
            application.enabled,
            application.autoRedirectEligible,
            application.sortOrder,
          ],
        );
        if (update.rowCount !== 1) {
          throw new ApplicationRegistryReconciliationError(
            "application_update_failed",
            `IAM application ${application.key} was not updated exactly once`,
          );
        }
        changes.push({ key: application.key, before, after });
      }

      const changedApplicationKeys = changes.map((change) => change.key);
      const auditDetail = {
        schemaVersion: 1,
        registrySha256,
        changedApplicationKeys,
        unchangedApplicationKeys,
        changes,
      };
      const audit = await client.query(
        `
          INSERT INTO audit.events (
            actor_service, action, target_type, target_id, detail
          ) VALUES (
            $1,
            'iam.application_registry.reconciled',
            'iam.application_registry',
            $2,
            $3::jsonb
          )
          RETURNING id::text AS audit_event_id
        `,
        [RECONCILER_ACTOR, registrySha256, canonicalJson(auditDetail)],
      );
      const auditRows = z.tuple([AuditRowSchema]).safeParse(audit.rows);
      if (!auditRows.success) {
        throw new ApplicationRegistryReconciliationError(
          "audit_write_failed",
          "application registry reconciliation did not create exactly one audit event",
        );
      }

      const result = ApplicationRegistryReconciliationResultV1Schema.parse({
        schemaVersion: 1,
        registrySha256,
        changedApplicationKeys,
        unchangedApplicationKeys,
        auditEventId: auditRows.data[0].audit_event_id,
      });
      await client.query("COMMIT");
      return result;
    } catch (error) {
      if (transactionStarted) {
        await client.query("ROLLBACK");
      }
      throw error;
    } finally {
      client.release();
    }
  }
}
