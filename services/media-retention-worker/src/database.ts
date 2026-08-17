import {
  MediaCleanupClaimSchema,
  MediaCleanupGatewayReceiptSchema,
  type MediaCleanupClaim,
  type MediaCleanupGatewayReceipt,
} from "@topomare/contracts";
import type { Pool } from "pg";
import { z } from "zod";

const BooleanResultSchema = z.tuple([z.object({ result: z.literal(true) }).strict()]);

export class MediaRetentionDatabase {
  constructor(private readonly pool: Pick<Pool, "query">) {}

  async assertAccessBoundary(): Promise<void> {
    const result = await this.pool.query<{ result: boolean }>(
      "SELECT rockdev.assert_media_retention_worker_access() AS result",
    );
    BooleanResultSchema.parse(result.rows);
  }

  async claim(workerInstanceId: string, leaseSeconds: number): Promise<MediaCleanupClaim | undefined> {
    const result = await this.pool.query<{ claim: unknown }>(
      `
        SELECT rockdev.claim_media_cleanup(
          $1::uuid,
          make_interval(secs => $2::integer)
        ) AS claim
      `,
      [workerInstanceId, leaseSeconds],
    );
    const claim = result.rows[0]?.claim;
    return claim === null || claim === undefined ? undefined : MediaCleanupClaimSchema.parse(claim);
  }

  async complete(
    claim: MediaCleanupClaim,
    receiptInput: MediaCleanupGatewayReceipt,
  ): Promise<void> {
    const receipt = MediaCleanupGatewayReceiptSchema.parse(receiptInput);
    const result = await this.pool.query<{ result: boolean }>(
      `
        SELECT rockdev.complete_media_cleanup(
          $1::uuid, $2::uuid, $3::jsonb
        ) AS result
      `,
      [claim.cleanupRequestId, receipt.leaseToken, JSON.stringify(receipt)],
    );
    BooleanResultSchema.parse(result.rows);
  }

  async fail(claim: MediaCleanupClaim, code: string): Promise<void> {
    const result = await this.pool.query<{ result: boolean }>(
      `
        SELECT rockdev.fail_media_cleanup(
          $1::uuid,
          $2::uuid,
          $3::rockdev.media_cleanup_failure_code
        ) AS result
      `,
      [claim.cleanupRequestId, claim.leaseToken, code],
    );
    BooleanResultSchema.parse(result.rows);
  }
}
