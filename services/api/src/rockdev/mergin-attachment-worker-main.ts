import {
  MerginAttachmentDatabase,
  MerginAttachmentWorker,
  MerginSourceImageGatewayClient,
  loadMerginAttachmentWorkerConfig,
} from "@topomare/mergin-attachment-worker";
import { verifyPixelDecoderKnownAnswer } from "@topomare/pixel-decoder";
import { createDatabasePool } from "../database.js";
import { MerginCe2025_7_3HttpTransport } from "./mergin-ce-2025-7-3-http-transport.js";

const config = await loadMerginAttachmentWorkerConfig();
await verifyPixelDecoderKnownAnswer();
const pool = createDatabasePool(config.databaseUrl);
const database = new MerginAttachmentDatabase(pool);
const transport = new MerginCe2025_7_3HttpTransport({
  baseUrl: config.merginOrigin,
  providerNamespace: config.providerNamespace,
  readCredential: config.readCredential,
  extractGeoPackage: async () => {
    throw new Error("attachment worker cannot extract GeoPackages");
  },
  requestTimeoutMs: config.requestTimeoutMilliseconds,
  metadataMaxBytes: config.metadataMaxBytes,
  attachmentMaxBytes: config.attachmentMaxBytes,
});
const worker = new MerginAttachmentWorker(
  database,
  transport,
  new MerginSourceImageGatewayClient(
    config.gatewayOrigin,
    config.sourceGatewayToken,
    config.promotionGatewayToken,
    config.requestTimeoutMilliseconds,
  ),
  {
    workerInstanceId: config.workerInstanceId,
    leaseSeconds: config.leaseSeconds,
    maximumPixels: config.maximumPixels,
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
  await database.assertAccessBoundary();
  while (!stopping) {
    try {
      const handled = await worker.runOnce();
      if (handled) continue;
    } catch (error) {
      process.stderr.write(`${JSON.stringify({
        event: "topomare.mergin_attachment.cycle_failed",
        errorKind: error instanceof Error ? error.constructor.name : "UnexpectedError",
      })}\n`);
    }
    if (stopping) break;
    await new Promise<void>((resolve) => {
      const timeout = setTimeout(resolve, config.pollMilliseconds);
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
