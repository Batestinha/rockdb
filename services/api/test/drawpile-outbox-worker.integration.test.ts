import { randomUUID } from "node:crypto";
import type {
  DrawpileDocumentProvisionAgentRequest,
  DrawpileDocumentProvisionAgentResponse,
  DrawpileRouteLayerAgentRequest,
  DrawpileRouteLayerAgentResponse,
} from "@topomare/contracts";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AccessService } from "../src/access-service.js";
import {
  DrawpileCommandAgentContractError,
  DrawpileCommandAgentUnavailableError,
  type DrawpileCommandAgent,
  type ProtectedMediaReadAuthorizer,
} from "../src/rockdev/drawpile-command-agent.js";
import { DrawpileOutboxWorker } from "../src/rockdev/drawpile-outbox-worker.js";
import {
  RockdevPhotoService,
  type RockdevMediaGateway,
} from "../src/rockdev/photo-service.js";
import { RockdevSiteService } from "../src/rockdev/site-service.js";

const { Pool } = pg;
const databaseUrl = process.env.TOPOMARE_TEST_DATABASE_URL;
if (!databaseUrl) throw new Error("TOPOMARE_TEST_DATABASE_URL is required");
const pool = new Pool({ connectionString: databaseUrl });
const userId = randomUUID();
let fixtureSessionIndex = 0;

class FixtureUploadGateway implements RockdevMediaGateway {
  readonly declarations = new Map<
    string,
    { stagedObjectKey: string; sha256: string; byteSize: number; mimeType: string }
  >();

  async authorizeUpload(input: Parameters<RockdevMediaGateway["authorizeUpload"]>[0]) {
    this.declarations.set(input.uploadId, {
      stagedObjectKey: input.stagedObjectKey,
      sha256: input.expectedSha256,
      byteSize: input.expectedByteSize,
      mimeType: input.expectedMimeType,
    });
    return {
      uploadUrl: `https://media.topomare.test/uploads/${input.uploadId}`,
      uploadMethod: "PUT" as const,
      requiredHeaders: { "x-content-sha256": input.expectedSha256 },
    };
  }

  async finalizeUpload(input: Parameters<RockdevMediaGateway["finalizeUpload"]>[0]) {
    const declaration = this.declarations.get(input.uploadId);
    if (!declaration || declaration.stagedObjectKey !== input.stagedObjectKey) {
      throw new Error("fixture upload declaration is absent");
    }
    return {
      objectKey: `sha256/${declaration.sha256.slice(0, 2)}/${declaration.sha256}`,
      sha256: declaration.sha256,
      byteSize: declaration.byteSize,
      mimeType: declaration.mimeType,
      width: 640,
      height: 480,
      canonicalPixelSha256: "c".repeat(64),
      pixelDecoderSha256: "d".repeat(64),
      verifiedAt: new Date().toISOString(),
    };
  }

  async authorizeRead(input: Parameters<RockdevMediaGateway["authorizeRead"]>[0]) {
    return {
      url: `https://media.topomare.test/read/${input.photoId}`,
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
    };
  }
}

class FixtureReadAuthorizer implements ProtectedMediaReadAuthorizer {
  async authorizeRead(input: { photoId: string; objectKey: string; sha256: string }) {
    return {
      ...input,
      url: `https://media.topomare.test/read/${input.photoId}?grant=opaque`,
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
    };
  }
}

class IdempotentFixtureAgent implements DrawpileCommandAgent {
  readonly provisionRequests: DrawpileDocumentProvisionAgentRequest[] = [];
  readonly layerRequests: DrawpileRouteLayerAgentRequest[] = [];
  readonly results = new Map<string, DrawpileDocumentProvisionAgentResponse>();
  failAfterFirstProvisionResult = false;
  rejectProvisionContract = false;
  afterProvisionResult?: (
    request: DrawpileDocumentProvisionAgentRequest,
    result: DrawpileDocumentProvisionAgentResponse,
  ) => Promise<void>;
  afterLayerResult?: (
    request: DrawpileRouteLayerAgentRequest,
    result: DrawpileRouteLayerAgentResponse,
  ) => Promise<void>;

