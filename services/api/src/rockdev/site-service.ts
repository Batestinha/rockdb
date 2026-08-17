import { createHash, randomUUID } from "node:crypto";
import {
  canonicalJson,
  RockdevSiteCreateRequestSchema,
  RockdevSiteListRequestSchema,
  RockdevSiteListResponseSchema,
  RockdevSiteMutationResponseSchema,
  RockdevSiteTransitionRequestSchema,
  UuidSchema,
  type RockdevSiteCreateRequest,
  type RockdevSiteListRequest,
  type RockdevSiteListResponse,
  type RockdevSiteMutationResponse,
  type RockdevSiteRecord,
  type RockdevSiteTransitionRequest,
} from "@topomare/contracts";
import type { PoolClient } from "pg";
import { AccessService } from "../access-service.js";
import type { DatabasePool } from "../database.js";
import {
  evaluateSiteChange,
  SiteChangeValidationError,
  type RockdevSiteState,
} from "./state-machine.js";

type SiteSource = "DIRECT" | "MERGIN";

interface SiteRow {
  id: string;
  name: string;
  longitude: number;
  latitude: number;
  current_state: RockdevSiteState;
  current_potential: number | null;
  current_state_version: string;
  aggregate_revision: string;
  source_kind: SiteSource;
  updated_at: Date;
  archived_at: Date | null;
}

interface ReplayRow {
  action_kind: "SITE_CREATED" | "STATE_TRANSITION";
  request_sha256: string;
  response_snapshot: unknown;
}

type RockdevSitePermission =
  | "rockdev.view"
  | "rockdev.location.create"
  | "rockdev.location.transition"
  | "rockdev.curate";

export class RockdevSiteWorkflowError extends Error {
  constructor(
    readonly code:
      | "permission_denied"
      | "site_not_found"
      | "site_archived"
      | "idempotency_conflict"
      | "state_version_conflict"
      | "no_state_change"
      | "invalid_transition",
    message: string,
    readonly permission?: RockdevSitePermission,
    readonly accessReason?: string,
  ) {
    super(message);
  }
}

export class RockdevSiteService {
  constructor(
    private readonly pool: DatabasePool,
    private readonly access: AccessService,
  ) {}

  async list(
    actorUserId: string,
    requestInput: RockdevSiteListRequest,
  ): Promise<RockdevSiteListResponse> {
    const request = RockdevSiteListRequestSchema.parse(requestInput);
    await this.requirePermission(actorUserId, "rockdev.view");
    const [createDecision, transitionDecision, curateDecision] = await Promise.all([
      this.access.check({
        userId: actorUserId,
        applicationKey: "rockdev",
        permissionKey: "rockdev.location.create",
      }),
      this.access.check({
        userId: actorUserId,
        applicationKey: "rockdev",
        permissionKey: "rockdev.location.transition",
      }),
      this.access.check({
        userId: actorUserId,
        applicationKey: "rockdev",
        permissionKey: "rockdev.curate",
      }),
    ]);

    const values: unknown[] = [];
    const conditions = ["site.archived_at IS NULL"];
    if (request.query !== "") {
      values.push(request.query);
      conditions.push(`strpos(lower(site.name), lower($${values.length}::text)) > 0`);
    }
    if (request.state) {
      values.push(request.state);
      conditions.push(`site.current_state = $${values.length}::rockdev.site_state`);
    }
    if (request.bounds) {
      values.push(
        request.bounds.west,
        request.bounds.south,
        request.bounds.east,
        request.bounds.north,
      );
      const first = values.length - 3;
      conditions.push(
        `ST_Intersects(site.location, ST_MakeEnvelope($${first}, $${first + 1}, $${first + 2}, $${first + 3}, 4326))`,
      );
    }
    const countResult = await this.pool.query<{ total_count: string }>(
      `
        SELECT count(*)::text AS total_count
        FROM rockdev.development_sites AS site
        WHERE ${conditions.join(" AND ")}
      `,
      values,
    );
    values.push(request.limit, request.offset);
    const limitParameter = values.length - 1;
    const offsetParameter = values.length;
    const order = request.query === ""
      ? "site.updated_at DESC, site.name ASC, site.id ASC"
      : "similarity(site.name, $1::text) DESC, site.name ASC, site.id ASC";
    const result = await this.pool.query<SiteRow>(
      `
        SELECT site.id,
               site.name,
               ST_X(site.location)::double precision AS longitude,
               ST_Y(site.location)::double precision AS latitude,
               site.current_state,
               site.current_potential,
               site.current_state_version,
               site.aggregate_revision,
               site.source_kind,
               site.updated_at,
               site.archived_at
        FROM rockdev.development_sites AS site
        WHERE ${conditions.join(" AND ")}
        ORDER BY ${order}
        LIMIT $${limitParameter} OFFSET $${offsetParameter}
      `,
      values,
    );

    return RockdevSiteListResponseSchema.parse({
      sites: result.rows.map((row) => this.toSiteRecord(row)),
      total: this.safeInteger(
        countResult.rows[0]?.total_count ?? "0",
        "site result count",
      ),
      limit: request.limit,
      offset: request.offset,
      capabilities: {
        canCreate: createDecision.allowed,
        canTransition: transitionDecision.allowed,
        canCurate: curateDecision.allowed,
      },
    });
  }

