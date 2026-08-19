import { randomUUID } from "node:crypto";
import {
  canonicalJson,
  MerginChangesetEnvelopeV1Schema,
  MerginFeatureChangeSchema,
  NonEmptyIdentifierSchema,
  type MerginAreaUpsert,
  type MerginBoulderUpsert,
  type MerginFeatureChange,
  type MerginPhotoUpsert,
  type MerginSiteUpsert,
  type MerginUpsertChange,
} from "@topomare/contracts";
import type { PoolClient } from "pg";
import type { DatabasePool } from "../database.js";
import {
  type AddressableMerginChange,
  type MerginCeFinalVersion,
  MERGIN_NATIVE_EMPTY_V0_PROVENANCE,
  MERGIN_NATIVE_GPKG_V1_PROVENANCE,
  MerginCe2025_7_3Adapter,
} from "./mergin-ce-2025-7-3-adapter.js";
import {
  evaluateSiteChange,
  SiteChangeValidationError,
  type RockdevSiteState,
  type SiteChangeEvaluation,
} from "./state-machine.js";

const RECONCILER_SERVICE_ID = "mergin-ce-2025.7.3-reconciler";
const ROCKDEV_PROJECT_RESOURCE_TYPE = "rockdev.mergin_project";
const MUTATION_PERMISSION_KEYS = [
  "rockdev.location.create",
  "rockdev.location.transition",
  "rockdev.photo.add",
] as const;
type MutationPermissionKey = (typeof MUTATION_PERMISSION_KEYS)[number];
type EffectiveMutationPermissions = ReadonlySet<MutationPermissionKey>;

interface ProjectRow {
  id: string;
  provider_namespace: string;
  upstream_project_id: string;
  registrar_user_id: string;
  project_path: string;
  field_schema_version: string;
  enabled: boolean;
  last_reconciled_version: string;
}

interface ReplayBatchRow {
  id: string;
  changeset_sha256: string;
  payload: unknown;
  outcome: "APPLIED" | "APPLIED_WITH_QUARANTINE";
  change_count: number;
  applied_count: number;
  quarantined_count: number;
}

interface PermissionEffectRow {
  permission_key: MutationPermissionKey;
  effect: "ALLOW" | "DENY";
}

interface QuarantineCandidate {
  change: AddressableMerginChange;
  payload: unknown;
  reasonCode: string;
  reasonDetail: string;
  sourceChangeCount: number;
}

interface ClassifiedChanges {
  applicable: MerginUpsertChange[];
  quarantine: QuarantineCandidate[];
}

interface AreaRow {
  id: string;
  parent_id: string | null;
  name: string;
  current_source_version: string;
  archived_at: Date | null;
}

interface SiteRow {
  id: string;
  area_id: string | null;
  name: string;
  longitude: number;
  latitude: number;
  current_state:
    | "POTENTIAL_UNVISITED"
    | "SCOUTED"
    | "BUSTED"
    | "DEVELOPMENT_STARTED"
    | "DEVELOPMENT_ADVANCED";
  current_state_version: string;
  current_potential: number | null;
  current_source_version: string;
  archived_at: Date | null;
}

interface BoulderRow {
  id: string;
  site_id: string;
  name: string;
  notes: string | null;
  current_source_version: string;
  archived_at: Date | null;
}

interface PhotoSubmissionRow {
  id: string;
  boulder_id: string;
  relative_path: string;
  submitted_sha256: string;
  source_version: string;
  captured_at: Date;
  protected: boolean;
  archived_at: Date | null;
}

export type ReconciliationStatus =
  | "UP_TO_DATE"
  | "REPLAYED"
  | "APPLIED"
  | "APPLIED_WITH_QUARANTINE";

export interface MerginReconciliationResult {
  status: ReconciliationStatus;
  projectId: string;
  projectVersion: number;
  batchId?: string;
  changeCount: number;
  appliedCount: number;
  quarantinedCount: number;
}

export class MerginReconciliationError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

class ChangeQuarantineError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export class MerginReconciliationService {
  constructor(
    private readonly pool: DatabasePool,
    private readonly adapter: MerginCe2025_7_3Adapter,
  ) {}

