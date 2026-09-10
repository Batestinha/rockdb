import { CatalogMediaCopyRequestIdSchema } from "@topomare/rockdb-contracts";
import { z } from "zod";

export const CatalogCopyAttemptSchema = z.object({
  schemaVersion: z.literal("topomare.rockdb.media-copy-attempt.v1"),
  requestId: CatalogMediaCopyRequestIdSchema,
  requestSha256: z.string().regex(/^[a-f0-9]{64}$/u),
  attempt: z.number().int().min(1).max(99_999_999),
  attemptedAt: z.string().datetime(),
  status: z.enum(["retryable_failure", "terminal_failure"]),
  retryAfter: z.string().datetime().nullable(),
  errorCode: z.enum([
    "source_unavailable", "source_invalid", "source_conflict",
    "store_not_found", "store_conflict", "store_corrupt", "store_unsafe_path",
    "store_permission_denied", "copy_failed",
  ]),
}).strict().superRefine((value, context) => {
  if ((value.status === "retryable_failure") !== (value.retryAfter !== null) ||
      (value.retryAfter !== null && Date.parse(value.retryAfter) <= Date.parse(value.attemptedAt))) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "invalid copy retry boundary" });
  }
});

export type CatalogCopyAttempt = z.infer<typeof CatalogCopyAttemptSchema>;

export function copyRetryDelayMs(attempt: number): number {
  return Math.min(3_600_000, 30_000 * 2 ** Math.min(attempt - 1, 7));
}
