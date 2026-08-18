import { createHash } from "node:crypto";
import {
  canonicalJson,
  CatalogMediaCopyReceiptV1Schema,
  CatalogMediaCopyRequestV1Schema,
  type CatalogMediaCopyRequestV1,
} from "@topomare/contracts";
import { z } from "zod";
import type { CatalogMediaObjectImporter } from "./catalog-media-import-service.js";

const OriginSchema = z.string().url().superRefine((value, context) => {
  const url = new URL(value);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname.toLowerCase());
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Catalog media gateway origin must use HTTPS except on an exact loopback host",
    });
  }
  if (value !== url.origin || url.username || url.password || url.search || url.hash) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Catalog media gateway origin must be one exact credential-free origin",
    });
  }
});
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
    this.#origin = OriginSchema.parse(origin);
    this.#authorization = `Bearer ${TokenSchema.parse(token)}`;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 250 || timeoutMs > 30_000) {
      throw new Error("Catalog media gateway timeout must be from 250 to 30000 milliseconds");
    }
  }

  async copy(requestInput: CatalogMediaCopyRequestV1) {
    const request = CatalogMediaCopyRequestV1Schema.parse(requestInput);
    let response: Response;
    try {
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
          signal: AbortSignal.timeout(this.timeoutMs),
        },
      );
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
    const text = await response.text();
    if (text.length === 0 || Buffer.byteLength(text, "utf8") > 65_536) {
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
      (source.kind === "ROCKDEV_PHOTO" &&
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
