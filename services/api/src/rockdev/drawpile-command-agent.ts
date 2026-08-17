import {
  DrawpileCommandAgentContractSchema,
  DrawpileCommandAgentRejectionSchema,
  DrawpileDocumentProvisionAgentRequestSchema,
  DrawpileDocumentProvisionAgentResponseSchema,
  DrawpileRouteLayerAgentRequestSchema,
  DrawpileRouteLayerAgentResponseSchema,
  IsoDateTimeSchema,
  Sha256Schema,
  UuidSchema,
  type DrawpileCommandAgentRejectionCode,
  type DrawpileDocumentProvisionAgentRequest,
  type DrawpileDocumentProvisionAgentResponse,
  type DrawpileRouteLayerAgentRequest,
  type DrawpileRouteLayerAgentResponse,
} from "@topomare/contracts";
import { z } from "zod";

const MAXIMUM_JSON_BYTES = 65_536;

class ResponseBodyUnavailableError extends Error {
  constructor() {
    super("upstream response body became unavailable");
  }
}

const CanonicalHttpsOriginSchema = z.string().url().max(2_048).superRefine((value, context) => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "invalid HTTPS origin" });
    return;
  }
  if (
    url.protocol !== "https:" ||
    url.origin !== value ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "expected one canonical HTTPS origin",
    });
  }
});

const ServiceTokenSchema = z
  .string()
  .min(32)
  .max(4_096)
  .refine((value) => value === value.trim() && !/[\r\n\0]/u.test(value), {
    message: "service token must be single-line canonical text",
  });

const ProtectedMediaReadAuthorizationSchema = z
  .object({
    schemaVersion: z.literal(1),
    photoId: UuidSchema,
    objectKey: z.string().min(1).max(1_000),
    sha256: Sha256Schema,
    url: z.string().url().max(4_096).superRefine((value, context) => {
      const url = new URL(value);
      if (url.protocol !== "https:" || url.username || url.password || url.hash) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: "protected-media URL must use credential-free HTTPS",
        });
      }
    }),
    expiresAt: IsoDateTimeSchema,
  })
  .strict();

export interface ProtectedMediaReadAuthorization {
  photoId: string;
  objectKey: string;
  sha256: string;
  url: string;
  expiresAt: string;
}

export interface ProtectedMediaReadAuthorizer {
  authorizeRead(input: {
    photoId: string;
    objectKey: string;
    sha256: string;
  }): Promise<ProtectedMediaReadAuthorization>;
}

export interface DrawpileCommandAgent {
  assertContract(): Promise<void>;
  provisionDocument(
    request: DrawpileDocumentProvisionAgentRequest,
  ): Promise<DrawpileDocumentProvisionAgentResponse>;
  createRouteLayer(
    request: DrawpileRouteLayerAgentRequest,
  ): Promise<DrawpileRouteLayerAgentResponse>;
}

export class DrawpileCommandAgentUnavailableError extends Error {
  constructor() {
    super("Drawpile command agent is unavailable");
  }
}

export class DrawpileCommandAgentContractError extends Error {
  constructor() {
    super("Drawpile command agent violated its exact contract");
  }
}

export class DrawpileCommandAgentRejectedError extends Error {
  constructor(readonly code: DrawpileCommandAgentRejectionCode) {
    super("Drawpile command agent rejected the command");
  }
}

export class ProtectedMediaReadAuthorizerUnavailableError extends Error {
  constructor() {
    super("Protected-media read authorizer is unavailable");
  }
}

export class HttpDrawpileCommandAgent implements DrawpileCommandAgent {
  readonly #origin: string;
  readonly #authorization: string;

