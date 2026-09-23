import { CatalogMediaStore } from "./catalog-media-store.js";
import { loadMediaGatewayConfig } from "./config.js";
import { HttpRockdevSourceClient } from "./rockdev-source-client.js";
import { runCatalogCopyBatch } from "./catalog-copy-worker.js";
import { HttpRockingestSourceClient, sourceClientByProvider } from "./rockingest-source-client.js";

if (process.env.ROCKDB_MEDIA_COPY_RUN_ONCE !== "true") {
  throw new Error("media-copy worker requires exact one-shot mode");
}

const config = await loadMediaGatewayConfig();
const store = new CatalogMediaStore(config.dataRoot, config.maxObjectBytes, config.maxPixels);
await store.initialize();
const rockdevSourceClient = new HttpRockdevSourceClient(
  config.rockdevSourceOrigin,
  config.rockdevSourceToken,
  config.providerTimeoutMs,
  config.maxObjectBytes,
);
const sourceClient = sourceClientByProvider(rockdevSourceClient, config.rockingestSource
  ? new HttpRockingestSourceClient(config.rockingestSource.origin, config.rockingestSource.token,
    config.providerTimeoutMs, Math.min(config.maxObjectBytes, 67_108_864)) : undefined);

const result = await runCatalogCopyBatch({
  store, sourceClient, verifierId: config.catalogCopyVerifierId, maxPixels: config.maxPixels,
});
process.stdout.write(`${JSON.stringify(result)}\n`);
if (result.failed > 0) process.exitCode = 1;
