import { createHash, randomUUID } from "node:crypto";
import {
  canonicalJson,
  CatalogPublicationBodySchema,
  CatalogPublicationRequestSchema,
  CatalogPublicationResponseSchema,
  CatalogProposalEnvelopeV1Schema,
  UuidSchema,
  type CatalogPublicationRequest,
  type CatalogPublicationResponse,
  type CatalogProposalEnvelopeV1,
} from "@topomare/contracts";
import type { PoolClient } from "pg";
import type { DatabasePool } from "./database.js";

export { CatalogPublicationBodySchema, CatalogPublicationRequestSchema };
export type { CatalogPublicationRequest };
export type CatalogPublicationResult = CatalogPublicationResponse;

const PublicationReceiptResultSchema = CatalogPublicationResponseSchema.omit({ created: true });

export class CatalogPublicationError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

type ProposalChange = CatalogProposalEnvelopeV1["changes"][number];
type PlaceChange = Extract<ProposalChange, { entityKind: "PLACE" }>;
type ProblemChange = Extract<ProposalChange, { entityKind: "PROBLEM" }>;
type TopoChange = Extract<ProposalChange, { entityKind: "TOPO" }>;
type PublicationDecision = CatalogPublicationRequest["decisions"][number];

interface PublishedEntity {
  entityId: string;
  version: number;
}

interface ProposalRow {
  state: string;
  source_system: string;
  source_record_id: string;
  source_version: string;
  idempotency_key: string;
  schema_version: number;
  submitted_by: string;
  payload: unknown;
  payload_sha256: string;
}

interface TopoCheckpointRow {
  id: string;
  topo_local_ref: string;
  photo_asset_id: string;
  export_asset_id: string;
  photo_blob_sha256: string;
  background_pixel_sha256: string;
  drawing_document_id: string;
  drawing_export_bundle_id: string;
  export_bundle_sha256: string;
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function publicationConstraintError(error: unknown): CatalogPublicationError | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const postgresError = error as { code?: unknown; constraint?: unknown };
  if (postgresError.code !== "23514" || typeof postgresError.constraint !== "string") {
    return undefined;
  }
  if (postgresError.constraint === "catalog_place_hierarchy_acyclic") {
    return new CatalogPublicationError(
      "place_hierarchy_cycle",
      "publication would create a cycle in the catalog place hierarchy",
    );
  }
  if (
    postgresError.constraint === "catalog_problem_requires_boulder" ||
    postgresError.constraint === "catalog_boulder_kind_referenced"
  ) {
    return new CatalogPublicationError(
      "boulder_kind_invariant",
      "catalog problems must remain attached to a boulder place",
    );
  }
  return undefined;
}

function orderPlaces(changes: PlaceChange[], allChanges: Map<string, ProposalChange>): PlaceChange[] {
  const pending = new Map(changes.map((change) => [change.localRef, change]));
  const ordered: PlaceChange[] = [];
  const resolved = new Set<string>();

  while (pending.size > 0) {
    let progressed = false;
    for (const [localRef, change] of pending) {
      if (change.parent?.kind === "SOURCE") {
        const parentChange = allChanges.get(change.parent.localRef);
        if (!parentChange) {
          throw new CatalogPublicationError(
            "source_reference_missing",
            `place ${localRef} references missing source parent ${change.parent.localRef}`,
          );
        }
        if (parentChange.entityKind !== "PLACE") {
          throw new CatalogPublicationError(
            "source_reference_kind_mismatch",
            `place ${localRef} parent is not a place`,
          );
        }
        if (!resolved.has(parentChange.localRef)) continue;
      }
      ordered.push(change);
      resolved.add(localRef);
      pending.delete(localRef);
      progressed = true;
    }
    if (!progressed) {
      throw new CatalogPublicationError(
        "place_hierarchy_cycle",
        "proposal place hierarchy contains a cycle",
      );
    }
  }
  return ordered;
}

export class CatalogPublicationService {
  constructor(private readonly pool: DatabasePool) {}

