import { createHash, randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CatalogProposalService } from "../src/catalog-proposal-service.js";
import {
  CatalogPublicationError,
  CatalogPublicationService,
  type CatalogPublicationRequest,
} from "../src/catalog-publication-service.js";
import { createServer } from "../src/server.js";

const { Pool } = pg;
const databaseUrl = process.env.TOPOMARE_TEST_DATABASE_URL;

if (!databaseUrl) {
  throw new Error("TOPOMARE_TEST_DATABASE_URL is required for integration tests");
}

const pool = new Pool({ connectionString: databaseUrl });
const proposalService = new CatalogProposalService(pool);
const publicationService = new CatalogPublicationService(pool);
const publisherUserId = randomUUID();
const deniedUserId = randomUUID();
const publisherIdentityId = randomUUID();
const deniedIdentityId = randomUUID();
const oidcIssuer = "https://accounts.catalog-publication.test.invalid/realms/topomare";
const publisherSubject = `publisher-${randomUUID()}`;
const deniedSubject = `denied-${randomUUID()}`;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

interface SourcePlace {
  entityId: string;
  localRef: string;
  sourceRecordId: string;
  version: number;
}

async function createUser(id: string, displayName: string): Promise<void> {
  await pool.query("INSERT INTO iam.principals (id, kind) VALUES ($1, 'USER')", [id]);
  await pool.query(
    "INSERT INTO iam.users (id, status, display_name) VALUES ($1, 'ACTIVE', $2)",
    [id, displayName],
  );
}

async function submitPlace(input: {
  sourceRecordId: string;
  sourceVersion: string;
  localRef: string;
  name: string;
  placeKind?: "REGION" | "AREA" | "CRAG" | "SECTOR" | "BOULDER";
  targetEntityId?: string;
  baseVersion?: number;
  parentEntityId?: string;
}) {
  return proposalService.submit({
    schemaVersion: 1,
    sourceSystem: "CLIMBING_INGEST",
    sourceRecordId: input.sourceRecordId,
    sourceVersion: input.sourceVersion,
    idempotencyKey: `catalog-publication-test:${input.sourceRecordId}:${input.sourceVersion}`,
    submittedByUserId: publisherUserId,
    changes: [
      {
        entityKind: "PLACE",
        localRef: input.localRef,
        ...(input.targetEntityId
          ? {
              targetCatalogEntityId: input.targetEntityId,
              baseCatalogVersion: input.baseVersion,
            }
          : {}),
        placeKind: input.placeKind ?? "BOULDER",
        ...(input.parentEntityId
          ? { parent: { kind: "CATALOG" as const, catalogEntityId: input.parentEntityId } }
          : {}),
        name: input.name,
        aliases: [],
        visibility: "MEMBERS",
      },
    ],
    provenance: [
      {
        kind: "SOURCE_DOCUMENT",
        reference: `catalog-publication-test:${input.sourceRecordId}:${input.sourceVersion}`,
      },
    ],
  });
}

async function createPublishedPlace(input: {
  name: string;
  placeKind?: "REGION" | "AREA" | "CRAG" | "SECTOR" | "BOULDER";
}): Promise<SourcePlace> {
  const sourceRecordId = randomUUID();
  const localRef = randomUUID();
  const proposal = await submitPlace({
    sourceRecordId,
    sourceVersion: "review:1",
    localRef,
    name: input.name,
    placeKind: input.placeKind,
  });
  const request: CatalogPublicationRequest = {
    proposalId: proposal.id,
    reason: "Initial reviewed publication",
    decisions: [{ localRef, action: "CREATE" }],
  };
  const result = await publicationService.publish(request, publisherUserId);
  return {
    entityId: result.entities[0]!.entityId,
    localRef,
    sourceRecordId,
    version: result.entities[0]!.version,
  };
}

