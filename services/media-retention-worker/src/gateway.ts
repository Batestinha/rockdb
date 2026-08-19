import {
  MediaCleanupGatewayReceiptSchema,
  MediaCleanupPurgeRequestSchema,
  type MediaCleanupClaim,
  type MediaCleanupGatewayReceipt,
} from "@topomare/contracts";

export type MediaRetentionGatewayFailureCode =
  | "gateway_unavailable"
  | "gateway_response_invalid"
  | "storage_integrity_failure"
  | "target_mismatch";

export class MediaRetentionGatewayError extends Error {
  constructor(readonly failureCode: MediaRetentionGatewayFailureCode) {
    super("media retention gateway request failed");
  }
}

export class MediaRetentionGatewayClient {
  readonly #authorization: string;

  constructor(
    private readonly controlOrigin: string,
    token: string,
    private readonly timeoutMilliseconds: number,
    private readonly fetchImplementation: typeof fetch = fetch,
  ) {
    this.#authorization = `Bearer ${token}`;
  }

  async purge(claim: MediaCleanupClaim): Promise<MediaCleanupGatewayReceipt> {
    const request = MediaCleanupPurgeRequestSchema.parse({
      schemaVersion: 1,
      cleanupRequestId: claim.cleanupRequestId,
      leaseToken: claim.leaseToken,
      workerInstanceId: claim.workerInstanceId,
      leaseExpiresAt: claim.leaseExpiresAt,
      targetBindingSha256: claim.targetBindingSha256,
      target: claim.target,
    });
    let response: Response;
    try {
      response = await this.fetchImplementation(
        `${this.controlOrigin}/v1/media-cleanup/${encodeURIComponent(claim.cleanupRequestId)}/purge`,
        {
          method: "POST",
          redirect: "error",
          headers: {
            authorization: this.#authorization,
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify(request),
          signal: AbortSignal.timeout(this.timeoutMilliseconds),
        },
      );
    } catch {
      throw new MediaRetentionGatewayError("gateway_unavailable");
    }
    if (!response.ok) {
      if (response.status === 503 || response.status >= 500) {
        throw new MediaRetentionGatewayError("storage_integrity_failure");
      }
      throw new MediaRetentionGatewayError("target_mismatch");
    }
    const contentType = response.headers.get("content-type")?.split(";", 1)[0]?.trim();
    if (contentType !== "application/json") {
      throw new MediaRetentionGatewayError("gateway_response_invalid");
    }
    let receipt: unknown;
    try {
      const text = await response.text();
      if (text.length === 0 || text.length > 65_536) throw new Error("invalid size");
      receipt = JSON.parse(text) as unknown;
    } catch {
      throw new MediaRetentionGatewayError("gateway_response_invalid");
    }
    const parsed = MediaCleanupGatewayReceiptSchema.safeParse(receipt);
    if (
      !parsed.success ||
      parsed.data.cleanupRequestId !== claim.cleanupRequestId ||
      parsed.data.targetBindingSha256 !== claim.targetBindingSha256 ||
      parsed.data.targetKind !== claim.target.kind ||
      parsed.data.storageKey !== claim.target.storageKey ||
      parsed.data.sha256 !== claim.target.sha256 ||
      parsed.data.byteSize !== claim.target.byteSize
    ) {
      throw new MediaRetentionGatewayError("gateway_response_invalid");
    }
    return parsed.data;
  }
}
