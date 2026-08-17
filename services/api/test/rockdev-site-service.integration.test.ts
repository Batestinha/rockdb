import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AccessService } from "../src/access-service.js";
import {
  RockdevSiteService,
  RockdevSiteWorkflowError,
} from "../src/rockdev/site-service.js";

const { Pool } = pg;
const databaseUrl = process.env.TOPOMARE_TEST_DATABASE_URL;
if (!databaseUrl) throw new Error("TOPOMARE_TEST_DATABASE_URL is required");

const pool = new Pool({ connectionString: databaseUrl });
const viewerId = randomUUID();
const contributorId = randomUUID();
const deniedTransitionId = randomUUID();
const noAccessId = randomUUID();

async function createUser(id: string, displayName: string): Promise<void> {
  await pool.query("INSERT INTO iam.principals (id, kind) VALUES ($1, 'USER')", [id]);
  await pool.query(
    "INSERT INTO iam.users (id, status, display_name) VALUES ($1, 'ACTIVE', $2)",
    [id, displayName],
  );
}

async function grantRole(userId: string, roleKey: "viewer" | "contributor"): Promise<void> {
  await pool.query(
    `
      INSERT INTO iam.role_grants (principal_id, role_id, source, created_by)
      SELECT $1, role.id, 'rockdev-site-service-integration', $1
      FROM iam.roles AS role
      WHERE role.application_key = 'rockdev' AND role.key = $2
    `,
    [userId, roleKey],
  );
}

beforeAll(async () => {
  await Promise.all([
    createUser(viewerId, "Rockdev site viewer"),
    createUser(contributorId, "Rockdev site contributor"),
    createUser(deniedTransitionId, "Rockdev denied transition contributor"),
    createUser(noAccessId, "Rockdev no access"),
  ]);
  await pool.query("UPDATE iam.applications SET enabled = true WHERE key = 'rockdev'");
  await grantRole(viewerId, "viewer");
  await grantRole(contributorId, "contributor");
  await grantRole(deniedTransitionId, "contributor");
  await pool.query(
    `
      INSERT INTO iam.permission_overrides (
        principal_id, application_key, permission_key, effect, source, created_by
      ) VALUES (
        $1, 'rockdev', 'rockdev.location.transition', 'DENY',
        'rockdev-site-service-integration', $1
      )
    `,
    [deniedTransitionId],
  );
});

afterAll(async () => {
  await pool.end();
});

