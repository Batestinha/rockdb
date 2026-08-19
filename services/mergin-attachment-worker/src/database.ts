import {
  MerginProtectedPromotionIntentV1Schema,
  type MerginProtectedPromotionIntentV1,
  type MerginProtectedPromotionReceiptV1,
  type MerginProtectedPromotionRejectionV1,
  type SourceImageReceiptV1,
  type SourceImageWriteRequestV1,
} from "@topomare/contracts";
import type { Pool } from "pg";
import { z } from "zod";
import {
  MerginAttachmentDerivedEvidenceSchema,
  MerginAttachmentFailureCodeSchema,
  MerginAttachmentImportClaimSchema,
  MerginAttachmentQuarantineCodeSchema,
  type MerginAttachmentDerivedEvidence,
  type MerginAttachmentFailureCode,
  type MerginAttachmentImportClaim,
  type MerginAttachmentQuarantineCode,
} from "./contracts.js";

const BooleanResultSchema = z.tuple([z.object({ result: z.literal(true) }).strict()]);
const OutcomeResultSchema = z.tuple([z.object({ result: z.boolean() }).strict()]);

export class MerginAttachmentDatabase {
  constructor(private readonly pool: Pick<Pool, "query">) {}

  async assertAccessBoundary(): Promise<void> {
    const result = await this.pool.query<{ result: boolean }>(
      "SELECT rockdev.assert_mergin_attachment_worker_access() AS result",
    );
    BooleanResultSchema.parse(result.rows);
  }

  async claim(
    workerInstanceId: string,
    leaseSeconds: number,
  ): Promise<MerginAttachmentImportClaim | undefined> {
    const result = await this.pool.query<{ claim: unknown }>(
      `
        SELECT rockdev.claim_mergin_attachment_import(
          $1::text,
          make_interval(secs => $2::integer)
        ) AS claim
      `,
      [workerInstanceId, leaseSeconds],
    );
    const claim = result.rows[0]?.claim;
    return claim === null || claim === undefined
      ? undefined
      : MerginAttachmentImportClaimSchema.parse(claim);
  }

  async stage(
    claim: MerginAttachmentImportClaim,
    evidenceInput: MerginAttachmentDerivedEvidence,
    request: SourceImageWriteRequestV1,
  ): Promise<boolean> {
    const evidence = MerginAttachmentDerivedEvidenceSchema.parse(evidenceInput);
    const result = await this.pool.query<{ result: boolean }>(
      `
        SELECT rockdev.stage_mergin_attachment_import(
          $1::uuid, $2::uuid, $3::jsonb, $4::jsonb
        ) AS result
      `,
      [claim.importId, claim.leaseToken, JSON.stringify(evidence), JSON.stringify(request)],
    );
    return OutcomeResultSchema.parse(result.rows)[0].result;
  }

  async fail(
    claim: MerginAttachmentImportClaim,
    failureCodeInput: MerginAttachmentFailureCode,
  ): Promise<void> {
    const failureCode = MerginAttachmentFailureCodeSchema.parse(failureCodeInput);
    const result = await this.pool.query<{ result: boolean }>(
      `
        SELECT rockdev.fail_mergin_attachment_import(
          $1::uuid, $2::uuid, $3::rockdev.mergin_attachment_failure_code
        ) AS result
      `,
      [claim.importId, claim.leaseToken, failureCode],
    );
    BooleanResultSchema.parse(result.rows);
  }

  async quarantine(
    claim: MerginAttachmentImportClaim,
    quarantineCodeInput: MerginAttachmentQuarantineCode,
    evidence: Record<string, unknown>,
  ): Promise<void> {
    const quarantineCode = MerginAttachmentQuarantineCodeSchema.parse(quarantineCodeInput);
    const result = await this.pool.query<{ result: boolean }>(
      `
        SELECT rockdev.quarantine_mergin_attachment_import(
          $1::uuid, $2::uuid,
          $3::rockdev.mergin_attachment_quarantine_code,
          $4::jsonb
        ) AS result
      `,
      [claim.importId, claim.leaseToken, quarantineCode, JSON.stringify(evidence)],
    );
    BooleanResultSchema.parse(result.rows);
  }

  async resolve(
    claim: MerginAttachmentImportClaim,
  ): Promise<void> {
    const result = await this.pool.query<{ result: boolean }>(
      `
        SELECT rockdev.resolve_mergin_attachment_import(
          $1::uuid, $2::uuid
        ) AS result
      `,
      [claim.importId, claim.leaseToken],
    );
    BooleanResultSchema.parse(result.rows);
  }

  async bindSourceReceipt(
    claim: MerginAttachmentImportClaim,
    receipt: SourceImageReceiptV1,
  ): Promise<boolean> {
    const result = await this.pool.query<{ result: boolean }>(
      `
        SELECT rockdev.bind_mergin_attachment_source_receipt(
          $1::uuid, $2::uuid, $3::jsonb
        ) AS result
      `,
      [claim.importId, claim.leaseToken, JSON.stringify(receipt)],
    );
    return OutcomeResultSchema.parse(result.rows)[0].result;
  }

  async beginPromotion(
    claim: MerginAttachmentImportClaim,
  ): Promise<MerginProtectedPromotionIntentV1 | undefined> {
    const result = await this.pool.query<{ intent: unknown }>(
      `
        SELECT rockdev.begin_mergin_attachment_promotion(
          $1::uuid, $2::uuid
        ) AS intent
      `,
      [claim.importId, claim.leaseToken],
    );
    const intent = result.rows[0]?.intent;
    return intent === null || intent === undefined
      ? undefined
      : MerginProtectedPromotionIntentV1Schema.parse(intent);
  }

  async bindProtectedReceipt(
    claim: MerginAttachmentImportClaim,
    receipt: MerginProtectedPromotionReceiptV1,
  ): Promise<void> {
    const result = await this.pool.query<{ result: boolean }>(
      `
        SELECT rockdev.bind_mergin_attachment_protected_receipt(
          $1::uuid, $2::uuid, $3::jsonb
        ) AS result
      `,
      [claim.importId, claim.leaseToken, JSON.stringify(receipt)],
    );
    BooleanResultSchema.parse(result.rows);
  }

  async bindPromotionRejection(
    claim: MerginAttachmentImportClaim,
    receipt: MerginProtectedPromotionRejectionV1,
  ): Promise<void> {
    const result = await this.pool.query<{ result: boolean }>(
      `
        SELECT rockdev.bind_mergin_attachment_promotion_rejection(
          $1::uuid, $2::uuid, $3::jsonb
        ) AS result
      `,
      [claim.importId, claim.leaseToken, JSON.stringify(receipt)],
    );
    BooleanResultSchema.parse(result.rows);
  }
}
