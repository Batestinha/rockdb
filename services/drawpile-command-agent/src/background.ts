import { createHash } from "node:crypto";
import type { DrawpileDocumentProvisionAgentRequest } from "@topomare/contracts";
import {
  decodeCanonicalImage,
  type DecodedCanonicalImage,
} from "@topomare/pixel-decoder";

export class BackgroundUnavailableError extends Error {
  constructor() {
    super("protected background is unavailable");
  }
}

export class BackgroundRejectedError extends Error {
  constructor(
    readonly code: "background_unavailable" | "background_digest_mismatch",
  ) {
    super("protected background failed immutable verification");
  }
}

export interface BackgroundReaderOptions {
  protectedMediaOrigin: string;
  maximumInputBytes: number;
  maximumPixels: number;
  minimumAuthorizationLifetimeMs: number;
  fetchTimeoutMs: number;
  expectedPixelDecoderSha256: string;
  fetchImplementation?: typeof fetch;
  now?: () => number;
}

export interface BackgroundReader {
  read(request: DrawpileDocumentProvisionAgentRequest): Promise<DecodedCanonicalImage>;
}

export class ProtectedBackgroundReader implements BackgroundReader {
  readonly #fetch: typeof fetch;
  readonly #now: () => number;

  constructor(private readonly options: BackgroundReaderOptions) {
    this.#fetch = options.fetchImplementation ?? fetch;
    this.#now = options.now ?? Date.now;
  }

  async read(
    request: DrawpileDocumentProvisionAgentRequest,
  ): Promise<DecodedCanonicalImage> {
    const authorization = request.backgroundReadAuthorization;
    const expiresAt = Date.parse(authorization.expiresAt);
    const lifetime = expiresAt - this.#now();
    if (
      !Number.isFinite(expiresAt) ||
      lifetime < this.options.minimumAuthorizationLifetimeMs ||
      lifetime > 300_000
    ) {
      throw new BackgroundUnavailableError();
    }
    const url = new URL(authorization.url);
    if (url.origin !== this.options.protectedMediaOrigin) {
      throw new BackgroundUnavailableError();
    }

    let response: Response;
    try {
      response = await this.#fetch(authorization.url, {
        method: "GET",
        redirect: "error",
        headers: { accept: "image/jpeg, image/png, image/webp" },
        signal: AbortSignal.timeout(this.options.fetchTimeoutMs),
      });
    } catch {
      throw new BackgroundUnavailableError();
    }
    if (response.status === 404) {
      await response.body?.cancel().catch(() => undefined);
      throw new BackgroundRejectedError("background_unavailable");
    }
    if (response.status === 410) {
      await response.body?.cancel().catch(() => undefined);
      throw new BackgroundUnavailableError();
    }
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel().catch(() => undefined);
      throw new BackgroundUnavailableError();
    }
    const contentEncoding = response.headers.get("content-encoding");
    if (contentEncoding && contentEncoding.toLowerCase() !== "identity") {
      await response.body.cancel().catch(() => undefined);
      throw new BackgroundUnavailableError();
    }
    const declaredLengthText = response.headers.get("content-length");
    const declaredLength = declaredLengthText === null ? undefined : Number(declaredLengthText);
    if (
      declaredLength !== undefined &&
      (!Number.isSafeInteger(declaredLength) ||
        declaredLength < 1 ||
        declaredLength > this.options.maximumInputBytes)
    ) {
      await response.body.cancel().catch(() => undefined);
      throw new BackgroundUnavailableError();
    }

    let bytes: Buffer;
    try {
      bytes = await readBounded(response.body, this.options.maximumInputBytes);
    } catch {
      throw new BackgroundUnavailableError();
    }
    let decoded: DecodedCanonicalImage;
    try {
      if (declaredLength !== undefined && bytes.length !== declaredLength) {
        throw new BackgroundUnavailableError();
      }
      if (createHash("sha256").update(bytes).digest("hex") !== authorization.sha256) {
        throw new BackgroundRejectedError("background_digest_mismatch");
      }
      decoded = await decodeCanonicalImage(bytes, this.options.maximumPixels);
    } catch (error) {
      if (
        error instanceof BackgroundUnavailableError ||
        error instanceof BackgroundRejectedError
      ) {
        throw error;
      }
      throw new BackgroundRejectedError("background_digest_mismatch");
    } finally {
      bytes.fill(0);
    }
    const mediaType = response.headers.get("content-type")?.split(";", 1)[0]?.trim();
    if (
      mediaType !== decoded.mimeType ||
      decoded.pixelDecoderSha256 !== this.options.expectedPixelDecoderSha256 ||
      decoded.canonicalPixelSha256 !==
        request.bootstrapContract.backgroundPixelSha256
    ) {
      decoded.pixels.fill(0);
      throw new BackgroundRejectedError("background_digest_mismatch");
    }
    return decoded;
  }
}

async function readBounded(stream: ReadableStream<Uint8Array>, maximumBytes: number): Promise<Buffer> {
  const reader = stream.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  let completed = false;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maximumBytes) throw new Error("protected background is too large");
      chunks.push(Buffer.from(value));
    }
    if (total === 0) throw new Error("protected background is empty");
    const result = Buffer.concat(chunks, total);
    for (const chunk of chunks) chunk.fill(0);
    completed = true;
    return result;
  } finally {
    if (!completed) {
      for (const chunk of chunks) chunk.fill(0);
      await reader.cancel().catch(() => undefined);
    }
    reader.releaseLock();
  }
}
