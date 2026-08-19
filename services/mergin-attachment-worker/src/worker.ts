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
      | "claim"
      | "stage"
      | "fail"
      | "quarantine"
      | "bindSourceReceipt"
      | "beginPromotion"
      | "bindProtectedReceipt"
      | "bindPromotionRejection"
      | "resolve"
    >,
    private readonly transport: MerginHistoricalAttachmentTransport,
    private readonly gateway: Pick<
      MerginSourceImageGatewayClient,
      "publish" | "reconcileSourceReceipt" | "promote"
    >,
    private readonly options: MerginAttachmentWorkerOptions,
  ) {}

  async runOnce(): Promise<boolean> {
    const claim = await this.database.claim(
      this.options.workerInstanceId,
      this.options.leaseSeconds,
    );
    if (!claim) return false;
    if (claim.protectedReceipt !== null || claim.promotionRejection !== null) {
      await this.database.resolve(claim);
      return true;
    }

    let sourceReceipt = claim.sourceReceipt;
    if (sourceReceipt === null && claim.stagedRequest !== null) {
      try {
        sourceReceipt = await this.gateway.reconcileSourceReceipt(claim.stagedRequest) ?? null;
      } catch (error) {
        if (
          error instanceof MerginSourceImageGatewayError &&
          error.failureCode === "gateway_binding_rejected"
        ) {
          await this.database.quarantine(claim, "gateway_binding_rejected", {
            schemaVersion: 1,
            requestSha256: canonicalSha256(claim.stagedRequest),
          });
        } else {
          await this.database.fail(claim, gatewayFailureCode(error));
        }
        return true;
      }
      if (
        sourceReceipt !== null &&
        !await this.database.bindSourceReceipt(claim, sourceReceipt)
      ) {
        return true;
      }
    }

    if (sourceReceipt === null) {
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
        manifestFileChangeKind: historical.manifestFileChangeKind,
        previousManifestFileSha1: historical.previousManifestFileSha1,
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
            requestSha256: canonicalSha256(request),
          });
        } else {
          await this.database.fail(claim, gatewayFailureCode(error));
        }
        return true;
      }
      sourceReceipt = published.receipt;
      if (!await this.database.bindSourceReceipt(claim, sourceReceipt)) return true;
    }

    const promotionIntent = claim.promotionIntent ??
      await this.database.beginPromotion(claim);
    if (promotionIntent === undefined) return true;
    let outcome;
    try {
      outcome = await this.gateway.promote(promotionIntent, sourceReceipt);
    } catch (error) {
      await this.database.fail(claim, gatewayFailureCode(error));
      return true;
    }
    if (outcome.outcome === "REJECTED") {
      await this.database.bindPromotionRejection(claim, outcome);
    } else {
      await this.database.bindProtectedReceipt(claim, outcome);
    }
    await this.database.resolve(claim);
    return true;
  }
}

function canonicalSha256(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
}

function gatewayFailureCode(error: unknown): "gateway_unavailable" | "gateway_response_invalid" {
  return error instanceof MerginSourceImageGatewayError &&
      error.failureCode === "gateway_unavailable"
    ? "gateway_unavailable"
    : "gateway_response_invalid";
}

function historicalMatchesClaim(
  historical: ReturnType<typeof MerginHistoricalAttachmentSchema.parse>,
  claim: MerginAttachmentImportClaim,
): boolean {
  const stagedBinding = claim.stagedRequest?.sourceBinding;
  return historical.providerNamespace === claim.source.providerNamespace &&
    historical.upstreamProjectId === claim.source.upstreamProjectId &&
    historical.projectPath === claim.source.projectPath &&
    historical.projectVersion === claim.source.projectVersion &&
    historical.versionManifestSha256 === claim.source.versionManifestSha256 &&
    historical.merginAuthor === claim.source.merginAuthor &&
    historical.relativePath === claim.source.relativePath &&
    (stagedBinding === undefined || (
      stagedBinding.kind === "MERGIN_ATTACHMENT" &&
      historical.manifestFileChangeKind === stagedBinding.manifestFileChangeKind &&
      historical.previousManifestFileSha1 === stagedBinding.previousManifestFileSha1 &&
      historical.manifestFileSha1 === stagedBinding.manifestFileSha1 &&
      historical.manifestFileByteSize === stagedBinding.manifestFileByteSize
    ));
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