  constructor(
    origin: string,
    serviceToken: string,
    private readonly timeoutMs: number,
    private readonly fetchImplementation: typeof fetch = fetch,
  ) {
    this.#origin = CanonicalHttpsOriginSchema.parse(origin);
    this.#authorization = `Bearer ${ServiceTokenSchema.parse(serviceToken)}`;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 250 || timeoutMs > 60_000) {
      throw new Error("Drawpile command-agent timeout must be 250 to 60000 milliseconds");
    }
  }

  async assertContract(): Promise<void> {
    let response: Response;
    try {
      response = await this.fetchImplementation(`${this.#origin}/v1/contract`, {
        method: "GET",
        redirect: "error",
        headers: {
          authorization: this.#authorization,
          accept: "application/json",
        },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new DrawpileCommandAgentUnavailableError();
    }
    if (response.status !== 200) throw new DrawpileCommandAgentUnavailableError();
    try {
      DrawpileCommandAgentContractSchema.parse(await readBoundedJson(response));
    } catch (error) {
      if (error instanceof ResponseBodyUnavailableError) {
        throw new DrawpileCommandAgentUnavailableError();
      }
      throw new DrawpileCommandAgentContractError();
    }
  }

  async provisionDocument(
    input: DrawpileDocumentProvisionAgentRequest,
  ): Promise<DrawpileDocumentProvisionAgentResponse> {
    const request = DrawpileDocumentProvisionAgentRequestSchema.parse(input);
    const result = await this.execute(request);
    try {
      const response = DrawpileDocumentProvisionAgentResponseSchema.parse(result);
      if (
        response.idempotencyKey !== request.idempotencyKey ||
        response.payloadSha256 !== request.payloadSha256 ||
        response.drawingDocumentId !== request.drawingDocumentId ||
        response.sessionAlias !== request.bootstrapContract.sessionAlias ||
        response.bootstrapContractSha256 !== request.bootstrapContractSha256 ||
        response.backgroundBlobSha256 !== request.bootstrapContract.backgroundBlobSha256 ||
        response.backgroundPixelSha256 !== request.bootstrapContract.backgroundPixelSha256 ||
        response.adminDescriptionSha256 !== request.bootstrapContract.adminDescriptionSha256
      ) {
        throw new Error("immutable response echo mismatch");
      }
      return response;
    } catch (error) {
      if (error instanceof DrawpileCommandAgentRejectedError) throw error;
      throw new DrawpileCommandAgentContractError();
    }
  }

  async createRouteLayer(
    input: DrawpileRouteLayerAgentRequest,
  ): Promise<DrawpileRouteLayerAgentResponse> {
    const request = DrawpileRouteLayerAgentRequestSchema.parse(input);
    const result = await this.execute(request);
    try {
      const response = DrawpileRouteLayerAgentResponseSchema.parse(result);
      if (
        response.idempotencyKey !== request.idempotencyKey ||
        response.payloadSha256 !== request.payloadSha256 ||
        response.drawingDocumentId !== request.drawingDocumentId ||
        response.drawpileSessionUlid !== request.drawpileSessionUlid ||
        response.lineId !== request.lineId ||
        response.semanticLayerId !== request.semanticLayerId ||
        response.stableCode !== request.stableCode ||
        response.layerName !== request.layerName
      ) {
        throw new Error("immutable response echo mismatch");
      }
      return response;
    } catch (error) {
      if (error instanceof DrawpileCommandAgentRejectedError) throw error;
      throw new DrawpileCommandAgentContractError();
    }
  }

  private async execute(
    request: DrawpileDocumentProvisionAgentRequest | DrawpileRouteLayerAgentRequest,
  ): Promise<unknown> {
    let response: Response;
    try {
      response = await this.fetchImplementation(
        `${this.#origin}/v1/commands/${encodeURIComponent(request.idempotencyKey)}`,
        {
          method: "PUT",
          redirect: "error",
          headers: {
            authorization: this.#authorization,
            "content-type": "application/json",
            accept: "application/json",
            "idempotency-key": request.idempotencyKey,
          },
          body: JSON.stringify(request),
          signal: AbortSignal.timeout(this.timeoutMs),
        },
      );
    } catch {
      throw new DrawpileCommandAgentUnavailableError();
    }

    if (response.status !== 200 && response.status !== 409) {
      await response.body?.cancel().catch(() => undefined);
      throw new DrawpileCommandAgentUnavailableError();
    }

    let body: unknown;
    try {
      body = await readBoundedJson(response);
    } catch (error) {
      if (error instanceof ResponseBodyUnavailableError) {
        throw new DrawpileCommandAgentUnavailableError();
      }
      throw new DrawpileCommandAgentContractError();
    }
    if (response.status === 409) {
      try {
        const rejected = DrawpileCommandAgentRejectionSchema.parse(body);
        if (
          rejected.commandTopic !== request.commandTopic ||
          rejected.idempotencyKey !== request.idempotencyKey ||
          rejected.payloadSha256 !== request.payloadSha256
        ) {
          throw new Error("rejection echo mismatch");
        }
        throw new DrawpileCommandAgentRejectedError(rejected.code);
      } catch (error) {
        if (error instanceof DrawpileCommandAgentRejectedError) throw error;
        throw new DrawpileCommandAgentContractError();
      }
    }
    return body;
  }
}

export class HttpProtectedMediaReadAuthorizer implements ProtectedMediaReadAuthorizer {
  readonly #origin: string;
  readonly #readOrigin: string;
  readonly #authorization: string;

  constructor(
    origin: string,
    readOrigin: string,
    serviceToken: string,
    private readonly timeoutMs: number,
    private readonly fetchImplementation: typeof fetch = fetch,
  ) {
    this.#origin = CanonicalHttpsOriginSchema.parse(origin);
    this.#readOrigin = CanonicalHttpsOriginSchema.parse(readOrigin);
    this.#authorization = `Bearer ${ServiceTokenSchema.parse(serviceToken)}`;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 250 || timeoutMs > 60_000) {
      throw new Error("protected-media timeout must be 250 to 60000 milliseconds");
    }
  }

  async authorizeRead(input: {
    photoId: string;
    objectKey: string;
    sha256: string;
  }): Promise<ProtectedMediaReadAuthorization> {
    const exactInput = z
      .object({
        photoId: UuidSchema,
        objectKey: z.string().min(1).max(1_000),
        sha256: Sha256Schema,
      })
      .strict()
      .parse(input);
    let response: Response;
    try {
      response = await this.fetchImplementation(
        `${this.#origin}/v1/photos/${encodeURIComponent(exactInput.photoId)}/read-authorizations`,
        {
          method: "POST",
          redirect: "error",
          headers: {
            authorization: this.#authorization,
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify({ schemaVersion: 1, ...exactInput }),
          signal: AbortSignal.timeout(this.timeoutMs),
        },
      );
    } catch {
      throw new ProtectedMediaReadAuthorizerUnavailableError();
    }
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => undefined);
      throw new ProtectedMediaReadAuthorizerUnavailableError();
    }
    try {
      const authorized = ProtectedMediaReadAuthorizationSchema.parse(
        await readBoundedJson(response),
      );
      if (
        authorized.photoId !== exactInput.photoId ||
        authorized.objectKey !== exactInput.objectKey ||
        authorized.sha256 !== exactInput.sha256 ||
        !isExactProtectedMediaReadUrl(authorized, this.#readOrigin)
      ) {
        throw new Error("protected-media immutable response echo mismatch");
      }
      return authorized;
    } catch {
      throw new ProtectedMediaReadAuthorizerUnavailableError();
    }
  }
}

