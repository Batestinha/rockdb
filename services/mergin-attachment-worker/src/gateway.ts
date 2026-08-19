import { createHash } from "node:crypto";
import {
  canonicalJson,
  MerginProtectedPromotionIntentV1Schema,
  MerginProtectedPromotionOutcomeV1Schema,
  SourceImageReceiptV1Schema,
  SourceImageWriteRequestV1Schema,
  type MerginProtectedPromotionIntentV1,
  type MerginProtectedPromotionOutcomeV1,
  type SourceImageReceiptV1,
  type SourceImageWriteRequestV1,
} from "@topomare/contracts";
import type {
  MerginAttachmentDerivedEvidence,
  MerginAttachmentImportClaim,
  MerginHistoricalAttachment,
  PublishedMerginSourceImage,
} from "./contracts.js";

export type MerginSourceImageGatewayFailureCode =
  | "gateway_unavailable"
  | "gateway_response_invalid"
  | "gateway_binding_rejected";

const MAX_RECEIPT_BYTES = 65_536;

export class MerginSourceImageGatewayError extends Error {
  constructor(readonly failureCode: MerginSourceImageGatewayFailureCode) {
    super("Mergin source-image gateway request failed");
  }
}

export function buildMerginSourceImageRequest(
  claim: MerginAttachmentImportClaim,
  historical: MerginHistoricalAttachment,
  evidence: MerginAttachmentDerivedEvidence,
): SourceImageWriteRequestV1 {
  return SourceImageWriteRequestV1Schema.parse({
    schemaVersion: 1,
    authority: "MERGIN_IMPORT",
    requestId: claim.requestId,
    sourceBinding: {
      schemaVersion: 1,
      kind: "MERGIN_ATTACHMENT",
      providerNamespace: historical.providerNamespace,
      upstreamProjectId: historical.upstreamProjectId,
      projectPath: historical.projectPath,
      projectVersion: historical.projectVersion,
      versionManifestSha256: historical.versionManifestSha256,
      relativePath: historical.relativePath,
      manifestFileChangeKind: historical.manifestFileChangeKind,
      previousManifestFileSha1: historical.previousManifestFileSha1,
      manifestFileSha1: historical.manifestFileSha1,
      manifestFileByteSize: historical.manifestFileByteSize,
    },
    expectedSha256: evidence.observedSha256,
    expectedByteSize: evidence.observedByteSize,
  });
}

export class MerginSourceImageGatewayClient {
  readonly #sourceAuthorization: string;
  readonly #promotionAuthorization: string;

  constructor(
    private readonly origin: string,
    sourceToken: string,
    promotionToken: string,
    private readonly timeoutMilliseconds: number,
    private readonly fetchImplementation: typeof fetch = fetch,
  ) {
    this.#sourceAuthorization = `Bearer ${sourceToken}`;
    this.#promotionAuthorization = `Bearer ${promotionToken}`;
  }

