import {registerExplorerMediaRoutes} from './explorer-media-routes.js';
import {registerCommunityUploadRoutes} from './community-upload-routes.js';
import { startActivityProvider } from "./activity-provider-runtime.js";
import Fastify, { type FastifyInstance } from "fastify";
import { ZodError } from "zod";
import { registerCatalogMediaRoutes } from "./catalog-media-routes.js";
import { CatalogMediaStore } from "./catalog-media-store.js";
import type { MediaGatewayConfig } from "./config.js";
import { GatewayHttpError } from "./http-error.js";
import { registerSourceCopyRoutes } from "./source-copy-routes.js";

export async function createMediaGatewayServer(
  config: MediaGatewayConfig,
  options: {
    logger?: boolean;
  } = {},
): Promise<FastifyInstance> {
  const server = Fastify({
    logger: options.logger ?? true,
    trustProxy: false,
    bodyLimit: 2_097_152,
  });
  server.addContentTypeParser("application/octet-stream",{parseAs:"buffer",bodyLimit:67_108_864},(_request,body,done)=>done(null,body));
  const catalogStore = new CatalogMediaStore(
    config.dataRoot,
    config.maxObjectBytes,
    config.maxPixels,
  );
  await catalogStore.initialize();

  server.setErrorHandler((error, _request, reply) => {
    if (error instanceof ZodError) {
      return reply.code(400).send({ error: "invalid_request", issues: error.issues });
    }
    if (error instanceof GatewayHttpError) {
      return reply.code(error.statusCode).send({ error: error.code });
    }
    server.log.error(error);
    return reply.code(500).send({ error: "internal_error" });
  });

  server.addHook("onSend", async (_request, reply, payload) => {
    reply.header("cache-control", "no-store");
    reply.header("x-content-type-options", "nosniff");
    return payload;
  });

  server.get("/health/live", async () => ({ status: "ok" }));
  server.get("/health/ready", async (_request, reply) => {
    try {
      await catalogStore.assertReady();
      return { status: "ready" };
    } catch {
      return reply.code(503).send({ status: "not_ready" });
    }
  });

  await registerCatalogMediaRoutes({ server, config, catalogStore });
  await registerSourceCopyRoutes(server,config);
  await registerExplorerMediaRoutes(server,config);
  await registerCommunityUploadRoutes(server,config);
  const activityProvider = await startActivityProvider(query => catalogStore.activity(query));
  server.addHook("onClose", async () => { await activityProvider?.close(); });
  return server;
}
