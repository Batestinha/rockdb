import { createHash } from "node:crypto";
import {
  canonicalJson,
  Sha256Schema,
  UploadGatewayRejectionReceiptSchema,
  UuidSchema,
} from "@topomare/contracts";
import { z } from "zod";
import {
  RockdevMediaGatewayRejection,
  type RockdevMediaGateway,
} from "./photo-service.js";

const HttpUrlSchema = z.string().url().superRefine((value, context) => {
  const url = new URL(value);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname.toLowerCase());
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "media URL must use HTTPS except on an exact loopback host",
    });
  }
  if (url.username || url.password || url.hash) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "media URL must not contain credentials or a fragment",
    });
  }
});

const RequiredHeadersSchema = z.record(
  z.string().min(1).max(200).regex(/^[a-z0-9-]+$/u),
  z.string().min(1).max(2_000),
);

const UploadAuthorizationResponseSchema = z
  .object({
    schemaVersion: z.literal(1),
    uploadId: UuidSchema,
    stagedObjectKey: z.string().min(1).max(1_000),
    uploadUrl: HttpUrlSchema,
    uploadMethod: z.literal("PUT"),
    requiredHeaders: RequiredHeadersSchema,
    expiresAt: z.string().datetime({ offset: true }),
  })
  .strict();

const FinalizedUploadResponseSchema = z
  .object({
    schemaVersion: z.literal(1),
    uploadId: UuidSchema,
    stagedObjectKey: z.string().min(1).max(1_000),
    objectKey: z.string().regex(/^sha256\/[a-f0-9]{2}\/[a-f0-9]{64}$/u),
    sha256: Sha256Schema,
    byteSize: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    mimeType: z.string().trim().min(1).max(255),
    width: z.number().int().positive().max(2_147_483_647),
    height: z.number().int().positive().max(2_147_483_647),
    canonicalPixelSha256: Sha256Schema,
    pixelDecoderSha256: Sha256Schema,
    verifiedAt: z.string().datetime({ offset: true }),
  })
  .strict();

const ReadAuthorizationResponseSchema = z
  .object({
    schemaVersion: z.literal(1),
    photoId: UuidSchema,
    objectKey: z.string().min(1).max(1_000),
    sha256: Sha256Schema,
    url: HttpUrlSchema,
    expiresAt: z.string().datetime({ offset: true }),
  })
  .strict();

const TerminalGatewayRejectionSchema = z
  .object({
    error: z.enum([
      "upload_bytes_rejected",
      "image_decode_rejected",
      "image_evidence_rejected",
    ]),
    rejectionReceipt: UploadGatewayRejectionReceiptSchema,
    rejectionReceiptSha256: Sha256Schema,
  })
  .strict()
  .superRefine((value, context) => {
    if (value.rejectionReceipt.reason !== value.error) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["rejectionReceipt", "reason"],
        message: "terminal rejection code must match its retained receipt",
      });
    }
    if (
      createHash("sha256")
        .update(canonicalJson(value.rejectionReceipt), "utf8")
        .digest("hex") !== value.rejectionReceiptSha256
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["rejectionReceiptSha256"],
        message: "terminal rejection digest must match its retained receipt",
      });
    }
  });

const DeterministicGatewayRejectionSchema = z.union([
  z.object({ error: z.enum(["upload_not_finalizable", "storage_not_found"]) }).strict(),
  TerminalGatewayRejectionSchema,
]);

export class RockdevMediaGatewayError extends Error {
  constructor(message: string) {
    super(message);
  }
}

export class HttpRockdevMediaGateway implements RockdevMediaGateway {
  readonly #origin: string;
  readonly #authorization: string;

  constructor(
    origin: string,
    serviceToken: string,
    private readonly timeoutMs = 10_000,
    private readonly fetchImplementation: typeof fetch = fetch,
  ) {
    const parsedOrigin = HttpUrlSchema.parse(origin);
    const url = new URL(parsedOrigin);
    if (url.pathname !== "/" || url.search) {
      throw new Error("Rockdev media gateway origin must not contain a path or query");
    }
    if (!serviceToken || serviceToken !== serviceToken.trim() || /[\r\n]/u.test(serviceToken)) {
      throw new Error("Rockdev media gateway token must be non-empty single-line text");
    }
    if (!Number.isInteger(timeoutMs) || timeoutMs < 250 || timeoutMs > 30_000) {
      throw new Error("Rockdev media gateway timeout must be from 250 to 30000 milliseconds");
    }
    this.#origin = url.origin;
    this.#authorization = `Bearer ${serviceToken}`;
  }