  async publish(
    requestInput: SourceImageWriteRequestV1,
    bytesInput: Uint8Array,
    evidence: MerginAttachmentDerivedEvidence,
  ): Promise<PublishedMerginSourceImage> {
    const request = SourceImageWriteRequestV1Schema.parse(requestInput);
    const bytes = Buffer.from(bytesInput);
    let response: Response;
    try {
      response = await this.fetchImplementation(
        `${this.origin}/v1/source-images/mergin-import/${encodeURIComponent(request.requestId)}`,
        {
          method: "PUT",
          redirect: "error",
          headers: {
            authorization: this.#sourceAuthorization,
            "content-type": "application/octet-stream",
            "content-length": String(bytes.length),
            accept: "application/json",
            "x-topomare-source-request": Buffer.from(canonicalJson(request), "utf8")
              .toString("base64url"),
          },
          body: bytes,
          signal: AbortSignal.timeout(this.timeoutMilliseconds),
        },
      );
    } catch {
      throw new MerginSourceImageGatewayError("gateway_unavailable");
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new MerginSourceImageGatewayError(
        response.status === 400 || response.status === 409 ||
          response.status === 413 || response.status === 422
          ? "gateway_binding_rejected"
          : "gateway_unavailable",
      );
    }
    const contentType = response.headers.get("content-type")?.split(";", 1)[0]?.trim();
    if (contentType !== "application/json") {
      await response.body?.cancel().catch(() => undefined);
      throw new MerginSourceImageGatewayError("gateway_response_invalid");
    }
    let value: unknown;
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(
        await readBoundedResponse(response, MAX_RECEIPT_BYTES),
      );
      value = JSON.parse(text) as unknown;
    } catch {
      throw new MerginSourceImageGatewayError("gateway_response_invalid");
    }
    const parsed = SourceImageReceiptV1Schema.safeParse(value);
    if (!parsed.success) {
      throw new MerginSourceImageGatewayError("gateway_response_invalid");
    }
    const receipt = parsed.data;
    const requestSha256 = createHash("sha256")
      .update(canonicalJson(request), "utf8")
      .digest("hex");
    const sourceBindingSha256 = createHash("sha256")
      .update(canonicalJson(request.sourceBinding), "utf8")
      .digest("hex");
    const { receiptSha256: _receiptSha256, ...receiptBody } = receipt;
    const receiptSha256 = createHash("sha256")
      .update(canonicalJson(receiptBody), "utf8")
      .digest("hex");
    if (
      receipt.authority !== "MERGIN_IMPORT" ||
      receipt.requestId !== request.requestId ||
      receipt.requestSha256 !== requestSha256 ||
      receipt.sourceBindingSha256 !== sourceBindingSha256 ||
      receipt.receiptSha256 !== receiptSha256 ||
      receipt.object.objectKey !==
        `sha256/${evidence.observedSha256.slice(0, 2)}/${evidence.observedSha256}` ||
      receipt.object.sha256 !== evidence.observedSha256 ||
      receipt.object.byteSize !== evidence.observedByteSize ||
      receipt.object.mimeType !== evidence.mimeType ||
      receipt.object.width !== evidence.width ||
      receipt.object.height !== evidence.height ||
      receipt.object.canonicalPixelSha256 !== evidence.canonicalPixelSha256 ||
      receipt.object.pixelDecoderSha256 !== evidence.pixelDecoderSha256
    ) {
      throw new MerginSourceImageGatewayError("gateway_response_invalid");
    }
    return { request, receipt };
  }

  async reconcileSourceReceipt(
    requestInput: SourceImageWriteRequestV1,
  ): Promise<SourceImageReceiptV1 | undefined> {
    const request = SourceImageWriteRequestV1Schema.parse(requestInput);
    let response: Response;
    try {
      response = await this.fetchImplementation(
        `${this.origin}/v1/source-images/mergin-import/${encodeURIComponent(request.requestId)}/reconcile`,
        {
          method: "POST",
          redirect: "error",
          headers: {
            authorization: this.#sourceAuthorization,
            accept: "application/json",
            "x-topomare-source-request": encodeCanonicalHeader(request),
          },
          signal: AbortSignal.timeout(this.timeoutMilliseconds),
        },
      );
    } catch {
      throw new MerginSourceImageGatewayError("gateway_unavailable");
    }
    if (response.status === 404) {
      await response.body?.cancel().catch(() => undefined);
      return undefined;
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new MerginSourceImageGatewayError(
        response.status === 400 || response.status === 409
          ? "gateway_binding_rejected"
          : "gateway_unavailable",
      );
    }
    try {
      const receipt = SourceImageReceiptV1Schema.parse(await readJsonResponse(response));
      assertSourceReceiptMatchesRequest(receipt, request);
      return receipt;
    } catch {
      throw new MerginSourceImageGatewayError("gateway_response_invalid");
    }
  }

  async promote(
    intentInput: MerginProtectedPromotionIntentV1,
    sourceReceiptInput: SourceImageReceiptV1,
  ): Promise<MerginProtectedPromotionOutcomeV1> {
    const intent = MerginProtectedPromotionIntentV1Schema.parse(intentInput);
    const sourceReceipt = SourceImageReceiptV1Schema.parse(sourceReceiptInput);
    let response: Response;
    try {
      response = await this.fetchImplementation(
        `${this.origin}/v1/source-images/mergin-import/${encodeURIComponent(intent.requestId)}/promote`,
        {
          method: "POST",
          redirect: "error",
          headers: {
            authorization: this.#promotionAuthorization,
            accept: "application/json",
            "x-topomare-promotion-intent": encodeCanonicalHeader(intent),
          },
          signal: AbortSignal.timeout(this.timeoutMilliseconds),
        },
      );
    } catch {
      throw new MerginSourceImageGatewayError("gateway_unavailable");
    }
    if (!response.ok && response.status !== 409) {
      await response.body?.cancel().catch(() => undefined);
      throw new MerginSourceImageGatewayError("gateway_unavailable");
    }
    let outcome: MerginProtectedPromotionOutcomeV1;
    try {
      outcome = MerginProtectedPromotionOutcomeV1Schema.parse(await readJsonResponse(response));
      assertPromotionOutcomeMatchesIntent(outcome, intent, sourceReceipt);
    } catch {
      throw new MerginSourceImageGatewayError("gateway_response_invalid");
    }
    if (
      (response.ok && outcome.outcome !== "PROMOTED") ||
      (response.status === 409 && outcome.outcome !== "REJECTED")
    ) {
      throw new MerginSourceImageGatewayError("gateway_response_invalid");
    }
    return outcome;
  }
}

