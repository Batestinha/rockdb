import { createHash, randomUUID } from "node:crypto";
import {
  canonicalJson,
  PlatformAuthorizationRequestV1Schema,
  PlatformAuthorizationResponseV1Schema,
  RockdbServiceOriginSchema,
  type PlatformAuthorizationResponseV1,
  type PlatformRequestCredentialV1Schema,
  type PlatformResourceScopeV1,
} from "@topomare/rockdb-contracts";
import { z } from "zod";
import { readBoundedResponseText } from "./bounded-response.js";
import type { BearerTokenProvider } from "./oidc-client-credentials-token-provider.js";

const ProviderTokenSchema = z
  .string()
  .min(128)
  .max(8_192)
  .regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/u);

export type PlatformCredential = z.infer<typeof PlatformRequestCredentialV1Schema>;

export interface CatalogActor {
  topomareUserId: string;
  displayName: string;
  credentialKind: "BEARER" | "BROWSER_SESSION";
  providerDecisionId: string;
  providerDecisionSha256: string;
}

export interface CatalogAuthorization {
  /** Original credential, request-local only; never retained in jobs or audit. */
  climbingCredential?: string;
  actor: CatalogActor;
  catalogVisibilities: Array<"PUBLIC" | "MEMBERS" | "PRIVATE">;
  scope?: PlatformResourceScopeV1;
}

export interface CatalogAuthorizationInput {
  credential: PlatformCredential;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  permissionKey: string;
  resourceType?: "catalog.proposal";
  resourceId?: string;
  requestResourceScope?: boolean;
}

export class PlatformAuthorizationError extends Error {
  constructor(
    readonly code:
      | "denied"
      | "provider_unavailable"
      | "provider_invalid"
      | "provider_stale",
    message: string,
    readonly deniedReason?: string,
  ) {
    super(message);
  }
}

export interface PlatformAuthorizationProvider {
  authorize(input: CatalogAuthorizationInput): Promise<CatalogAuthorization>;
}

function digestDecision(
  request: unknown,
  response: PlatformAuthorizationResponseV1,
): string {
  const evidence = response.evidence;
  const body = {
    request,
    response: {
      ...response,
      evidence: { ...evidence, decisionSha256: undefined },
    },
  };
  return createHash("sha256").update(canonicalJson(body)).digest("hex");
}

function uniqueSorted<T extends string>(values: T[]): T[] {
  return [...new Set(values)].sort() as T[];
}

export class HttpPlatformAuthorizationProvider implements PlatformAuthorizationProvider {
  readonly #origin: string;

  constructor(
    origin: string,
    private readonly tokenProvider: BearerTokenProvider,
    private readonly timeoutMs: number,
    private readonly maximumEvidenceTtlMs = 300_000,
    private readonly fetchImplementation: typeof fetch = fetch,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.#origin = RockdbServiceOriginSchema.parse(origin);
    if (!Number.isInteger(timeoutMs) || timeoutMs < 250 || timeoutMs > 30_000) {
      throw new Error("platform provider timeout must be from 250 to 30000 milliseconds");
    }
    if (
      !Number.isInteger(maximumEvidenceTtlMs) ||
      maximumEvidenceTtlMs < 1_000 ||
      maximumEvidenceTtlMs > 300_000
    ) {
      throw new Error("platform evidence TTL must be from 1000 to 300000 milliseconds");
    }
  }

