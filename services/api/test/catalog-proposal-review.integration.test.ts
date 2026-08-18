import { createHash, randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CatalogProposalService } from "../src/catalog-proposal-service.js";
import { CatalogPublicationService } from "../src/catalog-publication-service.js";
import {
  CatalogProposalReviewError,
  CatalogProposalReviewService,
} from "../src/catalog-proposal-review-service.js";
import { createServer } from "../src/server.js";

const { Pool } = pg;
const databaseUrl = process.env.TOPOMARE_TEST_DATABASE_URL;
if (!databaseUrl) throw new Error("TOPOMARE_TEST_DATABASE_URL is required");

const pool = new Pool({ connectionString: databaseUrl });
const proposals = new CatalogProposalService(pool);
const reviews = new CatalogProposalReviewService(pool);
const curatorId = randomUUID();
const scopedReviewerId = randomUUID();
const noAccessId = randomUUID();
const externalIdentityId = randomUUID();
const issuer = "https://accounts.catalog-review.test.invalid/realms/topomare";
const subject = `catalog-review-${randomUUID()}`;
const uniquePrefix = `catalog-review-${randomUUID()}`;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

let ingestProposalId: string;
let rockdevProposalId: string;
let hiddenProposalId: string;
let changesProposalId: string;
let rejectedProposalId: string;
let httpProposalId: string;
let acceptedProposalId: string;

async function createUser(id: string, displayName: string): Promise<void> {
  await pool.query("INSERT INTO iam.principals (id, kind) VALUES ($1, 'USER')", [id]);
  await pool.query(
    "INSERT INTO iam.users (id, status, display_name) VALUES ($1, 'ACTIVE', $2)",
    [id, displayName],
  );
}

async function submitProposal(input: {
  sourceSystem: "CLIMBING_INGEST" | "ROCKDEV";
  suffix: string;
  name: string;
  entityKind?: "PLACE" | "PROBLEM";
}) {
  const sourceRecordId = `${uniquePrefix}:${input.suffix}`;
  const localRef = `${input.suffix}:item`;
  return proposals.submit({
    schemaVersion: 1,
    sourceSystem: input.sourceSystem,
    sourceRecordId,
    sourceVersion: "review:1",
    idempotencyKey: `${sourceRecordId}:review:1`,
    submittedByUserId: curatorId,
    changes: input.entityKind === "PROBLEM"
      ? [{
          entityKind: "PROBLEM",
          localRef,
          boulder: { kind: "CATALOG", catalogEntityId: randomUUID() },
          name: input.name,
          gradeSystem: "Font",
          gradeValue: "6A",
          visibility: "MEMBERS",
        }]
      : [{
          entityKind: "PLACE",
          localRef,
          placeKind: "BOULDER",
          name: input.name,
          aliases: [`${input.name} alias`],
          visibility: "MEMBERS",
        }],
    provenance: [{
      kind: input.sourceSystem === "ROCKDEV" ? "FIELD_OBSERVATION" : "SOURCE_DOCUMENT",
      reference: `${uniquePrefix}:evidence:${input.suffix}`,
      citation: `Reviewed evidence for ${input.name}`,
    }],
  });
}

