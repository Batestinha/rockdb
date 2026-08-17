import { rm, writeFile } from "node:fs/promises";
import type { Pool } from "pg";
import { createDatabasePool } from "../database.js";
import {
  HttpDrawpileCommandAgent,
  HttpProtectedMediaReadAuthorizer,
} from "./drawpile-command-agent.js";
import { loadDrawpileOutboxWorkerConfig } from "./drawpile-outbox-worker-config.js";
import { DrawpileOutboxWorker } from "./drawpile-outbox-worker.js";
import { assertDrawpileWorkerDatabaseContract } from "./drawpile-worker-database-contract.js";

const READINESS_PATH = "/tmp/topomare-drawpile-worker-ready";

async function main(): Promise<void> {
  const config = await loadDrawpileOutboxWorkerConfig();
  const pool = createDatabasePool(config.databaseUrl);
  try {
    const agent = new HttpDrawpileCommandAgent(
      config.commandAgentOrigin,
      config.commandAgentToken,
      config.requestTimeoutMs,
    );
    const media = new HttpProtectedMediaReadAuthorizer(
      config.mediaGatewayOrigin,
      config.mediaReadOrigin,
      config.mediaGatewayToken,
      config.requestTimeoutMs,
    );
    const worker = new DrawpileOutboxWorker(pool, agent, media, {
      workerInstanceId: config.workerInstanceId,
      recoveryAfterSeconds: config.recoveryAfterSeconds,
      maxAttempts: config.maxAttempts,
      retryBaseSeconds: config.retryBaseSeconds,
      retryMaxSeconds: config.retryMaxSeconds,
      minimumReadAuthorizationLifetimeMs: config.minimumReadAuthorizationLifetimeMs,
    });

    await assertDrawpileWorkerDatabaseContract(pool);
    await agent.assertContract();
    await markReady();
    process.stdout.write(
      `${JSON.stringify({
        event: "topomare.drawpile.worker.ready",
        workerInstanceId: config.workerInstanceId,
        databaseRole: "topomare_drawpile_worker",
        drawpileRelease: "2.3.0",
        protocolVersion: "25.1",
      })}\n`,
    );

    let stopping = false;
    let wake: (() => void) | undefined;
    const requestStop = (): void => {
      stopping = true;
      wake?.();
    };
    process.once("SIGINT", requestStop);
    process.once("SIGTERM", requestStop);

    while (!stopping) {
      try {
        const result = await worker.runOnce();
        await markReady();
        if (result.status !== "IDLE") {
          process.stdout.write(
            `${JSON.stringify({
              event: "topomare.drawpile.command.finalized",
              ...result,
            })}\n`,
          );
        }
      } catch (error) {
        process.stderr.write(
          `${JSON.stringify({
            event: "topomare.drawpile.worker.cycle_failed",
            errorKind: errorKind(error),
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
    await clearReady();
    await closePool(pool);
  }
}

async function markReady(): Promise<void> {
  await writeFile(READINESS_PATH, `${Date.now()}\n`, { mode: 0o600 });
}

async function clearReady(): Promise<void> {
  await rm(READINESS_PATH, { force: true }).catch(() => undefined);
}

async function closePool(pool: Pool): Promise<void> {
  await pool.end().catch(() => undefined);
}

function errorKind(error: unknown): string {
  return error instanceof Error ? error.constructor.name : "UnexpectedError";
}

await main().catch((error: unknown) => {
  process.stderr.write(
    `${JSON.stringify({
      event: "topomare.drawpile.worker.startup_failed",
      errorKind: errorKind(error),
    })}\n`,
  );
  process.exitCode = 1;
});
