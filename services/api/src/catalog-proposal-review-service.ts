import { createHash } from "node:crypto";
import {
  canonicalJson,
  CatalogProposalDecisionKindSchema,
  CatalogProposalDispositionRequestSchema,
  CatalogProposalDispositionResponseSchema,
  CatalogProposalEnvelopeV1Schema,
  CatalogProposalPublicationResultSchema,
  CatalogProposalReferencedEntitySchema,
  CatalogProposalReviewDecisionSchema,
  CatalogProposalReviewDetailSchema,
  CatalogProposalReviewPageSchema,
  CatalogProposalReviewSummarySchema,
  CatalogRockdevMediaImportResultV1Schema,
  UuidSchema,
  type CatalogProposalDispositionRequest,
  type CatalogProposalDispositionResponse,
  type CatalogProposalEnvelopeV1,
  type CatalogProposalReviewDetail,
  type CatalogProposalReviewPage,
  type CatalogProposalReviewSort,
  type CatalogProposalSource,
  type CatalogProposalState,
  type CatalogSortDirection,
} from "@topomare/contracts";
import type { PoolClient } from "pg";
import { z } from "zod";
import type { DatabasePool } from "./database.js";

type ProposalEntityKind = CatalogProposalEnvelopeV1["changes"][number]["entityKind"];

export interface CatalogProposalReviewListInput {
  query: string;
  sourceSystem?: CatalogProposalSource;
  state?: CatalogProposalState;
  entityKind?: ProposalEntityKind;
  sort: CatalogProposalReviewSort;
  direction: CatalogSortDirection;
  limit: number;
  offset: number;
}

interface ProposalSummaryRow {
  id: string | null;
  source_system: CatalogProposalSource | null;
  source_record_id: string | null;
  source_version: string | null;
  state: CatalogProposalState | null;
  title: string | null;
  payload_sha256: string | null;
  submitted_by: string | null;
  submitted_by_name: string | null;
  submitted_at: Date | string | null;
  updated_at: Date | string | null;
  change_count: number | null;
  place_count: number | null;
  problem_count: number | null;
  topo_count: number | null;
  evidence_count: number | null;
  total_count: number;
}

interface ProposalDetailRow extends Omit<ProposalSummaryRow, "total_count"> {
  id: string;
  source_system: CatalogProposalSource;
  source_record_id: string;
  source_version: string;
  idempotency_key: string;
  schema_version: number;
  submitted_by: string;
  state: CatalogProposalState;
  payload: unknown;
  payload_sha256: string;
}

interface DecisionRow {
  id: string;
  decision: string;
  decided_by: string;
  decided_by_name: string;
  reason: string;
  detail: unknown;
  decided_at: Date | string;
  source_entity_ref: string | null;
  entity_id: string | null;
  version: number | null;
}

interface ReceiptRow {
  request_sha256: string;
  result: unknown;
  result_sha256: string;
  published_by: string;
  published_by_name: string;
  published_at: Date | string;
}

interface MediaImportReceiptRow {
  request_sha256: string;
  result: unknown;
  result_sha256: string;
  computed_result_sha256: string;
  imported_by: string;
  imported_at: Date | string;
}

const DecisionDetailSchema = z.object({
  localRef: z.string().min(1).max(255).optional(),
  requestSha256: z.string().regex(/^[a-f0-9]{64}$/u).optional(),
  idempotencyKey: z.string().min(1).max(255).optional(),
});

const ReceiptResultSchema = z
  .object({
    proposalId: UuidSchema,
    entities: z
      .array(
        z
          .object({
            localRef: z.string().min(1).max(255),
            entityId: UuidSchema,
            version: z.number().int().positive(),
          })
          .strict(),
      )
      .min(1)
      .max(1_000),
  })
  .strict();

const MediaImportStoredResultSchema = CatalogRockdevMediaImportResultV1Schema.omit({
  resultSha256: true,
  created: true,
});

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function iso(value: Date | string): string {
  return new Date(value).toISOString();
}

function titleForEnvelope(envelope: CatalogProposalEnvelopeV1): string {
  for (const change of envelope.changes) {
    if ("name" in change && change.name.trim() !== "") return change.name;
  }
  return envelope.sourceRecordId.slice(0, 240);
}