  async create(
    actorUserId: string,
    requestInput: RockdevSiteCreateRequest,
  ): Promise<RockdevSiteMutationResponse> {
    const request = RockdevSiteCreateRequestSchema.parse(requestInput);
    await this.requirePermission(actorUserId, "rockdev.location.create");
    const requestSha256 = this.requestDigest("SITE_CREATED", request);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await this.lockMutation(client, actorUserId, request.mutationId);
      const replay = await this.readReplay(
        client,
        actorUserId,
        request.mutationId,
        "SITE_CREATED",
        requestSha256,
      );
      if (replay) {
        await client.query("COMMIT");
        return replay;
      }

      const siteId = randomUUID();
      const actionId = randomUUID();
      const inserted = await client.query<SiteRow>(
        `
          INSERT INTO rockdev.development_sites (
            id, name, location, current_state, current_state_version,
            current_potential, source_kind, created_by
          ) VALUES (
            $1, $2, ST_SetSRID(ST_Point($3, $4), 4326),
            'POTENTIAL_UNVISITED', 1, NULL, 'DIRECT', $5
          )
          RETURNING id, name,
                    ST_X(location)::double precision AS longitude,
                    ST_Y(location)::double precision AS latitude,
                    current_state, current_potential, current_state_version,
                    aggregate_revision, source_kind, updated_at, archived_at
        `,
        [
          siteId,
          request.name,
          request.location.coordinates[0],
          request.location.coordinates[1],
          actorUserId,
        ],
      );
      const site = this.requiredSite(inserted.rows[0]);
      const response = RockdevSiteMutationResponseSchema.parse({
        site,
        replayed: false,
      });

      await client.query(
        `
          INSERT INTO rockdev.site_actions (
            id, mutation_id, action_kind, target_site_id, actor_user_id,
            request_sha256, response_snapshot, from_state, to_state,
            potential, transition_reason, occurred_at
          ) VALUES (
            $1, $2, 'SITE_CREATED', $3, $4, $5, $6::jsonb,
            NULL, 'POTENTIAL_UNVISITED', NULL, NULL, $7
          )
        `,
        [
          actionId,
          request.mutationId,
          siteId,
          actorUserId,
          requestSha256,
          JSON.stringify(response),
          site.updatedAt,
        ],
      );
      await client.query(
        `
          INSERT INTO rockdev.site_state_events (
            site_id, event_version, from_state, to_state, potential,
            transition_reason, actor_user_id, direct_action_id, occurred_at
          ) VALUES (
            $1, 1, NULL, 'POTENTIAL_UNVISITED', NULL, NULL, $2, $3, $4
          )
        `,
        [siteId, actorUserId, actionId, site.updatedAt],
      );
      await this.audit(client, actorUserId, "rockdev.site.created", siteId, {
        actionId,
        mutationId: request.mutationId,
        state: "POTENTIAL_UNVISITED",
      });
      await this.enqueueAction(client, "rockdev.site.direct.created", siteId, {
        actionId,
        mutationId: request.mutationId,
        actorUserId,
        site,
      });
      await client.query("COMMIT");
      return response;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async transition(
    actorUserId: string,
    siteId: string,
    requestInput: RockdevSiteTransitionRequest,
  ): Promise<RockdevSiteMutationResponse> {
    const request = RockdevSiteTransitionRequestSchema.parse(requestInput);
    const canonicalSiteId = UuidSchema.parse(siteId);
    await this.requirePermission(actorUserId, "rockdev.location.transition");
    const requestSha256 = this.requestDigest("STATE_TRANSITION", {
      siteId: canonicalSiteId,
      ...request,
    });
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await this.lockMutation(client, actorUserId, request.mutationId);
      const replay = await this.readReplay(
        client,
        actorUserId,
        request.mutationId,
        "STATE_TRANSITION",
        requestSha256,
      );
      if (replay) {
        await client.query("COMMIT");
        return replay;
      }

      const currentResult = await client.query<SiteRow>(
        `
          SELECT id, name,
                 ST_X(location)::double precision AS longitude,
                 ST_Y(location)::double precision AS latitude,
                 current_state, current_potential, current_state_version,
                 aggregate_revision, source_kind, updated_at, archived_at
          FROM rockdev.development_sites
          WHERE id = $1
          FOR UPDATE
        `,
        [canonicalSiteId],
      );
      const current = currentResult.rows[0];
      if (!current) {
        throw new RockdevSiteWorkflowError("site_not_found", "Rockdev site not found");
      }
      if (current.archived_at) {
        throw new RockdevSiteWorkflowError("site_archived", "Archived site cannot transition");
      }
      const currentStateVersion = this.safeInteger(
        current.current_state_version,
        "site state version",
      );
      if (currentStateVersion !== request.expectedStateVersion) {
        throw new RockdevSiteWorkflowError(
          "state_version_conflict",
          "Site state changed after it was loaded",
        );
      }
      if (current.current_state === request.state) {
        throw new RockdevSiteWorkflowError(
          "no_state_change",
          "A transition must select a different state",
        );
      }
      try {
        evaluateSiteChange({
          previousState: current.current_state,
          nextState: request.state,
          ...(request.potential === undefined ? {} : { potential: request.potential }),
          transitionReason: request.reason,
        });
      } catch (error) {
        if (error instanceof SiteChangeValidationError) {
          throw new RockdevSiteWorkflowError("invalid_transition", error.message);
        }
        throw error;
      }

      const updatedResult = await client.query<SiteRow>(
        `
          UPDATE rockdev.development_sites
          SET current_state = $2,
              current_state_version = current_state_version + 1,
              current_potential = $3
          WHERE id = $1
          RETURNING id, name,
                    ST_X(location)::double precision AS longitude,
                    ST_Y(location)::double precision AS latitude,
                    current_state, current_potential, current_state_version,
                    aggregate_revision, source_kind, updated_at, archived_at
        `,
        [canonicalSiteId, request.state, request.potential ?? null],
      );
      const site = this.requiredSite(updatedResult.rows[0]);
      const response = RockdevSiteMutationResponseSchema.parse({ site, replayed: false });
      const actionId = randomUUID();
      await client.query(
        `
          INSERT INTO rockdev.site_actions (
            id, mutation_id, action_kind, target_site_id, actor_user_id,
            request_sha256, response_snapshot, from_state, to_state,
            potential, transition_reason, occurred_at
          ) VALUES (
            $1, $2, 'STATE_TRANSITION', $3, $4, $5, $6::jsonb,
            $7, $8, $9, $10, $11
          )
        `,
        [
          actionId,
          request.mutationId,
          canonicalSiteId,
          actorUserId,
          requestSha256,
          JSON.stringify(response),
          current.current_state,
          request.state,
          request.potential ?? null,
          request.reason,
          request.observedAt,
        ],
      );
      const nextEventVersion = await client.query<{ version: string }>(
        `
          SELECT (COALESCE(max(event_version), 0) + 1)::text AS version
          FROM rockdev.site_state_events
          WHERE site_id = $1
        `,
        [canonicalSiteId],
      );
      const eventVersion = this.safeInteger(
        nextEventVersion.rows[0]?.version ?? "1",
        "site event version",
      );
      await client.query(
        `
          INSERT INTO rockdev.site_state_events (
            site_id, event_version, from_state, to_state, potential,
            transition_reason, actor_user_id, direct_action_id, occurred_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        `,
        [
          canonicalSiteId,
          eventVersion,
          current.current_state,
          request.state,
          request.potential ?? null,
          request.reason,
          actorUserId,
          actionId,
          request.observedAt,
        ],
      );
      if (request.state === "SCOUTED") {
        await client.query(
          `
            INSERT INTO rockdev.scouting_visits (
              site_id, potential, visited_by, visited_at, direct_action_id
            ) VALUES ($1, $2, $3, $4, $5)
          `,
          [
            canonicalSiteId,
            request.potential,
            actorUserId,
            request.observedAt,
            actionId,
          ],
        );
      }
      await this.audit(
        client,
        actorUserId,
        "rockdev.site.state_transitioned",
        canonicalSiteId,
        {
          actionId,
          mutationId: request.mutationId,
          fromState: current.current_state,
          toState: request.state,
          stateVersion: site.stateVersion,
        },
      );
      await this.enqueueAction(
        client,
        "rockdev.site.direct.state_transitioned",
        canonicalSiteId,
        {
          actionId,
          mutationId: request.mutationId,
          actorUserId,
          fromState: current.current_state,
          site,
        },
      );
      await client.query("COMMIT");
      return response;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  private async requirePermission(
    actorUserId: string,
    permission: RockdevSitePermission,
  ): Promise<void> {
    const decision = await this.access.check({
      userId: actorUserId,
      applicationKey: "rockdev",
      permissionKey: permission,
    });
    if (!decision.allowed) {
      throw new RockdevSiteWorkflowError(
        "permission_denied",
        `Permission ${permission} is required`,
        permission,
        decision.reason,
      );
    }
  }

  private async lockMutation(
    client: PoolClient,
    actorUserId: string,
    mutationId: string,
  ): Promise<void> {
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))",
      [`rockdev.site-mutation:${actorUserId}:${mutationId}`],
    );
  }

  private async readReplay(
    client: PoolClient,
    actorUserId: string,
    mutationId: string,
    actionKind: ReplayRow["action_kind"],
    requestSha256: string,
  ): Promise<RockdevSiteMutationResponse | undefined> {
    const result = await client.query<ReplayRow>(
      `
        SELECT action_kind, request_sha256, response_snapshot
        FROM rockdev.site_actions
        WHERE actor_user_id = $1 AND mutation_id = $2
      `,
      [actorUserId, mutationId],
    );
    const replay = result.rows[0];
    if (!replay) return undefined;
    if (replay.action_kind !== actionKind || replay.request_sha256 !== requestSha256) {
      throw new RockdevSiteWorkflowError(
        "idempotency_conflict",
        "Mutation identifier was already used for a different site action",
      );
    }
    const response = RockdevSiteMutationResponseSchema.parse(replay.response_snapshot);
    return { ...response, replayed: true };
  }

  private requestDigest(actionKind: ReplayRow["action_kind"], request: object): string {
    return createHash("sha256")
      .update(canonicalJson({ actionKind, request }))
      .digest("hex");
  }

  private requiredSite(row: SiteRow | undefined): RockdevSiteRecord {
    if (!row) throw new Error("Rockdev site mutation returned no row");
    return this.toSiteRecord(row);
  }

  private toSiteRecord(row: SiteRow): RockdevSiteRecord {
    return {
      id: row.id,
      name: row.name,
      location: { type: "Point", coordinates: [row.longitude, row.latitude] },
      state: row.current_state,
      ...(row.current_potential === null ? {} : { potential: row.current_potential }),
      stateVersion: this.safeInteger(row.current_state_version, "site state version"),
      aggregateRevision: this.safeInteger(row.aggregate_revision, "site aggregate revision"),
      source: row.source_kind,
      acceptsNewBoulderMedia: row.current_state !== "BUSTED",
      updatedAt: row.updated_at.toISOString(),
    };
  }

  private safeInteger(value: string, label: string): number {
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed < 0) {
      throw new Error(`${label} exceeds the supported integer range`);
    }
    return parsed;
  }

  private async audit(
    client: PoolClient,
    actorUserId: string,
    action: string,
    targetId: string,
    detail: object,
  ): Promise<void> {
    await client.query(
      `
        INSERT INTO audit.events (
          actor_user_id, action, target_type, target_id, detail
        ) VALUES ($1, $2, 'rockdev.development_site', $3, $4::jsonb)
      `,
      [actorUserId, action, targetId, JSON.stringify(detail)],
    );
  }

  private async enqueueAction(
    client: PoolClient,
    topic: "rockdev.site.direct.created" | "rockdev.site.direct.state_transitioned",
    siteId: string,
    payload: object,
  ): Promise<void> {
    await client.query(
      `
        INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
        VALUES ($1, $2, $3::jsonb)
      `,
      [topic, siteId, JSON.stringify(payload)],
    );
  }
}