describe("Rockdev canonical site workflow", () => {
  const service = new RockdevSiteService(pool, new AccessService(pool));

  it("filters before reads and requires the exact mutation permissions", async () => {
    await expect(
      service.list(noAccessId, { query: "", limit: 50, offset: 0 }),
    ).rejects.toMatchObject<Partial<RockdevSiteWorkflowError>>({
      code: "permission_denied",
      permission: "rockdev.view",
      accessReason: "DEFAULT_DENY",
    });
    await expect(
      service.create(viewerId, {
        mutationId: randomUUID(),
        name: "Viewer should not create this",
        location: { type: "Point", coordinates: [-9.14, 38.72] },
      }),
    ).rejects.toMatchObject<Partial<RockdevSiteWorkflowError>>({
      code: "permission_denied",
      permission: "rockdev.location.create",
    });

    const viewerPage = await service.list(viewerId, { query: "", limit: 50, offset: 0 });
    expect(viewerPage.capabilities).toEqual({
      canCreate: false,
      canTransition: false,
      canCurate: false,
    });
  });

  it("creates a direct proposal idempotently and transitions through every state kind", async () => {
    const mutationId = randomUUID();
    const createRequest = {
      mutationId,
      name: "South ridge prospect",
      location: { type: "Point" as const, coordinates: [-9.141, 38.721] as [number, number] },
    };
    const created = await service.create(contributorId, createRequest);
    expect(created).toMatchObject({
      replayed: false,
      site: {
        name: "South ridge prospect",
        state: "POTENTIAL_UNVISITED",
        stateVersion: 1,
        source: "DIRECT",
        acceptsNewBoulderMedia: true,
      },
    });
    expect(await service.create(contributorId, createRequest)).toEqual({
      ...created,
      replayed: true,
    });
    await expect(
      service.create(contributorId, { ...createRequest, name: "Changed retry" }),
    ).rejects.toMatchObject<Partial<RockdevSiteWorkflowError>>({ code: "idempotency_conflict" });

    const transitions = [
      { state: "SCOUTED" as const, potential: 3, reason: "Scouted in person" },
      { state: "BUSTED" as const, reason: "Owner denied access" },
      { state: "DEVELOPMENT_STARTED" as const, reason: "Access was negotiated" },
      { state: "DEVELOPMENT_ADVANCED" as const, reason: "Several lines are clean" },
      { state: "POTENTIAL_UNVISITED" as const, reason: "Coordinates need fresh scouting" },
    ];
    let current = created;
    for (const [index, transition] of transitions.entries()) {
      const request = {
        mutationId: randomUUID(),
        expectedStateVersion: current.site.stateVersion,
        state: transition.state,
        ...(transition.state === "SCOUTED" ? { potential: transition.potential } : {}),
        reason: transition.reason,
        observedAt: new Date(Date.UTC(2026, 7, 17, 12, index)).toISOString(),
      };
      current = await service.transition(contributorId, created.site.id, request);
      expect(current.site).toMatchObject({
        state: transition.state,
        stateVersion: index + 2,
        acceptsNewBoulderMedia: transition.state !== "BUSTED",
      });
      if (transition.state === "BUSTED") {
        expect(current.site.potential).toBeUndefined();
      }
      expect(await service.transition(contributorId, created.site.id, request)).toEqual({
        ...current,
        replayed: true,
      });
    }

    await expect(
      service.transition(contributorId, created.site.id, {
        mutationId: randomUUID(),
        expectedStateVersion: 1,
        state: "SCOUTED",
        potential: 1,
        reason: "Stale browser",
        observedAt: "2026-08-17T14:00:00.000Z",
      }),
    ).rejects.toMatchObject<Partial<RockdevSiteWorkflowError>>({ code: "state_version_conflict" });
    await expect(
      service.transition(contributorId, created.site.id, {
        mutationId: randomUUID(),
        expectedStateVersion: current.site.stateVersion,
        state: current.site.state,
        reason: "No actual change",
        observedAt: "2026-08-17T14:01:00.000Z",
      }),
    ).rejects.toMatchObject<Partial<RockdevSiteWorkflowError>>({ code: "no_state_change" });

    const page = await service.list(contributorId, {
      query: "south ridge",
      state: "POTENTIAL_UNVISITED",
      bounds: { west: -9.2, south: 38.7, east: -9.1, north: 38.8 },
      limit: 10,
      offset: 0,
    });
    expect(page).toMatchObject({
      total: 1,
      capabilities: { canCreate: true, canTransition: true },
      sites: [{ id: created.site.id, source: "DIRECT" }],
    });
    expect(
      await pool.query(
        `
          SELECT source_project_id, source_feature_id, current_source_version
          FROM rockdev.development_sites WHERE id = $1
        `,
        [created.site.id],
      ),
    ).toMatchObject({
      rows: [{ source_project_id: null, source_feature_id: null, current_source_version: null }],
    });
    expect(
      (await pool.query("SELECT count(*)::int AS count FROM rockdev.site_actions WHERE target_site_id = $1", [created.site.id])).rows[0]?.count,
    ).toBe(6);
    expect(
      (await pool.query("SELECT count(*)::int AS count FROM rockdev.scouting_visits WHERE site_id = $1", [created.site.id])).rows[0]?.count,
    ).toBe(1);
    expect(
      (await pool.query("SELECT count(*)::int AS count FROM audit.events WHERE target_type = 'rockdev.development_site' AND target_id = $1", [created.site.id])).rows[0]?.count,
    ).toBe(6);
    expect(
      (await pool.query("SELECT count(*)::int AS count FROM rockdev.outbox WHERE aggregate_id = $1 AND topic LIKE 'rockdev.site.direct.%'", [created.site.id])).rows[0]?.count,
    ).toBe(6);
  });

  it("lets an explicit deny override contributor transition access without mutating", async () => {
    const created = await service.create(deniedTransitionId, {
      mutationId: randomUUID(),
      name: "Denied transition prospect",
      location: { type: "Point", coordinates: [-9.18, 38.76] },
    });
    await expect(
      service.transition(deniedTransitionId, created.site.id, {
        mutationId: randomUUID(),
        expectedStateVersion: 1,
        state: "BUSTED",
        reason: "This must not be applied",
        observedAt: "2026-08-17T15:00:00.000Z",
      }),
    ).rejects.toMatchObject<Partial<RockdevSiteWorkflowError>>({
      code: "permission_denied",
      accessReason: "EXPLICIT_DENY",
    });
    const state = await pool.query<{ current_state: string; current_state_version: string }>(
      "SELECT current_state, current_state_version FROM rockdev.development_sites WHERE id = $1",
      [created.site.id],
    );
    expect(state.rows[0]).toEqual({
      current_state: "POTENTIAL_UNVISITED",
      current_state_version: "1",
    });
  });
});
