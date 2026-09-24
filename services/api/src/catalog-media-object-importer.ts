import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  canonicalJson,
  CatalogMediaCopyReceiptV1Schema,
  CatalogMediaCopyRequestV1Schema,
  RockdbServiceOriginSchema,
  type CatalogMediaCopyRequestV1,
} from "@topomare/rockdb-contracts";
import { z } from "zod";
import { readBoundedResponseText } from "./bounded-response.js";
import type { CatalogMediaObjectImporter } from "./catalog-media-import-service.js";

const TokenSchema = z.string().regex(/^[A-Za-z0-9._~-]{32,512}$/u);

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export class CatalogMediaObjectImporterError extends Error {}

export class HttpCatalogMediaObjectImporter implements CatalogMediaObjectImporter {
  readonly #origin: string;
  readonly #authorization: string;

  constructor(
    origin: string,
    token: string,
    private readonly timeoutMs = 10_000,
    private readonly fetchImplementation: typeof fetch = fetch,
  ) {
    this.#origin = RockdbServiceOriginSchema.parse(origin);
    this.#authorization = `Bearer ${TokenSchema.parse(token)}`;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 300_000) {
      throw new Error("Catalog media gateway timeout must be from 1000 to 300000 milliseconds");
    }
  }

  async copy(requestInput: CatalogMediaCopyRequestV1) {
    const request = CatalogMediaCopyRequestV1Schema.parse(requestInput);
    const signal = AbortSignal.timeout(this.timeoutMs);
    let response: Response;
    try {
      while (true) {
        response = await this.fetchImplementation(
          `${this.#origin}/v1/catalog-media/copies/${encodeURIComponent(request.requestId)}`,
          {
            method: "POST",
            redirect: "error",
            headers: {
              authorization: this.#authorization,
              "content-type": "application/json",
              accept: "application/json",
            },
            body: JSON.stringify(request),
            signal,
          },
        );
        if (response.status !== 503) break;
        const contentType = response.headers.get("content-type")?.split(";", 1)[0]?.trim();
        if (contentType !== "application/json") break;
        const body = JSON.parse(await readBoundedResponseText(response, 1_024)) as unknown;
        const pending = z.object({ error: z.literal("catalog_copy_pending") }).strict().safeParse(body);
        if (!pending.success) break;
        // Both immutable copy requests are submitted independently. Poll only the
        // explicit internal queued response, within the original overall deadline.
        await delay(1_000, undefined, { signal });
      }
    } catch {
      throw new CatalogMediaObjectImporterError("Catalog media gateway request failed");
    }
    if (!response.ok) {
      throw new CatalogMediaObjectImporterError(
        `Catalog media gateway rejected the copy (${response.status})`,
      );
    }
    const contentType = response.headers.get("content-type")?.split(";", 1)[0]?.trim();
    if (contentType !== "application/json") {
      throw new CatalogMediaObjectImporterError("Catalog media gateway returned non-JSON");
    }
    const declaredLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(declaredLength) && declaredLength > 65_536) {
      throw new CatalogMediaObjectImporterError("Catalog media gateway response is too large");
    }
    let text: string;
    try {
      text = await readBoundedResponseText(response, 65_536);
    } catch {
      throw new CatalogMediaObjectImporterError(
        "Catalog media gateway response size or encoding is invalid",
      );
    }
    if (text.length === 0) {
      throw new CatalogMediaObjectImporterError("Catalog media gateway response size is invalid");
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text) as unknown;
    } catch {
      throw new CatalogMediaObjectImporterError("Catalog media gateway returned invalid JSON");
    }
    let receipt;
    try {
      receipt = CatalogMediaCopyReceiptV1Schema.parse(parsed);
    } catch {
      throw new CatalogMediaObjectImporterError(
        "Catalog media gateway returned an invalid copy receipt",
      );
    }
    const { receiptSha256, ...receiptBody } = receipt;
    const source = request.source;
    if (
      receipt.requestId !== request.requestId ||
      receipt.requestSha256 !== sha256(canonicalJson(request)) ||
      receipt.catalogObjectKey !==
        `catalog/sha256/${source.sha256.slice(0, 2)}/${source.sha256}` ||
      receipt.sha256 !== source.sha256 ||
      receipt.byteSize !== source.byteSize ||
      receipt.mimeType !== source.mimeType ||
      (source.kind !== "DRAWPILE_TOPO_PNG" && source.kind !== "DRAWPILE_REVISION_PNG" &&
        (receipt.width !== source.width ||
          receipt.height !== source.height ||
          receipt.canonicalPixelSha256 !== source.canonicalPixelSha256 ||
          receipt.pixelDecoderSha256 !== source.pixelDecoderSha256)) ||
      receipt.receiptSha256 !== sha256(canonicalJson(receiptBody))
    ) {
      throw new CatalogMediaObjectImporterError(
        "Catalog media gateway returned an unbound copy receipt",
      );
    }
    return receipt;
  }
}
