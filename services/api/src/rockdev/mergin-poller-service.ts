import { createHash, randomUUID } from "node:crypto";
import { canonicalJson, NonEmptyIdentifierSchema, UuidSchema } from "@topomare/contracts";
import type { PoolClient } from "pg";
import type { DatabasePool } from "../database.js";
import { MerginCeAdapterError } from "./mergin-ce-2025-7-3-adapter.js";
import { MerginCeHttpTransportError } from "./mergin-ce-2025-7-3-http-transport.js";
import {
  MerginReconciliationError,
  type MerginReconciliationResult,
} from "./mergin-reconciliation-service.js";

const POLLER_SERVICE_VERSION = "mergin-poller-v1";
const WORKER_INSTANCE_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/u;

interface ProjectIdRow {
  id: string;
}

interface CursorRow {
  next_version: string;
}

interface LockRow {
  acquired: boolean;
}

interface AttemptRow {
  id: string;
  finalized_at: Date | null;
  outcome:
    | "UP_TO_DATE"
    | "REPLAYED"
    | "APPLIED"
    | "APPLIED_WITH_QUARANTINE"
    | "FAILED"
    | null;
}

interface PriorAttemptRow {
  outcome: AttemptRow["outcome"];
  consecutive_failure_count: number;
}

interface UnfinishedAttemptRow {
  id: string;
  requested_version: string;
  batch_id: string | null;
  batch_outcome: "APPLIED" | "APPLIED_WITH_QUARANTINE" | null;
  change_count: number | null;
  applied_count: number | null;
  quarantined_count: number | null;
}

export interface MerginReconciler {
  reconcileNext(projectId: string): Promise<MerginReconciliationResult>;
}

export interface MerginPollerOptions {
  providerNamespace: string;
  workerInstanceId: string;
  maxProjectsPerCycle?: number;
  maxVersionsPerProject?: number;
  failureBackoffBaseMs?: number;
  failureBackoffMaxMs?: number;
}

export interface MerginPollProjectResult {
  projectId: string;
  status:
    | "UP_TO_DATE"
    | "FAILED"
    | "LIMIT_REACHED"
    | "SKIPPED_LOCKED";
  finalizedAttempts: number;
}

export interface MerginPollCycleResult {
  cycleId: string;
  selectedProjects: number;
  projectResults: MerginPollProjectResult[];
}

export class MerginPollerService {
  private readonly workerInstanceId: string;
  private readonly providerNamespace: string;
  private readonly maxProjectsPerCycle: number;
  private readonly maxVersionsPerProject: number;
  private readonly failureBackoffBaseMs: number;
  private readonly failureBackoffMaxMs: number;

  constructor(
    private readonly pool: DatabasePool,
    private readonly reconciler: MerginReconciler,
    options: MerginPollerOptions,
  ) {
    this.providerNamespace = NonEmptyIdentifierSchema.parse(options.providerNamespace);
    if (!WORKER_INSTANCE_PATTERN.test(options.workerInstanceId)) {
      throw new TypeError("workerInstanceId must be a stable lowercase service identifier");
    }
    this.workerInstanceId = options.workerInstanceId;
    this.maxProjectsPerCycle = boundedInteger(
      options.maxProjectsPerCycle,
      100,
      1,
      1_000,
      "maxProjectsPerCycle",
    );
    this.maxVersionsPerProject = boundedInteger(
      options.maxVersionsPerProject,
      25,
      1,
      1_000,
      "maxVersionsPerProject",
    );
    this.failureBackoffBaseMs = boundedInteger(
      options.failureBackoffBaseMs,
      30_000,
      1,
      86_400_000,
      "failureBackoffBaseMs",
    );
    this.failureBackoffMaxMs = boundedInteger(
      options.failureBackoffMaxMs,
      3_600_000,
      1,
      86_400_000,
      "failureBackoffMaxMs",
    );
    if (this.failureBackoffBaseMs > this.failureBackoffMaxMs) {
      throw new TypeError("failureBackoffBaseMs cannot exceed failureBackoffMaxMs");
    }
  }