  async publish(
    requestInput: CatalogPublicationRequest,
    curatorUserId: string,
  ): Promise<CatalogPublicationResult> {
    const request = CatalogPublicationRequestSchema.parse(requestInput);
    const curatorId = UuidSchema.parse(curatorUserId);
    const normalizedRequest = {
      ...request,
      decisions: [...request.decisions].sort((left, right) =>
        left.localRef.localeCompare(right.localRef),
      ),
    };
    const requestSha256 = sha256(canonicalJson(normalizedRequest));
    const client = await this.pool.connect();

    try {
      await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      await this.assertCatalogPublisher(client, curatorId);
      const proposalResult = await client.query<ProposalRow>(
        `
          SELECT state, source_system, source_record_id, source_version,
                 idempotency_key, schema_version, submitted_by, payload, payload_sha256
          FROM catalog.publication_proposals
          WHERE id = $1
          FOR UPDATE
        `,
        [request.proposalId],
      );
      const proposal = proposalResult.rows[0];
      if (!proposal) {
        throw new CatalogPublicationError("proposal_not_found", "catalog proposal was not found");
      }

      const parsedEnvelope = CatalogProposalEnvelopeV1Schema.safeParse(proposal.payload);
      if (!parsedEnvelope.success) {
        throw new CatalogPublicationError(
          "proposal_integrity_failed",
          "proposal payload does not match the catalog proposal contract",
        );
      }
      const envelope = parsedEnvelope.data;
      this.assertProposalIntegrity(proposal, envelope);

      if (proposal.state === "ACCEPTED") {
        const replay = await this.acceptedReplay(client, request.proposalId, requestSha256);
        await client.query("COMMIT");
        return replay;
      }
      if (!(["SUBMITTED", "IN_REVIEW"] as string[]).includes(proposal.state)) {
        throw new CatalogPublicationError(
          "proposal_not_publishable",
          `proposal in state ${proposal.state} cannot be published`,
        );
      }

      const topoChanges = envelope.changes.filter(
        (change): change is TopoChange => change.entityKind === "TOPO",
      );
      const topoCheckpoints = await this.loadTopoCheckpoints(
        client,
        request.proposalId,
        topoChanges,
      );

      const changes = new Map<string, ProposalChange>();
      for (const change of envelope.changes) {
        if (changes.has(change.localRef)) {
          throw new CatalogPublicationError(
            "duplicate_local_ref",
            `proposal contains duplicate localRef ${change.localRef}`,
          );
        }
        changes.set(change.localRef, change);
      }
      const decisions = new Map(request.decisions.map((decision) => [decision.localRef, decision]));
      if (
        decisions.size !== changes.size ||
        [...changes.keys()].some((localRef) => !decisions.has(localRef))
      ) {
        throw new CatalogPublicationError(
          "decision_set_mismatch",
          "publication decisions must cover every proposal change exactly once",
        );
      }

      const duplicateTargets = new Set<string>();
      for (const decision of decisions.values()) {
        if (decision.action === "CREATE") continue;
        if (duplicateTargets.has(decision.targetEntityId)) {
          throw new CatalogPublicationError(
            "duplicate_target",
            "one proposal cannot publish multiple changes into the same catalog entity",
          );
        }
        duplicateTargets.add(decision.targetEntityId);
      }

      const places = envelope.changes.filter(
        (change): change is PlaceChange => change.entityKind === "PLACE",
      );
      if (envelope.changes.some((change) => change.entityKind !== "TOPO")) {
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended('catalog.place-hierarchy.v1', 0))",
        );
      }
      const existingTargets = [...decisions.values()]
        .filter((decision): decision is Exclude<PublicationDecision, { action: "CREATE" }> =>
          decision.action !== "CREATE",
        )
        .map((decision) => decision.targetEntityId)
        .sort();
      if (existingTargets.length > 0) {
        await client.query(
          `
            SELECT id
            FROM catalog.entities
            WHERE id = ANY($1::uuid[])
            ORDER BY id
            FOR UPDATE
          `,
          [existingTargets],
        );
      }

      const published = new Map<string, PublishedEntity>();
      const preparationOrder = [...envelope.changes].sort((left, right) => {
        const leftDecision = decisions.get(left.localRef)!;
        const rightDecision = decisions.get(right.localRef)!;
        const leftKey =
          leftDecision.action === "CREATE"
            ? `1:${left.localRef}`
            : `0:${leftDecision.targetEntityId}`;
        const rightKey =
          rightDecision.action === "CREATE"
            ? `1:${right.localRef}`
            : `0:${rightDecision.targetEntityId}`;
        return leftKey.localeCompare(rightKey);
      });
      for (const change of preparationOrder) {
        published.set(
          change.localRef,
          await this.prepareEntity(
            client,
            envelope,
            change,
            decisions.get(change.localRef)!,
          ),
        );
      }

