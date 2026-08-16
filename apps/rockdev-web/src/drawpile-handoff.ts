import {
  DrawpileAuthenticateMessageSchema,
  DrawpileExternalAuthRequestSchema,
  DrawpileGroupSchema,
  type DrawpileAuthenticateMessage,
  type DrawpileExternalAuthRequest,
} from "@topomare/contracts";

export interface DrawpileMessageEventLike {
  origin: string;
  source: unknown;
  data: unknown;
}

export interface DrawpileHandoffLifetime {
  readonly signal: AbortSignal;
  isActive(): boolean;
  dispose(): void;
}

export function createDrawpileHandoffLifetime(): DrawpileHandoffLifetime {
  const controller = new AbortController();
  let active = true;
  return {
    signal: controller.signal,
    isActive: () => active,
    dispose: () => {
      if (!active) return;
      active = false;
      controller.abort();
    },
  };
}

export function drawpileSignerRequest(
  message: DrawpileAuthenticateMessage,
  username: string,
): DrawpileExternalAuthRequest {
  return DrawpileExternalAuthRequestSchema.parse({
    username,
    nonce: message.args.nonce,
    group: message.args.group,
  });
}

export function configuredDrawpileGroup(value: unknown): string {
  return DrawpileGroupSchema.parse(value);
}

export function trustedDrawpileAuthenticateMessage(
  event: DrawpileMessageEventLike,
  input: { expectedOrigin: string; expectedSource: unknown; expectedGroup: string },
): DrawpileAuthenticateMessage | undefined {
  if (event.origin !== input.expectedOrigin || event.source !== input.expectedSource) {
    return undefined;
  }
  const parsed = DrawpileAuthenticateMessageSchema.safeParse(event.data);
  if (!parsed.success || parsed.data.args.group !== input.expectedGroup) {
    return undefined;
  }
  return parsed.data;
}

export function suggestedUsername(search: string, expectedUsername: string): string {
  const params = new URLSearchParams(search);
  if ([...params.keys()].some((key) => key !== "name") || params.getAll("name").length > 1) {
    throw new Error("The Drawpile handoff URL contains unsupported parameters.");
  }
  const suggested = params.get("name");
  if (suggested !== null && suggested !== expectedUsername) {
    throw new Error("The Drawpile username does not match this Topomare account.");
  }
  return expectedUsername;
}
