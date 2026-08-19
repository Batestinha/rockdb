import { createHash } from "node:crypto";
import { canonicalJson } from "@topomare/contracts";
import { decodeImageEvidence } from "@topomare/pixel-decoder";
import type { MerginAttachmentDatabase } from "./database.js";
import {
  MerginAttachmentDerivedEvidenceSchema,
  MerginHistoricalAttachmentSchema,
  type MerginAttachmentDerivedEvidence,
  type MerginAttachmentFailureCode,
  type MerginAttachmentImportClaim,
  type MerginAttachmentQuarantineCode,
  type MerginHistoricalAttachmentTransport,
} from "./contracts.js";
import {
  buildMerginSourceImageRequest,
  MerginSourceImageGatewayError,
  type MerginSourceImageGatewayClient,
} from "./gateway.js";

export interface MerginAttachmentWorkerOptions {
  workerInstanceId: string;
  leaseSeconds: number;
  maximumPixels: number;
}

export class MerginAttachmentWorker {
  constructor(
    private readonly database: Pick<
      MerginAttachmentDatabase,
      "claim" | "stage" | "fail" | "quarantine" | "bindReceipt" | "complete"
    >,
    private readonly transport: MerginHistoricalAttachmentTransport,
    private readonly gateway: Pick<MerginSourceImageGatewayClient, "publish">,
    private readonly options: MerginAttachmentWorkerOptions,
  ) {}

  async runOnce(): Promise<boolean> {
    const claim = await this.database.claim(
      this.options.workerInstanceId,
      this.options.leaseSeconds,
    );
    if (!claim) return false;

    let historical;
    try {
      historical = MerginHistoricalAttachmentSchema.parse(
        await this.transport.readHistoricalAttachment({
          providerNamespace: claim.source.providerNamespace,
          expectedProjectId: claim.source.upstreamProjectId,
          projectPath: claim.source.projectPath,
          expectedVersion: claim.source.projectVersion,
          expectedVersionManifestSha256: claim.source.versionManifestSha256,
          expectedMerginAuthor: claim.source.merginAuthor,
          relativePath: claim.source.relativePath,
        }),
      );
    } catch (error) {
      const classified = classifyTransportFailure(error);
      if (classified.kind === "failure") {
        await this.database.fail(claim, classified.code);
      } else {
        await this.database.quarantine(claim, classified.code, {
          schemaVersion: 1,
          errorCode: classified.sourceCode,
        });
      }
      return true;
    }

    if (!historicalMatchesClaim(historical, claim)) {
      await this.database.quarantine(claim, "historical_identity_mismatch", {
        schemaVersion: 1,
        errorCode: "worker_historical_echo_mismatch",
      });
      return true;
    }

    const bytes = Buffer.from(historical.bytes);
    const observedSha256 = createHash("sha256").update(bytes).digest("hex");
    const manifestSha1 = createHash("sha1").update(bytes).digest("hex");
    if (
      bytes.length !== historical.manifestFileByteSize ||
      manifestSha1 !== historical.manifestFileSha1
    ) {
      await this.database.quarantine(claim, "manifest_integrity_failure", {
        schemaVersion: 1,
        observedSha256,
        observedByteSize: bytes.length,
      });
      return true;
    }

    let decoded;
    try {
      decoded = await decodeImageEvidence(bytes, this.options.maximumPixels);
    } catch {
      await this.database.quarantine(claim, "image_decode_rejected", {
        schemaVersion: 1,
        observedSha256,
        observedByteSize: bytes.length,
        manifestFileSha1: historical.manifestFileSha1,
        manifestFileByteSize: historical.manifestFileByteSize,
      });
      return true;
    }
    const evidence = MerginAttachmentDerivedEvidenceSchema.parse({
      schemaVersion: 1,
      versionCreatedAt: historical.versionCreatedAt,
      manifestFileSha1: historical.manifestFileSha1,
      manifestFileByteSize: historical.manifestFileByteSize,
      observedSha256,
      observedByteSize: bytes.length,
      ...decoded,
    });
    const hintMismatches = declaredHintMismatches(claim, evidence);
    if (hintMismatches.length !== 0) {
      await this.database.quarantine(claim, "declared_hint_mismatch", {
        schemaVersion: 1,
        mismatchedFields: hintMismatches,
        derived: evidence,
      });
      return true;
    }

    const request = buildMerginSourceImageRequest(claim, historical, evidence);
    if (
      claim.stagedRequest !== null &&
      canonicalJson(claim.stagedRequest) !== canonicalJson(request)
    ) {
      await this.database.quarantine(claim, "historical_identity_mismatch", {
        schemaVersion: 1,
        errorCode: "staged_gateway_request_conflict",
      });
      return true;
    }
    if (!await this.database.stage(claim, evidence, request)) return true;

    let published;
    try {
      published = await this.gateway.publish(request, bytes, evidence);
    } catch (error) {
      if (
        error instanceof MerginSourceImageGatewayError &&
        error.failureCode === "gateway_binding_rejected"
      ) {
        await this.database.quarantine(claim, "gateway_binding_rejected", {
          schemaVersion: 1,
          requestSha256: createHash("sha256")
            .update(canonicalJson(request), "utf8")
            .digest("hex"),
        });
      } else {
        await this.database.fail(
          claim,
          error instanceof MerginSourceImageGatewayError &&
            error.failureCode === "gateway_unavailable"
            ? "gateway_unavailable"
            : "gateway_response_invalid",
        );
      }
      return true;
    }

    // Do not convert a database outage after publication into FAILED. The
    // retained staged request and deterministic gateway request ID let the
    // next lease re-fetch, re-derive, and replay the same stable receipt.
    if (!await this.database.bindReceipt(claim, published.receipt)) return true;
    await this.database.complete(claim);
    return true;
  }
}