      const plannedParents = new Map<string, string | undefined>();
      for (const change of places) {
        plannedParents.set(
          change.localRef,
          await this.resolvePlaceParent(client, change, changes, published),
        );
      }
      await this.assertFinalPlaceGraphIsAcyclic(client, places, published, plannedParents);

      for (const change of orderPlaces(places, changes)) {
        const parentId = plannedParents.get(change.localRef);
        const entity = published.get(change.localRef)!;

        if (entity.version === 1) {
          await client.query(
            `
              INSERT INTO catalog.places (
                entity_id, place_kind, parent_entity_id, canonical_name, aliases, location
              ) VALUES (
                $1, $2, $3, $4, $5,
                CASE WHEN $6::jsonb IS NULL THEN NULL
                     ELSE ST_SetSRID(ST_GeomFromGeoJSON($6::jsonb), 4326)
                END
              )
            `,
            [
              entity.entityId,
              change.placeKind,
              parentId,
              change.name,
              change.aliases,
              change.location ? JSON.stringify(change.location) : null,
            ],
          );
        } else {
          const updated = await client.query(
            `
              UPDATE catalog.places
              SET place_kind = $2,
                  parent_entity_id = $3,
                  canonical_name = $4,
                  aliases = $5,
                  location = CASE WHEN $6::jsonb IS NULL THEN NULL
                                  ELSE ST_SetSRID(ST_GeomFromGeoJSON($6::jsonb), 4326)
                             END
              WHERE entity_id = $1
            `,
            [
              entity.entityId,
              change.placeKind,
              parentId,
              change.name,
              change.aliases,
              change.location ? JSON.stringify(change.location) : null,
            ],
          );
          if (updated.rowCount !== 1) {
            throw new CatalogPublicationError("catalog_shape_missing", "catalog place row is missing");
          }
        }
        await this.recordPublication(
          client,
          request.proposalId,
          envelope,
          change,
          decisions.get(change.localRef)!,
          entity,
          curatorId,
          request.reason,
          requestSha256,
          { parentEntityId: parentId },
        );
        published.set(change.localRef, entity);
      }

      const problems = envelope.changes.filter(
        (change): change is ProblemChange => change.entityKind === "PROBLEM",
      );
      for (const change of problems) {
        const boulderId = await this.resolveReference(client, change.boulder, published, "BOULDER");
        if (!boulderId) {
          throw new CatalogPublicationError("boulder_required", "problem must reference a boulder");
        }
        const entity = published.get(change.localRef)!;
        if (entity.version === 1) {
          await client.query(
            `
              INSERT INTO catalog.problems (
                entity_id, boulder_entity_id, canonical_name, grade_system, grade_value, description
              ) VALUES ($1, $2, $3, $4, $5, $6)
            `,
            [
              entity.entityId,
              boulderId,
              change.name,
              change.gradeSystem ?? null,
              change.gradeValue ?? null,
              change.description ?? null,
            ],
          );
        } else {
          const updated = await client.query(
            `
              UPDATE catalog.problems
              SET boulder_entity_id = $2,
                  canonical_name = $3,
                  grade_system = $4,
                  grade_value = $5,
                  description = $6
              WHERE entity_id = $1
            `,
            [
              entity.entityId,
              boulderId,
              change.name,
              change.gradeSystem ?? null,
              change.gradeValue ?? null,
              change.description ?? null,
            ],
          );
          if (updated.rowCount !== 1) {
            throw new CatalogPublicationError("catalog_shape_missing", "catalog problem row is missing");
          }
        }
        await this.recordPublication(
          client,
          request.proposalId,
          envelope,
          change,
          decisions.get(change.localRef)!,
          entity,
          curatorId,
          request.reason,
          requestSha256,
          { boulderEntityId: boulderId },
        );
        published.set(change.localRef, entity);
      }