function changeCounts(envelope: CatalogProposalEnvelopeV1) {
  return {
    total: envelope.changes.length,
    places: envelope.changes.filter((change) => change.entityKind === "PLACE").length,
    problems: envelope.changes.filter((change) => change.entityKind === "PROBLEM").length,
    topos: envelope.changes.filter((change) => change.entityKind === "TOPO").length,
  };
}

function summaryFromRow(row: ProposalSummaryRow) {
  if (
    !row.id ||
    !row.source_system ||
    !row.source_record_id ||
    !row.source_version ||
    !row.state ||
    !row.title ||
    !row.payload_sha256 ||
    !row.submitted_by ||
    !row.submitted_by_name ||
    !row.submitted_at ||
    !row.updated_at ||
    row.change_count === null ||
    row.place_count === null ||
    row.problem_count === null ||
    row.topo_count === null ||
    row.evidence_count === null
  ) {
    return undefined;
  }
  return CatalogProposalReviewSummarySchema.parse({
    id: row.id,
    sourceSystem: row.source_system,
    sourceRecordId: row.source_record_id,
    sourceVersion: row.source_version,
    state: row.state,
    title: row.title,
    payloadSha256: row.payload_sha256,
    submittedBy: { userId: row.submitted_by, displayName: row.submitted_by_name },
    submittedAt: iso(row.submitted_at),
    updatedAt: iso(row.updated_at),
    changes: {
      total: row.change_count,
      places: row.place_count,
      problems: row.problem_count,
      topos: row.topo_count,
    },
    evidenceCount: row.evidence_count,
  });
}

export class CatalogProposalReviewError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

export class CatalogProposalReviewService {
  constructor(private readonly pool: DatabasePool) {}

