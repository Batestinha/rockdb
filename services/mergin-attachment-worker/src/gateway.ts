import { createHash } from "node:crypto";
import {
  canonicalJson,
  SourceImageReceiptV1Schema,
  SourceImageWriteRequestV1Schema,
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
      manifestFileSha1: historical.manifestFileSha1,
      manifestFileByteSize: historical.manifestFileByteSize,
    },
    expectedSha256: evidence.observedSha256,
    expectedByteSize: evidence.observedByteSize,
  });
}

export class MerginSourceImageGatewayClient {
  readonly #authorization: string;

  constructor(
    private readonly origin: string,
    token: string,
    private readonly timeoutMilliseconds: number,
    private readonly fetchImplementation: typeof fetch = fetch,
  ) {
    this.#authorization = `Bearer ${token}`;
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
            authorization: this.#authorization,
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