beforeAll(async () => {
  await createUser(publisherUserId, "Catalog Publication Publisher");
  await createUser(deniedUserId, "Catalog Publication Denied User");
  await pool.query(
    `
      INSERT INTO iam.external_identities (
        id, user_id, provider, provider_namespace, provider_subject, verified_at
      ) VALUES
        ($1, $2, 'keycloak', $3, $4, clock_timestamp()),
        ($5, $6, 'keycloak', $3, $7, clock_timestamp())
    `,
    [
      publisherIdentityId,
      publisherUserId,
      oidcIssuer,
      publisherSubject,
      deniedIdentityId,
      deniedUserId,
      deniedSubject,
    ],
  );
  await pool.query("UPDATE iam.applications SET enabled = true WHERE key = 'catalog'");
  await pool.query(
    `
      INSERT INTO iam.role_grants (principal_id, role_id, source, created_by)
      SELECT principals.principal_id, roles.id, 'catalog-publication-integration', $1
      FROM iam.roles AS roles
      CROSS JOIN (
        VALUES ($1::uuid), ($2::uuid)
      ) AS principals(principal_id)
      WHERE roles.application_key = 'catalog' AND roles.key = 'curator'
    `,
    [publisherUserId, deniedUserId],
  );
  await pool.query(
    `
      INSERT INTO iam.permission_overrides (
        principal_id, application_key, permission_key, effect, source, created_by
      ) VALUES (
        $1, 'catalog', 'catalog.publish', 'DENY',
        'catalog-publication-explicit-deny', $2
      )
    `,
    [deniedUserId, publisherUserId],
  );
});

afterAll(async () => {
  await pool.end();
});