  async list(userIdInput: string, input: CatalogProposalReviewListInput): Promise<CatalogProposalReviewPage> {
    const userId = UuidSchema.parse(userIdInput);
    const query = input.query.trim();
    const result = await this.pool.query<ProposalSummaryRow>(
      `
        WITH effective_principals(id) AS (
          SELECT users.id
          FROM iam.users AS users
          JOIN iam.applications AS applications ON applications.key = 'catalog'
          WHERE users.id = $1
            AND users.status = 'ACTIVE'
            AND applications.enabled = true
          UNION
          SELECT memberships.group_id
          FROM iam.group_memberships AS memberships
          JOIN iam.users AS users ON users.id = memberships.user_id
          JOIN iam.applications AS applications ON applications.key = 'catalog'
          WHERE memberships.user_id = $1
            AND users.status = 'ACTIVE'
            AND applications.enabled = true
        ), proposal_effects AS (
          SELECT proposals.id AS proposal_id, grants.effect
          FROM catalog.publication_proposals AS proposals
          JOIN iam.role_grants AS grants
            ON grants.principal_id IN (SELECT id FROM effective_principals)
          JOIN iam.roles AS roles ON roles.id = grants.role_id
          JOIN iam.role_permissions AS permissions ON permissions.role_id = roles.id
          WHERE roles.application_key = 'catalog'
            AND permissions.permission_key = 'catalog.review'
            AND (grants.expires_at IS NULL OR grants.expires_at > clock_timestamp())
            AND (
              grants.resource_type IS NULL
              OR (
                grants.resource_type = 'catalog.proposal'
                AND grants.resource_id = proposals.id::text
              )
            )
          UNION ALL
          SELECT proposals.id, overrides.effect
          FROM catalog.publication_proposals AS proposals
          JOIN iam.permission_overrides AS overrides
            ON overrides.principal_id IN (SELECT id FROM effective_principals)
          WHERE overrides.application_key = 'catalog'
            AND overrides.permission_key = 'catalog.review'
            AND (overrides.expires_at IS NULL OR overrides.expires_at > clock_timestamp())
            AND (
              overrides.resource_type IS NULL
              OR (
                overrides.resource_type = 'catalog.proposal'
                AND overrides.resource_id = proposals.id::text
              )
            )
        ), authorized AS (
          SELECT proposals.*
          FROM catalog.publication_proposals AS proposals
          WHERE EXISTS (
              SELECT 1 FROM proposal_effects
              WHERE proposal_id = proposals.id AND effect = 'ALLOW'
            )
            AND NOT EXISTS (
              SELECT 1 FROM proposal_effects
              WHERE proposal_id = proposals.id AND effect = 'DENY'
            )
        ), metadata AS (
          SELECT proposals.id,
                 proposals.source_system::text AS source_system,
                 proposals.source_record_id,
                 proposals.source_version,
                 proposals.state::text AS state,
                 left(coalesce((
                   SELECT nullif(btrim(change.value->>'name'), '')
                   FROM jsonb_array_elements(proposals.payload->'changes')
                     WITH ORDINALITY AS change(value, ordinal)
                   WHERE change.value ? 'name'
                   ORDER BY change.ordinal
                   LIMIT 1
                 ), proposals.source_record_id), 240) AS title,
                 proposals.payload_sha256,
                 proposals.submitted_by,
                 users.display_name AS submitted_by_name,
                 proposals.submitted_at,
                 proposals.updated_at,
                 jsonb_array_length(proposals.payload->'changes') AS change_count,
                 (
                   SELECT count(*)::integer
                   FROM jsonb_array_elements(proposals.payload->'changes') AS change
                   WHERE change->>'entityKind' = 'PLACE'
                 ) AS place_count,
                 (
                   SELECT count(*)::integer
                   FROM jsonb_array_elements(proposals.payload->'changes') AS change
                   WHERE change->>'entityKind' = 'PROBLEM'
                 ) AS problem_count,
                 (
                   SELECT count(*)::integer
                   FROM jsonb_array_elements(proposals.payload->'changes') AS change
                   WHERE change->>'entityKind' = 'TOPO'
                 ) AS topo_count,
                 jsonb_array_length(proposals.payload->'provenance') AS evidence_count,
                 proposals.payload
          FROM authorized AS proposals
          JOIN iam.users AS users ON users.id = proposals.submitted_by
        ), filtered AS (
          SELECT metadata.*
          FROM metadata
          WHERE ($3::text IS NULL OR metadata.source_system = $3)
            AND ($4::text IS NULL OR metadata.state = $4)
            AND (
              $5::text IS NULL
              OR EXISTS (
                SELECT 1
                FROM jsonb_array_elements(metadata.payload->'changes') AS change
                WHERE change->>'entityKind' = $5
              )
            )
            AND (
              $2 = ''
              OR unaccent(metadata.source_record_id) ILIKE '%' || unaccent($2) || '%'
              OR unaccent(metadata.source_version) ILIKE '%' || unaccent($2) || '%'
              OR EXISTS (
                SELECT 1
                FROM jsonb_array_elements(metadata.payload->'changes') AS change
                WHERE unaccent(coalesce(change->>'name', '')) ILIKE '%' || unaccent($2) || '%'
                   OR unaccent(coalesce(change->>'localRef', '')) ILIKE '%' || unaccent($2) || '%'
              )
              OR EXISTS (
                SELECT 1
                FROM jsonb_array_elements(metadata.payload->'provenance') AS evidence
                WHERE unaccent(coalesce(evidence->>'reference', '')) ILIKE '%' || unaccent($2) || '%'
                   OR unaccent(coalesce(evidence->>'citation', '')) ILIKE '%' || unaccent($2) || '%'
              )
            )
        ), page AS (
          SELECT *
          FROM filtered
          ORDER BY
            CASE WHEN $6 = 'SUBMITTED' AND $7 = 'ASC' THEN submitted_at END ASC NULLS LAST,
            CASE WHEN $6 = 'SUBMITTED' AND $7 = 'DESC' THEN submitted_at END DESC NULLS LAST,
            CASE WHEN $6 = 'UPDATED' AND $7 = 'ASC' THEN updated_at END ASC NULLS LAST,
            CASE WHEN $6 = 'UPDATED' AND $7 = 'DESC' THEN updated_at END DESC NULLS LAST,
            CASE WHEN $6 = 'SOURCE' AND $7 = 'ASC'
              THEN concat_ws(':', source_system, source_record_id, source_version) END ASC NULLS LAST,
            CASE WHEN $6 = 'SOURCE' AND $7 = 'DESC'
              THEN concat_ws(':', source_system, source_record_id, source_version) END DESC NULLS LAST,
            CASE WHEN $6 = 'STATE' AND $7 = 'ASC' THEN state END ASC NULLS LAST,
            CASE WHEN $6 = 'STATE' AND $7 = 'DESC' THEN state END DESC NULLS LAST,
            submitted_at DESC,
            id
          LIMIT $8 OFFSET $9
        )
        SELECT page.id, page.source_system, page.source_record_id, page.source_version,
               page.state, page.title, page.payload_sha256, page.submitted_by,
               page.submitted_by_name, page.submitted_at, page.updated_at,
               page.change_count, page.place_count, page.problem_count,
               page.topo_count, page.evidence_count,
               (SELECT count(*)::integer FROM filtered) AS total_count
        FROM (SELECT true) AS result_metadata
        LEFT JOIN page ON true
      `,
      [
        userId,
        query,
        input.sourceSystem ?? null,
        input.state ?? null,
        input.entityKind ?? null,
        input.sort,
        input.direction,
        input.limit,
        input.offset,
      ],
    );

    return CatalogProposalReviewPageSchema.parse({
      proposals: result.rows.flatMap((row) => {
        const summary = summaryFromRow(row);
        return summary ? [summary] : [];
      }),
      total: result.rows[0]?.total_count ?? 0,
      limit: input.limit,
      offset: input.offset,
    });
  }

