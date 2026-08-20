import { HttpCatalogMediaObjectImporter } from "./catalog-media-object-importer.js";
import { loadConfig } from "./config.js";
import { createDatabasePool } from "./database.js";
import { HttpPlatformAuthorizationProvider } from "./platform-authorization-provider.js";
import { HttpRockdevEvidenceProvider } from "./rockdev-evidence-provider.js";
import { createServer } from "./server.js";

const config = await loadConfig();
const readPool = createDatabasePool(config.databaseUrl);
const writePool = createDatabasePool(config.publisherDatabaseUrl);
const platformAuthorization = new HttpPlatformAuthorizationProvider(
  config.platformProvider.origin,
  config.platformProvider.token,
  config.providerTimeoutMs,
);
const rockdevEvidence = new HttpRockdevEvidenceProvider(
  config.rockdevEvidenceProvider.origin,
  config.rockdevEvidenceProvider.token,
  config.providerTimeoutMs,
);
const catalogMediaObjectImporter = new HttpCatalogMediaObjectImporter(
  config.media.origin,
  config.media.token,
  config.media.timeoutMs,
);
const server = createServer({
  readPool,
  writePool,
  platformAuthorization,
  rockdevEvidence,
  catalogMediaObjectImporter,
});

let shuttingDown = false;
const shutdown = async (): Promise<void> => {
  if (shuttingDown) return;
  shuttingDown = true;
  await server.close();
  await Promise.all([readPool.end(), writePool.end()]);
};

process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());

await server.listen({ host: config.httpHost, port: config.httpPort });