  async assertContract(): Promise<void> {}

  async provisionDocument(
    request: DrawpileDocumentProvisionAgentRequest,
  ): Promise<DrawpileDocumentProvisionAgentResponse> {
    this.provisionRequests.push(request);
    if (this.rejectProvisionContract) throw new DrawpileCommandAgentContractError();
    let result = this.results.get(request.idempotencyKey);
    if (!result) {
      const sessionUlids = [
        "01j5a7b8c9d0e1f2g3h4jkmnpq",
        "01j5a7b8c9d0e1f2g3h4jkmnpr",
        "01j5a7b8c9d0e1f2g3h4jkmnps",
        "01j5a7b8c9d0e1f2g3h4jkmnpt",
        "01j5a7b8c9d0e1f2g3h4jkmnpv",
        "01j5a7b8c9d0e1f2g3h4jkmnpw",
        "01j5a7b8c9d0e1f2g3h4jkmnpx",
        "01j5a7b8c9d0e1f2g3h4jkmnpy",
        "01j5a7b8c9d0e1f2g3h4jkmnpz",
        "01j5a7b8c9d0e1f2g3h4jkmnq0",
        "01j5a7b8c9d0e1f2g3h4jkmnq1",
        "01j5a7b8c9d0e1f2g3h4jkmnq2",
      ];
      const drawpileSessionUlid = sessionUlids[fixtureSessionIndex++];
      if (!drawpileSessionUlid) throw new Error("fixture session ULID pool exhausted");
      result = {
        schemaVersion: 1,
        status: "succeeded",
        commandTopic: request.commandTopic,
        idempotencyKey: request.idempotencyKey,
        payloadSha256: request.payloadSha256,
        drawingDocumentId: request.drawingDocumentId,
        sessionAlias: request.bootstrapContract.sessionAlias,
        drawpileSessionUlid,
        photoLayerId: 1,
        bootstrapContractSha256: request.bootstrapContractSha256,
        backgroundBlobSha256: request.bootstrapContract.backgroundBlobSha256,
        backgroundPixelSha256: request.bootstrapContract.backgroundPixelSha256,
        adminDescriptionSha256: request.bootstrapContract.adminDescriptionSha256,
        resetThreshold: 0,
        verification: {
          serverRelease: "2.3.0",
          protocolVersion: "25.1",
          sessionHosted: true,
          photoLayerName: "PHOTO",
          photoLayerBottom: true,
          photoLayerLocked: true,
          photoLayerWritePolicy: "OPERATOR_ONLY",
          routeLayerPolicy: "AUTHENTICATED_ROUTE_BRUSH_ONLY",
          automaticHistoryReset: false,
        },
      };
      this.results.set(request.idempotencyKey, result);
      if (this.failAfterFirstProvisionResult) {
        this.failAfterFirstProvisionResult = false;
        throw new DrawpileCommandAgentUnavailableError();
      }
    }
    if (this.afterProvisionResult) {
      const afterResult = this.afterProvisionResult;
      this.afterProvisionResult = undefined;
      await afterResult(request, result);
    }
    return result;
  }

  async createRouteLayer(
    request: DrawpileRouteLayerAgentRequest,
  ): Promise<DrawpileRouteLayerAgentResponse> {
    this.layerRequests.push(request);
    const result: DrawpileRouteLayerAgentResponse = {
      schemaVersion: 1,
      status: "succeeded",
      commandTopic: request.commandTopic,
      idempotencyKey: request.idempotencyKey,
      payloadSha256: request.payloadSha256,
      drawingDocumentId: request.drawingDocumentId,
      drawpileSessionUlid: request.drawpileSessionUlid,
      lineId: request.lineId,
      semanticLayerId: request.semanticLayerId,
      stableCode: request.stableCode,
      layerName: request.layerName,
      drawpileLayerId: 2,
      verification: {
        serverRelease: "2.3.0",
        protocolVersion: "25.1",
        layerIdUnique: true,
        photoLayerUnchanged: true,
        brushPolicy: "AUTHENTICATED_ROUTE_BRUSH_ONLY",
        structuralWritesOperatorOnly: true,
        automaticHistoryReset: false,
      },
    };
    if (this.afterLayerResult) {
      const afterResult = this.afterLayerResult;
      this.afterLayerResult = undefined;
      await afterResult(request, result);
    }
    return result;
  }
}

