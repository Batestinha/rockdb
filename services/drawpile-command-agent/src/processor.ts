import {
  DrawpileCommandAgentRejectionSchema,
  DrawpileDocumentProvisionAgentResponseSchema,
  DrawpileRouteLayerAgentResponseSchema,
  type DrawpileCommandAgentRejectionCode,
} from "@topomare/contracts";
import { z } from "zod";
import {
  BackgroundRejectedError,
  type BackgroundReader,
} from "./background.js";
import {
  CommandIdentityError,
  verifyCommandIdentity,
  type VerifiedCommandIdentity,
} from "./identity.js";
import type { DrawpileNativeRunner } from "./native-runner.js";
import {
  DurableCommandStore,
  IdempotencyConflictError,
  type StoredCommand,
} from "./store.js";

const CommandResultSchema = z.union([
  DrawpileDocumentProvisionAgentResponseSchema,
  DrawpileRouteLayerAgentResponseSchema,
  DrawpileCommandAgentRejectionSchema,
]);

export interface CommandHttpResult {
  statusCode: 200 | 409;
  body: z.infer<typeof CommandResultSchema>;
}

export interface CommandProcessorHooks {
  afterReceipt?: (identity: VerifiedCommandIdentity) => void | Promise<void>;
  afterCompletion?: (result: CommandHttpResult) => void | Promise<void>;
}

export class CommandRequestError extends Error {
  constructor() {
    super("command request is invalid");
  }
}

export class CommandServiceBusyError extends Error {
  constructor() {
    super("command service is busy");
  }
}

export class CommandExecutionUnavailableError extends Error {
  constructor() {
    super("command execution is unavailable");
  }
}

export { IdempotencyConflictError };

export interface CommandProcessor {
  process(input: unknown): Promise<CommandHttpResult>;
}

export class DrawpileCommandProcessor implements CommandProcessor {
  readonly #inFlight = new Map<string, Promise<CommandHttpResult>>();
  readonly #documentTails = new Map<string, Promise<void>>();
  #activeExecutions = 0;
  #accepting = true;

  constructor(
    private readonly store: DurableCommandStore,
    private readonly backgroundReader: BackgroundReader,
    private readonly runner: DrawpileNativeRunner,
    private readonly maximumConcurrentExecutions: number,
    private readonly hooks: CommandProcessorHooks = {},
  ) {
    if (
      !Number.isInteger(maximumConcurrentExecutions) ||
      maximumConcurrentExecutions < 1 ||
      maximumConcurrentExecutions > 16
    ) {
      throw new Error("command execution concurrency is invalid");
    }
  }

  async process(input: unknown): Promise<CommandHttpResult> {
    if (!this.#accepting) throw new CommandServiceBusyError();
    let identity: VerifiedCommandIdentity;
    try {
      identity = verifyCommandIdentity(input);
    } catch (error) {
      if (error instanceof IdempotencyConflictError) throw error;
      throw new CommandRequestError();
    }

    let stored: StoredCommand;
    try {
      stored = this.store.recordOrLoad(identity);
    } catch (error) {
      if (error instanceof IdempotencyConflictError) throw error;
      throw new CommandExecutionUnavailableError();
    }
    if (stored.state === "COMPLETED") return parseStoredResult(stored, identity);

    const existing = this.#inFlight.get(identity.request.idempotencyKey);
    if (existing) return existing;
    const execution = this.#execute(identity).finally(() => {
      this.#inFlight.delete(identity.request.idempotencyKey);
    });
    this.#inFlight.set(identity.request.idempotencyKey, execution);
    return execution;
  }

  async drain(): Promise<void> {
    this.#accepting = false;
    while (this.#inFlight.size > 0) {
      await Promise.allSettled([...this.#inFlight.values()]);
    }
  }

  async #execute(identity: VerifiedCommandIdentity): Promise<CommandHttpResult> {
    try {
      await this.hooks.afterReceipt?.(identity);
    } catch {
      throw new CommandExecutionUnavailableError();
    }
    if (this.#activeExecutions >= this.maximumConcurrentExecutions) {
      throw new CommandServiceBusyError();
    }
    this.#activeExecutions += 1;
    try {
      return await this.#withDocumentLock(identity);
    } finally {
      this.#activeExecutions -= 1;
    }
  }

  async #withDocumentLock(identity: VerifiedCommandIdentity): Promise<CommandHttpResult> {
    const documentId = identity.request.drawingDocumentId;
    const previous = this.#documentTails.get(documentId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.catch(() => undefined).then(() => current);
    this.#documentTails.set(documentId, tail);
    await previous.catch(() => undefined);
    try {
      return await this.#executeLocked(identity);
    } finally {
      release();
      if (this.#documentTails.get(documentId) === tail) {
        this.#documentTails.delete(documentId);
      }
    }
  }

  async #executeLocked(identity: VerifiedCommandIdentity): Promise<CommandHttpResult> {
    try {
      let result: z.infer<typeof CommandResultSchema>;
      if (identity.request.commandTopic === "drawpile.document.provision") {
        let background;
        try {
          background = await this.backgroundReader.read(identity.request);
        } catch (error) {
          if (error instanceof BackgroundRejectedError) {
            result = rejection(identity, error.code);
            return await this.#complete(identity, 409, result);
          }
          throw new CommandExecutionUnavailableError();
        }
        try {
          result = CommandResultSchema.parse(
            await this.runner.provision(identity.request, background),
          );
        } catch {
          throw new CommandExecutionUnavailableError();
        } finally {
          background.pixels.fill(0);
        }
      } else {
        const evidence = this.store.findProvisionEvidence(
          identity.request.drawingDocumentId,
          identity.request.drawpileSessionUlid,
        );
        if (!evidence) {
          result = rejection(identity, "document_unavailable");
          return await this.#complete(identity, 409, result);
        }
        try {
          result = CommandResultSchema.parse(
            await this.runner.createRouteLayer(identity.request, evidence),
          );
        } catch {
          throw new CommandExecutionUnavailableError();
        }
      }
      assertResultIdentity(identity, result);
      return await this.#complete(identity, result.status === "succeeded" ? 200 : 409, result);
    } catch (error) {
      if (error instanceof CommandExecutionUnavailableError) throw error;
      throw new CommandExecutionUnavailableError();
    }
  }

  async #complete(
    identity: VerifiedCommandIdentity,
    statusCode: 200 | 409,
    result: z.infer<typeof CommandResultSchema>,
  ): Promise<CommandHttpResult> {
    assertResultIdentity(identity, result);
    let completed: StoredCommand;
    try {
      completed = this.store.complete(identity, statusCode, result);
    } catch {
      throw new CommandExecutionUnavailableError();
    }
    const response = parseStoredResult(completed, identity);
    try {
      await this.hooks.afterCompletion?.(response);
    } catch {
      throw new CommandExecutionUnavailableError();
    }
    return response;
  }
}