  async detail(userIdInput: string, proposalIdInput: string): Promise<CatalogProposalReviewDetail> {
    const userId = UuidSchema.parse(userIdInput);
    const proposalId = UuidSchema.parse(proposalIdInput);
    await this.assertReviewer(this.pool, userId, proposalId);
    const row = await this.loadProposal(this.pool, proposalId);
    if (!row) {
      throw new CatalogProposalReviewError("proposal_not_found", "catalog proposal was not found");
    }
    const envelope = this.validatedEnvelope(row);
    const proposal = CatalogProposalReviewSummarySchema.parse({
      id: row.id,
      sourceSystem: row.source_system,
      sourceRecordId: row.source_record_id,
      sourceVersion: row.source_version,
      state: row.state,
      title: titleForEnvelope(envelope),
      payloadSha256: row.payload_sha256,
      submittedBy: { userId: row.submitted_by, displayName: row.submitted_by_name },
      submittedAt: iso(row.submitted_at!),
      updatedAt: iso(row.updated_at!),
      changes: changeCounts(envelope),
      evidenceCount: envelope.provenance.length,
    });

    const referencedIds = this.referencedCatalogIds(envelope);
    const referencedCatalogEntities = referencedIds.length === 0
      ? []
      : (
          await this.pool.query<{
            id: string;
            entity_kind: "PLACE" | "PROBLEM" | "TOPO";
            place_kind: string | null;
            name: string | null;
            visibility: string;
            state: string;
            current_version: number;
          }>(
            `
              SELECT entities.id,
                     entities.kind::text AS entity_kind,
                     places.place_kind::text AS place_kind,
                     coalesce(places.canonical_name, problems.canonical_name) AS name,
                     entities.visibility::text AS visibility,
                     entities.state::text AS state,
                     entities.current_version
              FROM catalog.entities AS entities
              LEFT JOIN catalog.places AS places ON places.entity_id = entities.id
              LEFT JOIN catalog.problems AS problems ON problems.entity_id = entities.id
              WHERE entities.id = ANY($1::uuid[])
              ORDER BY entities.id
            `,
            [referencedIds],
          )
        ).rows.map((entity) =>
          CatalogProposalReferencedEntitySchema.parse({
            id: entity.id,
            entityKind: entity.entity_kind,
            ...(entity.place_kind ? { placeKind: entity.place_kind } : {}),
            ...(entity.name ? { name: entity.name } : {}),
            visibility: entity.visibility,
            state: entity.state,
            currentVersion: entity.current_version,
          }),
        );

    const decisionRows = await this.pool.query<DecisionRow>(
      `
        SELECT decisions.id, decisions.decision::text AS decision,
               decisions.decided_by, users.display_name AS decided_by_name,
               decisions.reason, decisions.detail, decisions.decided_at,
               links.source_entity_ref, links.entity_id, versions.version
        FROM catalog.proposal_decisions AS decisions
        JOIN iam.users AS users ON users.id = decisions.decided_by
        LEFT JOIN catalog.proposal_entity_links AS links ON links.decision_id = decisions.id
        LEFT JOIN catalog.entity_versions AS versions
          ON versions.proposal_id = decisions.proposal_id
         AND versions.entity_id = links.entity_id
        WHERE decisions.proposal_id = $1
        ORDER BY decisions.decided_at, decisions.id
      `,
      [proposalId],
    );
    const decisions = decisionRows.rows.map((decision) => {
      const detail = DecisionDetailSchema.parse(decision.detail);
      return CatalogProposalReviewDecisionSchema.parse({
        id: decision.id,
        decision: CatalogProposalDecisionKindSchema.parse(decision.decision),
        decidedBy: { userId: decision.decided_by, displayName: decision.decided_by_name },
        reason: decision.reason,
        decidedAt: iso(decision.decided_at),
        ...(decision.source_entity_ref || detail.localRef
          ? { localRef: decision.source_entity_ref ?? detail.localRef }
          : {}),
        ...(decision.entity_id ? { catalogEntityId: decision.entity_id } : {}),
        ...(decision.version ? { catalogVersion: decision.version } : {}),
        ...(detail.requestSha256 ? { requestSha256: detail.requestSha256 } : {}),
        ...(detail.idempotencyKey ? { idempotencyKey: detail.idempotencyKey } : {}),
      });
    });

    const receipt = (
      await this.pool.query<ReceiptRow>(
        `
          SELECT receipts.request_sha256, receipts.result, receipts.result_sha256,
                 receipts.published_by, users.display_name AS published_by_name,
                 receipts.published_at
          FROM catalog.publication_receipts AS receipts
          JOIN iam.users AS users ON users.id = receipts.published_by
          WHERE receipts.proposal_id = $1
        `,
        [proposalId],
      )
    ).rows[0];
    let publication;
    if (receipt) {
      const parsed = ReceiptResultSchema.safeParse(receipt.result);
      if (
        !parsed.success ||
        parsed.data.proposalId !== proposalId ||
        sha256(canonicalJson(parsed.data)) !== receipt.result_sha256
      ) {
        throw new CatalogProposalReviewError(
          "publication_receipt_invalid",
          "catalog publication receipt failed integrity validation",
        );
      }
      publication = CatalogProposalPublicationResultSchema.parse({
        requestSha256: receipt.request_sha256,
        resultSha256: receipt.result_sha256,
        publishedBy: {
          userId: receipt.published_by,
          displayName: receipt.published_by_name,
        },
        publishedAt: iso(receipt.published_at),
        entities: parsed.data.entities,
      });
    }

    const mediaImportReceipt = (
      await this.pool.query<MediaImportReceiptRow>(
        `
          SELECT request_sha256, result, result_sha256,
                 catalog.canonical_json_sha256(result) AS computed_result_sha256,
                 imported_by, imported_at
          FROM catalog.media_import_receipts
          WHERE proposal_id = $1
        `,
        [proposalId],
      )
    ).rows[0];
    let mediaImport;
    if (mediaImportReceipt) {
      const parsed = MediaImportStoredResultSchema.safeParse(mediaImportReceipt.result);
      if (
        !parsed.success ||
        parsed.data.proposalId !== proposalId ||
        parsed.data.requestSha256 !== mediaImportReceipt.request_sha256 ||
        parsed.data.importedByUserId !== mediaImportReceipt.imported_by ||
        parsed.data.importedAt !== iso(mediaImportReceipt.imported_at) ||
        mediaImportReceipt.computed_result_sha256 !== mediaImportReceipt.result_sha256
      ) {
        throw new CatalogProposalReviewError(
          "media_import_receipt_invalid",
          "catalog media import receipt failed integrity validation",
        );
      }
      mediaImport = CatalogRockdevMediaImportResultV1Schema.parse({
        ...parsed.data,
        resultSha256: mediaImportReceipt.result_sha256,
        created: false,
      });
    }

    return CatalogProposalReviewDetailSchema.parse({
      proposal,
      envelope,
      referencedCatalogEntities,
      decisions,
      ...(mediaImport ? { mediaImport } : {}),
      ...(publication ? { publication } : {}),
    });
  }