function isExactProtectedMediaReadUrl(
  authorization: ProtectedMediaReadAuthorization,
  readOrigin: string,
): boolean {
  const supplied = new URL(authorization.url);
  const capability = supplied.searchParams.get("cap");
  if (!capability || !/^[A-Za-z0-9_-]{43}$/u.test(capability)) return false;

  const expected = new URL(`/v1/objects/${authorization.sha256}`, readOrigin);
  expected.searchParams.set("photoId", authorization.photoId);
  expected.searchParams.set("expiresAt", authorization.expiresAt);
  expected.searchParams.set("cap", capability);
  return (
    supplied.toString() === authorization.url &&
    supplied.origin === readOrigin &&
    supplied.username === "" &&
    supplied.password === "" &&
    supplied.hash === "" &&
    expected.toString() === authorization.url
  );
}

async function readBoundedJson(response: Response): Promise<unknown> {
  const contentType = response.headers.get("content-type")?.split(";", 1)[0]?.trim();
  if (contentType !== "application/json") {
    await response.body?.cancel().catch(() => undefined);
    throw new DrawpileCommandAgentContractError();
  }
  const declaredLength = response.headers.get("content-length");
  if (declaredLength !== null) {
    const length = Number(declaredLength);
    if (!Number.isSafeInteger(length) || length < 1 || length > MAXIMUM_JSON_BYTES) {
      await response.body?.cancel().catch(() => undefined);
      throw new DrawpileCommandAgentContractError();
    }
  }
  if (!response.body) throw new DrawpileCommandAgentContractError();

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      let chunk;
      try {
        chunk = await reader.read();
      } catch {
        throw new ResponseBodyUnavailableError();
      }
      const { done, value } = chunk;
      if (done) break;
      total += value.byteLength;
      if (total > MAXIMUM_JSON_BYTES) {
        await reader.cancel();
        throw new DrawpileCommandAgentContractError();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  if (total === 0) throw new DrawpileCommandAgentContractError();
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
  } catch {
    throw new DrawpileCommandAgentContractError();
  }
}
