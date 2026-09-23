import {
  canonicalJson,
  CatalogMediaCopyRequestIdSchema,
  CatalogMediaCopyRequestV1Schema,
} from "@topomare/rockdb-contracts";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { constantTimeTextEqual } from "./capability.js";
import type { CatalogMediaStore } from "./catalog-media-store.js";
import { CatalogStoreError } from "./catalog-store-error.js";
import type { MediaGatewayConfig } from "./config.js";
import { GatewayHttpError } from "./http-error.js";

const CopyPathSchema = z.object({ requestId: CatalogMediaCopyRequestIdSchema }).strict();
const InventoryRequestSchema = z
  .object({
    schemaVersion: z.literal(1),
    checks: z
      .array(
        z
          .object({
            copyRequest: CatalogMediaCopyRequestV1Schema,
            databaseCheckpointed: z.boolean().optional(),
          })
          .strict(),
      )
      .min(1)
      .max(100),
  })
  .strict();

function requireToken(request: FastifyRequest, token: string): void {
  const authorization = request.headers.authorization;
  if (
    typeof authorization !== "string" ||
    !authorization.startsWith("Bearer ") ||
    !constantTimeTextEqual(authorization.slice(7), token)
  ) {
    throw new GatewayHttpError(401, "catalog_media_authentication_required");
  }
}

function mapStoreError(error: unknown): never {
  if (error instanceof CatalogStoreError) {
    throw new GatewayHttpError(
      error.code === "permission_denied" ? 403 : error.code === "not_found" ? 404 : 409,
      `catalog_store_${error.code}`,
    );
  }
  throw error;
}

export async function registerCatalogMediaRoutes(options: {
  server: FastifyInstance;
  config: Pick<MediaGatewayConfig, "catalogCopyToken" | "catalogCopyVerifierId">;
  catalogStore: Pick<CatalogMediaStore, "prepareRequest" | "replayPrepared" | "readLatestAttempt" |
    "readRequest" | "readReceipt" | "assertReceiptMatchesRequest" | "inspectObjectPresence"> &
    Partial<Pick<CatalogMediaStore, "inspectObject">>;
}): Promise<void> {
  const { server, config, catalogStore } = options;
  let reading = false;

  server.get("/v1/catalog-media/objects/:sha256",
    { onRequest: async (request) => requireToken(request, config.catalogCopyToken) }, async (request, reply) => {
      const params = z.object({ sha256: z.string().regex(/^[a-f0-9]{64}$/u) }).strict().parse(request.params);
      if (!catalogStore.inspectObject) throw new GatewayHttpError(503, "catalog_media_reader_unavailable");
      if (reading) throw new GatewayHttpError(429, "catalog_media_reader_busy");
      reading = true;
      let released = false;
      const release = () => { if (!released) { reading = false; released = true; } };
      reply.raw.once("finish", release).once("close", release);
      try {
        const object = await catalogStore.inspectObject(params.sha256);
        if (object.state === "ABSENT") throw new GatewayHttpError(404, "catalog_object_not_found");
        if (object.bytes.length > 67_108_864) throw new GatewayHttpError(409, "catalog_media_read_bound");
        return reply.type("application/octet-stream").header("content-length", object.bytes.length)
          .header("cache-control", "no-store").header("x-topomare-catalog-sha256", params.sha256).send(object.bytes);
      } catch (error) { release(); mapStoreError(error); }
    });

  server.post(
    "/v1/catalog-media/copies/:requestId",
    { onRequest: async (request) => requireToken(request, config.catalogCopyToken) },
    async (request, reply) => {
      const { requestId } = CopyPathSchema.parse(request.params);
      const copyRequest = CatalogMediaCopyRequestV1Schema.parse(request.body);
      if (requestId !== copyRequest.requestId) {
        throw new GatewayHttpError(409, "catalog_copy_request_echo_mismatch");
      }
      try {
        await catalogStore.prepareRequest(copyRequest);
        const receipt = await catalogStore.replayPrepared(copyRequest, config.catalogCopyVerifierId);
        if (receipt) return reply.send(receipt);
        const attempt = await catalogStore.readLatestAttempt(copyRequest);
        if (attempt?.status === "terminal_failure") {
          throw new GatewayHttpError(409, "catalog_copy_terminal_failure");
        }
        return reply.code(503).header("retry-after", "1").send({ error: "catalog_copy_pending" });
      } catch (error) {
        mapStoreError(error);
      }
    },
  );

  server.post(
    "/v1/catalog-media/inventory",
    { onRequest: async (request) => requireToken(request, config.catalogCopyToken) },
    async (request) => {
      const input = InventoryRequestSchema.parse(request.body);
      const results = [];
      for (const check of input.checks) {
        const copyRequest = check.copyRequest;
        let retainedRequest = false;
        let retainedReceipt = false;
        let physicalObject = false;
        let conflict = false;
        try {
          const requestRecord = await catalogStore.readRequest(copyRequest.requestId);
          retainedRequest = requestRecord !== undefined;
          if (requestRecord && canonicalJson(requestRecord) !== canonicalJson(copyRequest)) {
            conflict = true;
          }
          const receipt = await catalogStore.readReceipt(copyRequest.requestId);
          retainedReceipt = receipt !== undefined;
          if (receipt) catalogStore.assertReceiptMatchesRequest(receipt, copyRequest);
          physicalObject = await catalogStore.inspectObjectPresence(copyRequest.source.sha256);
        } catch {
          conflict = true;
        }
        const classification = conflict
          ? "CONFLICT"
          : check.databaseCheckpointed
            ? retainedRequest && retainedReceipt && physicalObject
              ? "CHECKPOINTED"
              : "DATABASE_CONFLICT"
            : retainedReceipt && physicalObject
              ? "UNREFERENCED_COPY"
              : retainedRequest || physicalObject
                ? "COPY_INCOMPLETE"
                : "ABSENT";
        results.push({
          requestId: copyRequest.requestId,
          retainedRequest,
          retainedReceipt,
          physicalObject,
          databaseCheckpointed: check.databaseCheckpointed ?? null,
          classification,
        });
      }
      return { schemaVersion: 1, results };
    },
  );
}