beforeAll(async () => {
  await createUser(curatorId, "Catalog review curator");
  await createUser(scopedReviewerId, "Scoped catalog reviewer");
  await createUser(noAccessId, "Catalog review no access");
  await pool.query(
    `
      INSERT INTO iam.external_identities (
        id, user_id, provider, provider_namespace, provider_subject, verified_at
      ) VALUES ($1, $2, 'keycloak', $3, $4, clock_timestamp())
    `,
    [externalIdentityId, curatorId, issuer, subject],
  );
  await pool.query(
    "UPDATE iam.applications SET enabled = true, launch_url = $1 WHERE key = 'catalog'",
    ["http://catalog-review.test.invalid"],
  );
  await pool.query(
    `
      INSERT INTO iam.role_grants (principal_id, role_id, source, created_by)
      SELECT $1, roles.id, $2, $1
      FROM iam.roles AS roles
      WHERE roles.application_key = 'catalog' AND roles.key = 'curator'
    `,
    [curatorId, `${uniquePrefix}:global-curator`],
  );

  ingestProposalId = (await submitProposal({
    sourceSystem: "CLIMBING_INGEST",
    suffix: "visible-ingest",
    name: `Reviewable Granite Ridge ${uniquePrefix}`,
  })).id;
  rockdevProposalId = (await submitProposal({
    sourceSystem: "ROCKDEV",
    suffix: "visible-rockdev",
    name: `Rockdev Wind Block ${uniquePrefix}`,
  })).id;
  hiddenProposalId = (await submitProposal({
    sourceSystem: "CLIMBING_INGEST",
    suffix: "hidden",
    name: `Secret Excluded Boulder ${uniquePrefix}`,
  })).id;
  changesProposalId = (await submitProposal({
    sourceSystem: "CLIMBING_INGEST",
    suffix: "changes",
    name: `Changes Requested Boulder ${uniquePrefix}`,
  })).id;
  rejectedProposalId = (await submitProposal({
    sourceSystem: "ROCKDEV",
    suffix: "rejected",
    name: `Rejected Rockdev Boulder ${uniquePrefix}`,
  })).id;
  httpProposalId = (await submitProposal({
    sourceSystem: "CLIMBING_INGEST",
    suffix: "http",
    name: `HTTP Review Boulder ${uniquePrefix}`,
  })).id;
  acceptedProposalId = (await submitProposal({
    sourceSystem: "ROCKDEV",
    suffix: "accepted-result",
    name: `Accepted Result Boulder ${uniquePrefix}`,
  })).id;

  await pool.query(
    `
      INSERT INTO iam.permission_overrides (
        principal_id, application_key, permission_key,
        resource_type, resource_id, effect, source, created_by
      ) VALUES (
        $1, 'catalog', 'catalog.review',
        'catalog.proposal', $2, 'DENY', $3, $1
      )
    `,
    [curatorId, hiddenProposalId, `${uniquePrefix}:hidden-deny`],
  );
  await pool.query(
    `
      INSERT INTO iam.role_grants (
        principal_id, role_id, resource_type, resource_id, source, created_by
      )
      SELECT $1, roles.id, 'catalog.proposal', $2, $3, $1
      FROM iam.roles AS roles
      WHERE roles.application_key = 'catalog' AND roles.key = 'curator'
    `,
    [scopedReviewerId, ingestProposalId, `${uniquePrefix}:scoped-reviewer`],
  );
});

afterAll(async () => {
  await pool.end();
});

describe("Catalog proposal review reads", () => {
  it("filters authorization before search and counts for global denies and scoped grants", async () => {
    const visible = await reviews.list(curatorId, {
      query: `Reviewable Granite Ridge ${uniquePrefix}`,
      sourceSystem: "CLIMBING_INGEST",
      entityKind: "PLACE",
      sort: "SUBMITTED",
      direction: "DESC",
      limit: 25,
      offset: 0,
    });
    expect(visible.total).toBe(1);
    expect(visible.proposals[0]).toMatchObject({
      id: ingestProposalId,
      sourceSystem: "CLIMBING_INGEST",
      changes: { total: 1, places: 1, problems: 0, topos: 0 },
      evidenceCount: 1,
    });

    const hidden = await reviews.list(curatorId, {
      query: `Secret Excluded Boulder ${uniquePrefix}`,
      sort: "SUBMITTED",
      direction: "DESC",
      limit: 25,
      offset: 0,
    });
    expect(hidden).toMatchObject({ total: 0, proposals: [] });

    const scoped = await reviews.list(scopedReviewerId, {
      query: uniquePrefix,
      sort: "SOURCE",
      direction: "ASC",
      limit: 100,
      offset: 0,
    });
    expect(scoped.proposals.map((proposal) => proposal.id)).toEqual([ingestProposalId]);
    expect(scoped.total).toBe(1);

    const noAccess = await reviews.list(noAccessId, {
      query: uniquePrefix,
      sort: "STATE",
      direction: "ASC",
      limit: 100,
      offset: 0,
    });
    expect(noAccess).toMatchObject({ total: 0, proposals: [] });
  });

  it("returns immutable typed evidence for both source systems and denies hidden detail", async () => {
    const ingest = await reviews.detail(curatorId, ingestProposalId);
    expect(ingest).toMatchObject({
      proposal: { sourceSystem: "CLIMBING_INGEST", state: "SUBMITTED" },
      envelope: { sourceSystem: "CLIMBING_INGEST" },
      decisions: [],
    });
    expect(ingest.envelope.provenance[0]).toMatchObject({ kind: "SOURCE_DOCUMENT" });

    const rockdev = await reviews.detail(curatorId, rockdevProposalId);
    expect(rockdev).toMatchObject({
      proposal: { sourceSystem: "ROCKDEV", state: "SUBMITTED" },
      envelope: { sourceSystem: "ROCKDEV" },
    });
    expect(rockdev.envelope.provenance[0]).toMatchObject({ kind: "FIELD_OBSERVATION" });

    await expect(reviews.detail(curatorId, hiddenProposalId)).rejects.toMatchObject<
      Partial<CatalogProposalReviewError>
    >({ code: "permission_denied" });
  });
});