  async decide(
    userIdInput: string,
    proposalIdInput: string,
    requestInput: CatalogProposalDispositionRequest,
  ): Promise<CatalogProposalDispositionResponse> {
    const userId = UuidSchema.parse(userIdInput);
    const proposalId = UuidSchema.parse(proposalIdInput);
    const request = CatalogProposalDispositionRequestSchema.parse(requestInput);
    const requestSha256 = sha256(canonicalJson({ proposalId, ...request }));
    const targetState = request.decision === "REQUEST_CHANGES"
      ? "CHANGES_REQUESTED" as const
      : "REJECTED" as const;
    const client = await this.pool.connect();

    try {
      await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      await this.assertReviewer(client, userId, proposalId);
      const proposal = await this.loadProposal(client, proposalId, true);
      if (!proposal) {
        throw new CatalogProposalReviewError("proposal_not_found", "catalog proposal was not found");
      }
      this.validatedEnvelope(proposal);

      const replay = await client.query<{
        id: string;
        decision: "REQUEST_CHANGES" | "REJECT";
        detail: unknown;
      }>(
        `
          SELECT id, decision::text AS decision, detail
          FROM catalog.proposal_decisions
          WHERE proposal_id = $1 AND detail->>'idempotencyKey' = $2
          ORDER BY decided_at, id
        `,
        [proposalId, request.idempotencyKey],
      );
      const existing = replay.rows[0];
      if (existing) {
        const detail = DecisionDetailSchema.parse(existing.detail);
        if (
          replay.rows.length !== 1 ||
          existing.decision !== request.decision ||
          detail.requestSha256 !== requestSha256 ||
          proposal.state !== targetState
        ) {
          throw new CatalogProposalReviewError(
            "idempotency_conflict",
            "review idempotency key was reused with a different decision",
          );
        }
        await client.query("COMMIT");
        return CatalogProposalDispositionResponseSchema.parse({
          proposalId,
          state: targetState,
          decisionId: existing.id,
          requestSha256,
          created: false,
        });
      }

      if (!(["SUBMITTED", "IN_REVIEW"] as string[]).includes(proposal.state)) {
        throw new CatalogProposalReviewError(
          "proposal_not_reviewable",
          `proposal in state ${proposal.state} cannot receive this decision`,
        );
      }

      const inserted = await client.query<{ id: string }>(
        `
          INSERT INTO catalog.proposal_decisions (
            proposal_id, decision, decided_by, reason, detail
          ) VALUES ($1, $2, $3, $4, $5::jsonb)
          RETURNING id
        `,
        [
          proposalId,
          request.decision,
          userId,
          request.reason,
          JSON.stringify({
            idempotencyKey: request.idempotencyKey,
            requestSha256,
          }),
        ],
      );
      const decisionId = inserted.rows[0]!.id;
      await client.query(
        "UPDATE catalog.publication_proposals SET state = $2 WHERE id = $1",
        [proposalId, targetState],
      );
      const topic = request.decision === "REQUEST_CHANGES"
        ? "catalog.proposal.changes_requested"
        : "catalog.proposal.rejected";
      await client.query(
        `
          INSERT INTO catalog.outbox (topic, aggregate_id, payload)
          VALUES ($1, $2, $3::jsonb)
        `,
        [topic, proposalId, JSON.stringify({ proposalId, decisionId, requestSha256 })],
      );
      await client.query(
        `
          INSERT INTO audit.events (
            actor_user_id, action, target_type, target_id, detail
          ) VALUES ($1, $2, 'catalog.proposal', $3, $4::jsonb)
        `,
        [
          userId,
          topic,
          proposalId,
          JSON.stringify({ decisionId, requestSha256 }),
        ],
      );
      await client.query("COMMIT");
      return CatalogProposalDispositionResponseSchema.parse({
        proposalId,
        state: targetState,
        decisionId,
        requestSha256,
        created: true,
      });
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  private async assertReviewer(
    database: Pick<DatabasePool, "query"> | Pick<PoolClient, "query">,
    userId: string,
    proposalId: string,
  ): Promise<void> {
    const result = await database.query<{ effect: "ALLOW" | "DENY" }>(
      `
        WITH effective_principals(id) AS (
          SELECT users.id
          FROM iam.users AS users
          JOIN iam.applications AS applications ON applications.key = 'catalog'
          WHERE users.id = $1
            AND users.status = 'ACTIVE'
            AND applications.enabled = true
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
            AND permissions.permission_key = 'catalog.review'
            AND (grants.expires_at IS NULL OR grants.expires_at > clock_timestamp())
            AND (
              grants.resource_type IS NULL
              OR (
                grants.resource_type = 'catalog.proposal'
                AND grants.resource_id = $2
              )
            )
          UNION ALL
          SELECT overrides.effect
          FROM iam.permission_overrides AS overrides
          JOIN effective_principals AS principals ON principals.id = overrides.principal_id
          WHERE overrides.application_key = 'catalog'
            AND overrides.permission_key = 'catalog.review'
            AND (overrides.expires_at IS NULL OR overrides.expires_at > clock_timestamp())
            AND (
              overrides.resource_type IS NULL
              OR (
                overrides.resource_type = 'catalog.proposal'
                AND overrides.resource_id = $2
              )
            )
        )
        SELECT effect FROM effects
      `,
      [userId, proposalId],
    );
    if (
      result.rows.some((row) => row.effect === "DENY") ||
      !result.rows.some((row) => row.effect === "ALLOW")
    ) {
      throw new CatalogProposalReviewError(
        "permission_denied",
        "catalog.review permission is required for this proposal",
      );
    }
  }

  private async loadProposal(
    database: Pick<DatabasePool, "query"> | Pick<PoolClient, "query">,
    proposalId: string,
    forUpdate = false,
  ): Promise<ProposalDetailRow | undefined> {
    const result = await database.query<ProposalDetailRow>(
      `
        SELECT proposals.id,
               proposals.source_system::text AS source_system,
               proposals.source_record_id,
               proposals.source_version,
               proposals.idempotency_key,
               proposals.schema_version,
               proposals.submitted_by,
               users.display_name AS submitted_by_name,
               proposals.state::text AS state,
               proposals.payload,
               proposals.payload_sha256,
               proposals.submitted_at,
               proposals.updated_at,
               left(proposals.source_record_id, 240) AS title,
               jsonb_array_length(proposals.payload->'changes') AS change_count,
               0::integer AS place_count,
               0::integer AS problem_count,
               0::integer AS topo_count,
               jsonb_array_length(proposals.payload->'provenance') AS evidence_count
        FROM catalog.publication_proposals AS proposals
        JOIN iam.users AS users ON users.id = proposals.submitted_by
        WHERE proposals.id = $1
        ${forUpdate ? "FOR UPDATE OF proposals" : ""}
      `,
      [proposalId],
    );
    return result.rows[0];
  }

  private validatedEnvelope(row: ProposalDetailRow): CatalogProposalEnvelopeV1 {
    const parsed = CatalogProposalEnvelopeV1Schema.safeParse(row.payload);
    if (!parsed.success) {
      throw new CatalogProposalReviewError(
        "proposal_integrity_failed",
        "proposal payload does not match the versioned Catalog contract",
      );
    }
    const envelope = parsed.data;
    if (
      sha256(canonicalJson(envelope)) !== row.payload_sha256 ||
      envelope.sourceSystem !== row.source_system ||
      envelope.sourceRecordId !== row.source_record_id ||
      envelope.sourceVersion !== row.source_version ||
      envelope.idempotencyKey !== row.idempotency_key ||
      envelope.schemaVersion !== row.schema_version ||
      envelope.submittedByUserId !== row.submitted_by
    ) {
      throw new CatalogProposalReviewError(
        "proposal_integrity_failed",
        "proposal evidence does not match its immutable identity and digest",
      );
    }
    return envelope;
  }

  private referencedCatalogIds(envelope: CatalogProposalEnvelopeV1): string[] {
    const ids = new Set<string>();
    for (const change of envelope.changes) {
      if (change.targetCatalogEntityId) ids.add(change.targetCatalogEntityId);
      if (change.entityKind === "PLACE" && change.parent?.kind === "CATALOG") {
        ids.add(change.parent.catalogEntityId);
      }
      if (change.entityKind === "PROBLEM" && change.boulder.kind === "CATALOG") {
        ids.add(change.boulder.catalogEntityId);
      }
      if (change.entityKind === "TOPO") {
        for (const line of change.lines) {
          if (line.problem.kind === "CATALOG") ids.add(line.problem.catalogEntityId);
        }
      }
    }
    return [...ids].sort();
  }
}
