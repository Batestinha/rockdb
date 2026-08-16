import { CatalogProposalEnvelopeV1Schema } from "@topomare/contracts";
import Fastify from "fastify";
import type { IdentityVerifier } from "./auth.js";
import { createRequirePrincipal, requireResolvedPrincipal } from "./auth.js";
import { AccessService } from "./access-service.js";
import {
  CatalogProposalService,
  ProposalConflictError,
} from "./catalog-proposal-service.js";
import type { DatabasePool } from "./database.js";

export function createServer(input: { pool: DatabasePool; identityVerifier: IdentityVerifier }) {
  const server = Fastify({ logger: true, trustProxy: false });
  const requirePrincipal = createRequirePrincipal(input.pool, input.identityVerifier);
  const access = new AccessService(input.pool);
  const proposals = new CatalogProposalService(input.pool);

  server.get("/health", async () => ({ status: "ok" }));

  server.get("/v1/me", { preHandler: requirePrincipal }, async (request) => {
    const principal = requireResolvedPrincipal(request);
    return { id: principal.userId, displayName: principal.displayName };
  });

  server.get("/v1/me/applications", { preHandler: requirePrincipal }, async (request) => {
    const principal = requireResolvedPrincipal(request);
    return { applications: await access.launchableApplications(principal.userId) };
  });

  server.post("/v1/catalog/proposals", { preHandler: requirePrincipal }, async (request, reply) => {
    const principal = requireResolvedPrincipal(request);
    const parsed = CatalogProposalEnvelopeV1Schema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "invalid_proposal", issues: parsed.error.issues });
    }
    if (parsed.data.submittedByUserId !== principal.userId) {
      return reply.code(403).send({ error: "submitter_mismatch" });
    }

    const applicationKey = parsed.data.sourceSystem === "ROCKDEV" ? "rockdev" : "climbing-ingest";
    const permissionKey =
      parsed.data.sourceSystem === "ROCKDEV" ? "rockdev.curate" : "climbing_ingest.submit";
    const decision = await access.check({
      userId: principal.userId,
      applicationKey,
      permissionKey,
    });
    if (!decision.allowed) {
      return reply.code(403).send({ error: "permission_denied", reason: decision.reason });
    }

    try {
      const stored = await proposals.submit(parsed.data);
      return reply.code(stored.created ? 201 : 200).send(stored);
    } catch (error) {
      if (error instanceof ProposalConflictError) {
        return reply.code(409).send({ error: "idempotency_conflict" });
      }
      throw error;
    }
  });

  return server;
}

