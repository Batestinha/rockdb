import { createHash, randomUUID } from "node:crypto";
import {
  canonicalJson,
  RockdevCatalogEvidenceRequestV1Schema,
  RockdevCatalogEvidenceResponseV1Schema,
  RockdevPhotoReplacementEvidenceSchema,
  RockdbServiceOriginSchema,
  type CatalogRockdevMediaImportRequestV1,
  type RockdevCatalogEvidenceResponseV1,
  type RockdevPhotoReplacementEvidence,
} from "@topomare/rockdb-contracts";
import { z } from "zod";
import { readBoundedResponseText } from "./bounded-response.js";

const ProviderTokenSchema = z.string().regex(/^[A-Za-z0-9._~-]{32,512}$/u);

export interface RockdevEvidenceInput {
  proposalId: string;
  proposalPayloadSha256: string;
  importRequest: CatalogRockdevMediaImportRequestV1;
}

export interface RockdevEvidenceProvider {
  load(input: RockdevEvidenceInput): Promise<RockdevCatalogEvidenceResponseV1>;
  loadReplacement?(replacementId: string, requestSha256: string): Promise<RockdevPhotoReplacementEvidence>;
}

export class RockdevEvidenceProviderError extends Error {
  constructor(
    readonly code: "unavailable" | "invalid" | "stale",
    message: string,
  ) {
    super(message);
  }
}

function evidenceDigest(response: RockdevCatalogEvidenceResponseV1): string {
  const { evidenceSha256: _digest, ...body } = response;
  return createHash("sha256").update(canonicalJson(body)).digest("hex");
}

export class HttpRockdevEvidenceProvider implements RockdevEvidenceProvider {
  readonly #origin: string;
  readonly #authorization: string;

  constructor(
    origin: string,
    token: string,
    private readonly timeoutMs: number,
    private readonly maximumEvidenceTtlMs = 300_000,
    private readonly fetchImplementation: typeof fetch = fetch,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.#origin = RockdbServiceOriginSchema.parse(origin);
    this.#authorization = `Bearer ${ProviderTokenSchema.parse(token)}`;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 250 || timeoutMs > 30_000) {
      throw new Error("Rockdev evidence timeout must be from 250 to 30000 milliseconds");
    }
    if (
      !Number.isInteger(maximumEvidenceTtlMs) ||
      maximumEvidenceTtlMs < 1_000 ||
      maximumEvidenceTtlMs > 300_000
    ) {
      throw new Error("Rockdev evidence TTL must be from 1000 to 300000 milliseconds");
    }
  }

  async load(input: RockdevEvidenceInput): Promise<RockdevCatalogEvidenceResponseV1> {
    const request = RockdevCatalogEvidenceRequestV1Schema.parse({
      schemaVersion: 1,
      contract: "topomare.rockdev.catalog-evidence.v1",
      requestId: randomUUID(),
      ...input,
    });
    let response: Response;
    try {
      response = await this.fetchImplementation(
        `${this.#origin}/internal/v1/catalog-evidence/${encodeURIComponent(request.proposalId)}`,
        {
          method: "POST",
          redirect: "error",
          headers: {
            authorization: this.#authorization,
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify(request),
          signal: AbortSignal.timeout(this.timeoutMs),
        },
      );
    } catch {
      throw new RockdevEvidenceProviderError("unavailable", "Rockdev evidence provider failed");
    }
    if (!response.ok) {
      throw new RockdevEvidenceProviderError(
        "unavailable",
        `Rockdev evidence provider returned ${response.status}`,
      );
    }
    let text: string;
    try {
      text = await readBoundedResponseText(response, 2_097_152);
    } catch {
      throw new RockdevEvidenceProviderError("invalid", "Rockdev evidence response is invalid");
    }
    if (
      response.headers.get("content-type")?.split(";", 1)[0]?.trim() !== "application/json" ||
      text.length === 0
    ) {
      throw new RockdevEvidenceProviderError("invalid", "Rockdev evidence response is invalid");
    }
    let parsed: RockdevCatalogEvidenceResponseV1;
    try {
      parsed = RockdevCatalogEvidenceResponseV1Schema.parse(JSON.parse(text));
    } catch {
      throw new RockdevEvidenceProviderError("invalid", "Rockdev evidence does not match v1");
    }
    if (
      parsed.requestId !== request.requestId ||
      parsed.proposalId !== request.proposalId ||
      parsed.proposalPayloadSha256 !== request.proposalPayloadSha256 ||
      parsed.evidenceSha256 !== evidenceDigest(parsed)
    ) {
      throw new RockdevEvidenceProviderError("invalid", "Rockdev evidence is not request-bound");
    }
    const nowMs = this.now().getTime();
    const generatedAt = Date.parse(parsed.generatedAt);
    const expiresAt = Date.parse(parsed.expiresAt);
    if (
      generatedAt > nowMs + 30_000 ||
      expiresAt <= nowMs ||
      expiresAt - generatedAt > this.maximumEvidenceTtlMs
    ) {
      throw new RockdevEvidenceProviderError("stale", "Rockdev evidence is stale");
    }
    return parsed;
  }

  async loadReplacement(replacementId: string, requestSha256: string): Promise<RockdevPhotoReplacementEvidence> {
    const requestId=randomUUID();
    let response:Response;
    try { response=await this.fetchImplementation(
      `${this.#origin}/internal/v1/photo-replacements/${encodeURIComponent(replacementId)}/evidence`,{
        method:"POST",redirect:"error",headers:{authorization:this.#authorization,
          "content-type":"application/json",accept:"application/json"},
        body:JSON.stringify({requestId,requestSha256}),signal:AbortSignal.timeout(this.timeoutMs),
      }); } catch { throw new RockdevEvidenceProviderError("unavailable","Rockdev replacement evidence provider failed"); }
    if (!response.ok) throw new RockdevEvidenceProviderError("unavailable",
      `Rockdev replacement evidence provider returned ${response.status}`);
    let parsed:RockdevPhotoReplacementEvidence;
    try {const value=await readBoundedResponseText(response,2_097_152);
      if(response.headers.get("content-type")?.split(";",1)[0]?.trim()!=="application/json")throw new Error("type");
      parsed=RockdevPhotoReplacementEvidenceSchema.parse(JSON.parse(value));
    } catch {throw new RockdevEvidenceProviderError("invalid","Rockdev replacement evidence is invalid");}
    const {evidenceSha256,...body}=parsed;
    if(parsed.requestId!==requestId||parsed.replacementId!==replacementId||
      parsed.requestSha256!==requestSha256||evidenceSha256!==createHash("sha256").update(canonicalJson(body)).digest("hex"))
      throw new RockdevEvidenceProviderError("invalid","Rockdev replacement evidence is not request-bound");
    const now=this.now().getTime();
    if(Date.parse(parsed.generatedAt)>now+30_000||Date.parse(parsed.expiresAt)<=now||
      Date.parse(parsed.expiresAt)-Date.parse(parsed.generatedAt)>this.maximumEvidenceTtlMs)
      throw new RockdevEvidenceProviderError("stale","Rockdev replacement evidence expired");
    return parsed;
  }
}