describe("catalog publication versioning and provenance", () => {
  it("updates an existing source, explicitly merges a new source, and preserves origin history", async () => {
    const original = await createPublishedPlace({ name: "Versioned Publication Boulder" });

    const updateProposal = await submitPlace({
      sourceRecordId: original.sourceRecordId,
      sourceVersion: "review:2",
      localRef: original.localRef,
      targetEntityId: original.entityId,
      baseVersion: 1,
      name: "Versioned Publication Boulder Revised",
    });
    const updateRequest: CatalogPublicationRequest = {
      proposalId: updateProposal.id,
      reason: "Accepted the reviewed correction",
      decisions: [
        {
          localRef: original.localRef,
          action: "UPDATE",
          targetEntityId: original.entityId,
          expectedVersion: 1,
        },
      ],
    };
    const updated = await publicationService.publish(updateRequest, publisherUserId);
    expect(updated.entities).toEqual([
      { localRef: original.localRef, entityId: original.entityId, version: 2 },
    ]);

    const mergeSourceRecordId = randomUUID();
    const mergeLocalRef = randomUUID();
    const mergeProposal = await submitPlace({
      sourceRecordId: mergeSourceRecordId,
      sourceVersion: "review:1",
      localRef: mergeLocalRef,
      name: "Alternate source name",
    });
    const merged = await publicationService.publish(
      {
        proposalId: mergeProposal.id,
        reason: "Curator confirmed both sources describe one boulder",
        decisions: [
          {
            localRef: mergeLocalRef,
            action: "MERGE",
            targetEntityId: original.entityId,
            expectedVersion: 2,
          },
        ],
      },
      publisherUserId,
    );
    expect(merged.entities).toEqual([
      { localRef: mergeLocalRef, entityId: original.entityId, version: 3 },
    ]);

    const sourceReferences = await pool.query<{
      source_record_id: string;
      source_version: string;
      entity_id: string;
    }>(
      `
        SELECT source_record_id, source_version, entity_id
        FROM catalog.source_references
        WHERE entity_id = $1
        ORDER BY source_record_id
      `,
      [original.entityId],
    );
    expect(sourceReferences.rows).toHaveLength(2);
    expect(sourceReferences.rows).toEqual(
      expect.arrayContaining([
        {
          source_record_id: original.sourceRecordId,
          source_version: "review:1",
          entity_id: original.entityId,
        },
        {
          source_record_id: mergeSourceRecordId,
          source_version: "review:1",
          entity_id: original.entityId,
        },
      ]),
    );

    const observations = await pool.query<{
      source_record_id: string;
      source_version: string;
    }>(
      `
        SELECT source_record_id, source_version
        FROM catalog.source_observations
        WHERE entity_id = $1
        ORDER BY observed_at, id
      `,
      [original.entityId],
    );
    expect(observations.rows).toEqual([
      { source_record_id: original.sourceRecordId, source_version: "review:1" },
      { source_record_id: original.sourceRecordId, source_version: "review:2" },
      { source_record_id: mergeSourceRecordId, source_version: "review:1" },
    ]);

    const replayed = await publicationService.publish(updateRequest, publisherUserId);
    expect(replayed).toEqual({ ...updated, created: false });
    await expect(
      publicationService.publish(
        { ...updateRequest, reason: "A materially different replay request" },
        publisherUserId,
      ),
    ).rejects.toMatchObject<Partial<CatalogPublicationError>>({
      code: "publication_replay_conflict",
    });

    const staleProposal = await submitPlace({
      sourceRecordId: original.sourceRecordId,
      sourceVersion: "review:3",
      localRef: original.localRef,
      targetEntityId: original.entityId,
      baseVersion: 2,
      name: "Stale source edit",
    });
    await expect(
      publicationService.publish(
        {
          proposalId: staleProposal.id,
          reason: "This must lose optimistic concurrency",
          decisions: [
            {
              localRef: original.localRef,
              action: "UPDATE",
              targetEntityId: original.entityId,
              expectedVersion: 2,
            },
          ],
        },
        publisherUserId,
      ),
    ).rejects.toMatchObject<Partial<CatalogPublicationError>>({
      code: "catalog_version_conflict",
    });
    expect(
      (
        await pool.query<{ current_version: number }>(
          "SELECT current_version FROM catalog.entities WHERE id = $1",
          [original.entityId],
        )
      ).rows[0]?.current_version,
    ).toBe(3);
    expect(
      (
        await pool.query<{ count: string }>(
          "SELECT count(*)::text AS count FROM catalog.proposal_decisions WHERE proposal_id = $1",
          [staleProposal.id],
        )
      ).rows[0]?.count,
    ).toBe("0");
  });

  it("rolls back every earlier write when a later change has an invalid boulder reference", async () => {
    const area = await createPublishedPlace({
      name: "Rollback Reference Area",
      placeKind: "AREA",
    });
    const sourceRecordId = randomUUID();
    const boulderRef = randomUUID();
    const problemRef = randomUUID();
    const uniqueBoulderName = `Rolled Back Boulder ${randomUUID()}`;
    const proposal = await proposalService.submit({
      schemaVersion: 1,
      sourceSystem: "CLIMBING_INGEST",
      sourceRecordId,
      sourceVersion: "review:1",
      idempotencyKey: `catalog-publication-test:${sourceRecordId}:review:1`,
      submittedByUserId: publisherUserId,
      changes: [
        {
          entityKind: "PLACE",
          localRef: boulderRef,
          placeKind: "BOULDER",
          name: uniqueBoulderName,
          aliases: [],
          visibility: "MEMBERS",
        },
        {
          entityKind: "PROBLEM",
          localRef: problemRef,
          boulder: { kind: "CATALOG", catalogEntityId: area.entityId },
          name: "Problem with a non-boulder reference",
          visibility: "MEMBERS",
        },
      ],
      provenance: [
        { kind: "SOURCE_DOCUMENT", reference: `catalog-publication-test:${sourceRecordId}` },
      ],
    });

    await expect(
      publicationService.publish(
        {
          proposalId: proposal.id,
          reason: "The whole transaction must fail",
          decisions: [
            { localRef: boulderRef, action: "CREATE" },
            { localRef: problemRef, action: "CREATE" },
          ],
        },
        publisherUserId,
      ),
    ).rejects.toMatchObject<Partial<CatalogPublicationError>>({
      code: "reference_kind_mismatch",
    });

    expect(
      (
        await pool.query<{ count: string }>(
          "SELECT count(*)::text AS count FROM catalog.places WHERE canonical_name = $1",
          [uniqueBoulderName],
        )
      ).rows[0]?.count,
    ).toBe("0");
    for (const table of [
      "proposal_decisions",
      "proposal_entity_links",
      "entity_versions",
      "source_observations",
    ] as const) {
      const result = await pool.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM catalog.${table} WHERE proposal_id = $1`,
        [proposal.id],
      );
      expect(result.rows[0]?.count, table).toBe("0");
    }
    expect(
      (
        await pool.query<{ state: string }>(
          "SELECT state FROM catalog.publication_proposals WHERE id = $1",
          [proposal.id],
        )
      ).rows[0]?.state,
    ).toBe("SUBMITTED");
  });
});

describe("catalog publication concurrency", () => {
  it("serializes two individually valid parent updates so they cannot commit a cycle", async () => {
    const left = await createPublishedPlace({ name: `Concurrent Left ${randomUUID()}`, placeKind: "AREA" });
    const right = await createPublishedPlace({ name: `Concurrent Right ${randomUUID()}`, placeKind: "AREA" });
    const leftProposal = await submitPlace({
      sourceRecordId: left.sourceRecordId,
      sourceVersion: "review:2",
      localRef: left.localRef,
      targetEntityId: left.entityId,
      baseVersion: 1,
      parentEntityId: right.entityId,
      name: "Concurrent Left Updated",
      placeKind: "AREA",
    });
    const rightProposal = await submitPlace({
      sourceRecordId: right.sourceRecordId,
      sourceVersion: "review:2",
      localRef: right.localRef,
      targetEntityId: right.entityId,
      baseVersion: 1,
      parentEntityId: left.entityId,
      name: "Concurrent Right Updated",
      placeKind: "AREA",
    });

    const outcomes = await Promise.allSettled([
      publicationService.publish(
        {
          proposalId: leftProposal.id,
          reason: "Concurrent left-parent update",
          decisions: [
            {
              localRef: left.localRef,
              action: "UPDATE",
              targetEntityId: left.entityId,
              expectedVersion: 1,
            },
          ],
        },
        publisherUserId,
      ),
      publicationService.publish(
        {
          proposalId: rightProposal.id,
          reason: "Concurrent right-parent update",
          decisions: [
            {
              localRef: right.localRef,
              action: "UPDATE",
              targetEntityId: right.entityId,
              expectedVersion: 1,
            },
          ],
        },
        publisherUserId,
      ),
    ]);

    expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
    const rejected = outcomes.find(
      (outcome): outcome is PromiseRejectedResult => outcome.status === "rejected",
    );
    expect(rejected?.reason).toMatchObject<Partial<CatalogPublicationError>>({
      code: "place_hierarchy_cycle",
    });

    const places = await pool.query<{
      entity_id: string;
      parent_entity_id: string | null;
      current_version: number;
    }>(
      `
        SELECT places.entity_id, places.parent_entity_id, entities.current_version
        FROM catalog.places AS places
        JOIN catalog.entities AS entities ON entities.id = places.entity_id
        WHERE places.entity_id = ANY($1::uuid[])
        ORDER BY places.entity_id
      `,
      [[left.entityId, right.entityId]],
    );
    expect(places.rows.map((row) => row.current_version).sort()).toEqual([1, 2]);
    expect(places.rows.filter((row) => row.parent_entity_id !== null)).toHaveLength(1);
    const parented = places.rows.find((row) => row.parent_entity_id !== null)!;
    expect(parented.parent_entity_id).not.toBe(parented.entity_id);
  });
});

describe("catalog publication HTTP boundary", () => {
  it("enforces authentication, browser CSRF, deny-wins permission, and stable status codes", async () => {
    const sessionToken = `catalog-session-${randomUUID()}`;
    const csrfToken = `catalog-csrf-${randomUUID()}`;
    const origin = "http://catalog-publication.test.invalid";
    await pool.query(
      `
        INSERT INTO iam.web_sessions (
          session_sha256, csrf_sha256, user_id, external_identity_id,
          application_key, request_origin, idle_expires_at, absolute_expires_at
        ) VALUES (
          $1, $2, $3, $4, 'catalog', $5,
          clock_timestamp() + interval '30 minutes',
          clock_timestamp() + interval '12 hours'
        )
      `,
      [hash(sessionToken), hash(csrfToken), publisherUserId, publisherIdentityId, origin],
    );

    const server = createServer({
      pool,
      catalogPool: pool,
      oidcIssuer,
      webApplications: [
        {
          applicationKey: "catalog",
          origin,
          oidcClientId: "topomare-catalog-publication-test",
          oidcClientSecret: "not-used-in-this-test",
        },
      ],
      identityVerifier: {
        verify: async (token) => {
          if (token === "publisher-token") {
            return { issuer: oidcIssuer, subject: publisherSubject };
          }
          if (token === "denied-token") {
            return { issuer: oidcIssuer, subject: deniedSubject };
          }
          throw new Error("invalid test token");
        },
      },
    });

    try {
      const sessionSourceRecordId = randomUUID();
      const sessionLocalRef = randomUUID();
      const sessionProposal = await submitPlace({
        sourceRecordId: sessionSourceRecordId,
        sourceVersion: "review:1",
        localRef: sessionLocalRef,
        name: "Session-published Boulder",
      });
      const sessionBody = {
        reason: "Session curator publication",
        decisions: [{ localRef: sessionLocalRef, action: "CREATE" }],
      };
      const publishUrl = `/v1/catalog/proposals/${sessionProposal.id}/publish`;

      const unauthenticated = await server.inject({
        method: "POST",
        url: publishUrl,
        payload: sessionBody,
      });
      expect(unauthenticated.statusCode).toBe(401);

      const missingOrigin = await server.inject({
        method: "POST",
        url: publishUrl,
        headers: {
          host: "catalog-publication.test.invalid",
          cookie: `topomare_session=${sessionToken}`,
        },
        payload: sessionBody,
      });
      expect(missingOrigin.statusCode).toBe(403);
      expect(missingOrigin.json()).toMatchObject({ error: "origin_validation_failed" });

      const missingCsrf = await server.inject({
        method: "POST",
        url: publishUrl,
        headers: {
          host: "catalog-publication.test.invalid",
          origin,
          cookie: `topomare_session=${sessionToken}`,
        },
        payload: sessionBody,
      });
      expect(missingCsrf.statusCode).toBe(403);
      expect(missingCsrf.json()).toMatchObject({ error: "csrf_validation_failed" });

      const validSession = await server.inject({
        method: "POST",
        url: publishUrl,
        headers: {
          host: "catalog-publication.test.invalid",
          origin,
          cookie: `topomare_session=${sessionToken}; topomare_csrf=${csrfToken}`,
          "x-topomare-csrf": csrfToken,
        },
        payload: sessionBody,
      });
      expect(validSession.statusCode).toBe(201);

      const bearerSourceRecordId = randomUUID();
      const bearerLocalRef = randomUUID();
      const bearerProposal = await submitPlace({
        sourceRecordId: bearerSourceRecordId,
        sourceVersion: "review:1",
        localRef: bearerLocalRef,
        name: "Bearer-published Boulder",
      });
      const bearerUrl = `/v1/catalog/proposals/${bearerProposal.id}/publish`;
      const bearerBody = {
        reason: "Bearer curator publication",
        decisions: [{ localRef: bearerLocalRef, action: "CREATE" }],
      };

      const denied = await server.inject({
        method: "POST",
        url: bearerUrl,
        headers: { authorization: "Bearer denied-token" },
        payload: bearerBody,
      });
      expect(denied.statusCode).toBe(403);
      expect(denied.json()).toMatchObject({ error: "permission_denied" });
      expect(
        (
          await pool.query<{ state: string; receipt_count: string }>(
            `
              SELECT proposals.state,
                     count(receipts.proposal_id)::text AS receipt_count
              FROM catalog.publication_proposals AS proposals
              LEFT JOIN catalog.publication_receipts AS receipts
                ON receipts.proposal_id = proposals.id
              WHERE proposals.id = $1
              GROUP BY proposals.id
            `,
            [bearerProposal.id],
          )
        ).rows[0],
      ).toEqual({ state: "SUBMITTED", receipt_count: "0" });

      const invalidBody = await server.inject({
        method: "POST",
        url: bearerUrl,
        headers: { authorization: "Bearer publisher-token" },
        payload: { reason: "Missing decisions" },
      });
      expect(invalidBody.statusCode).toBe(400);
      expect(invalidBody.json()).toMatchObject({ error: "invalid_publication_request" });

      const created = await server.inject({
        method: "POST",
        url: bearerUrl,
        headers: { authorization: "Bearer publisher-token" },
        payload: bearerBody,
      });
      expect(created.statusCode).toBe(201);

      const replayed = await server.inject({
        method: "POST",
        url: bearerUrl,
        headers: { authorization: "Bearer publisher-token" },
        payload: bearerBody,
      });
      expect(replayed.statusCode).toBe(200);
      expect(replayed.json()).toEqual({ ...created.json(), created: false });

      const replayConflict = await server.inject({
        method: "POST",
        url: bearerUrl,
        headers: { authorization: "Bearer publisher-token" },
        payload: { ...bearerBody, reason: "Different replay reason" },
      });
      expect(replayConflict.statusCode).toBe(409);
      expect(replayConflict.json()).toMatchObject({ error: "publication_replay_conflict" });

      const notFound = await server.inject({
        method: "POST",
        url: `/v1/catalog/proposals/${randomUUID()}/publish`,
        headers: { authorization: "Bearer publisher-token" },
        payload: bearerBody,
      });
      expect(notFound.statusCode).toBe(404);
      expect(notFound.json()).toMatchObject({ error: "proposal_not_found" });
    } finally {
      await server.close();
    }
  });
});