      for (const change of topoChanges) {
        const checkpoint = topoCheckpoints.get(change.localRef)!;
        const entity = published.get(change.localRef)!;
        if (entity.version === 1) {
          await client.query(
            `
              INSERT INTO catalog.topos (
                entity_id, photo_asset_id, export_asset_id,
                background_sha256, drawing_document_id, media_checkpoint_id
              ) VALUES ($1, $2, $3, $4, $5, $6)
            `,
            [
              entity.entityId,
              checkpoint.photo_asset_id,
              checkpoint.export_asset_id,
              checkpoint.background_pixel_sha256,
              checkpoint.drawing_document_id,
              checkpoint.id,
            ],
          );
        } else {
          const updated = await client.query(
            `
              UPDATE catalog.topos
              SET photo_asset_id = $2,
                  export_asset_id = $3,
                  background_sha256 = $4,
                  drawing_document_id = $5,
                  media_checkpoint_id = $6
              WHERE entity_id = $1
            `,
            [
              entity.entityId,
              checkpoint.photo_asset_id,
              checkpoint.export_asset_id,
              checkpoint.background_pixel_sha256,
              checkpoint.drawing_document_id,
              checkpoint.id,
            ],
          );
          if (updated.rowCount !== 1) {
            throw new CatalogPublicationError("catalog_shape_missing", "catalog topo row is missing");
          }
          await client.query("DELETE FROM catalog.topo_lines WHERE topo_entity_id = $1", [
            entity.entityId,
          ]);
        }

        const resolvedProblems: Record<string, string> = {};
        for (const [sortOrder, line] of change.lines.entries()) {
          const problemId = await this.resolveProblemReference(client, line.problem, published);
          resolvedProblems[line.layerId] = problemId;
          await client.query(
            `
              INSERT INTO catalog.topo_lines (
                topo_entity_id, problem_entity_id, layer_id, label, sort_order
              ) VALUES ($1, $2, $3, $4, $5)
            `,
            [entity.entityId, problemId, line.layerId, line.label, sortOrder],
          );
        }
        await this.recordPublication(
          client,
          request.proposalId,
          envelope,
          change,
          decisions.get(change.localRef)!,
          entity,
          curatorId,
          request.reason,
          requestSha256,
          {
            mediaCheckpointId: checkpoint.id,
            photoAssetId: checkpoint.photo_asset_id,
            exportAssetId: checkpoint.export_asset_id,
            ...Object.fromEntries(
              Object.entries(resolvedProblems).map(([layerId, problemId]) => [
                `problem:${layerId}`,
                problemId,
              ]),
            ),
          },
        );
        published.set(change.localRef, entity);
      }