function historicalMatchesClaim(
  historical: ReturnType<typeof MerginHistoricalAttachmentSchema.parse>,
  claim: MerginAttachmentImportClaim,
): boolean {
  return historical.providerNamespace === claim.source.providerNamespace &&
    historical.upstreamProjectId === claim.source.upstreamProjectId &&
    historical.projectPath === claim.source.projectPath &&
    historical.projectVersion === claim.source.projectVersion &&
    historical.versionManifestSha256 === claim.source.versionManifestSha256 &&
    historical.merginAuthor === claim.source.merginAuthor &&
    historical.relativePath === claim.source.relativePath;
}

function declaredHintMismatches(
  claim: MerginAttachmentImportClaim,
  evidence: MerginAttachmentDerivedEvidence,
): string[] {
  const comparisons = [
    ["sha256", claim.hints.sha256, evidence.observedSha256],
    ["byteSize", claim.hints.byteSize, evidence.observedByteSize],
    ["mimeType", claim.hints.mimeType, evidence.mimeType],
    ["width", claim.hints.width, evidence.width],
    ["height", claim.hints.height, evidence.height],
  ] as const;
  return comparisons
    .filter(([, declared, derived]) => declared !== null && declared !== derived)
    .map(([name]) => name);
}

function errorCode(error: unknown): string {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof (error as { code?: unknown }).code === "string"
  ) {
    return (error as { code: string }).code;
  }
  return "invalid_historical_attachment_response";
}

function classifyTransportFailure(error: unknown):
  | { kind: "failure"; code: MerginAttachmentFailureCode }
  | { kind: "quarantine"; code: MerginAttachmentQuarantineCode; sourceCode: string } {
  const code = errorCode(error);
  if (code === "upstream_timeout") {
    return { kind: "failure", code: "upstream_timeout" };
  }
  if (code === "authentication_failed" || code === "credential_unavailable") {
    return { kind: "failure", code: "upstream_authentication_failed" };
  }
  if (
    code === "upstream_network_error" ||
    code === "upstream_http_error" ||
    code === "upstream_forbidden"
  ) {
    return { kind: "failure", code: "upstream_unavailable" };
  }
  if (code === "historical_attachment_missing") {
    return { kind: "quarantine", code: "historical_attachment_missing", sourceCode: code };
  }
  if (code === "historical_attachment_integrity_failure") {
    return { kind: "quarantine", code: "manifest_integrity_failure", sourceCode: code };
  }
  if (code === "response_too_large") {
    return { kind: "quarantine", code: "attachment_too_large", sourceCode: code };
  }
  return { kind: "quarantine", code: "historical_identity_mismatch", sourceCode: code };
}