  async authorize(input: CatalogAuthorizationInput): Promise<CatalogAuthorization> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        this.authorizeBeforeDeadline(input, controller.signal),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            reject(new PlatformAuthorizationError("provider_unavailable", "platform authorization timed out"));
            controller.abort();
          }, this.timeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  }

  private async authorizeBeforeDeadline(input: CatalogAuthorizationInput, signal: AbortSignal): Promise<CatalogAuthorization> {
    const request = PlatformAuthorizationRequestV1Schema.parse({
      schemaVersion: 1,
      contract: "topomare.platform.request-authorization.v1",
      requestId: randomUUID(),
      method: input.method,
      path: input.path,
      credential: input.credential,
      permissionKey: input.permissionKey,
      ...(input.resourceType ? { resourceType: input.resourceType } : {}),
      ...(input.resourceId ? { resourceId: input.resourceId } : {}),
      requestResourceScope: input.requestResourceScope ?? false,
    });
    let response: Response;
    try {
      const token = ProviderTokenSchema.parse(
        await this.tokenProvider.getToken(),
      );
      response = await this.fetchImplementation(
        `${this.#origin}/internal/v1/request-authorization`,
        {
          method: "POST",
          redirect: "error",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify(request),
          signal,
        },
      );
    } catch {
      throw new PlatformAuthorizationError(
        "provider_unavailable",
        "platform authorization provider could not be reached",
      );
    }
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined);
      throw new PlatformAuthorizationError(
        response.status >= 500 || [408, 429].includes(response.status) ? "provider_unavailable" : "provider_invalid",
        `platform authorization provider returned ${response.status}`,
      );
    }
    const contentType = response.headers.get("content-type")?.split(";", 1)[0]?.trim();
    if (contentType !== "application/json") {
      throw new PlatformAuthorizationError(
        "provider_invalid",
        "platform authorization provider returned non-JSON",
      );
    }
    let text: string;
    try {
      text = await readBoundedResponseText(response, 262_144);
    } catch {
      throw new PlatformAuthorizationError(
        "provider_invalid",
        "platform authorization response size or encoding is invalid",
      );
    }
    if (text.length === 0) {
      throw new PlatformAuthorizationError(
        "provider_invalid",
        "platform authorization response size is invalid",
      );
    }
    let parsed: PlatformAuthorizationResponseV1;
    try {
      parsed = PlatformAuthorizationResponseV1Schema.parse(JSON.parse(text));
    } catch {
      throw new PlatformAuthorizationError(
        "provider_invalid",
        "platform authorization response does not match v1",
      );
    }
    if (
      parsed.requestId !== request.requestId ||
      parsed.evidence.decisionSha256 !== digestDecision(request, parsed) ||
      (parsed.allowed && parsed.actor.credentialKind !== request.credential.kind)
    ) {
      throw new PlatformAuthorizationError(
        "provider_invalid",
        "platform authorization response is not bound to the request",
      );
    }
    const nowMs = this.now().getTime();
    const issuedAt = Date.parse(parsed.evidence.issuedAt);
    const expiresAt = Date.parse(parsed.evidence.expiresAt);
    if (
      !Number.isFinite(issuedAt) ||
      !Number.isFinite(expiresAt) ||
      issuedAt > nowMs + 30_000 ||
      expiresAt <= nowMs ||
      expiresAt - issuedAt > this.maximumEvidenceTtlMs
    ) {
      throw new PlatformAuthorizationError(
        "provider_stale",
        "platform authorization evidence is stale or outside its TTL",
      );
    }
    if (!parsed.allowed) {
      throw new PlatformAuthorizationError(
        "denied",
        "platform denied the catalog permission",
        parsed.reason,
      );
    }
    if (input.requestResourceScope && !parsed.scope) {
      throw new PlatformAuthorizationError(
        "provider_invalid",
        "platform omitted the requested resource scope",
      );
    }
    if (!input.requestResourceScope && parsed.scope) {
      throw new PlatformAuthorizationError(
        "provider_invalid",
        "platform returned an unexpected resource scope",
      );
    }
    return {
      actor: {
        ...parsed.actor,
        providerDecisionId: parsed.evidence.decisionId,
        providerDecisionSha256: parsed.evidence.decisionSha256,
      },
      catalogVisibilities: uniqueSorted(parsed.catalogVisibilities),
      ...(parsed.scope
        ? {
            scope: {
              ...parsed.scope,
              allowedResourceIds: uniqueSorted(parsed.scope.allowedResourceIds),
              deniedResourceIds: uniqueSorted(parsed.scope.deniedResourceIds),
            },
          }
        : {}),
    };
  }
}