describe("Catalog proposal review decisions", () => {
  it("records a request for changes once with immutable decision, audit, and outbox evidence", async () => {
    const request = {
      decision: "REQUEST_CHANGES" as const,
      reason: "The source citation must identify the exact guide page.",
      idempotencyKey: randomUUID(),
    };
    const created = await reviews.decide(curatorId, changesProposalId, request);
    expect(created).toMatchObject({
      proposalId: changesProposalId,
      state: "CHANGES_REQUESTED",
      created: true,
    });
    expect(await reviews.decide(curatorId, changesProposalId, request)).toEqual({
      ...created,
      created: false,
    });
    await expect(
      reviews.decide(curatorId, changesProposalId, {
        ...request,
        reason: "A different request under the same key",
      }),
    ).rejects.toMatchObject<Partial<CatalogProposalReviewError>>({ code: "idempotency_conflict" });

    const evidence = await pool.query<{
      state: string;
      decision_count: number;
      outbox_count: number;
      audit_count: number;
    }>(
      `
        SELECT proposals.state::text AS state,
               (SELECT count(*)::integer FROM catalog.proposal_decisions
                WHERE proposal_id = proposals.id AND decision = 'REQUEST_CHANGES') AS decision_count,
               (SELECT count(*)::integer FROM catalog.outbox
                WHERE aggregate_id = proposals.id
                  AND topic = 'catalog.proposal.changes_requested') AS outbox_count,
               (SELECT count(*)::integer FROM audit.events
                WHERE target_type = 'catalog.proposal'
                  AND target_id = proposals.id::text
                  AND action = 'catalog.proposal.changes_requested') AS audit_count
        FROM catalog.publication_proposals AS proposals
        WHERE proposals.id = $1
      `,
      [changesProposalId],
    );
    expect(evidence.rows[0]).toEqual({
      state: "CHANGES_REQUESTED",
      decision_count: 1,
      outbox_count: 1,
      audit_count: 1,
    });
  });

  it("records rejection and never creates a publication receipt", async () => {
    const rejected = await reviews.decide(curatorId, rejectedProposalId, {
      decision: "REJECT",
      reason: "The field observation describes a different physical boulder.",
      idempotencyKey: randomUUID(),
    });
    expect(rejected).toMatchObject({ state: "REJECTED", created: true });
    const result = await reviews.detail(curatorId, rejectedProposalId);
    expect(result.proposal.state).toBe("REJECTED");
    expect(result.decisions).toEqual([
      expect.objectContaining({ decision: "REJECT", reason: expect.stringContaining("different physical boulder") }),
    ]);
    expect(result.publication).toBeUndefined();
    expect(
      (
        await pool.query<{ count: number }>(
          "SELECT count(*)::integer AS count FROM catalog.publication_receipts WHERE proposal_id = $1",
          [rejectedProposalId],
        )
      ).rows[0]?.count,
    ).toBe(0);
  });

  it("returns the immutable canonical publication receipt as the accepted result", async () => {
    const publication = await new CatalogPublicationService(pool).publish(
      {
        proposalId: acceptedProposalId,
        reason: "Curator confirmed the Rockdev evidence and canonical identity.",
        decisions: [{ localRef: "accepted-result:item", action: "CREATE" }],
      },
      curatorId,
    );
    const result = await reviews.detail(curatorId, acceptedProposalId);
    expect(result.proposal.state).toBe("ACCEPTED");
    expect(result.publication).toMatchObject({
      publishedBy: { userId: curatorId },
      entities: publication.entities,
    });
    expect(result.decisions).toEqual([
      expect.objectContaining({
        decision: "CREATE",
        localRef: "accepted-result:item",
        catalogEntityId: publication.entities[0]?.entityId,
        catalogVersion: 1,
      }),
    ]);
  });
});

