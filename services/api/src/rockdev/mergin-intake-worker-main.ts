import { createDatabasePool } from "../database.js";
import { MerginCe2025_7_3Adapter } from "./mergin-ce-2025-7-3-adapter.js";
import { MerginCe2025_7_3HttpTransport } from "./mergin-ce-2025-7-3-http-transport.js";
import { loadMerginIntakeWorkerConfig } from "./mergin-intake-worker-config.js";
import { MerginPollerService } from "./mergin-poller-service.js";
import { MerginReconciliationService } from "./mergin-reconciliation-service.js";
import { createRockdevFieldV1GeoPackageExtractor } from "./mergin-rockdev-field-v1-extractor.js";

const config = await loadMerginIntakeWorkerConfig();
const pool = createDatabasePool(config.databaseUrl);
const extractor = createRockdevFieldV1GeoPackageExtractor({
  maxFeatureRows: config.maxFeatureRows,
  temporaryDirectory: config.temporaryDirectory,
});
const transport = new MerginCe2025_7_3HttpTransport({
  baseUrl: config.merginOrigin,
  providerNamespace: config.providerNamespace,
  readCredential: config.readCredential,
  extractGeoPackage: extractor,
  requestTimeoutMs: config.requestTimeoutMs,
  metadataMaxBytes: config.metadataMaxBytes,
  geoPackageMaxBytes: config.geoPackageMaxBytes,
  nativeChangesetMaxBytes: config.nativeChangesetMaxBytes,
});
const poller = new MerginPollerService(
  pool,
  new MerginReconciliationService(pool, new MerginCe2025_7_3Adapter(transport)),
  {
    providerNamespace: config.providerNamespace,
    workerInstanceId: config.workerInstanceId,
    maxProjectsPerCycle: config.maxProjectsPerCycle,
    maxVersionsPerProject: config.maxVersionsPerProject,
    failureBackoffBaseMs: config.failureBackoffBaseMs,
    failureBackoffMaxMs: config.failureBackoffMaxMs,
  },
);

let stopping = false;
let wake: (() => void) | undefined;
const requestStop = (): void => {
  stopping = true;
  wake?.();
};
process.once("SIGINT", requestStop);
process.once("SIGTERM", requestStop);

try {
  while (!stopping) {
    try {
      const result = await poller.runCycle();
      const statuses = Object.fromEntries(
        [...new Set(result.projectResults.map((project) => project.status))]
          .sort()
          .map((status) => [
            status,
            result.projectResults.filter((project) => project.status === status).length,
          ]),
      );
      process.stdout.write(
        `${JSON.stringify({
          event: "topomare.mergin.poll_cycle.completed",
          cycleId: result.cycleId,
          selectedProjects: result.selectedProjects,
          statuses,
        })}\n`,
      );
    } catch (error) {
      process.stderr.write(
        `${JSON.stringify({
          event: "topomare.mergin.poll_cycle.failed",
          errorKind: error instanceof Error ? error.constructor.name : "UnexpectedError",
        })}\n`,
      );
    }
    if (stopping) break;
    await new Promise<void>((resolve) => {
      const timeout = setTimeout(resolve, config.pollIntervalMs);
      wake = () => {
        clearTimeout(timeout);
        resolve();
      };
    });
    wake = undefined;
  }
} finally {
  await pool.end();
}