interface QueuedDrawing {
  drawingDocumentId: string;
  lineId?: string;
  provisionKey: string;
}

async function createQueuedDrawing(withLine: boolean): Promise<QueuedDrawing> {
  const access = new AccessService(pool);
  const media = new RockdevPhotoService(pool, access, new FixtureUploadGateway());
  const sites = new RockdevSiteService(pool, access);
  const site = await sites.create(userId, {
    mutationId: randomUUID(),
    name: `Drawpile worker site ${randomUUID()}`,
    location: { type: "Point", coordinates: [-9.1, 38.7] },
  });
  const boulder = await media.createBoulder(userId, site.site.id, {
    mutationId: randomUUID(),
    name: "Worker fixture boulder",
  });
  const sha256 = `${randomUUID().replaceAll("-", "")}${randomUUID().replaceAll("-", "")}`;
  const upload = await media.createUploadIntent(userId, boulder.boulder.id, {
    mutationId: randomUUID(),
    fileName: "worker-fixture.jpg",
    byteSize: 4_096,
    mimeType: "image/jpeg",
    sha256,
    width: 640,
    height: 480,
    capturedAt: new Date().toISOString(),
  });
  const photo = await media.completeUpload(userId, upload.uploadId, {});
  const topo = await media.startTopo(userId, photo.photoId, {
    expectedBackgroundPixelSha256: "c".repeat(64),
  });
  if (!withLine) {
    return {
      drawingDocumentId: topo.drawingDocumentId,
      provisionKey: topo.provisioningIdempotencyKey,
    };
  }
  const line = await media.createLine(userId, topo.drawingDocumentId, {
    mutationId: randomUUID(),
    label: "North arete",
    problemName: "Worker Route",
  });
  return {
    drawingDocumentId: topo.drawingDocumentId,
    lineId: line.lineId,
    provisionKey: topo.provisioningIdempotencyKey,
  };
}

function worker(agent: DrawpileCommandAgent, workerInstanceId: string): DrawpileOutboxWorker {
  return new DrawpileOutboxWorker(pool, agent, new FixtureReadAuthorizer(), {
    workerInstanceId,
    recoveryAfterSeconds: 30,
    maxAttempts: 3,
    retryBaseSeconds: 1,
    retryMaxSeconds: 1,
    minimumReadAuthorizationLifetimeMs: 5_000,
  });
}

async function reclaimCommand(idempotencyKey: string, workerInstanceId: string): Promise<void> {
  await pool.query(
    `
      UPDATE rockdev.adapter_command_executions
      SET last_attempted_at = clock_timestamp() - interval '31 seconds'
      WHERE idempotency_key = $1
    `,
    [idempotencyKey],
  );
  const reclaimed = await pool.query<{ idempotency_key: string; attempt: number }>(
    `SELECT idempotency_key, attempt FROM rockdev.claim_next_drawpile_command($1, 30, 3, 1, 1)`,
    [workerInstanceId],
  );
  expect(reclaimed.rows[0]).toMatchObject({ idempotency_key: idempotencyKey, attempt: 2 });
}

