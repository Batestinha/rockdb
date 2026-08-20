import {
  CatalogPlaceKindSchema,
  CatalogProposalDispositionRequestSchema,
  CatalogProposalEnvelopeV1Schema,
  CatalogProposalReviewSortSchema,
  CatalogProposalSourceSchema,
  CatalogProposalStateSchema,
  CatalogPublicationBodySchema,
  CatalogReadEntityKindSchema,
  CatalogRockdevMediaImportRequestV1Schema,
  CatalogSearchSortSchema,
  CatalogSortDirectionSchema,
  UuidSchema,
} from "@topomare/rockdb-contracts";
import Fastify, { type FastifyRequest } from "fastify";
import { z, ZodError } from "zod";
import { recordActorSnapshot } from "./actor-snapshot.js";
import {
  CatalogMediaImportError,
  CatalogMediaImportService,
  type CatalogMediaObjectImporter,
} from "./catalog-media-import-service.js";
import {
  CatalogProposalReviewError,
  CatalogProposalReviewService,
} from "./catalog-proposal-review-service.js";
import { CatalogProposalService, ProposalConflictError } from "./catalog-proposal-service.js";
import {
  CatalogPublicationError,
  CatalogPublicationService,
} from "./catalog-publication-service.js";
import { CatalogReadService } from "./catalog-read-service.js";
import type { DatabasePool } from "./database.js";
import {
  PlatformAuthorizationError,
  type CatalogAuthorization,
  type PlatformAuthorizationProvider,
  type PlatformCredential,
} from "./platform-authorization-provider.js";
import type { RockdevEvidenceProvider } from "./rockdev-evidence-provider.js";

const CatalogSearchQuerySchema = z
  .object({
    q: z.string().trim().max(240).default(""),
    entityKind: CatalogReadEntityKindSchema.optional(),
    placeKind: CatalogPlaceKindSchema.optional(),
    gradeSystem: z.string().trim().min(1).max(50).optional(),
    ancestorId: UuidSchema.optional(),
    sort: CatalogSearchSortSchema.default("RELEVANCE"),
    direction: CatalogSortDirectionSchema.default("DESC"),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    offset: z.coerce.number().int().min(0).max(100_000).default(0),
  })
  .strict();

const CatalogTreeQuerySchema = z
  .object({
    parentId: UuidSchema.optional(),
    sort: z.enum(["NAME", "KIND", "UPDATED"]).default("NAME"),
    direction: CatalogSortDirectionSchema.default("ASC"),
  })
  .strict();

const CatalogProposalParamsSchema = z.object({ proposalId: UuidSchema }).strict();
const CatalogProposalReviewQuerySchema = z
  .object({
    q: z.string().trim().max(240).default(""),
    sourceSystem: CatalogProposalSourceSchema.optional(),
    state: CatalogProposalStateSchema.optional(),
    entityKind: z.enum(["PLACE", "PROBLEM", "TOPO"]).optional(),
    sort: CatalogProposalReviewSortSchema.default("SUBMITTED"),
    direction: CatalogSortDirectionSchema.default("DESC"),
    limit: z.coerce.number().int().min(1).max(100).default(25),
    offset: z.coerce.number().int().min(0).max(100_000).default(0),
  })
  .strict();

function credentialFromRequest(request: FastifyRequest): PlatformCredential | undefined {
  const authorization = request.headers.authorization;
  if (authorization !== undefined) {
    return { kind: "BEARER", authorization };
  }
  const cookie = request.headers.cookie;
  const host = request.headers.host;
  if (!cookie || !host) return undefined;
  const origin = request.headers.origin;
  const csrf = request.headers["x-topomare-csrf"];
  return {
    kind: "BROWSER_SESSION",
    cookie,
    host,
    ...(typeof origin === "string" ? { origin } : {}),
    ...(typeof csrf === "string" ? { csrf } : {}),
  };
}