function rejection(
  identity: VerifiedCommandIdentity,
  code: DrawpileCommandAgentRejectionCode,
): z.infer<typeof DrawpileCommandAgentRejectionSchema> {
  return DrawpileCommandAgentRejectionSchema.parse({
    schemaVersion: 1,
    status: "rejected",
    commandTopic: identity.request.commandTopic,
    idempotencyKey: identity.request.idempotencyKey,
    payloadSha256: identity.request.payloadSha256,
    code,
  });
}

function parseStoredResult(
  stored: StoredCommand,
  identity: VerifiedCommandIdentity,
): CommandHttpResult {
  if (
    stored.state !== "COMPLETED" ||
    stored.httpStatus === undefined ||
    stored.result === undefined
  ) {
    throw new CommandExecutionUnavailableError();
  }
  let result: z.infer<typeof CommandResultSchema>;
  try {
    result = CommandResultSchema.parse(stored.result);
    assertResultIdentity(identity, result);
  } catch {
    throw new CommandExecutionUnavailableError();
  }
  if (
    (stored.httpStatus === 200) !== (result.status === "succeeded") ||
    (stored.httpStatus === 409) !== (result.status === "rejected")
  ) {
    throw new CommandExecutionUnavailableError();
  }
  return { statusCode: stored.httpStatus, body: result };
}

function assertResultIdentity(
  identity: VerifiedCommandIdentity,
  result: z.infer<typeof CommandResultSchema>,
): void {
  const request = identity.request;
  if (
    result.commandTopic !== request.commandTopic ||
    result.idempotencyKey !== request.idempotencyKey ||
    result.payloadSha256 !== request.payloadSha256
  ) {
    throw new CommandIdentityError();
  }
  if (result.status === "rejected") return;
  if (result.drawingDocumentId !== request.drawingDocumentId) {
    throw new CommandIdentityError();
  }
  if (
    request.commandTopic === "drawpile.document.provision" &&
    (result.commandTopic !== "drawpile.document.provision" ||
      result.sessionAlias !== request.bootstrapContract.sessionAlias ||
      result.bootstrapContractSha256 !== request.bootstrapContractSha256 ||
      result.backgroundBlobSha256 !== request.bootstrapContract.backgroundBlobSha256 ||
      result.backgroundPixelSha256 !== request.bootstrapContract.backgroundPixelSha256 ||
      result.adminDescriptionSha256 !== request.bootstrapContract.adminDescriptionSha256)
  ) {
    throw new CommandIdentityError();
  }
  if (
    request.commandTopic === "drawpile.route_layer.create" &&
    (result.commandTopic !== "drawpile.route_layer.create" ||
      result.drawpileSessionUlid !== request.drawpileSessionUlid ||
      result.lineId !== request.lineId ||
      result.semanticLayerId !== request.semanticLayerId ||
      result.stableCode !== request.stableCode ||
      result.layerName !== request.layerName)
  ) {
    throw new CommandIdentityError();
  }
}