describe("Catalog proposal review HTTP boundary", () => {
  it("requires the exact Catalog browser session and CSRF for an audited decision", async () => {
    const sessionToken = `catalog-review-session-${randomUUID()}`;
    const csrfToken = `catalog-review-csrf-${randomUUID()}`;
    const origin = "http://catalog-review.test.invalid";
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
      [hash(sessionToken), hash(csrfToken), curatorId, externalIdentityId, origin],
    );
    const server = createServer({
      pool,
      catalogPool: pool,
      oidcIssuer: issuer,
      webApplications: [{
        applicationKey: "catalog",
        origin,
        oidcClientId: "topomare-catalog-review-test",
        oidcClientSecret: "not-used-in-this-test",
      }],
      identityVerifier: {
        verify: async (token) => {
          if (token !== "catalog-review-token") throw new Error("invalid test token");
          return { issuer, subject };
        },
      },
    });
    const sessionHeaders = {
      host: "catalog-review.test.invalid",
      cookie: `topomare_session=${sessionToken}; topomare_csrf=${csrfToken}`,
    };
    try {
      const bearer = await server.inject({
        method: "GET",
        url: `/v1/catalog/review/proposals?q=${encodeURIComponent(uniquePrefix)}`,
        headers: { authorization: "Bearer catalog-review-token" },
      });
      expect(bearer.statusCode).toBe(403);
      expect(bearer.json()).toMatchObject({ error: "browser_session_required" });

      const queue = await server.inject({
        method: "GET",
        url: `/v1/catalog/review/proposals?q=${encodeURIComponent(`HTTP Review Boulder ${uniquePrefix}`)}`,
        headers: sessionHeaders,
      });
      expect(queue.statusCode).toBe(200);
      expect(queue.headers["cache-control"]).toBe("no-store");
      expect(queue.json()).toMatchObject({ total: 1, proposals: [{ id: httpProposalId }] });

      const denied = await server.inject({
        method: "GET",
        url: `/v1/catalog/review/proposals/${hiddenProposalId}`,
        headers: sessionHeaders,
      });
      expect(denied.statusCode).toBe(403);

      const decisionBody = {
        decision: "REJECT",
        reason: "HTTP curator confirmed the source record is not publishable.",
        idempotencyKey: randomUUID(),
      };
      const decisionUrl = `/v1/catalog/review/proposals/${httpProposalId}/decision`;
      const missingCsrf = await server.inject({
        method: "POST",
        url: decisionUrl,
        headers: { host: sessionHeaders.host, cookie: sessionHeaders.cookie, origin },
        payload: decisionBody,
      });
      expect(missingCsrf.statusCode).toBe(403);
      expect(missingCsrf.json()).toMatchObject({ error: "csrf_validation_failed" });

      const created = await server.inject({
        method: "POST",
        url: decisionUrl,
        headers: {
          ...sessionHeaders,
          origin,
          "x-topomare-csrf": csrfToken,
        },
        payload: decisionBody,
      });
      expect(created.statusCode).toBe(201);
      expect(created.json()).toMatchObject({ state: "REJECTED", created: true });

      const replayed = await server.inject({
        method: "POST",
        url: decisionUrl,
        headers: {
          ...sessionHeaders,
          origin,
          "x-topomare-csrf": csrfToken,
        },
        payload: decisionBody,
      });
      expect(replayed.statusCode).toBe(200);
      expect(replayed.json()).toEqual({ ...created.json(), created: false });
    } finally {
      await server.close();
    }
  });
});