function isMutation(method: string): boolean {
  return !["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase());
}

function statusForAuthorization(error: PlatformAuthorizationError): number {
  if (error.code === "denied") {
    return error.deniedReason === "UNAUTHENTICATED" ? 401 : 403;
  }
  return 503;
}

export function createServer(input: {
  readPool: DatabasePool;
  writePool: DatabasePool;
  platformAuthorization: PlatformAuthorizationProvider;
  rockdevEvidence: RockdevEvidenceProvider;
  catalogMediaObjectImporter: CatalogMediaObjectImporter;
}) {
  const server = Fastify({ logger: true, trustProxy: false, bodyLimit: 2_097_152 });
  const proposals = new CatalogProposalService(input.writePool);
  const proposalReviews = new CatalogProposalReviewService(input.writePool);
  const publications = new CatalogPublicationService(input.writePool);
  const catalogRead = new CatalogReadService(input.readPool);
  const catalogMediaImports = new CatalogMediaImportService(
    input.writePool,
    input.catalogMediaObjectImporter,
    input.rockdevEvidence,
  );

  const authorize = async (
    request: FastifyRequest,
    permissionKey: string,
    options: {
      resourceId?: string;
      requestResourceScope?: boolean;
    } = {},
  ): Promise<CatalogAuthorization> => {
    const credential = credentialFromRequest(request);
    if (!credential) {
      throw new PlatformAuthorizationError(
        "denied",
        "catalog credential is required",
        "UNAUTHENTICATED",
      );
    }
    if (
      credential.kind === "BROWSER_SESSION" &&
      isMutation(request.method) &&
      (!credential.origin || !credential.csrf)
    ) {
      throw new PlatformAuthorizationError(
        "denied",
        "browser mutation requires platform CSRF evidence",
        "EXPLICIT_DENY",
      );
    }
    return input.platformAuthorization.authorize({
      credential,
      method: request.method as "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
      path: request.url,
      permissionKey,
      ...(options.resourceId
        ? { resourceType: "catalog.proposal" as const, resourceId: options.resourceId }
        : {}),
      ...(options.requestResourceScope ? { requestResourceScope: true } : {}),
    });
  };

  const optionalReadVisibilities = async (
    request: FastifyRequest,
  ): Promise<Array<"PUBLIC" | "MEMBERS" | "PRIVATE">> => {
    if (!credentialFromRequest(request)) return ["PUBLIC"];
    const authorization = await authorize(request, "catalog.view");
    return authorization.catalogVisibilities;
  };

  server.setErrorHandler((error, _request, reply) => {
    if (error instanceof ZodError) {
      return reply.code(400).send({ error: "invalid_request", issues: error.issues });
    }
    if (error instanceof PlatformAuthorizationError) {
      return reply.code(statusForAuthorization(error)).send({
        error: error.code === "denied" ? "permission_denied" : error.code,
        ...(error.deniedReason ? { reason: error.deniedReason } : {}),
      });
    }
    server.log.error(error);
    return reply.code(500).send({ error: "internal_error" });
  });

  server.addHook("onSend", async (_request, reply, payload) => {
    reply.header("x-content-type-options", "nosniff");
    reply.header("referrer-policy", "no-referrer");
    return payload;
  });

  server.get("/health/live", async () => ({ status: "ok" }));
  server.get("/health/ready", async (_request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      const [read, write] = await Promise.all([
        input.readPool.query<{ ready: boolean }>(`
          SELECT current_schema() IS NOT NULL
             AND to_regclass('catalog.publication_proposals') IS NOT NULL
             AND to_regclass('catalog.actor_snapshots') IS NOT NULL
             AND has_table_privilege(
               current_user, 'catalog.entities', 'SELECT'
             )
             AND has_table_privilege(
               current_user, 'catalog.places', 'SELECT'
             )
             AND has_table_privilege(
               current_user, 'catalog.problems', 'SELECT'
             )
             AND has_table_privilege(
               current_user, 'catalog.topos', 'SELECT'
             )
             AND has_table_privilege(
               current_user, 'catalog.topo_lines', 'SELECT'
             )
             AND has_table_privilege(
               current_user, 'catalog.entity_versions', 'SELECT'
             )
             AND has_table_privilege(
               current_user, 'catalog.media_assets', 'SELECT'
             )
             AND NOT has_table_privilege(
               current_user, 'catalog.publication_proposals', 'INSERT'
             )
             AND NOT has_table_privilege(
               current_user, 'catalog.publication_proposals', 'UPDATE'
             )
             AND NOT EXISTS (
               SELECT 1 FROM pg_namespace WHERE nspname IN ('iam', 'rockdev')
             ) AS ready
        `),
        input.writePool.query<{ ready: boolean }>(`
          SELECT to_regclass('catalog.publication_proposals') IS NOT NULL
             AND has_table_privilege(
               current_user, 'catalog.publication_proposals', 'INSERT'
             )
             AND has_table_privilege(
               current_user, 'catalog.publication_proposals', 'UPDATE'
             )
             AND NOT has_table_privilege(
               current_user, 'catalog.publication_proposals', 'TRUNCATE'
             )
             AND NOT has_schema_privilege(current_user, 'catalog', 'CREATE') AS ready
        `),
      ]);
      if (!read.rows[0]?.ready || !write.rows[0]?.ready) {
        return reply.code(503).send({ status: "not_ready" });
      }
      return { status: "ready" };
    } catch {
      return reply.code(503).send({ status: "not_ready" });
    }
  });

  server.get("/v1/catalog/search", async (request) => {
    const query = CatalogSearchQuerySchema.parse(request.query);
    const visibilities = await optionalReadVisibilities(request);
    return catalogRead.search(
      {
        query: query.q,
        ...(query.entityKind ? { entityKind: query.entityKind } : {}),
        ...(query.placeKind ? { placeKind: query.placeKind } : {}),
        ...(query.gradeSystem ? { gradeSystem: query.gradeSystem } : {}),
        ...(query.ancestorId ? { ancestorId: query.ancestorId } : {}),
        sort: query.sort,
        direction: query.direction,
        limit: query.limit,
        offset: query.offset,
      },
      visibilities,
    );
  });

  server.get("/v1/catalog/tree", async (request) => {
    const query = CatalogTreeQuerySchema.parse(request.query);
    const visibilities = await optionalReadVisibilities(request);
    return {
      nodes: await catalogRead.tree(
        {
          ...(query.parentId ? { parentId: query.parentId } : {}),
          sort: query.sort,
          direction: query.direction,
        },
        visibilities,
      ),
    };
  });

  server.post("/v1/catalog/proposals", async (request, reply) => {
    const envelope = CatalogProposalEnvelopeV1Schema.parse(request.body);
    const authorization = await authorize(request, "catalog.propose");
    if (authorization.actor.topomareUserId !== envelope.submittedByUserId) {
      return reply.code(403).send({ error: "submitter_mismatch" });
    }
    await recordActorSnapshot(input.writePool, authorization.actor);
    try {
      const stored = await proposals.submit(
        envelope,
        authorization.actor.providerDecisionId,
      );
      return reply.code(stored.created ? 201 : 200).send(stored);
    } catch (error) {
      if (error instanceof ProposalConflictError) {
        return reply.code(409).send({ error: "idempotency_conflict" });
      }
      throw error;
    }
  });

  server.get("/v1/catalog/review/proposals", async (request, reply) => {
    reply.header("cache-control", "no-store");
    const query = CatalogProposalReviewQuerySchema.parse(request.query);
    const authorization = await authorize(request, "catalog.review", {
      requestResourceScope: true,
    });
    return proposalReviews.list(
      {
        query: query.q,
        ...(query.sourceSystem ? { sourceSystem: query.sourceSystem } : {}),
        ...(query.state ? { state: query.state } : {}),
        ...(query.entityKind ? { entityKind: query.entityKind } : {}),
        sort: query.sort,
        direction: query.direction,
        limit: query.limit,
        offset: query.offset,
      },
      authorization.scope!,
    );
  });

  server.get("/v1/catalog/review/proposals/:proposalId", async (request, reply) => {
    reply.header("cache-control", "no-store");
    const { proposalId } = CatalogProposalParamsSchema.parse(request.params);
    await authorize(request, "catalog.review", { resourceId: proposalId });
    try {
      return await proposalReviews.detail(proposalId);
    } catch (error) {
      if (!(error instanceof CatalogProposalReviewError)) throw error;
      return reply.code(error.code === "proposal_not_found" ? 404 : 409).send({
        error: error.code,
        message: error.message,
      });
    }
  });

  server.post("/v1/catalog/review/proposals/:proposalId/decision", async (request, reply) => {
    reply.header("cache-control", "no-store");
    const { proposalId } = CatalogProposalParamsSchema.parse(request.params);
    const body = CatalogProposalDispositionRequestSchema.parse(request.body);
    const authorization = await authorize(request, "catalog.review", { resourceId: proposalId });
    await recordActorSnapshot(input.writePool, authorization.actor);
    try {
      const result = await proposalReviews.decide(
        authorization.actor.topomareUserId,
        authorization.actor.providerDecisionId,
        proposalId,
        body,
      );
      return reply.code(result.created ? 201 : 200).send(result);
    } catch (error) {
      if (!(error instanceof CatalogProposalReviewError)) throw error;
      return reply.code(error.code === "proposal_not_found" ? 404 : 409).send({ error: error.code, message: error.message });
    }
  });

  server.post("/v1/catalog/review/proposals/:proposalId/media-import", async (request, reply) => {
    reply.header("cache-control", "no-store");
    const { proposalId } = CatalogProposalParamsSchema.parse(request.params);
    const body = CatalogRockdevMediaImportRequestV1Schema.parse(request.body);
    const authorization = await authorize(request, "catalog.media_import", { resourceId: proposalId });
    await recordActorSnapshot(input.writePool, authorization.actor);
    try {
      const result = await catalogMediaImports.importRockdevProposal(
        authorization.actor.topomareUserId,
        authorization.actor.providerDecisionId,
        proposalId,
        body,
      );
      return reply.code(result.created ? 201 : 200).send(result);
    } catch (error) {
      if (!(error instanceof CatalogMediaImportError)) throw error;
      const status = error.code === "proposal_not_found"
        ? 404
        : ["importer_unavailable", "media_copy_failed", "evidence_provider_unavailable"].includes(error.code)
          ? 503
          : 409;
      return reply.code(status).send({ error: error.code, message: error.message });
    }
  });

  server.post("/v1/catalog/proposals/:proposalId/publish", async (request, reply) => {
    const { proposalId } = CatalogProposalParamsSchema.parse(request.params);
    const body = CatalogPublicationBodySchema.parse(request.body);
    const authorization = await authorize(request, "catalog.publish", { resourceId: proposalId });
    await recordActorSnapshot(input.writePool, authorization.actor);
    try {
      const result = await publications.publish(
        { proposalId, ...body },
        authorization.actor.topomareUserId,
        authorization.actor.providerDecisionId,
      );
      return reply.code(result.created ? 201 : 200).send(result);
    } catch (error) {
      if (!(error instanceof CatalogPublicationError)) throw error;
      return reply.code(error.code === "proposal_not_found" ? 404 : 409).send({ error: error.code, message: error.message });
    }
  });

  return server;
}