function encodeCanonicalHeader(value: unknown): string {
  return Buffer.from(canonicalJson(value), "utf8").toString("base64url");
}

function canonicalSha256(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
}

function assertSourceReceiptMatchesRequest(
  receipt: SourceImageReceiptV1,
  request: SourceImageWriteRequestV1,
): void {
  const { receiptSha256: _receiptSha256, ...receiptBody } = receipt;
  if (
    receipt.authority !== "MERGIN_IMPORT" ||
    receipt.requestId !== request.requestId ||
    receipt.requestSha256 !== canonicalSha256(request) ||
    receipt.sourceBindingSha256 !== canonicalSha256(request.sourceBinding) ||
    receipt.object.objectKey !==
      `sha256/${request.expectedSha256.slice(0, 2)}/${request.expectedSha256}` ||
    receipt.object.sha256 !== request.expectedSha256 ||
    receipt.object.byteSize !== request.expectedByteSize ||
    receipt.receiptSha256 !== canonicalSha256(receiptBody)
  ) {
    throw new Error("source receipt mismatch");
  }
}

function assertPromotionOutcomeMatchesIntent(
  outcome: MerginProtectedPromotionOutcomeV1,
  intent: MerginProtectedPromotionIntentV1,
  sourceReceipt: SourceImageReceiptV1,
): void {
  const { receiptSha256: _receiptSha256, ...receiptBody } = outcome;
  if (
    outcome.requestId !== intent.requestId ||
    outcome.promotionIntentSha256 !== canonicalSha256(intent) ||
    outcome.sourceRequestSha256 !== intent.sourceRequestSha256 ||
    outcome.sourceBindingSha256 !== intent.sourceBindingSha256 ||
    outcome.sourceReceiptSha256 !== intent.sourceReceiptSha256 ||
    outcome.receiptSha256 !== canonicalSha256(receiptBody) ||
    (outcome.outcome === "PROMOTED"
      ? (
          outcome.object.objectKey !== sourceReceipt.object.objectKey ||
          outcome.object.sha256 !== sourceReceipt.object.sha256 ||
          outcome.object.byteSize !== sourceReceipt.object.byteSize ||
          outcome.object.mimeType !== sourceReceipt.object.mimeType ||
          outcome.object.width !== sourceReceipt.object.width ||
          outcome.object.height !== sourceReceipt.object.height ||
          outcome.object.canonicalPixelSha256 !== sourceReceipt.object.canonicalPixelSha256
        )
      : outcome.sourceObjectSha256 !== sourceReceipt.object.sha256)
  ) {
    throw new Error("promotion outcome mismatch");
  }
}

async function readJsonResponse(response: Response): Promise<unknown> {
  const contentType = response.headers.get("content-type")?.split(";", 1)[0]?.trim();
  if (contentType !== "application/json") {
    await response.body?.cancel().catch(() => undefined);
    throw new Error("invalid response content type");
  }
  const text = new TextDecoder("utf-8", { fatal: true }).decode(
    await readBoundedResponse(response, MAX_RECEIPT_BYTES),
  );
  return JSON.parse(text) as unknown;
}

async function readBoundedResponse(response: Response, maximumBytes: number): Promise<Uint8Array> {
  const declaredLength = response.headers.get("content-length");
  if (
    declaredLength !== null &&
    (!/^(0|[1-9][0-9]*)$/u.test(declaredLength) || Number(declaredLength) > maximumBytes)
  ) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error("invalid receipt length");
  }
  if (!response.body) throw new Error("missing receipt body");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > maximumBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error("receipt is too large");
      }
      chunks.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  if (size === 0) throw new Error("empty receipt");
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export type { SourceImageReceiptV1 };
