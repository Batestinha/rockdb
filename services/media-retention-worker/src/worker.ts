import type { MediaCleanupClaim, MediaCleanupGatewayReceipt } from "@topomare/contracts";
import type { MediaRetentionDatabase } from "./database.js";
import {
  MediaRetentionGatewayError,
  type MediaRetentionGatewayClient,
} from "./gateway.js";

export interface MediaRetentionWorkerOptions {
  workerInstanceId: string;
  leaseSeconds: number;
}

export class MediaRetentionWorker {
  constructor(
    private readonly database: Pick<MediaRetentionDatabase, "claim" | "complete" | "fail">,
    private readonly gateway: Pick<MediaRetentionGatewayClient, "purge">,
    private readonly options: MediaRetentionWorkerOptions,
  ) {}

  async runOnce(): Promise<boolean> {
    const claim = await this.database.claim(
      this.options.workerInstanceId,
      this.options.leaseSeconds,
    );
    if (!claim) return false;

    let receipt: MediaCleanupGatewayReceipt;
    try {
      receipt = await this.gateway.purge(claim);
    } catch (error) {
      const failureCode = error instanceof MediaRetentionGatewayError
        ? error.failureCode
        : "gateway_response_invalid";
      await this.database.fail(claim, failureCode);
      return true;
    }

    // Once the gateway has returned a durable deletion receipt, never turn a
    // database outage into FAILED. Let the lease expire so the next claim
    // replays the same retained gateway receipt and completes atomically.
    await this.database.complete(claim, receipt);
    return true;
  }
}

export type { MediaCleanupClaim };