async function terminalizeCurrentCommand(
  idempotencyKey: string,
  failureCode: "agent_contract_mismatch",
): Promise<void> {
  const current = await pool.query<{
    outbox_id: string;
    payload_sha256: string;
    attempts: number;
    current_worker_instance_id: string;
    current_claim_token: string;
  }>(
    `
      SELECT execution.outbox_id::text,
             execution.payload_sha256,
             execution.attempts,
             control.current_worker_instance_id,
             control.current_claim_token::text
      FROM rockdev.adapter_command_executions AS execution
      JOIN rockdev.drawpile_command_controls AS control
        ON control.idempotency_key = execution.idempotency_key
      WHERE execution.idempotency_key = $1
    `,
    [idempotencyKey],
  );
  const claim = current.rows[0];
  if (!claim) throw new Error("current Drawpile claim is absent");
  await pool.query(
    `
      SELECT rockdev.fail_drawpile_command(
        $1::bigint, $2, $3, $4, $5, $6::uuid,
        $7::rockdev.drawpile_command_failure_code, false
      )
    `,
    [
      claim.outbox_id,
      idempotencyKey,
      claim.payload_sha256,
      claim.attempts,
      claim.current_worker_instance_id,
      claim.current_claim_token,
      failureCode,
    ],
  );
}

async function retirePreexistingDrawpileCommands(): Promise<void> {
  for (;;) {
    const claimed = await pool.query<{
      outbox_id: string;
      idempotency_key: string;
      payload_sha256: string;
      attempt: number;
      claim_token: string;
    }>(
      "SELECT outbox_id, idempotency_key, payload_sha256, attempt, claim_token FROM rockdev.claim_next_drawpile_command($1, 30, 1, 1, 1)",
      ["drawpile.integration-isolation"],
    );
    const command = claimed.rows[0];
    if (!command) return;
    await pool.query(
      `
        SELECT rockdev.fail_drawpile_command(
          $1::bigint, $2::text, $3::text, $4::integer, $5::text,
          $6::uuid, 'drawing_unavailable'::rockdev.drawpile_command_failure_code,
          false
        )
      `,
      [
        command.outbox_id,
        command.idempotency_key,
        command.payload_sha256,
        command.attempt,
        "drawpile.integration-isolation",
        command.claim_token,
      ],
    );
  }
}

beforeAll(async () => {
  // Other integration files intentionally exercise Rockdev without a worker and
  // leave valid commands behind. Retire only that pre-existing queue through the
  // production transition functions so these cases can assert exact claim order.
  await retirePreexistingDrawpileCommands();
  await pool.query("INSERT INTO iam.principals (id, kind) VALUES ($1, 'USER')", [userId]);
  await pool.query(
    "INSERT INTO iam.users (id, status, display_name) VALUES ($1, 'ACTIVE', $2)",
    [userId, "Drawpile worker integration operator"],
  );
  await pool.query("UPDATE iam.applications SET enabled = true WHERE key = 'rockdev'");
  await pool.query(
    `
      INSERT INTO iam.role_grants (principal_id, role_id, source, created_by)
      SELECT $1, role.id, 'drawpile-worker-integration', $1
      FROM iam.roles AS role
      WHERE role.application_key = 'rockdev' AND role.key = 'admin'
    `,
    [userId],
  );
});

afterAll(async () => {
  await pool.end();
});