      const resultEntities = [...published.entries()]
        .map(([localRef, entity]) => ({
          localRef,
          entityId: entity.entityId,
          version: entity.version,
        }))
        .sort((left, right) => left.localRef.localeCompare(right.localRef));
      const receiptResult = { proposalId: request.proposalId, entities: resultEntities };
      const receiptJson = canonicalJson(receiptResult);
      await client.query(
        `
          INSERT INTO catalog.publication_receipts (
            proposal_id, request_sha256, result, result_sha256, published_by
          ) VALUES ($1, $2, $3::jsonb, $4, $5)
        `,
        [request.proposalId, requestSha256, receiptJson, sha256(receiptJson), curatorId],
      );
      await client.query(
        "UPDATE catalog.publication_proposals SET state = 'ACCEPTED' WHERE id = $1",
        [request.proposalId],
      );
      await client.query(
        `
          INSERT INTO catalog.outbox (topic, aggregate_id, payload)
          VALUES ('catalog.proposal.accepted', $1, $2::jsonb)
        `,
        [request.proposalId, JSON.stringify({ proposalId: request.proposalId, entities: resultEntities })],
      );
      await client.query(
        `
          INSERT INTO audit.events (actor_user_id, action, target_type, target_id, detail)
          VALUES ($1, 'catalog.proposal.published', 'catalog.proposal', $2, $3::jsonb)
        `,
        [curatorId, request.proposalId, JSON.stringify({ requestSha256, entities: resultEntities })],
      );
      await client.query("COMMIT");
      return { proposalId: request.proposalId, created: true, entities: resultEntities };
    } catch (error) {
      await client.query("ROLLBACK");
      const constraintError = publicationConstraintError(error);
      if (constraintError) throw constraintError;
      throw error;
    } finally {
      client.release();
    }
  }

  private async prepareEntity(
    client: PoolClient,
    envelope: CatalogProposalEnvelopeV1,
    change: PlaceChange | ProblemChange | TopoChange,
    decision: PublicationDecision,
  ): Promise<PublishedEntity> {
    if (decision.action === "CREATE") {
      if (change.targetCatalogEntityId !== undefined) {
        throw new CatalogPublicationError(
          "target_decision_mismatch",
          `${change.localRef} declares a catalog target and cannot be created`,
        );
      }
      const entityId = randomUUID();
      await client.query(
        `
          INSERT INTO catalog.entities (id, kind, visibility, current_version)
          VALUES ($1, $2, $3, 1)
        `,
        [entityId, change.entityKind, change.visibility],
      );
      return { entityId, version: 1 };
    }

    if (decision.action === "UPDATE") {
      if (
        change.targetCatalogEntityId !== decision.targetEntityId ||
        change.baseCatalogVersion !== decision.expectedVersion
      ) {
        throw new CatalogPublicationError(
          "target_decision_mismatch",
          `${change.localRef} update decision does not match its observed catalog target/version`,
        );
      }
    } else if (
      change.targetCatalogEntityId !== undefined &&
      (change.targetCatalogEntityId !== decision.targetEntityId ||
        change.baseCatalogVersion !== decision.expectedVersion)
    ) {
      throw new CatalogPublicationError(
        "target_decision_mismatch",
        `${change.localRef} merge decision conflicts with its observed catalog target/version`,
      );
    }

    const target = await client.query<{
      kind: string;
      state: string;
      current_version: number;
    }>(
      `
        SELECT kind, state, current_version
        FROM catalog.entities
        WHERE id = $1
        FOR UPDATE
      `,
      [decision.targetEntityId],
    );
    const entity = target.rows[0];
    if (!entity) {
      throw new CatalogPublicationError("target_not_found", "catalog target was not found");
    }
    if (entity.kind !== change.entityKind || entity.state !== "PUBLISHED") {
      throw new CatalogPublicationError(
        "target_not_publishable",
        "catalog target kind or state is incompatible with the proposal change",
      );
    }
    if (entity.current_version !== decision.expectedVersion) {
      throw new CatalogPublicationError(
        "catalog_version_conflict",
        `catalog target changed from version ${decision.expectedVersion} to ${entity.current_version}`,
      );
    }

    const source = await client.query<{ entity_id: string }>(
      `
        SELECT entity_id
        FROM catalog.source_references
        WHERE source_system = $1 AND source_record_id = $2 AND source_entity_ref = $3
        FOR UPDATE
      `,
      [envelope.sourceSystem, envelope.sourceRecordId, change.localRef],
    );
    const existingSourceEntity = source.rows[0]?.entity_id;
    if (decision.action === "UPDATE" && existingSourceEntity !== decision.targetEntityId) {
      throw new CatalogPublicationError(
        "source_reference_mismatch",
        "UPDATE requires an existing source reference to the selected target",
      );
    }
    if (decision.action === "MERGE" && existingSourceEntity !== undefined) {
      throw new CatalogPublicationError(
        "source_already_linked",
        "MERGE is only valid for a source record not already linked to a catalog entity",
      );
    }

    await client.query(
      `
        UPDATE catalog.entities
        SET visibility = $2, current_version = current_version + 1
        WHERE id = $1
      `,
      [decision.targetEntityId, change.visibility],
    );
    return { entityId: decision.targetEntityId, version: entity.current_version + 1 };
  }

  private async assertCatalogPublisher(client: PoolClient, userId: string): Promise<void> {
    const access = await client.query<{ effect: "ALLOW" | "DENY" }>(
      `
        WITH effective_principals AS (
          SELECT users.id
          FROM iam.users AS users
          JOIN iam.applications AS applications ON applications.key = 'catalog'
          WHERE users.id = $1 AND users.status = 'ACTIVE' AND applications.enabled = true
          UNION
          SELECT memberships.group_id
          FROM iam.group_memberships AS memberships
          JOIN iam.users AS users ON users.id = memberships.user_id
          JOIN iam.applications AS applications ON applications.key = 'catalog'
          WHERE memberships.user_id = $1
            AND users.status = 'ACTIVE'
            AND applications.enabled = true
        ), effects AS (
          SELECT grants.effect
          FROM iam.role_grants AS grants
          JOIN effective_principals AS principals ON principals.id = grants.principal_id
          JOIN iam.roles AS roles ON roles.id = grants.role_id
          JOIN iam.role_permissions AS permissions ON permissions.role_id = roles.id
          WHERE roles.application_key = 'catalog'
            AND permissions.permission_key = 'catalog.publish'
            AND grants.resource_type IS NULL
            AND (grants.expires_at IS NULL OR grants.expires_at > clock_timestamp())
          UNION ALL
          SELECT overrides.effect
          FROM iam.permission_overrides AS overrides
          JOIN effective_principals AS principals ON principals.id = overrides.principal_id
          WHERE overrides.application_key = 'catalog'
            AND overrides.permission_key = 'catalog.publish'
            AND overrides.resource_type IS NULL
            AND (overrides.expires_at IS NULL OR overrides.expires_at > clock_timestamp())
        )
        SELECT effect FROM effects
      `,
      [userId],
    );
    if (
      access.rows.some((row) => row.effect === "DENY") ||
      !access.rows.some((row) => row.effect === "ALLOW")
    ) {
      throw new CatalogPublicationError(
        "permission_denied",
        "catalog.publish permission is required",
      );
    }
  }

  private async resolveReference(
    client: PoolClient,
    reference: PlaceChange["parent"] | ProblemChange["boulder"],
    published: Map<string, PublishedEntity>,
    requiredPlaceKind: "PLACE" | "BOULDER",
  ): Promise<string | undefined> {
    if (!reference) return undefined;
    const entityId =
      reference.kind === "SOURCE"
        ? published.get(reference.localRef)?.entityId
        : reference.catalogEntityId;
    if (!entityId) {
      throw new CatalogPublicationError(
        "source_reference_unresolved",
        "proposal source reference has not been published",
      );
    }
    const target = await client.query<{ kind: string; place_kind: string | null }>(
      `
        SELECT entities.kind, places.place_kind::text
        FROM catalog.entities AS entities
        LEFT JOIN catalog.places AS places ON places.entity_id = entities.id
        WHERE entities.id = $1 AND entities.state = 'PUBLISHED'
      `,
      [entityId],
    );
    const row = target.rows[0];
    if (
      !row ||
      row.kind !== "PLACE" ||
      (requiredPlaceKind === "BOULDER" && row.place_kind !== "BOULDER")
    ) {
      throw new CatalogPublicationError(
        "reference_kind_mismatch",
        `reference must resolve to a published ${requiredPlaceKind.toLowerCase()}`,
      );
    }
    return entityId;
  }

  private async resolveProblemReference(
    client: PoolClient,
    reference: TopoChange["lines"][number]["problem"],
    published: Map<string, PublishedEntity>,
  ): Promise<string> {
    const entityId = reference.kind === "SOURCE"
      ? published.get(reference.localRef)?.entityId
      : reference.catalogEntityId;
    if (!entityId) {
      throw new CatalogPublicationError(
        "source_reference_unresolved",
        "topo problem source reference has not been published",
      );
    }
    const target = await client.query<{ id: string }>(
      `
        SELECT entities.id
        FROM catalog.entities AS entities
        JOIN catalog.problems AS problems ON problems.entity_id = entities.id
        WHERE entities.id = $1
          AND entities.kind = 'PROBLEM'
          AND entities.state = 'PUBLISHED'
      `,
      [entityId],
    );
    if (!target.rows[0]) {
      throw new CatalogPublicationError(
        "reference_kind_mismatch",
        "topo line reference must resolve to a published problem",
      );
    }
    return target.rows[0].id;
  }

  private assertProposalIntegrity(
    proposal: ProposalRow,
    envelope: CatalogProposalEnvelopeV1,
  ): void {
    if (sha256(canonicalJson(envelope)) !== proposal.payload_sha256) {
      throw new CatalogPublicationError(
        "proposal_integrity_failed",
        "proposal payload does not match its recorded digest",
      );
    }
    if (
      proposal.source_system !== envelope.sourceSystem ||
      proposal.source_record_id !== envelope.sourceRecordId ||
      proposal.source_version !== envelope.sourceVersion ||
      proposal.idempotency_key !== envelope.idempotencyKey ||
      proposal.schema_version !== envelope.schemaVersion ||
      proposal.submitted_by !== envelope.submittedByUserId
    ) {
      throw new CatalogPublicationError(
        "proposal_integrity_failed",
        "proposal envelope does not match its recorded identity metadata",
      );
    }
  }

  private async resolvePlaceParent(
    client: PoolClient,
    change: PlaceChange,
    changes: Map<string, ProposalChange>,
    published: Map<string, PublishedEntity>,
  ): Promise<string | undefined> {
    if (!change.parent) return undefined;
    if (change.parent.kind === "SOURCE") {
      const parentChange = changes.get(change.parent.localRef);
      if (!parentChange) {
        throw new CatalogPublicationError(
          "source_reference_missing",
          `place ${change.localRef} references missing source parent ${change.parent.localRef}`,
        );
      }
      if (parentChange.entityKind !== "PLACE") {
        throw new CatalogPublicationError(
          "source_reference_kind_mismatch",
          `place ${change.localRef} parent is not a place`,
        );
      }
      const parent = published.get(change.parent.localRef);
      if (!parent) {
        throw new CatalogPublicationError(
          "source_reference_unresolved",
          `place ${change.localRef} source parent has not been prepared`,
        );
      }
      return parent.entityId;
    }

    const target = await client.query<{ entity_id: string }>(
      `
        SELECT places.entity_id
        FROM catalog.places AS places
        JOIN catalog.entities AS entities ON entities.id = places.entity_id
        WHERE places.entity_id = $1 AND entities.state = 'PUBLISHED'
      `,
      [change.parent.catalogEntityId],
    );
    if (!target.rows[0]) {
      throw new CatalogPublicationError(
        "reference_kind_mismatch",
        "catalog parent must resolve to a published place",
      );
    }
    return target.rows[0].entity_id;
  }

  private async assertFinalPlaceGraphIsAcyclic(
    client: PoolClient,
    places: PlaceChange[],
    published: Map<string, PublishedEntity>,
    plannedParents: Map<string, string | undefined>,
  ): Promise<void> {
    const existing = await client.query<{ entity_id: string; parent_entity_id: string | null }>(
      "SELECT entity_id, parent_entity_id FROM catalog.places",
    );
    const parents = new Map<string, string | undefined>(
      existing.rows.map((row) => [row.entity_id, row.parent_entity_id ?? undefined]),
    );
    for (const place of places) {
      const entity = published.get(place.localRef);
      if (!entity) {
        throw new CatalogPublicationError(
          "source_reference_unresolved",
          `place ${place.localRef} has not been prepared`,
        );
      }
      parents.set(entity.entityId, plannedParents.get(place.localRef));
    }

    const state = new Map<string, "VISITING" | "DONE">();
    const visit = (entityId: string): void => {
      const current = state.get(entityId);
      if (current === "VISITING") {
        throw new CatalogPublicationError(
          "place_hierarchy_cycle",
          "publication would create a cycle in the catalog place hierarchy",
        );
      }
      if (current === "DONE") return;
      state.set(entityId, "VISITING");
      const parentId = parents.get(entityId);
      if (parentId !== undefined) visit(parentId);
      state.set(entityId, "DONE");
    };
    for (const entityId of parents.keys()) visit(entityId);
  }

  private async recordPublication(
    client: PoolClient,
    proposalId: string,
    envelope: CatalogProposalEnvelopeV1,
    change: PlaceChange | ProblemChange | TopoChange,
    decision: PublicationDecision,
    entity: PublishedEntity,
    curatorUserId: string,
    reason: string,
    requestSha256: string,
    resolvedReferences: Record<string, string | undefined>,
  ): Promise<void> {
    const decisionResult = await client.query<{ id: string }>(
      `
        INSERT INTO catalog.proposal_decisions (
          proposal_id, decision, decided_by, reason, detail
        ) VALUES ($1, $2, $3, $4, $5::jsonb)
        RETURNING id
      `,
      [
        proposalId,
        decision.action,
        curatorUserId,
        reason,
        JSON.stringify({ localRef: change.localRef, requestSha256 }),
      ],
    );
    const decisionId = decisionResult.rows[0]!.id;
    const snapshot = {
      schemaVersion: envelope.schemaVersion,
      sourceSystem: envelope.sourceSystem,
      sourceRecordId: envelope.sourceRecordId,
      sourceVersion: envelope.sourceVersion,
      change,
      resolvedReferences,
    };
    const snapshotJson = canonicalJson(snapshot);
    await client.query(
      `
        INSERT INTO catalog.entity_versions (
          entity_id, version, proposal_id, snapshot, snapshot_sha256, published_by
        ) VALUES ($1, $2, $3, $4::jsonb, $5, $6)
      `,
      [
        entity.entityId,
        entity.version,
        proposalId,
        snapshotJson,
        sha256(snapshotJson),
        curatorUserId,
      ],
    );
    await client.query(
      `
        INSERT INTO catalog.source_references (
          entity_id, source_system, source_record_id, source_entity_ref,
          source_version, linked_by_proposal_id
        ) VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT (source_system, source_record_id, source_entity_ref)
        DO NOTHING
      `,
      [
        entity.entityId,
        envelope.sourceSystem,
        envelope.sourceRecordId,
        change.localRef,
        envelope.sourceVersion,
        proposalId,
      ],
    );
    const sourceReference = await client.query<{ entity_id: string }>(
      `
        SELECT entity_id
        FROM catalog.source_references
        WHERE source_system = $1 AND source_record_id = $2 AND source_entity_ref = $3
      `,
      [envelope.sourceSystem, envelope.sourceRecordId, change.localRef],
    );
    if (sourceReference.rows[0]?.entity_id !== entity.entityId) {
      throw new CatalogPublicationError(
        "source_reference_conflict",
        "source entity is already linked to a different catalog entity",
      );
    }
    await client.query(
      `
        INSERT INTO catalog.source_observations (
          entity_id, proposal_id, source_system, source_record_id,
          source_entity_ref, source_version, observed_by
        ) VALUES ($1, $2, $3, $4, $5, $6, $7)
      `,
      [
        entity.entityId,
        proposalId,
        envelope.sourceSystem,
        envelope.sourceRecordId,
        change.localRef,
        envelope.sourceVersion,
        curatorUserId,
      ],
    );
    await client.query(
      `
        INSERT INTO catalog.proposal_entity_links (
          proposal_id, source_entity_ref, entity_id, decision_id
        ) VALUES ($1, $2, $3, $4)
      `,
      [proposalId, change.localRef, entity.entityId, decisionId],
    );
  }

  private async acceptedReplay(
    client: PoolClient,
    proposalId: string,
    requestSha256: string,
  ): Promise<CatalogPublicationResult> {
    const receipt = await client.query<{
      request_sha256: string;
      result: unknown;
      result_sha256: string;
    }>(
      `
        SELECT request_sha256, result, result_sha256
        FROM catalog.publication_receipts
        WHERE proposal_id = $1
      `,
      [proposalId],
    );
    const row = receipt.rows[0];
    if (!row || row.request_sha256 !== requestSha256) {
      throw new CatalogPublicationError(
        "publication_replay_conflict",
        "accepted proposal was published with a different decision request",
      );
    }
    const parsed = PublicationReceiptResultSchema.safeParse(row.result);
    if (
      !parsed.success ||
      parsed.data.proposalId !== proposalId ||
      sha256(canonicalJson(parsed.data)) !== row.result_sha256
    ) {
      throw new CatalogPublicationError(
        "publication_receipt_invalid",
        "accepted proposal publication receipt failed integrity validation",
      );
    }
    return {
      proposalId,
      created: false,
      entities: parsed.data.entities,
    };
  }

  private async loadTopoCheckpoints(
    client: PoolClient,
    proposalId: string,
    changes: TopoChange[],
  ): Promise<Map<string, TopoCheckpointRow>> {
    if (changes.length === 0) return new Map();
    const result = await client.query<TopoCheckpointRow>(
      `
        SELECT id, topo_local_ref, photo_asset_id, export_asset_id,
               photo_blob_sha256, background_pixel_sha256,
               drawing_document_id, drawing_export_bundle_id,
               export_bundle_sha256
        FROM catalog.rockdev_topo_media_checkpoints
        WHERE proposal_id = $1
        ORDER BY topo_local_ref
      `,
      [proposalId],
    );
    const checkpoints = new Map(result.rows.map((row) => [row.topo_local_ref, row]));
    if (
      checkpoints.size !== changes.length ||
      changes.some((change) => {
        const checkpoint = checkpoints.get(change.localRef);
        return !checkpoint ||
          checkpoint.photo_blob_sha256 !== change.photoBlobSha256 ||
          checkpoint.background_pixel_sha256 !== change.backgroundPixelSha256 ||
          checkpoint.drawing_document_id !== change.drawingDocumentId ||
          checkpoint.drawing_export_bundle_id !== change.drawingExportBundleId ||
          checkpoint.export_bundle_sha256 !== change.exportBundleSha256;
      })
    ) {
      throw new CatalogPublicationError(
        "topo_media_not_imported",
        "topo publication requires an exact Catalog media-import checkpoint",
      );
    }
    return checkpoints;
  }
}