  async authorizeUpload(input: Parameters<RockdevMediaGateway["authorizeUpload"]>[0]) {
    const response = UploadAuthorizationResponseSchema.parse(
      await this.request("/v1/upload-authorizations", {
        schemaVersion: 1,
        ...input,
      }),
    );
    if (
      response.uploadId !== input.uploadId ||
      response.stagedObjectKey !== input.stagedObjectKey ||
      response.expiresAt !== input.expiresAt
    ) {
      throw new RockdevMediaGatewayError("media gateway upload authorization echo mismatch");
    }
    return {
      uploadUrl: response.uploadUrl,
      uploadMethod: response.uploadMethod,
      requiredHeaders: response.requiredHeaders,
    };
  }

  async finalizeUpload(input: Parameters<RockdevMediaGateway["finalizeUpload"]>[0]) {
    const response = FinalizedUploadResponseSchema.parse(
      await this.request(`/v1/uploads/${encodeURIComponent(input.uploadId)}/finalize`, {
        schemaVersion: 1,
        uploadId: input.uploadId,
        stagedObjectKey: input.stagedObjectKey,
      }),
    );
    if (
      response.uploadId !== input.uploadId ||
      response.stagedObjectKey !== input.stagedObjectKey
    ) {
      throw new RockdevMediaGatewayError("media gateway finalized-upload echo mismatch");
    }
    return {
      objectKey: response.objectKey,
      sha256: response.sha256,
      byteSize: response.byteSize,
      mimeType: response.mimeType,
      width: response.width,
      height: response.height,
      canonicalPixelSha256: response.canonicalPixelSha256,
      pixelDecoderSha256: response.pixelDecoderSha256,
      verifiedAt: response.verifiedAt,
    };
  }

  async authorizeRead(input: Parameters<RockdevMediaGateway["authorizeRead"]>[0]) {
    const response = ReadAuthorizationResponseSchema.parse(
      await this.request(`/v1/photos/${encodeURIComponent(input.photoId)}/read-authorizations`, {
        schemaVersion: 1,
        ...input,
      }),
    );
    if (
      response.photoId !== input.photoId ||
      response.objectKey !== input.objectKey ||
      response.sha256 !== input.sha256
    ) {
      throw new RockdevMediaGatewayError("media gateway read authorization echo mismatch");
    }
    return { url: response.url, expiresAt: response.expiresAt };
  }

  private async request(path: string, body: unknown): Promise<unknown> {
    let response: Response;
    try {
      response = await this.fetchImplementation(`${this.#origin}${path}`, {
        method: "POST",
        redirect: "error",
        headers: {
          authorization: this.#authorization,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new RockdevMediaGatewayError("media gateway request failed");
    }
    if (!response.ok) {
      const contentType = response.headers.get("content-type")?.split(";", 1)[0]?.trim();
      if (contentType === "application/json" && response.status >= 400 && response.status < 500) {
        try {
          const text = await response.text();
          if (text.length > 0 && text.length <= 65_536) {
            const rejection = DeterministicGatewayRejectionSchema.safeParse(JSON.parse(text));
            if (rejection.success) {
              throw new RockdevMediaGatewayRejection(
                rejection.data.error,
                response.status,
                "rejectionReceipt" in rejection.data
                  ? rejection.data.rejectionReceipt
                  : undefined,
                "rejectionReceiptSha256" in rejection.data
                  ? rejection.data.rejectionReceiptSha256
                  : undefined,
              );
            }
          }
        } catch (error) {
          if (error instanceof RockdevMediaGatewayRejection) throw error;
        }
      }
      throw new RockdevMediaGatewayError(`media gateway rejected request (${response.status})`);
    }
    const contentType = response.headers.get("content-type")?.split(";", 1)[0]?.trim();
    if (contentType !== "application/json") {
      throw new RockdevMediaGatewayError("media gateway returned a non-JSON response");
    }
    const text = await response.text();
    if (text.length === 0 || text.length > 65_536) {
      throw new RockdevMediaGatewayError("media gateway response size is invalid");
    }
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new RockdevMediaGatewayError("media gateway returned invalid JSON");
    }
  }
}
