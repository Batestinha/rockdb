import { createHash, randomUUID } from "node:crypto";
import { canonicalJson, RockdbServiceOriginSchema, RockingestCatalogEvidenceRequestV1Schema,
  RockingestCatalogEvidenceResponseV1Schema, type RockingestCatalogEvidenceRequestV1,
  type RockingestCatalogEvidenceResponseV1 } from "@topomare/rockdb-contracts";
import { z } from "zod";
import { readBoundedResponseText } from "./bounded-response.js";

export type RockingestEvidenceInput = Omit<RockingestCatalogEvidenceRequestV1, "schemaVersion" | "contract" | "requestId">;
export interface RockingestEvidenceProvider {
  load(input: RockingestEvidenceInput): Promise<RockingestCatalogEvidenceResponseV1>;
}
export class RockingestEvidenceProviderError extends Error {
  constructor(readonly code: "unavailable" | "invalid" | "stale", message: string) { super(message); }
}

export function rockingestEvidenceDigest(response: RockingestCatalogEvidenceResponseV1): string {
  const { evidenceSha256: _hash, ...body } = response;
  return createHash("sha256").update(canonicalJson(body)).digest("hex");
}

export class HttpRockingestEvidenceProvider implements RockingestEvidenceProvider {
  readonly #origin: string;
  readonly #authorization: string;
  constructor(origin: string, token: string, private readonly timeoutMs: number,
    private readonly fetchImplementation: typeof fetch = fetch, private readonly now: () => Date = () => new Date()) {
    this.#origin = RockdbServiceOriginSchema.parse(origin);
    this.#authorization = `Bearer ${z.string().regex(/^[A-Za-z0-9._~-]{32,512}$/u).parse(token)}`;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 250 || timeoutMs > 30_000) throw new Error("invalid source evidence timeout");
  }

  async load(input: RockingestEvidenceInput): Promise<RockingestCatalogEvidenceResponseV1> {
    const request = RockingestCatalogEvidenceRequestV1Schema.parse({ schemaVersion: 1,
      contract: "topomare.rockingest.catalog-evidence.v1", requestId: randomUUID(), ...input });
    let response: Response;
    try {
      response = await this.fetchImplementation(`${this.#origin}/internal/v1/catalog-evidence/${request.proposalId}`, {
        method: "POST", redirect: "error", headers: { authorization: this.#authorization,
          "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(request), signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch { throw new RockingestEvidenceProviderError("unavailable", "Rockingest evidence provider is unavailable"); }
    if (!response.ok) throw new RockingestEvidenceProviderError(response.status === 409 ? "stale" : "unavailable",
      `Rockingest evidence provider returned ${response.status}`);
    let parsed: RockingestCatalogEvidenceResponseV1;
    try {
      if (response.headers.get("content-type")?.split(";", 1)[0]?.trim() !== "application/json") throw new Error();
      parsed = RockingestCatalogEvidenceResponseV1Schema.parse(JSON.parse(await readBoundedResponseText(response, 2_097_152)));
    } catch { throw new RockingestEvidenceProviderError("invalid", "Rockingest evidence response is invalid"); }
    for (const field of ["requestId", "proposalId", "proposalPayloadSha256", "sourceRecordId", "sourceVersion", "localRef"] as const) {
      if (parsed[field] !== request[field]) throw new RockingestEvidenceProviderError("invalid", "Rockingest evidence does not bind the requested proposal");
    }
    if (parsed.evidenceSha256 !== rockingestEvidenceDigest(parsed)) throw new RockingestEvidenceProviderError("invalid", "Rockingest evidence digest is invalid");
    if (Date.parse(parsed.generatedAt) > this.now().getTime() + 30_000 || Date.parse(parsed.expiresAt) <= this.now().getTime()) {
      throw new RockingestEvidenceProviderError("stale", "Rockingest evidence is expired or from the future");
    }
    return parsed;
  }
}