  async runCycle(cycleIdInput: string = randomUUID()): Promise<MerginPollCycleResult> {
    const cycleId = UuidSchema.parse(cycleIdInput);
    const projects = await this.pool.query<ProjectIdRow>(
      `
        SELECT project.id
        FROM rockdev.mergin_projects AS project
        LEFT JOIN LATERAL (
          SELECT attempt.outcome, attempt.retry_not_before, attempt.finalized_at
          FROM rockdev.mergin_poll_attempts AS attempt
          WHERE attempt.project_id = project.id
            AND attempt.finalized_at IS NOT NULL
          ORDER BY attempt.finalized_at DESC, attempt.id DESC
          LIMIT 1
        ) AS latest_attempt ON true
        WHERE project.enabled
          AND project.provider_namespace = $2
          AND (
            latest_attempt.outcome IS DISTINCT FROM 'FAILED'::rockdev.mergin_poll_outcome
            OR latest_attempt.retry_not_before <= clock_timestamp()
          )
        ORDER BY latest_attempt.finalized_at ASC NULLS FIRST, project.id
        LIMIT $1
      `,
      [this.maxProjectsPerCycle, this.providerNamespace],
    );

    const projectResults: MerginPollProjectResult[] = [];
    for (const project of projects.rows) {
      projectResults.push(await this.pollProject(cycleId, project.id));
    }
    return {
      cycleId,
      selectedProjects: projects.rows.length,
      projectResults,
    };
  }

  private async pollProject(cycleId: string, projectId: string): Promise<MerginPollProjectResult> {
    const lockClient = await this.pool.connect();
    let releaseWithError: Error | undefined;
    try {
      const lock = await lockClient.query<LockRow>(
        `SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS acquired`,
        [`topomare:rockdev:mergin-poll:${projectId}`],
      );
      if (lock.rows[0]?.acquired !== true) {
        return { projectId, status: "SKIPPED_LOCKED", finalizedAttempts: 0 };
      }

      const recovery = await this.recoverUnfinishedAttempts(projectId);
      if (recovery.failed) {
        return {
          projectId,
          status: "FAILED",
          finalizedAttempts: recovery.finalizedAttempts,
        };
      }
      let finalizedAttempts = recovery.finalizedAttempts;
      for (let ordinal = 0; ordinal < this.maxVersionsPerProject; ordinal += 1) {
        const requestedVersion = await this.readNextVersion(lockClient, projectId);
        const attempt = await this.beginAttempt(cycleId, projectId, requestedVersion);
        if (attempt.finalized_at !== null) {
          if (attempt.outcome === "FAILED") {
            return { projectId, status: "FAILED", finalizedAttempts };
          }
          if (attempt.outcome === "UP_TO_DATE") {
            return { projectId, status: "UP_TO_DATE", finalizedAttempts };
          }
          continue;
        }
        if (attempt.outcome !== null) {
          throw new Error("unfinalized Mergin poll attempt has an outcome");
        }

        let result: MerginReconciliationResult;
        try {
          result = await this.reconciler.reconcileNext(projectId);
        } catch (error) {
          await this.finalizeFailure(attempt.id, projectId, requestedVersion, error);
          finalizedAttempts += 1;
          return { projectId, status: "FAILED", finalizedAttempts };
        }

        if (result.projectId !== projectId || result.projectVersion !== requestedVersion) {
          const mismatch = new MerginReconciliationError(
            "poller_reconciliation_identity_mismatch",
            "reconciliation returned another project or version",
          );
          await this.finalizeFailure(attempt.id, projectId, requestedVersion, mismatch);
          finalizedAttempts += 1;
          return { projectId, status: "FAILED", finalizedAttempts };
        }
        await this.finalizeSuccess(attempt.id, result);
        finalizedAttempts += 1;
        if (result.status === "UP_TO_DATE") {
          return { projectId, status: "UP_TO_DATE", finalizedAttempts };
        }
      }
      return { projectId, status: "LIMIT_REACHED", finalizedAttempts };
    } catch (error) {
      releaseWithError = error instanceof Error ? error : new Error("Mergin project poll failed");
      throw error;
    } finally {
      try {
        await lockClient.query(
          `SELECT pg_advisory_unlock(hashtextextended($1, 0))`,
          [`topomare:rockdev:mergin-poll:${projectId}`],
        );
      } catch (error) {
        releaseWithError ??= error instanceof Error ? error : new Error("advisory unlock failed");
      }
      lockClient.release(releaseWithError);
    }
  }

