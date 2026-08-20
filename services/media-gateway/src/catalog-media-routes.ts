import {
  canonicalJson,
  CatalogMediaCopyRequestIdSchema,
  CatalogMediaCopyRequestV1Schema,
} from "@topomare/rockdb-contracts";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { constantTimeTextEqual } from "./capability.js";
import { CatalogMediaStore } from "./catalog-media-store.js";
import { CatalogStoreError } from "./catalog-store-error.js";
import type { MediaGatewayConfig } from "./config.js";
import { decodeImageEvidence } from "./decoder.js";
import { GatewayHttpError } from "./http-error.js";
import {
  RockdevSourceError,
  type RockdevSourceClient,
} from "./rockdev-source-client.js";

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

class CapacityGate {
  #active = 0;
  constructor(private readonly capacity: number) {}

  async run<T>(operation: () => Promise<T>): Promise<T> {
    if (this.#active >= this.capacity) {
      throw new GatewayHttpError(503, "catalog_copy_capacity_exhausted");
    }
    this.#active += 1;
    try {
      return await operation();
    } finally {
      this.#active -= 1;
    }
  }
}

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

function mapSourceError(error: unknown): never {
  if (error instanceof RockdevSourceError) {
    throw new GatewayHttpError(
      error.code === "unavailable" ? 503 : 409,
      `rockdev_source_${error.code}`,
    );
  }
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
  config: MediaGatewayConfig;
  catalogStore: CatalogMediaStore;
  sourceClient: RockdevSourceClient;
  now?: () => Date;
}): Promise<void> {
  const { server, config, catalogStore, sourceClient } = options;
  const now = options.now ?? (() => new Date());
  const capacity = new CapacityGate(config.maxConcurrentCatalogCopies);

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
        const receipt = await capacity.run(async () => {
          await catalogStore.prepareRequest(copyRequest);
          const replay = await catalogStore.replayPrepared(
            copyRequest,
            config.catalogCopyVerifierId,
          );
          if (replay) return replay;
          const source = await sourceClient.fetch(copyRequest);
          const decoded = await decodeImageEvidence(source.bytes, config.maxPixels);
          if (
            decoded.mimeType !== source.mimeType ||
            decoded.width !== source.width ||
            decoded.height !== source.height ||
            decoded.canonicalPixelSha256 !== source.canonicalPixelSha256 ||
            decoded.pixelDecoderSha256 !== source.pixelDecoderSha256
          ) {
            throw new GatewayHttpError(409, "rockdev_source_decode_conflict");
          }
          return catalogStore.copyPrepared(
            copyRequest,
            source,
            config.catalogCopyVerifierId,
            now,
          );
        });
        return reply.send(receipt);
      } catch (error) {
        mapSourceError(error);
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
          physicalObject = (await catalogStore.inspectObject(copyRequest.source.sha256)).state === "PRESENT";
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
