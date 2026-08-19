import { randomUUID } from "node:crypto";
import pg from "pg";
import { loadMediaRetentionWorkerConfig } from "./config.js";
import { MediaRetentionDatabase } from "./database.js";
import { MediaRetentionGatewayClient } from "./gateway.js";
import { MediaRetentionWorker } from "./worker.js";

const { Pool } = pg;
const config = await loadMediaRetentionWorkerConfig();
const pool = new Pool({
  connectionString: config.databaseUrl,
  max: 1,
  connectionTimeoutMillis: 5_000,
  idleTimeoutMillis: 30_000,
  application_name: "topomare-media-retention-worker",
});
const database = new MediaRetentionDatabase(pool);
const worker = new MediaRetentionWorker(
  database,
  new MediaRetentionGatewayClient(
    config.gatewayControlOrigin,
    config.gatewayToken,
    config.gatewayTimeoutMilliseconds,
  ),
  {
    workerInstanceId: randomUUID(),
    leaseSeconds: config.leaseSeconds,
  },
);

let stopping = false;
process.once("SIGINT", () => { stopping = true; });
process.once("SIGTERM", () => { stopping = true; });

try {
  await database.assertAccessBoundary();
  while (!stopping) {
    const handled = await worker.runOnce();
    if (!handled) {
      await new Promise<void>((resolve) => setTimeout(resolve, config.pollMilliseconds));
    }
  }
} finally {
  await pool.end();
}