describe("Drawpile outbox worker durable reconciliation", () => {
  it("replays one agent result by immutable key, then assigns the exact route layer once", async () => {
    const queued = await createQueuedDrawing(true);
    const agent = new IdempotentFixtureAgent();
    agent.failAfterFirstProvisionResult = true;
    const service = worker(agent, "drawpile.integration-1");

    await expect(service.runOnce()).resolves.toMatchObject({
      status: "FAILED",
      commandTopic: "drawpile.document.provision",
      failureCode: "agent_unavailable",
      retryable: true,
    });
    await pool.query(
      `
        UPDATE rockdev.adapter_command_executions
        SET last_attempted_at = clock_timestamp() - interval '2 seconds'
        WHERE idempotency_key = $1
      `,
      [queued.provisionKey],
    );
    await expect(service.runOnce()).resolves.toMatchObject({
      status: "SUCCEEDED",
      commandTopic: "drawpile.document.provision",
      attempt: 2,
    });
    expect(agent.provisionRequests).toHaveLength(2);
    expect(agent.provisionRequests[1]).toMatchObject({
      idempotencyKey: agent.provisionRequests[0]?.idempotencyKey,
      payloadSha256: agent.provisionRequests[0]?.payloadSha256,
      drawingDocumentId: agent.provisionRequests[0]?.drawingDocumentId,
      bootstrapContractSha256: agent.provisionRequests[0]?.bootstrapContractSha256,
      bootstrapContract: agent.provisionRequests[0]?.bootstrapContract,
    });

    await expect(service.runOnce()).resolves.toMatchObject({
      status: "SUCCEEDED",
      commandTopic: "drawpile.route_layer.create",
    });
    expect(agent.layerRequests).toHaveLength(1);
    expect(agent.layerRequests[0]?.label).toBe("North arete");
    expect(agent.layerRequests[0]?.layerName).toMatch(/^R[0-9]+ North arete$/u);

    const state = await pool.query<{
      document_state: string;
      session_ulid: string | null;
      photo_layer_id: string | null;
      route_layer_id: string | null;
      delivered_count: number;
      succeeded_count: number;
      event_count: number;
      audit_count: number;
    }>(
      `
        SELECT document.state::text AS document_state,
               document.drawpile_session_ulid AS session_ulid,
               document.drawpile_photo_layer_id::text AS photo_layer_id,
               line.drawpile_layer_id::text AS route_layer_id,
               (SELECT count(*)::int FROM rockdev.outbox
                WHERE aggregate_id = document.id AND delivered_at IS NOT NULL) AS delivered_count,
               (SELECT count(*)::int FROM rockdev.adapter_command_executions
                WHERE aggregate_id = document.id AND state = 'SUCCEEDED') AS succeeded_count,
               (SELECT count(*)::int FROM rockdev.drawpile_command_events AS event
                JOIN rockdev.adapter_command_executions AS execution
                  ON execution.idempotency_key = event.idempotency_key
                WHERE execution.aggregate_id = document.id) AS event_count,
               (SELECT count(*)::int FROM audit.events
                WHERE actor_service = 'topomare-drawpile-worker'
                  AND target_id IN (document.id::text, line.id::text)) AS audit_count
        FROM rockdev.drawing_documents AS document
        JOIN rockdev.topo_lines AS line ON line.drawing_document_id = document.id
        WHERE document.id = $1
      `,
      [queued.drawingDocumentId],
    );
    expect(state.rows[0]).toMatchObject({
      document_state: "ACTIVE",
      session_ulid: expect.stringMatching(/^[0-7][0-9a-hjkmnp-tv-z]{25}$/u),
      photo_layer_id: "1",
      route_layer_id: "2",
      delivered_count: 2,
      succeeded_count: 2,
      event_count: 6,
      audit_count: 2,
    });
  });

  it("turns a permanent companion-contract violation into a stable terminal state", async () => {
    const queued = await createQueuedDrawing(false);
    const agent = new IdempotentFixtureAgent();
    agent.rejectProvisionContract = true;

    await expect(worker(agent, "drawpile.integration-2").runOnce()).resolves.toMatchObject({
      status: "FAILED",
      failureCode: "agent_contract_mismatch",
      retryable: false,
    });
    const state = await pool.query<{
      state: string;
      failure_detail: string | null;
      delivered_at: Date | null;
      last_error: string | null;
    }>(
      `
        SELECT document.state::text, document.failure_detail,
               outbox.delivered_at, outbox.last_error
        FROM rockdev.drawing_documents AS document
        JOIN rockdev.outbox AS outbox
          ON outbox.aggregate_id = document.id
         AND outbox.topic = 'drawpile.document.provision'
        WHERE document.id = $1
      `,
      [queued.drawingDocumentId],
    );
    expect(state.rows[0]).toEqual({
      state: "FAILED",
      failure_detail: "agent_contract_mismatch",
      delivered_at: null,
      last_error: "agent_contract_mismatch",
    });
  });

  it("reclaims a stale running attempt without mutating command identity", async () => {
    const queued = await createQueuedDrawing(false);
    const claim = await pool.query<{
      idempotency_key: string;
      payload_sha256: string;
      attempt: number;
    }>(
      "SELECT idempotency_key, payload_sha256, attempt FROM rockdev.claim_next_drawpile_command($1, 30, 3, 1, 1)",
      ["drawpile.crashed-worker"],
    );
    expect(claim.rows[0]).toMatchObject({ idempotency_key: queued.provisionKey, attempt: 1 });
    await pool.query(
      `
        UPDATE rockdev.adapter_command_executions
        SET last_attempted_at = clock_timestamp() - interval '31 seconds'
        WHERE idempotency_key = $1
      `,
      [queued.provisionKey],
    );

    await expect(
      worker(new IdempotentFixtureAgent(), "drawpile.recovery-worker").runOnce(),
    ).resolves.toMatchObject({
      status: "SUCCEEDED",
      idempotencyKey: queued.provisionKey,
      attempt: 2,
    });
    const execution = await pool.query<{
      state: string;
      attempts: number;
      payload_sha256: string;
    }>(
      `
        SELECT state::text, attempts, payload_sha256
        FROM rockdev.adapter_command_executions
        WHERE idempotency_key = $1
      `,
      [queued.provisionKey],
    );
    expect(execution.rows[0]).toEqual({
      state: "SUCCEEDED",
      attempts: 2,
      payload_sha256: claim.rows[0]?.payload_sha256,
    });
  });

  it("freezes retry policy across rolling worker configuration", async () => {
    const queued = await createQueuedDrawing(false);
    const unavailable = new IdempotentFixtureAgent();
    unavailable.failAfterFirstProvisionResult = true;
    await expect(worker(unavailable, "drawpile.policy-worker-1").runOnce()).resolves.toMatchObject({
      status: "FAILED",
      attempt: 1,
      retryable: true,
    });
    await pool.query(
      `
        UPDATE rockdev.adapter_command_executions
        SET last_attempted_at = clock_timestamp() - interval '2 seconds'
        WHERE idempotency_key = $1
      `,
      [queued.provisionKey],
    );
    const rollingWorker = new DrawpileOutboxWorker(
      pool,
      unavailable,
      new FixtureReadAuthorizer(),
      {
        workerInstanceId: "drawpile.policy-worker-2",
        recoveryAfterSeconds: 30,
        maxAttempts: 1,
        retryBaseSeconds: 1,
        retryMaxSeconds: 1,
        minimumReadAuthorizationLifetimeMs: 5_000,
      },
    );
    await expect(rollingWorker.runOnce()).resolves.toMatchObject({
      status: "SUCCEEDED",
      idempotencyKey: queued.provisionKey,
      attempt: 2,
    });
    const policy = await pool.query<{ max_attempts: number }>(
      `SELECT max_attempts FROM rockdev.drawpile_command_controls WHERE idempotency_key = $1`,
      [queued.provisionKey],
    );
    expect(policy.rows[0]?.max_attempts).toBe(3);
  });

  it("applies an exact provision receipt from a reclaimed claim", async () => {
    const queued = await createQueuedDrawing(false);
    const agent = new IdempotentFixtureAgent();
    agent.afterProvisionResult = async (request) => {
      await reclaimCommand(request.idempotencyKey, "drawpile.provision-reclaimer");
    };
    await expect(
      worker(agent, "drawpile.provision-original").runOnce(),
    ).resolves.toMatchObject({
      status: "SUCCEEDED",
      idempotencyKey: queued.provisionKey,
      attempt: 1,
    });
    const state = await pool.query<{ state: string; attempts: number; success_attempt: number }>(
      `
        SELECT execution.state::text,
               execution.attempts,
               event.attempt AS success_attempt
        FROM rockdev.adapter_command_executions AS execution
        JOIN rockdev.drawpile_command_events AS event
          ON event.idempotency_key = execution.idempotency_key
         AND event.kind = 'SUCCEEDED'
        WHERE execution.idempotency_key = $1
      `,
      [queued.provisionKey],
    );
    expect(state.rows[0]).toEqual({ state: "SUCCEEDED", attempts: 2, success_attempt: 1 });
  });

  it("records a provision receipt that arrives after terminal failure as orphan evidence", async () => {
    const queued = await createQueuedDrawing(false);
    const agent = new IdempotentFixtureAgent();
    agent.afterProvisionResult = async (request) => {
      await terminalizeCurrentCommand(request.idempotencyKey, "agent_contract_mismatch");
    };
    await expect(
      worker(agent, "drawpile.provision-late").runOnce(),
    ).resolves.toMatchObject({
      status: "FAILED",
      failureCode: "agent_contract_mismatch",
      retryable: false,
    });
    const receipt = await pool.query<{ session_id: string; orphan_count: number }>(
      `
        SELECT execution.result_payload ->> 'drawpileSessionUlid' AS session_id,
               count(event.id)::int AS orphan_count
        FROM rockdev.adapter_command_executions AS execution
        JOIN rockdev.drawpile_command_events AS event
          ON event.idempotency_key = execution.idempotency_key
         AND event.kind = 'ORPHANED'
        WHERE execution.idempotency_key = $1
        GROUP BY execution.result_payload
      `,
      [queued.provisionKey],
    );
    expect(receipt.rows[0]).toMatchObject({
      session_id: expect.stringMatching(/^[0-7][0-9a-hjkmnp-tv-z]{25}$/u),
      orphan_count: 1,
    });
    const replay = await pool.query<{ completion_outcome: string; failure_code: string }>(
      `
        SELECT completion.completion_outcome::text,
               completion.failure_code::text
        FROM rockdev.adapter_command_executions AS execution
        JOIN rockdev.drawpile_command_events AS claim
          ON claim.idempotency_key = execution.idempotency_key
         AND claim.kind = 'CLAIMED'
        CROSS JOIN LATERAL rockdev.complete_drawpile_document_provision(
          execution.outbox_id,
          execution.idempotency_key,
          execution.payload_sha256,
          claim.attempt,
          claim.worker_instance_id,
          claim.claim_token,
          execution.result_payload ->> 'drawpileSessionUlid',
          (execution.result_payload ->> 'photoLayerId')::bigint,
          execution.result_payload
        ) AS completion
        WHERE execution.idempotency_key = $1
      `,
      [queued.provisionKey],
    );
    expect(replay.rows[0]).toEqual({
      completion_outcome: "ORPHANED",
      failure_code: "agent_contract_mismatch",
    });
  });

  it("applies an exact route-layer receipt from a reclaimed claim", async () => {
    const queued = await createQueuedDrawing(true);
    const agent = new IdempotentFixtureAgent();
    const service = worker(agent, "drawpile.layer-original");
    await expect(service.runOnce()).resolves.toMatchObject({
      status: "SUCCEEDED",
      commandTopic: "drawpile.document.provision",
    });
    agent.afterLayerResult = async (request) => {
      await reclaimCommand(request.idempotencyKey, "drawpile.layer-reclaimer");
    };
    await expect(service.runOnce()).resolves.toMatchObject({
      status: "SUCCEEDED",
      commandTopic: "drawpile.route_layer.create",
      attempt: 1,
    });
    const state = await pool.query<{ attempts: number; layer_id: string }>(
      `
        SELECT execution.attempts, line.drawpile_layer_id::text AS layer_id
        FROM rockdev.adapter_command_executions AS execution
        JOIN rockdev.topo_lines AS line
          ON line.id::text = split_part(execution.idempotency_key, ':', 2)
        WHERE execution.idempotency_key = $1
      `,
      [`drawpile-layer:${queued.lineId}`],
    );
    expect(state.rows[0]).toEqual({ attempts: 2, layer_id: "2" });
  });

  it("records a route-layer receipt that arrives after terminal failure as orphan evidence", async () => {
    const queued = await createQueuedDrawing(true);
    const agent = new IdempotentFixtureAgent();
    const service = worker(agent, "drawpile.layer-late");
    await expect(service.runOnce()).resolves.toMatchObject({
      status: "SUCCEEDED",
      commandTopic: "drawpile.document.provision",
    });
    agent.afterLayerResult = async (request) => {
      await terminalizeCurrentCommand(request.idempotencyKey, "agent_contract_mismatch");
    };
    await expect(service.runOnce()).resolves.toMatchObject({
      status: "FAILED",
      commandTopic: "drawpile.route_layer.create",
      failureCode: "agent_contract_mismatch",
      retryable: false,
    });
    const receipt = await pool.query<{ layer_id: string; orphan_count: number }>(
      `
        SELECT execution.result_payload ->> 'drawpileLayerId' AS layer_id,
               count(event.id)::int AS orphan_count
        FROM rockdev.adapter_command_executions AS execution
        JOIN rockdev.drawpile_command_events AS event
          ON event.idempotency_key = execution.idempotency_key
         AND event.kind = 'ORPHANED'
        WHERE execution.idempotency_key = $1
        GROUP BY execution.result_payload
      `,
      [`drawpile-layer:${queued.lineId}`],
    );
    expect(receipt.rows[0]).toEqual({ layer_id: "2", orphan_count: 1 });
    const replay = await pool.query<{ completion_outcome: string; failure_code: string }>(
      `
        SELECT completion.completion_outcome::text,
               completion.failure_code::text
        FROM rockdev.adapter_command_executions AS execution
        JOIN rockdev.drawpile_command_events AS claim
          ON claim.idempotency_key = execution.idempotency_key
         AND claim.kind = 'CLAIMED'
        CROSS JOIN LATERAL rockdev.complete_drawpile_route_layer(
          execution.outbox_id,
          execution.idempotency_key,
          execution.payload_sha256,
          claim.attempt,
          claim.worker_instance_id,
          claim.claim_token,
          $2::uuid,
          execution.result_payload ->> 'drawpileSessionUlid',
          (execution.result_payload ->> 'drawpileLayerId')::bigint,
          execution.result_payload
        ) AS completion
        WHERE execution.idempotency_key = $1
      `,
      [`drawpile-layer:${queued.lineId}`, queued.lineId],
    );
    expect(replay.rows[0]).toEqual({
      completion_outcome: "ORPHANED",
      failure_code: "agent_contract_mismatch",
    });
  });

  it("preserves a remote provision receipt when availability changes after the call", async () => {
    const queued = await createQueuedDrawing(false);
    const agent = new IdempotentFixtureAgent();
    agent.afterProvisionResult = async () => {
      await pool.query(
        `
          UPDATE rockdev.photo_submissions AS submission
          SET archived_at = clock_timestamp(),
              archived_by = $2,
              archive_reason = 'post-command availability race test'
          FROM rockdev.protected_photos AS photo,
               rockdev.drawing_documents AS document
          WHERE document.id = $1
            AND photo.id = document.photo_id
            AND submission.id = photo.submission_id
        `,
        [queued.drawingDocumentId, userId],
      );
    };

    await expect(worker(agent, "drawpile.orphan-worker").runOnce()).resolves.toMatchObject({
      status: "FAILED",
      failureCode: "drawing_unavailable",
      retryable: false,
    });
    const evidence = await pool.query<{
      state: string;
      last_error: string;
      drawpile_session_ulid: string;
      event_kind: string;
      cleanup_required: boolean;
    }>(
      `
        SELECT execution.state::text,
               execution.last_error,
               execution.result_payload ->> 'drawpileSessionUlid' AS drawpile_session_ulid,
               event.kind::text AS event_kind,
               (audit_event.detail ->> 'cleanupRequired')::boolean AS cleanup_required
        FROM rockdev.adapter_command_executions AS execution
        JOIN rockdev.drawpile_command_events AS event
          ON event.idempotency_key = execution.idempotency_key
         AND event.kind = 'ORPHANED'
        JOIN audit.events AS audit_event
          ON audit_event.action = 'rockdev.drawpile.command.orphaned_result'
         AND audit_event.detail ->> 'idempotencyKey' = execution.idempotency_key
        WHERE execution.idempotency_key = $1
      `,
      [queued.provisionKey],
    );
    expect(evidence.rows[0]).toMatchObject({
      state: "FAILED",
      last_error: "drawing_unavailable",
      drawpile_session_ulid: expect.stringMatching(/^[0-7][0-9a-hjkmnp-tv-z]{25}$/u),
      event_kind: "ORPHANED",
      cleanup_required: true,
    });
  });
});