  async reconcileNext(projectIdInput: string): Promise<MerginReconciliationResult> {
    const projectId = NonEmptyIdentifierSchema.parse(projectIdInput);
    const registration = await this.readProject(projectId);
    await this.assertRockdevApplicationEnabled();
    const requestedNextVersion = this.dbVersion(registration.last_reconciled_version) + 1;
    const finalVersion = await this.adapter.readFinalVersion({
      id: registration.id,
      providerNamespace: registration.provider_namespace,
      upstreamProjectId: registration.upstream_project_id,
      projectPath: registration.project_path,
      fieldSchemaVersion: registration.field_schema_version,
      nextVersion: requestedNextVersion,
    });

    if (finalVersion === null) {
      return {
        status: "UP_TO_DATE",
        projectId,
        projectVersion: requestedNextVersion,
        changeCount: 0,
        appliedCount: 0,
        quarantinedCount: 0,
      };
    }

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const lockedProject = await this.lockProject(client, projectId);
      await this.assertRockdevApplicationEnabled(client);
      this.assertFinalVersionBelongsToProject(finalVersion, lockedProject);

      const currentVersion = this.dbVersion(lockedProject.last_reconciled_version);
      if (finalVersion.projectVersion <= currentVersion) {
        const replay = await this.readExactReplay(client, projectId, finalVersion);
        await client.query("COMMIT");
        return replay;
      }
      if (finalVersion.projectVersion !== currentVersion + 1) {
        throw new MerginReconciliationError(
          "project_version_gap",
          `expected Mergin project version ${currentVersion + 1}, received ${finalVersion.projectVersion}`,
        );
      }

      const nativeBaseline =
        finalVersion.provenanceKind === MERGIN_NATIVE_EMPTY_V0_PROVENANCE;
      const actorUserId = nativeBaseline
        ? lockedProject.registrar_user_id
        : await this.resolveMerginAuthor(client, lockedProject, finalVersion);
      const permissions = nativeBaseline
        ? new Set<MutationPermissionKey>()
        : await this.resolveMutationPermissions(client, actorUserId, lockedProject.id);
      const classified = this.classifyChanges(finalVersion);
      if (!nativeBaseline) {
        this.validateAcceptedContractSubset(projectId, finalVersion, classified.applicable);
      }

      const batch = await client.query<{ id: string }>(
        `
          INSERT INTO rockdev.intake_batches (
            project_id, project_version, field_schema_version, changeset_sha256,
            version_manifest_sha256, source_geopackage_path,
            source_geopackage_size, source_geopackage_sha1,
            source_geopackage_sha256, source_change_kind,
            native_changeset_sha256, mergin_author, actor_user_id, payload,
            outcome, provenance_kind,
            change_count, applied_count, quarantined_count
          ) VALUES (
            $1, $2, $3, $4, $5,
            $6, $7, $8, $9, $10, $11,
            $12, $13, $14::jsonb, $15, $16, $17, 0, $17
          )
          RETURNING id
        `,
        [
          projectId,
          finalVersion.projectVersion,
          finalVersion.fieldSchemaVersion,
          finalVersion.changesetSha256,
          finalVersion.versionManifestSha256,
          finalVersion.provenanceKind === MERGIN_NATIVE_GPKG_V1_PROVENANCE
            ? finalVersion.sourceGeoPackagePath
            : null,
          finalVersion.provenanceKind === MERGIN_NATIVE_GPKG_V1_PROVENANCE
            ? finalVersion.sourceGeoPackageSize
            : null,
          finalVersion.provenanceKind === MERGIN_NATIVE_GPKG_V1_PROVENANCE
            ? finalVersion.sourceGeoPackageSha1
            : null,
          finalVersion.provenanceKind === MERGIN_NATIVE_GPKG_V1_PROVENANCE
            ? finalVersion.sourceGeoPackageSha256
            : null,
          finalVersion.provenanceKind === MERGIN_NATIVE_GPKG_V1_PROVENANCE
            ? finalVersion.sourceChangeKind
            : null,
          finalVersion.provenanceKind === MERGIN_NATIVE_GPKG_V1_PROVENANCE
            ? finalVersion.nativeChangesetSha256
            : null,
          finalVersion.merginAuthor,
          actorUserId,
          finalVersion.canonicalPayload,
          nativeBaseline ? "APPLIED" : "APPLIED_WITH_QUARANTINE",
          finalVersion.provenanceKind,
          finalVersion.changes.length,
        ],
      );
      const batchId = batch.rows[0]?.id;
      if (!batchId) throw new Error("Mergin intake batch insert returned no identifier");

      let quarantinedCount = 0;
      for (const quarantine of classified.quarantine) {
        await this.recordQuarantine(client, batchId, projectId, actorUserId, quarantine);
        quarantinedCount += quarantine.sourceChangeCount;
      }

      let appliedCount = 0;
      const areas = classified.applicable.filter(
        (change): change is MerginAreaUpsert => change.entityKind === "AREA",
      );
      const otherChanges = classified.applicable
        .filter((change) => change.entityKind !== "AREA")
        .sort((left, right) => {
          const priority = { SITE: 0, BOULDER: 1, PHOTO_SUBMISSION: 2 } as const;
          const priorityDifference = priority[left.entityKind] - priority[right.entityKind];
          return priorityDifference || left.featureId.localeCompare(right.featureId);
        });

      const areaResult = await this.applyAreas(
        client,
        batchId,
        lockedProject,
        finalVersion,
        actorUserId,
        permissions,
        areas,
      );
      appliedCount += areaResult.applied;
      quarantinedCount += areaResult.quarantined;

      for (const change of otherChanges) {
        const applied = await this.applyOrQuarantine(
          client,
          batchId,
          lockedProject,
          finalVersion,
          actorUserId,
          permissions,
          change,
        );
        if (applied) appliedCount += 1;
        else quarantinedCount += 1;
      }

      if (appliedCount + quarantinedCount !== finalVersion.changes.length) {
        throw new Error("Mergin reconciliation accounting does not match source change count");
      }

      const outcome = quarantinedCount === 0 ? "APPLIED" : "APPLIED_WITH_QUARANTINE";
      await client.query(
        `
          UPDATE rockdev.intake_batches
          SET outcome = $2,
              applied_count = $3,
              quarantined_count = $4,
              finalized_at = clock_timestamp()
          WHERE id = $1
        `,
        [batchId, outcome, appliedCount, quarantinedCount],
      );
      await client.query(
        `
          INSERT INTO audit.events (
            actor_user_id, actor_service, action, target_type, target_id, detail
          ) VALUES (
            $1, $2, $3,
            'rockdev.mergin_project_version', $4, $5::jsonb
          )
        `,
        [
          actorUserId,
          RECONCILER_SERVICE_ID,
          nativeBaseline
            ? "rockdev.mergin.native_v0_baseline.reconciled"
            : "rockdev.mergin.version.reconciled",
          `${projectId}:${finalVersion.projectVersion}`,
          JSON.stringify({
            batchId,
            provenanceKind: finalVersion.provenanceKind,
            upstreamProjectId: finalVersion.upstreamProjectId,
            merginAuthor: finalVersion.merginAuthor,
            changesetSha256: finalVersion.changesetSha256,
            versionManifestSha256: finalVersion.versionManifestSha256,
            ...(finalVersion.provenanceKind === MERGIN_NATIVE_GPKG_V1_PROVENANCE
              ? {
                  sourceGeoPackagePath: finalVersion.sourceGeoPackagePath,
                  sourceGeoPackageSize: finalVersion.sourceGeoPackageSize,
                  sourceGeoPackageSha1: finalVersion.sourceGeoPackageSha1,
                  sourceGeoPackageSha256: finalVersion.sourceGeoPackageSha256,
                  sourceChangeKind: finalVersion.sourceChangeKind,
                  nativeChangesetSha256: finalVersion.nativeChangesetSha256,
                }
              : {}),
            outcome,
            changeCount: finalVersion.changes.length,
            appliedCount,
            quarantinedCount,
          }),
        ],
      );
      await client.query(
        `
          INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
          VALUES ('rockdev.mergin.version.reconciled', $1, $2::jsonb)
        `,
        [
          batchId,
          JSON.stringify({
            batchId,
            projectId,
            projectVersion: finalVersion.projectVersion,
            provenanceKind: finalVersion.provenanceKind,
            outcome,
            appliedCount,
            quarantinedCount,
          }),
        ],
      );

      await client.query("COMMIT");
      return {
        status: outcome,
        projectId,
        projectVersion: finalVersion.projectVersion,
        batchId,
        changeCount: finalVersion.changes.length,
        appliedCount,
        quarantinedCount,
      };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  private async readProject(projectId: string): Promise<ProjectRow> {
    const result = await this.pool.query<ProjectRow>(
      `
        SELECT id, provider_namespace, upstream_project_id, registrar_user_id,
               project_path, field_schema_version,
               enabled, last_reconciled_version
        FROM rockdev.mergin_projects
        WHERE id = $1
      `,
      [projectId],
    );
    const project = result.rows[0];
    if (!project) {
      throw new MerginReconciliationError(
        "project_not_registered",
        "Mergin project is not registered for Rockdev intake",
      );
    }
    if (!project.enabled) {
      throw new MerginReconciliationError(
        "project_disabled",
        "Mergin project is disabled for Rockdev intake",
      );
    }
    return project;
  }

  private async lockProject(client: PoolClient, projectId: string): Promise<ProjectRow> {
    const result = await client.query<ProjectRow>(
      `
        SELECT id, provider_namespace, upstream_project_id, registrar_user_id,
               project_path, field_schema_version,
               enabled, last_reconciled_version
        FROM rockdev.mergin_projects
        WHERE id = $1
        FOR UPDATE
      `,
      [projectId],
    );
    const project = result.rows[0];
    if (!project) {
      throw new MerginReconciliationError(
        "project_not_registered",
        "Mergin project is not registered for Rockdev intake",
      );
    }
    if (!project.enabled) {
      throw new MerginReconciliationError(
        "project_disabled",
        "Mergin project is disabled for Rockdev intake",
      );
    }
    return project;
  }

  private async assertRockdevApplicationEnabled(client?: PoolClient): Promise<void> {
    const executor = client ?? this.pool;
    const result = await executor.query<{ enabled: boolean }>(
      `SELECT iam.rockdev_mergin_intake_is_enabled() AS enabled`,
    );
    if (result.rows[0]?.enabled !== true) {
      throw new MerginReconciliationError(
        "rockdev_application_disabled",
        "Rockdev is globally disabled",
      );
    }
  }

  private async resolveMutationPermissions(
    client: PoolClient,
    userId: string,
    projectId: string,
  ): Promise<EffectiveMutationPermissions> {
    const result = await client.query<PermissionEffectRow>(
      `
        WITH requested_permissions(permission_key) AS (
          SELECT unnest($3::text[])
        ), effective_principals(id) AS (
          SELECT $1::uuid
          UNION
          SELECT membership.group_id
          FROM iam.group_memberships AS membership
          WHERE membership.user_id = $1
        ), matching_effects AS (
          SELECT permission.permission_key, grant_row.effect
          FROM iam.role_grants AS grant_row
          JOIN effective_principals AS principal ON principal.id = grant_row.principal_id
          JOIN iam.roles AS role_row ON role_row.id = grant_row.role_id
          JOIN iam.role_permissions AS permission ON permission.role_id = role_row.id
          JOIN requested_permissions AS requested
            ON requested.permission_key = permission.permission_key
          WHERE role_row.application_key = 'rockdev'
            AND (grant_row.expires_at IS NULL OR grant_row.expires_at > clock_timestamp())
            AND (
              grant_row.resource_type IS NULL
              OR (
                grant_row.resource_type = $4
                AND grant_row.resource_id = $2
              )
            )
          UNION ALL
          SELECT override_row.permission_key, override_row.effect
          FROM iam.permission_overrides AS override_row
          JOIN effective_principals AS principal ON principal.id = override_row.principal_id
          JOIN requested_permissions AS requested
            ON requested.permission_key = override_row.permission_key
          WHERE override_row.application_key = 'rockdev'
            AND (override_row.expires_at IS NULL OR override_row.expires_at > clock_timestamp())
            AND (
              override_row.resource_type IS NULL
              OR (
                override_row.resource_type = $4
                AND override_row.resource_id = $2
              )
            )
        )
        SELECT permission_key, effect
        FROM matching_effects
      `,
      [userId, projectId, MUTATION_PERMISSION_KEYS, ROCKDEV_PROJECT_RESOURCE_TYPE],
    );

    const allowed = new Set<MutationPermissionKey>();
    const denied = new Set<MutationPermissionKey>();
    for (const row of result.rows) {
      if (row.effect === "DENY") denied.add(row.permission_key);
      else allowed.add(row.permission_key);
    }
    return new Set([...allowed].filter((permission) => !denied.has(permission)));
  }

  private requirePermission(
    permissions: EffectiveMutationPermissions,
    permission: MutationPermissionKey,
  ): void {
    if (!permissions.has(permission)) {
      throw new ChangeQuarantineError(
        "permission_denied",
        `Mergin author lacks effective ${permission} for this registered project`,
      );
    }
  }

  private assertFinalVersionBelongsToProject(
    finalVersion: MerginCeFinalVersion,
    project: ProjectRow,
  ): void {
    if (
      finalVersion.providerNamespace !== project.provider_namespace ||
      finalVersion.upstreamProjectId !== project.upstream_project_id ||
      finalVersion.projectPath !== project.project_path
    ) {
      throw new MerginReconciliationError(
        "project_identity_changed",
        "registered Mergin project identity changed while a version was being fetched",
      );
    }
    if (
      (finalVersion.provenanceKind === MERGIN_NATIVE_EMPTY_V0_PROVENANCE &&
        (finalVersion.projectVersion !== 0 || finalVersion.changes.length !== 0)) ||
      (finalVersion.provenanceKind === MERGIN_NATIVE_GPKG_V1_PROVENANCE &&
        finalVersion.projectVersion === 0)
    ) {
      throw new MerginReconciliationError(
        "project_version_provenance_mismatch",
        "Mergin project version does not match its verified provenance kind",
      );
    }
    if (finalVersion.fieldSchemaVersion !== project.field_schema_version) {
      throw new MerginReconciliationError(
        "field_schema_mismatch",
        `expected field schema ${project.field_schema_version}, received ${finalVersion.fieldSchemaVersion}`,
      );
    }
  }

  private async readExactReplay(
    client: PoolClient,
    projectId: string,
    finalVersion: MerginCeFinalVersion,
  ): Promise<MerginReconciliationResult> {
    const result = await client.query<ReplayBatchRow>(
      `
        SELECT id, changeset_sha256, payload, outcome,
               change_count, applied_count, quarantined_count
        FROM rockdev.intake_batches
        WHERE project_id = $1 AND project_version = $2
      `,
      [projectId, finalVersion.projectVersion],
    );
    const batch = result.rows[0];
    if (!batch) {
      throw new MerginReconciliationError(
        "cursor_history_inconsistent",
        "project cursor has advanced without the corresponding immutable intake batch",
      );
    }
    if (
      batch.changeset_sha256 !== finalVersion.changesetSha256 ||
      canonicalJson(batch.payload) !== finalVersion.canonicalPayload
    ) {
      throw new MerginReconciliationError(
        "project_version_replay_conflict",
        "a reconciled Mergin project version was replayed with different content",
      );
    }
    return {
      status: "REPLAYED",
      projectId,
      projectVersion: finalVersion.projectVersion,
      batchId: batch.id,
      changeCount: batch.change_count,
      appliedCount: batch.applied_count,
      quarantinedCount: batch.quarantined_count,
    };
  }

  private async resolveMerginAuthor(
    client: PoolClient,
    project: ProjectRow,
    finalVersion: MerginCeFinalVersion,
  ): Promise<string> {
    const result = await client.query<{ user_id: string }>(
      `
        SELECT membership.user_id
        FROM rockdev.mergin_project_memberships AS membership
        JOIN rockdev.mergin_account_projections AS account
          ON account.mergin_username = membership.mergin_username
         AND account.user_id = membership.user_id
        JOIN iam.users AS users ON users.id = membership.user_id
        WHERE membership.project_id = $1
          AND membership.mergin_username = $2
          AND membership.active
          AND account.active
          AND users.status = 'ACTIVE'
          AND iam.has_effective_global_permission(
            membership.user_id,
            'rockdev',
            'app.launch'
          )
          AND iam.has_effective_global_permission(
            membership.user_id,
            'rockdev',
            'rockdev.view'
          )
      `,
      [project.id, finalVersion.merginAuthor],
    );
    const actor = result.rows[0];
    if (!actor) {
      throw new MerginReconciliationError(
        "mergin_author_not_linked",
        "Mergin version author has no active project-scoped Topomare account projection",
      );
    }
    return actor.user_id;
  }

  private classifyChanges(finalVersion: MerginCeFinalVersion): ClassifiedChanges {
    const byIdentity = new Map<string, AddressableMerginChange[]>();
    for (const rawChange of finalVersion.changes) {
      const key = `${rawChange.entityKind}:${rawChange.featureId}`;
      const changes = byIdentity.get(key) ?? [];
      changes.push(rawChange);
      byIdentity.set(key, changes);
    }

    const applicable: MerginUpsertChange[] = [];
    const quarantine: QuarantineCandidate[] = [];
    for (const changes of byIdentity.values()) {
      const first = changes[0];
      if (!first) continue;
      if (changes.length > 1) {
        const deletion = changes.find((change) => change.operation === "DELETE");
        quarantine.push({
          change: deletion ?? first,
          payload: { duplicateChanges: changes },
          reasonCode: deletion
            ? "source_delete_requires_curator"
            : "duplicate_feature_change",
          reasonDetail: deletion
            ? "A duplicate source change included a deletion; all changes for the feature were retained for curator review"
            : "One project version may contain only one change per entity kind and feature ID",
          sourceChangeCount: changes.length,
        });
        continue;
      }

      if (first.operation === "DELETE") {
        quarantine.push({
          change: first,
          payload: first,
          reasonCode: "source_delete_requires_curator",
          reasonDetail: "Source deletion was retained for curator review; accepted Rockdev data was unchanged",
          sourceChangeCount: 1,
        });
        continue;
      }

      const parsed = MerginFeatureChangeSchema.safeParse(first);
      if (!parsed.success) {
        quarantine.push({
          change: first,
          payload: first,
          reasonCode: "invalid_change",
          reasonDetail: parsed.error.issues
            .map((issue) => `${issue.path.join(".") || "change"}: ${issue.message}`)
            .join("; "),
          sourceChangeCount: 1,
        });
        continue;
      }
      if (parsed.data.operation === "DELETE") throw new Error("unreachable DELETE classification");
      applicable.push(parsed.data);
    }
    return { applicable, quarantine };
  }

  private validateAcceptedContractSubset(
    projectId: string,
    finalVersion: MerginCeFinalVersion,
    changes: MerginFeatureChange[],
  ): void {
    MerginChangesetEnvelopeV1Schema.parse({
      schemaVersion: 1,
      projectId,
      projectVersion: finalVersion.projectVersion,
      fieldSchemaVersion: finalVersion.fieldSchemaVersion,
      changesetSha256: finalVersion.changesetSha256,
      merginAuthor: finalVersion.merginAuthor,
      changes,
    });
  }

  private async applyAreas(
    client: PoolClient,
    batchId: string,
    project: ProjectRow,
    finalVersion: MerginCeFinalVersion,
    actorUserId: string,
    permissions: EffectiveMutationPermissions,
    changes: MerginAreaUpsert[],
  ): Promise<{ applied: number; quarantined: number }> {
    const pending = new Map(changes.map((change) => [change.featureId, change]));
    let applied = 0;
    let quarantined = 0;

    while (pending.size > 0) {
      let progressed = false;
      for (const [featureId, change] of [...pending.entries()].sort(([left], [right]) =>
        left.localeCompare(right),
      )) {
        const parentFeatureId = change.payload.parentAreaFeatureId;
        if (parentFeatureId && pending.has(parentFeatureId)) continue;
        const wasApplied = await this.applyOrQuarantine(
          client,
          batchId,
          project,
          finalVersion,
          actorUserId,
          permissions,
          change,
        );
        pending.delete(featureId);
        if (wasApplied) applied += 1;
        else quarantined += 1;
        progressed = true;
      }

      if (progressed) continue;
      for (const [featureId, change] of pending) {
        await this.recordQuarantine(client, batchId, project.id, actorUserId, {
          change,
          payload: change,
          reasonCode: "area_dependency_cycle",
          reasonDetail: "Area parent references form a cycle within this Mergin project version",
          sourceChangeCount: 1,
        });
        pending.delete(featureId);
        quarantined += 1;
      }
    }
    return { applied, quarantined };
  }

  private async applyOrQuarantine(
    client: PoolClient,
    batchId: string,
    project: ProjectRow,
    finalVersion: MerginCeFinalVersion,
    actorUserId: string,
    permissions: EffectiveMutationPermissions,
    change: MerginUpsertChange,
  ): Promise<boolean> {
    await client.query("SAVEPOINT rockdev_mergin_change");
    try {
      await this.applyChange(
        client,
        batchId,
        project,
        finalVersion,
        actorUserId,
        permissions,
        change,
      );
      await client.query("RELEASE SAVEPOINT rockdev_mergin_change");
      return true;
    } catch (error) {
      if (!(error instanceof ChangeQuarantineError)) throw error;
      await client.query("ROLLBACK TO SAVEPOINT rockdev_mergin_change");
      await client.query("RELEASE SAVEPOINT rockdev_mergin_change");
      await this.recordQuarantine(client, batchId, project.id, actorUserId, {
        change,
        payload: change,
        reasonCode: error.code,
        reasonDetail: error.message,
        sourceChangeCount: 1,
      });
      return false;
    }
  }

  private async applyChange(
    client: PoolClient,
    batchId: string,
    project: ProjectRow,
    finalVersion: MerginCeFinalVersion,
    actorUserId: string,
    permissions: EffectiveMutationPermissions,
    change: MerginUpsertChange,
  ): Promise<void> {
    switch (change.entityKind) {
      case "AREA":
        await this.applyArea(
          client,
          batchId,
          project,
          finalVersion,
          actorUserId,
          permissions,
          change,
        );
        return;
      case "SITE":
        await this.applySite(
          client,
          batchId,
          project,
          finalVersion,
          actorUserId,
          permissions,
          change,
        );
        return;
      case "BOULDER":
        await this.applyBoulder(
          client,
          batchId,
          project,
          finalVersion,
          actorUserId,
          permissions,
          change,
        );
        return;
      case "PHOTO_SUBMISSION":
        await this.applyPhoto(
          client,
          batchId,
          project,
          finalVersion,
          actorUserId,
          permissions,
          change,
        );
        return;
    }
  }

  private async applyArea(
    client: PoolClient,
    batchId: string,
    project: ProjectRow,
    finalVersion: MerginCeFinalVersion,
    actorUserId: string,
    permissions: EffectiveMutationPermissions,
    change: MerginAreaUpsert,
  ): Promise<void> {
    this.requirePermission(permissions, "rockdev.location.create");
    const existing = await client.query<AreaRow>(
      `
        SELECT id, parent_id, name, current_source_version, archived_at
        FROM rockdev.areas
        WHERE source_project_id = $1 AND source_feature_id = $2
        FOR UPDATE
      `,
      [project.id, change.featureId],
    );
    const area = existing.rows[0];
    this.assertMutableSourceRecord(area, finalVersion.projectVersion, "area");

    let parentId: string | null = null;
    if (change.payload.parentAreaFeatureId) {
      parentId = await this.resolveAreaId(
        client,
        project.id,
        change.payload.parentAreaFeatureId,
      );
      if (area && (await this.areaContains(client, area.id, parentId))) {
        throw new ChangeQuarantineError(
          "area_parent_cycle",
          "Area parent would make the accepted hierarchy cyclic",
        );
      }
    }

    const areaId = area?.id ?? randomUUID();
    if (area) {
      await client.query(
        `
          UPDATE rockdev.areas
          SET parent_id = $2, name = $3, current_source_version = $4
          WHERE id = $1
        `,
        [areaId, parentId, change.payload.name, finalVersion.projectVersion],
      );
    } else {
      await client.query(
        `
          INSERT INTO rockdev.areas (
            id, parent_id, name, source_project_id, source_feature_id,
            current_source_version
          ) VALUES ($1, $2, $3, $4, $5, $6)
        `,
        [
          areaId,
          parentId,
          change.payload.name,
          project.id,
          change.featureId,
          finalVersion.projectVersion,
        ],
      );
    }
    await this.recordAcceptedChange(
      client,
      batchId,
      project.id,
      finalVersion,
      actorUserId,
      change,
      "area",
      areaId,
      change.payload.observedAt,
      area ? "mergin.area.updated" : "mergin.area.created",
    );
  }

  private async applySite(
    client: PoolClient,
    batchId: string,
    project: ProjectRow,
    finalVersion: MerginCeFinalVersion,
    actorUserId: string,
    permissions: EffectiveMutationPermissions,
    change: MerginSiteUpsert,
  ): Promise<void> {
    this.requirePermission(permissions, "rockdev.location.create");
    const existing = await client.query<SiteRow>(
      `
        SELECT id, area_id, name,
               ST_X(location)::double precision AS longitude,
               ST_Y(location)::double precision AS latitude,
               current_state, current_state_version, current_potential,
               current_source_version, archived_at
        FROM rockdev.development_sites
        WHERE source_project_id = $1 AND source_feature_id = $2
        FOR UPDATE
      `,
      [project.id, change.featureId],
    );
    const site = existing.rows[0];
    if (site && site.current_state !== change.payload.state) {
      this.requirePermission(permissions, "rockdev.location.transition");
    }
    this.assertMutableSourceRecord(site, finalVersion.projectVersion, "site");

    const areaId = change.payload.areaFeatureId
      ? await this.resolveAreaId(client, project.id, change.payload.areaFeatureId)
      : null;
    const latestVisit = site
      ? await client.query<{ potential: number; visited_at: Date }>(
          `
            SELECT potential, visited_at
            FROM rockdev.scouting_visits
            WHERE site_id = $1
            ORDER BY source_version DESC, created_at DESC
            LIMIT 1
          `,
          [site.id],
        )
      : undefined;
    const previousVisit = latestVisit?.rows[0];
    const scoutingObservationChanged =
      change.payload.state === "SCOUTED" &&
      (!previousVisit ||
        previousVisit.potential !== change.payload.potential ||
        previousVisit.visited_at.getTime() !== new Date(change.payload.observedAt).getTime());
    const metadataChanged =
      !site ||
      site.area_id !== areaId ||
      site.name !== change.payload.name ||
      site.longitude !== change.payload.location.coordinates[0] ||
      site.latitude !== change.payload.location.coordinates[1];

    let evaluation: SiteChangeEvaluation;
    try {
      evaluation = evaluateSiteChange({
        ...(site ? { previousState: site.current_state } : {}),
        nextState: change.payload.state,
        ...(change.payload.potential === undefined
          ? {}
          : { potential: change.payload.potential }),
        ...(change.payload.transitionReason === undefined
          ? {}
          : { transitionReason: change.payload.transitionReason }),
        metadataChanged,
        scoutingObservationChanged,
      });
    } catch (error) {
      if (error instanceof SiteChangeValidationError) {
        throw new ChangeQuarantineError(error.code, error.message);
      }
      throw error;
    }

    const siteId = site?.id ?? randomUUID();
    const stateVersion = site
      ? this.dbVersion(site.current_state_version) +
        (evaluation.kind === "STATE_TRANSITION" ? 1 : 0)
      : 1;
    if (site) {
      await client.query(
        `
          UPDATE rockdev.development_sites
          SET area_id = $2,
              name = $3,
              location = ST_SetSRID(ST_Point($4, $5), 4326),
              current_state = $6,
              current_state_version = $7,
              current_potential = $8,
              current_source_version = $9
          WHERE id = $1
        `,
        [
          siteId,
          areaId,
          change.payload.name,
          change.payload.location.coordinates[0],
          change.payload.location.coordinates[1],
          change.payload.state,
          stateVersion,
          change.payload.potential ?? null,
          finalVersion.projectVersion,
        ],
      );
    } else {
      await client.query(
        `
          INSERT INTO rockdev.development_sites (
            id, area_id, name, location, current_state, current_state_version,
            current_potential, source_kind, source_project_id, source_feature_id,
            current_source_version, created_by
          ) VALUES (
            $1, $2, $3, ST_SetSRID(ST_Point($4, $5), 4326),
            $6, $7, $8, 'MERGIN', $9, $10, $11, $12
          )
        `,
        [
          siteId,
          areaId,
          change.payload.name,
          change.payload.location.coordinates[0],
          change.payload.location.coordinates[1],
          change.payload.state,
          stateVersion,
          change.payload.potential ?? null,
          project.id,
          change.featureId,
          finalVersion.projectVersion,
          actorUserId,
        ],
      );
    }

    const acceptedEventId = await this.recordAcceptedChange(
      client,
      batchId,
      project.id,
      finalVersion,
      actorUserId,
      change,
      "site",
      siteId,
      change.payload.observedAt,
      `mergin.site.${evaluation.kind.toLowerCase()}`,
    );
    if (evaluation.appendStateEvent) {
      // event_version orders the complete accepted observation log, while
      // current_state_version advances only for lifecycle transitions. A
      // same-state SCOUTED observation therefore has no from_state; its linked
      // accepted event records the SCOUTING_OBSERVATION classification.
      const siteEventVersion = await this.allocateNextSiteEventVersion(client, siteId);
      await client.query(
        `
          INSERT INTO rockdev.site_state_events (
            site_id, event_version, from_state, to_state, potential,
            transition_reason, actor_user_id, intake_batch_id,
            accepted_event_id, occurred_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        `,
        [
          siteId,
          siteEventVersion,
          evaluation.kind === "STATE_TRANSITION" ? site?.current_state : null,
          change.payload.state,
          change.payload.potential ?? null,
          evaluation.kind === "STATE_TRANSITION" ? change.payload.transitionReason : null,
          actorUserId,
          batchId,
          acceptedEventId,
          change.payload.observedAt,
        ],
      );
    }
    if (evaluation.appendScoutingVisit) {
      await client.query(
        `
          INSERT INTO rockdev.scouting_visits (
            site_id, potential, visited_by, visited_at, source_project_id,
            source_feature_id, source_version, intake_batch_id
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        `,
        [
          siteId,
          change.payload.potential,
          actorUserId,
          change.payload.observedAt,
          project.id,
          change.featureId,
          finalVersion.projectVersion,
          batchId,
        ],
      );
    }
  }

  private async applyBoulder(
    client: PoolClient,
    batchId: string,
    project: ProjectRow,
    finalVersion: MerginCeFinalVersion,
    actorUserId: string,
    permissions: EffectiveMutationPermissions,
    change: MerginBoulderUpsert,
  ): Promise<void> {
    this.requirePermission(permissions, "rockdev.location.create");
    const existing = await client.query<BoulderRow>(
      `
        SELECT id, site_id, name, notes, current_source_version, archived_at
        FROM rockdev.boulders
        WHERE source_project_id = $1 AND source_feature_id = $2
        FOR UPDATE
      `,
      [project.id, change.featureId],
    );
    const boulder = existing.rows[0];
    this.assertMutableSourceRecord(boulder, finalVersion.projectVersion, "boulder");
    const siteId = await this.resolveSiteId(client, project.id, change.payload.siteFeatureId);
    if (!boulder || boulder.site_id !== siteId) {
      await this.assertSiteAcceptsNewMedia(client, siteId);
    }
    const boulderId = boulder?.id ?? randomUUID();
    if (boulder) {
      await client.query(
        `
          UPDATE rockdev.boulders
          SET site_id = $2, name = $3, notes = $4, current_source_version = $5
          WHERE id = $1
        `,
        [
          boulderId,
          siteId,
          change.payload.name,
          change.payload.notes ?? null,
          finalVersion.projectVersion,
        ],
      );
    } else {
      await client.query(
        `
          INSERT INTO rockdev.boulders (
            id, site_id, name, notes, source_kind, source_project_id, source_feature_id,
            current_source_version, created_by
          ) VALUES ($1, $2, $3, $4, 'MERGIN', $5, $6, $7, $8)
        `,
        [
          boulderId,
          siteId,
          change.payload.name,
          change.payload.notes ?? null,
          project.id,
          change.featureId,
          finalVersion.projectVersion,
          actorUserId,
        ],
      );
    }
    await this.recordAcceptedChange(
      client,
      batchId,
      project.id,
      finalVersion,
      actorUserId,
      change,
      "boulder",
      boulderId,
      change.payload.observedAt,
      boulder ? "mergin.boulder.updated" : "mergin.boulder.created",
    );
  }

  private async applyPhoto(
    client: PoolClient,
    batchId: string,
    project: ProjectRow,
    finalVersion: MerginCeFinalVersion,
    actorUserId: string,
    permissions: EffectiveMutationPermissions,
    change: MerginPhotoUpsert,
  ): Promise<void> {
    this.requirePermission(permissions, "rockdev.photo.add");
    // These declarations are untrusted client hints. This migration-boundary guard is removed
    // only when migration 026 gives the verifier an authoritative nullable-hint persistence path.
    const {
      sha256: submittedSha256,
      byteSize: submittedByteSize,
      mimeType: submittedMimeType,
      width: submittedWidth,
      height: submittedHeight,
    } = change.payload;
    if (
      submittedSha256 === undefined ||
      submittedByteSize === undefined ||
      submittedMimeType === undefined ||
      submittedWidth === undefined ||
      submittedHeight === undefined
    ) {
      throw new ChangeQuarantineError(
        "photo_attachment_schema_upgrade_required",
        "Photo submissions without all five optional client hints are quarantined until migration 026 installs authoritative attachment persistence; no NULL is written to the current NOT NULL Central schema",
      );
    }
    const existing = await client.query<PhotoSubmissionRow>(
      `
        SELECT submission.id, submission.boulder_id, submission.relative_path,
               submission.submitted_sha256, submission.source_version,
               submission.captured_at, submission.archived_at,
               EXISTS (
                 SELECT 1 FROM rockdev.protected_photos AS photo
                 WHERE photo.submission_id = submission.id
               ) AS protected
        FROM rockdev.photo_submissions AS submission
        WHERE submission.source_project_id = $1
          AND submission.source_feature_id = $2
        FOR UPDATE OF submission
      `,
      [project.id, change.featureId],
    );
    const photo = existing.rows[0];
    this.assertMutableSourceRecord(photo, finalVersion.projectVersion, "photo_submission");
    const boulderId = await this.resolveBoulderId(
      client,
      project.id,
      change.payload.boulderFeatureId,
    );
    if (!photo || photo.boulder_id !== boulderId) {
      await this.assertBoulderAcceptsNewMedia(client, boulderId);
    }
    const protectedContentChanged =
      photo?.protected === true &&
      (photo.boulder_id !== boulderId ||
        photo.relative_path !== change.payload.relativePath ||
        photo.submitted_sha256 !== submittedSha256 ||
        photo.captured_at.getTime() !== new Date(change.payload.capturedAt).getTime());
    if (protectedContentChanged) {
      throw new ChangeQuarantineError(
        "protected_photo_source_mutation",
        "Source cannot replace a photo submission after its immutable media has been protected",
      );
    }

    const photoId = photo?.id ?? randomUUID();
    if (photo) {
      await client.query(
        `
          UPDATE rockdev.photo_submissions
          SET boulder_id = $2,
              relative_path = $3,
              submitted_sha256 = $4,
              source_version = $5,
              captured_at = $6
          WHERE id = $1
        `,
        [
          photoId,
          boulderId,
          change.payload.relativePath,
          submittedSha256,
          finalVersion.projectVersion,
          change.payload.capturedAt,
        ],
      );
    } else {
      await client.query(
        `
          INSERT INTO rockdev.photo_submissions (
            id, boulder_id, relative_path, submitted_sha256, uploader_user_id,
            source_feature_id, source_version, captured_at,
            source_kind, source_project_id
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'MERGIN', $9)
        `,
        [
          photoId,
          boulderId,
          change.payload.relativePath,
          submittedSha256,
          actorUserId,
          change.featureId,
          finalVersion.projectVersion,
          change.payload.capturedAt,
          project.id,
        ],
      );
    }
    await this.recordAcceptedChange(
      client,
      batchId,
      project.id,
      finalVersion,
      actorUserId,
      change,
      "photo_submission",
      photoId,
      change.payload.capturedAt,
      photo ? "mergin.photo_submission.updated" : "mergin.photo_submission.created",
    );

    if (!photo?.protected) {
      await client.query(
        `
          INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
          VALUES ('rockdev.mergin.photo.verification.requested', $1, $2::jsonb)
        `,
        [
          photoId,
          JSON.stringify({
            submissionId: photoId,
            projectId: project.id,
            projectVersion: finalVersion.projectVersion,
            providerNamespace: project.provider_namespace,
            projectPath: project.project_path,
            relativePath: change.payload.relativePath,
            expectedSha256: submittedSha256,
            expectedByteSize: submittedByteSize,
            expectedMimeType: submittedMimeType,
            expectedWidth: submittedWidth,
            expectedHeight: submittedHeight,
            uploaderUserId: actorUserId,
          }),
        ],
      );
    }
  }

  private async recordAcceptedChange(
    client: PoolClient,
    batchId: string,
    projectId: string,
    finalVersion: MerginCeFinalVersion,
    actorUserId: string,
    change: MerginUpsertChange,
    entityType: string,
    entityId: string,
    occurredAt: string,
    eventType: string,
  ): Promise<string> {
    const payload = canonicalJson({
      sourceProjectId: projectId,
      sourceProjectVersion: finalVersion.projectVersion,
      change,
    });
    const eventVersion = await this.allocateNextAcceptedEventVersion(
      client,
      entityType,
      entityId,
    );
    const event = await client.query<{ id: string }>(
      `
        INSERT INTO rockdev.accepted_events (
          intake_batch_id, entity_type, entity_id, event_type, event_version,
          payload, payload_sha256, actor_user_id, occurred_at
        ) VALUES (
          $1, $2, $3, $4, $5, $6::jsonb,
          encode(digest(convert_to($6::text, 'UTF8'), 'sha256'), 'hex'), $7, $8
        )
        RETURNING id
      `,
      [
        batchId,
        entityType,
        entityId,
        eventType,
        eventVersion,
        payload,
        actorUserId,
        occurredAt,
      ],
    );
    const eventId = event.rows[0]?.id;
    if (!eventId) throw new Error("accepted Mergin event insert returned no identifier");

    await client.query(
      `
        INSERT INTO audit.events (
          actor_user_id, actor_service, action, target_type, target_id, detail
        ) VALUES (
          $1, $2, 'rockdev.mergin.change.accepted', $3, $4, $5::jsonb
        )
      `,
      [
        actorUserId,
        RECONCILER_SERVICE_ID,
        `rockdev.${entityType}`,
        entityId,
        JSON.stringify({
          acceptedEventId: eventId,
          batchId,
          projectId,
          projectVersion: finalVersion.projectVersion,
          sourceFeatureId: change.featureId,
          eventType,
        }),
      ],
    );
    await client.query(
      `
        INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
        VALUES ('rockdev.mergin.change.accepted', $1, $2::jsonb)
      `,
      [
        entityId,
        JSON.stringify({
          acceptedEventId: eventId,
          batchId,
          projectId,
          projectVersion: finalVersion.projectVersion,
          entityType,
          entityId,
          sourceFeatureId: change.featureId,
        }),
      ],
    );
    return eventId;
  }

  private async allocateNextAcceptedEventVersion(
    client: PoolClient,
    entityType: string,
    entityId: string,
  ): Promise<number> {
    await client.query(
      `
        SELECT pg_advisory_xact_lock(
          hashtextextended('rockdev.accepted_event:' || $1 || ':' || $2::uuid::text, 0)
        )
      `,
      [entityType, entityId],
    );
    const result = await client.query<{ next_version: string }>(
      `
        SELECT (COALESCE(max(event_version), 0) + 1)::text AS next_version
        FROM rockdev.accepted_events
        WHERE entity_type = $1 AND entity_id = $2
      `,
      [entityType, entityId],
    );
    return this.positiveDbVersion(result.rows[0]?.next_version, "accepted event");
  }

  private async allocateNextSiteEventVersion(
    client: PoolClient,
    siteId: string,
  ): Promise<number> {
    await client.query(
      `
        SELECT pg_advisory_xact_lock(
          hashtextextended('rockdev.site_state_event:' || $1::uuid::text, 0)
        )
      `,
      [siteId],
    );
    const result = await client.query<{ next_version: string }>(
      `
        SELECT (COALESCE(max(event_version), 0) + 1)::text AS next_version
        FROM rockdev.site_state_events
        WHERE site_id = $1
      `,
      [siteId],
    );
    return this.positiveDbVersion(result.rows[0]?.next_version, "site observation event");
  }

  private async recordQuarantine(
    client: PoolClient,
    batchId: string,
    projectId: string,
    actorUserId: string,
    quarantine: QuarantineCandidate,
  ): Promise<void> {
    const inserted = await client.query<{ id: string }>(
      `
        INSERT INTO rockdev.quarantined_changes (
          intake_batch_id, operation, entity_kind, feature_id, payload,
          reason_code, reason_detail
        ) VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)
        RETURNING id
      `,
      [
        batchId,
        quarantine.change.operation,
        quarantine.change.entityKind,
        quarantine.change.featureId,
        canonicalJson(quarantine.payload),
        quarantine.reasonCode,
        quarantine.reasonDetail,
      ],
    );
    const quarantineId = inserted.rows[0]?.id;
    if (!quarantineId) throw new Error("Mergin quarantine insert returned no identifier");

    await client.query(
      `
        INSERT INTO audit.events (
          actor_user_id, actor_service, action, target_type, target_id, detail
        ) VALUES (
          $1, $2, 'rockdev.mergin.change.quarantined',
          'rockdev.quarantined_change', $3, $4::jsonb
        )
      `,
      [
        actorUserId,
        RECONCILER_SERVICE_ID,
        quarantineId,
        JSON.stringify({
          batchId,
          projectId,
          operation: quarantine.change.operation,
          entityKind: quarantine.change.entityKind,
          featureId: quarantine.change.featureId,
          reasonCode: quarantine.reasonCode,
          sourceChangeCount: quarantine.sourceChangeCount,
        }),
      ],
    );
    await client.query(
      `
        INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
        VALUES ('rockdev.mergin.change.quarantined', $1, $2::jsonb)
      `,
      [
        batchId,
        JSON.stringify({
          quarantineId,
          batchId,
          projectId,
          operation: quarantine.change.operation,
          entityKind: quarantine.change.entityKind,
          featureId: quarantine.change.featureId,
          reasonCode: quarantine.reasonCode,
          sourceChangeCount: quarantine.sourceChangeCount,
        }),
      ],
    );
  }

  private assertMutableSourceRecord(
    row: { current_source_version?: string; source_version?: string; archived_at: Date | null } | undefined,
    sourceVersion: number,
    entityKind: string,
  ): void {
    if (!row) return;
    if (row.archived_at) {
      throw new ChangeQuarantineError(
        "archived_entity_requires_curator",
        `Source cannot mutate an archived ${entityKind}`,
      );
    }
    const currentSourceVersion = this.dbVersion(
      row.current_source_version ?? row.source_version ?? "-1",
    );
    if (currentSourceVersion >= sourceVersion) {
      throw new ChangeQuarantineError(
        "stale_source_change",
        `${entityKind} source version did not advance`,
      );
    }
  }

  private async resolveAreaId(
    client: PoolClient,
    projectId: string,
    featureId: string,
  ): Promise<string> {
    const result = await client.query<{ id: string }>(
      `
        SELECT id FROM rockdev.areas
        WHERE source_project_id = $1 AND source_feature_id = $2 AND archived_at IS NULL
      `,
      [projectId, featureId],
    );
    const row = result.rows[0];
    if (!row) {
      throw new ChangeQuarantineError(
        "unknown_area_reference",
        "Referenced area is not an accepted active feature in this Mergin project",
      );
    }
    return row.id;
  }

  private async resolveSiteId(
    client: PoolClient,
    projectId: string,
    featureId: string,
  ): Promise<string> {
    const result = await client.query<{ id: string }>(
      `
        SELECT id FROM rockdev.development_sites
        WHERE source_project_id = $1 AND source_feature_id = $2 AND archived_at IS NULL
      `,
      [projectId, featureId],
    );
    const row = result.rows[0];
    if (!row) {
      throw new ChangeQuarantineError(
        "unknown_site_reference",
        "Referenced site is not an accepted active feature in this Mergin project",
      );
    }
    return row.id;
  }

  private async resolveBoulderId(
    client: PoolClient,
    projectId: string,
    featureId: string,
  ): Promise<string> {
    const result = await client.query<{ id: string }>(
      `
        SELECT id FROM rockdev.boulders
        WHERE source_project_id = $1 AND source_feature_id = $2 AND archived_at IS NULL
      `,
      [projectId, featureId],
    );
    const row = result.rows[0];
    if (!row) {
      throw new ChangeQuarantineError(
        "unknown_boulder_reference",
        "Referenced boulder is not an accepted active feature in this Mergin project",
      );
    }
    return row.id;
  }

  private async assertSiteAcceptsNewMedia(
    client: PoolClient,
    siteId: string,
  ): Promise<void> {
    const result = await client.query<{ current_state: RockdevSiteState }>(
      `SELECT current_state FROM rockdev.development_sites WHERE id = $1`,
      [siteId],
    );
    if (result.rows[0]?.current_state === "BUSTED") {
      throw new ChangeQuarantineError(
        "busted_site_rejects_boulder",
        "Busted sites cannot accept new boulders",
      );
    }
  }

  private async assertBoulderAcceptsNewMedia(
    client: PoolClient,
    boulderId: string,
  ): Promise<void> {
    const result = await client.query<{ current_state: RockdevSiteState }>(
      `
        SELECT site.current_state
        FROM rockdev.boulders AS boulder
        JOIN rockdev.development_sites AS site ON site.id = boulder.site_id
        WHERE boulder.id = $1
      `,
      [boulderId],
    );
    if (result.rows[0]?.current_state === "BUSTED") {
      throw new ChangeQuarantineError(
        "busted_site_rejects_photo",
        "Busted sites cannot accept new photos",
      );
    }
  }

  private async areaContains(
    client: PoolClient,
    areaId: string,
    possibleDescendantId: string,
  ): Promise<boolean> {
    const result = await client.query<{ contains: boolean }>(
      `
        WITH RECURSIVE descendants(id) AS (
          SELECT id FROM rockdev.areas WHERE id = $1
          UNION
          SELECT child.id
          FROM rockdev.areas AS child
          JOIN descendants ON child.parent_id = descendants.id
        )
        SELECT EXISTS (
          SELECT 1 FROM descendants WHERE id = $2
        ) AS contains
      `,
      [areaId, possibleDescendantId],
    );
    return result.rows[0]?.contains ?? false;
  }

  private dbVersion(value: string): number {
    const version = Number(value);
    if (!Number.isSafeInteger(version) || version < -1) {
      throw new Error(`invalid database project version ${value}`);
    }
    return version;
  }

  private positiveDbVersion(value: string | undefined, label: string): number {
    if (value === undefined) throw new Error(`${label} version query returned no row`);
    const version = Number(value);
    if (!Number.isSafeInteger(version) || version < 1) {
      throw new Error(`invalid ${label} version ${value}`);
    }
    return version;
  }
}