  private async readNextVersion(client: PoolClient, projectId: string): Promise<number> {
    const result = await client.query<CursorRow>(
      `
        SELECT (last_reconciled_version + 1)::text AS next_version
        FROM rockdev.mergin_projects
        WHERE id = $1 AND enabled
      `,
      [projectId],
    );
    const value = Number(result.rows[0]?.next_version);
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new MerginReconciliationError(
        "project_not_pollable",
        "registered Mergin project has no valid next cursor",
      );
    }
    return value;
  }

  private async recoverUnfinishedAttempts(
    projectId: string,
  ): Promise<{ failed: boolean; finalizedAttempts: number }> {
    const result = await this.pool.query<UnfinishedAttemptRow>(
      `
        SELECT attempt.id,
               attempt.requested_version::text,
               batch.id AS batch_id,
               batch.outcome::text AS batch_outcome,
               batch.change_count,
               batch.applied_count,
               batch.quarantined_count
        FROM rockdev.mergin_poll_attempts AS attempt
        LEFT JOIN rockdev.intake_batches AS batch
          ON batch.project_id = attempt.project_id
         AND batch.project_version = attempt.requested_version
         AND batch.finalized_at IS NOT NULL
        WHERE attempt.project_id = $1 AND attempt.finalized_at IS NULL
        ORDER BY attempt.started_at, attempt.id
      `,
      [projectId],
    );

    let finalizedAttempts = 0;
    for (const attempt of result.rows) {
      const requestedVersion = Number(attempt.requested_version);
      if (!Number.isSafeInteger(requestedVersion) || requestedVersion < 0) {
        throw new Error("unfinished Mergin poll attempt has an invalid version");
      }
      if (
        attempt.batch_id &&
        attempt.batch_outcome &&
        attempt.change_count !== null &&
        attempt.applied_count !== null &&
        attempt.quarantined_count !== null
      ) {
        await this.finalizeSuccess(attempt.id, {
          status: attempt.batch_outcome,
          projectId,
          projectVersion: requestedVersion,
          batchId: attempt.batch_id,
          changeCount: attempt.change_count,
          appliedCount: attempt.applied_count,
          quarantinedCount: attempt.quarantined_count,
        });
        finalizedAttempts += 1;
        continue;
      }
      await this.finalizeFailure(
        attempt.id,
        projectId,
        requestedVersion,
        new MerginReconciliationError(
          "orphaned_poll_attempt",
          "an interrupted poll attempt had no finalized intake batch",
        ),
      );
      return { failed: true, finalizedAttempts: finalizedAttempts + 1 };
    }
    return { failed: false, finalizedAttempts };
  }

  private async beginAttempt(
    cycleId: string,
    projectId: string,
    requestedVersion: number,
  ): Promise<AttemptRow> {
    const attemptId = randomUUID();
    const inserted = await this.pool.query<AttemptRow>(
      `
        INSERT INTO rockdev.mergin_poll_attempts (
          id, cycle_id, project_id, requested_version, worker_instance_id
        ) VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (cycle_id, project_id, requested_version) DO NOTHING
        RETURNING id, finalized_at, outcome
      `,
      [attemptId, cycleId, projectId, requestedVersion, this.workerInstanceId],
    );
    const created = inserted.rows[0];
    if (created) return created;

    const existing = await this.pool.query<AttemptRow>(
      `
        SELECT id, finalized_at, outcome
        FROM rockdev.mergin_poll_attempts
        WHERE cycle_id = $1 AND project_id = $2 AND requested_version = $3
      `,
      [cycleId, projectId, requestedVersion],
    );
    const attempt = existing.rows[0];
    if (!attempt) throw new Error("Mergin poll attempt conflict has no durable row");
    if (attempt.finalized_at === null) {
      return { ...attempt, outcome: null };
    }
    return attempt;
  }

  private async finalizeSuccess(
    attemptId: string,
    result: MerginReconciliationResult,
  ): Promise<void> {
    const finalized = await this.pool.query(
      `
        UPDATE rockdev.mergin_poll_attempts
        SET finalized_at = clock_timestamp(),
            outcome = $2::rockdev.mergin_poll_outcome,
            intake_batch_id = $3,
            change_count = $4,
            applied_count = $5,
            quarantined_count = $6
        WHERE id = $1 AND finalized_at IS NULL
        RETURNING id
      `,
      [
        attemptId,
        result.status,
        result.batchId ?? null,
        result.changeCount,
        result.appliedCount,
        result.quarantinedCount,
      ],
    );
    if (finalized.rowCount !== 1) throw new Error("Mergin poll success was not finalized once");
  }

  private async finalizeFailure(
    attemptId: string,
    projectId: string,
    requestedVersion: number,
    error: unknown,
  ): Promise<void> {
    const classified = classifyFailure(error);
    const prior = await this.pool.query<PriorAttemptRow>(
      `
        SELECT outcome, consecutive_failure_count
        FROM rockdev.mergin_poll_attempts
        WHERE project_id = $1 AND finalized_at IS NOT NULL
        ORDER BY finalized_at DESC, id DESC
        LIMIT 1
      `,
      [projectId],
    );
    const previous = prior.rows[0];
    const consecutiveFailureCount =
      previous?.outcome === "FAILED" ? previous.consecutive_failure_count + 1 : 1;
    const delayMs = Math.min(
      this.failureBackoffMaxMs,
      this.failureBackoffBaseMs * 2 ** Math.min(consecutiveFailureCount - 1, 30),
    );
    const failureFingerprintSha256 = createHash("sha256")
      .update(
        canonicalJson({
          schemaVersion: 1,
          serviceVersion: POLLER_SERVICE_VERSION,
          projectId,
          requestedVersion,
          errorKind: classified.kind,
          errorCode: classified.code,
        }),
      )
      .digest("hex");
    const finalized = await this.pool.query(
      `
        UPDATE rockdev.mergin_poll_attempts
        SET finalized_at = clock_timestamp(),
            outcome = 'FAILED',
            error_kind = $2,
            error_code = $3,
            failure_fingerprint_sha256 = $4,
            consecutive_failure_count = $5,
            retry_not_before = clock_timestamp() + ($6 * interval '1 millisecond')
        WHERE id = $1 AND finalized_at IS NULL
        RETURNING id
      `,
      [
        attemptId,
        classified.kind,
        classified.code,
        failureFingerprintSha256,
        consecutiveFailureCount,
        delayMs,
      ],
    );
    if (finalized.rowCount !== 1) throw new Error("Mergin poll failure was not finalized once");
  }
}

function classifyFailure(error: unknown): { kind: string; code: string } {
  if (error instanceof MerginCeHttpTransportError) {
    return { kind: "MerginCeHttpTransportError", code: safeCode(error.code) };
  }
  if (error instanceof MerginCeAdapterError) {
    return { kind: "MerginCeAdapterError", code: safeCode(error.code) };
  }
  if (error instanceof MerginReconciliationError) {
    return { kind: "MerginReconciliationError", code: safeCode(error.code) };
  }
  return { kind: "UnexpectedError", code: "unexpected_error" };
}

function safeCode(value: string): string {
  return /^[a-z0-9][a-z0-9._-]{0,127}$/u.test(value) ? value : "invalid_error_code";
}

function boundedInteger(
  value: number | undefined,
  fallback: number,
  minimum: number,
  maximum: number,
  label: string,
): number {
  const parsed = value ?? fallback;
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new TypeError(`${label} must be a safe integer from ${minimum} to ${maximum}`);
  }
  return parsed;
}
