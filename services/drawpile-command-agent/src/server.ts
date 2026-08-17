import { createHash, timingSafeEqual } from "node:crypto";
import {
  DrawpileCommandAgentContractSchema,
  DrawpileCommandIdempotencyKeySchema,
} from "@topomare/contracts";
import Fastify, {
  LogController,
  type FastifyInstance,
  type FastifyRequest,
} from "fastify";
import { ZodError, z } from "zod";
import type { DrawpileCommandAgentConfig } from "./config.js";
import { REQUIRED_DRAWPILE_SERVER_CAPABILITY } from "./native-contract.js";
import {
  CommandExecutionUnavailableError,
  CommandRequestError,
  CommandServiceBusyError,
  type CommandProcessor,
  IdempotencyConflictError,
} from "./processor.js";

const IdempotencyParametersSchema = z
  .object({ idempotencyKey: DrawpileCommandIdempotencyKeySchema })
  .strict();

export const DRAWPILE_COMMAND_AGENT_CONTRACT = DrawpileCommandAgentContractSchema.parse({
  schemaVersion: 1,
  service: "topomare-drawpile-command-agent",
  drawpileRelease: "2.3.0",
  protocolVersion: "25.1",
  commands: ["drawpile.document.provision", "drawpile.route_layer.create"],
  commandMethod: "PUT",
  commandPathTemplate: "/v1/commands/{idempotencyKey}",
  idempotencyMode: "immutable-key-and-payload-sha256",
  authorizationPersistence: "ephemeral-not-command-identity",
  maximumBackgroundReadAuthorizationSeconds: 300,
  authenticationMode: "bearer-service-token",
  sessionCreationMode: "native-protocol-companion",
  automaticHistoryReset: false,
  photoLayerWritePolicy: "OPERATOR_ONLY",
  routeLayerPolicy: "AUTHENTICATED_ROUTE_BRUSH_ONLY",
});

export interface DrawpileCommandAgentServerOptions {
  config: Pick<
    DrawpileCommandAgentConfig,
    | "serviceToken"
    | "tlsKey"
    | "tlsCertificate"
    | "maximumConnections"
    | "requestTimeoutMs"
  >;
  processor: CommandProcessor;
  readinessProbe: () => Promise<typeof REQUIRED_DRAWPILE_SERVER_CAPABILITY>;
}

export function createDrawpileCommandAgentServer(
  options: DrawpileCommandAgentServerOptions,
): FastifyInstance {
  const server = Fastify({
    logger: false,
    logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: 65_536,
    routerOptions: { maxParamLength: 255 },
    requestTimeout: options.config.requestTimeoutMs,
    connectionTimeout: 0,
    keepAliveTimeout: 5_000,
    https: {
      key: options.config.tlsKey,
      cert: options.config.tlsCertificate,
      minVersion: "TLSv1.3",
    },
  });
  server.server.maxConnections = options.config.maximumConnections;
  server.server.maxRequestsPerSocket = 100;
  server.server.headersTimeout = options.config.requestTimeoutMs + 2_000;
  let readinessInFlight:
    | Promise<typeof REQUIRED_DRAWPILE_SERVER_CAPABILITY>
    | undefined;

  server.addHook("onSend", async (_request, reply, payload) => {
    reply.header("x-content-type-options", "nosniff");
    reply.header("referrer-policy", "no-referrer");
    reply.header("cache-control", "no-store");
    reply.header("content-security-policy", "default-src 'none'");
    return payload;
  });

  server.get("/healthz", async (_request, reply) => {
    try {
      const serverCapability = await probeReadiness();
      return reply.code(200).send({ status: "ready", serverCapability });
    } catch {
      return reply.code(503).send({
        status: "not_ready",
        requiredServerCapability: REQUIRED_DRAWPILE_SERVER_CAPABILITY,
      });
    }
  });

  server.get(
    "/v1/contract",
    { onRequest: authorize(options.config.serviceToken) },
    async () => DRAWPILE_COMMAND_AGENT_CONTRACT,
  );

  server.put(
    "/v1/commands/:idempotencyKey",
    {
      bodyLimit: 65_536,
      onRequest: authorize(options.config.serviceToken),
    },
    async (request, reply) => {
      if (request.headers["content-type"] !== "application/json") {
        return reply.code(415).send({ error: "unsupported_media_type" });
      }
      const parameters = IdempotencyParametersSchema.parse(request.params);
      const headerKey = request.headers["idempotency-key"];
      if (
        typeof headerKey !== "string" ||
        headerKey !== parameters.idempotencyKey ||
        typeof request.body !== "object" ||
        request.body === null ||
        Array.isArray(request.body) ||
        (request.body as { idempotencyKey?: unknown }).idempotencyKey !==
          parameters.idempotencyKey
      ) {
        throw new CommandRequestError();
      }
      const result = await withDeadline(
        options.processor.process(request.body),
        options.config.requestTimeoutMs,
      );
      return reply.code(result.statusCode).send(result.body);
    },
  );

  server.setNotFoundHandler(async (_request, reply) =>
    reply.code(404).send({ error: "not_found" }),
  );

  server.setErrorHandler(async (error, _request, reply) => {
    const fastifyCode = (error as { code?: unknown }).code;
    if ((error as { statusCode?: unknown }).statusCode === 401) {
      reply.header("www-authenticate", "Bearer");
      return reply.code(401).send({ error: "unauthorized" });
    }
    if (error instanceof IdempotencyConflictError) {
      return reply.code(409).send({ error: "idempotency_conflict" });
    }
    if (error instanceof CommandServiceBusyError) {
      reply.header("retry-after", "1");
      return reply.code(503).send({ error: "unavailable" });
    }
    if (error instanceof CommandExecutionUnavailableError) {
      reply.header("retry-after", "1");
      return reply.code(503).send({ error: "unavailable" });
    }
    if (error instanceof CommandRequestError || error instanceof ZodError) {
      return reply.code(400).send({ error: "invalid_request" });
    }
    if (fastifyCode === "FST_ERR_CTP_BODY_TOO_LARGE") {
      return reply.code(413).send({ error: "body_too_large" });
    }
    if (fastifyCode === "FST_ERR_CTP_INVALID_MEDIA_TYPE") {
      return reply.code(415).send({ error: "unsupported_media_type" });
    }
    if (
      fastifyCode === "FST_ERR_CTP_INVALID_CONTENT_LENGTH" ||
      fastifyCode === "FST_ERR_CTP_EMPTY_JSON_BODY" ||
      fastifyCode === "FST_ERR_CTP_INVALID_JSON_BODY"
    ) {
      return reply.code(400).send({ error: "invalid_request" });
    }
    return reply.code(500).send({ error: "internal_error" });
  });

  return server;

  async function probeReadiness(): Promise<
    typeof REQUIRED_DRAWPILE_SERVER_CAPABILITY
  > {
    if (readinessInFlight) return readinessInFlight;
    const operation = options.readinessProbe();
    readinessInFlight = operation;
    operation.then(
      () => {
        if (readinessInFlight === operation) readinessInFlight = undefined;
      },
      () => {
        if (readinessInFlight === operation) readinessInFlight = undefined;
      },
    );
    return operation;
  }
}

async function withDeadline<T>(operation: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new CommandExecutionUnavailableError()), timeoutMs);
  });
  try {
    return await Promise.race([operation, deadline]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function authorize(serviceToken: string): (request: FastifyRequest) => Promise<void> {
  const expected = `Bearer ${serviceToken}`;
  const expectedDigest = createHash("sha256").update(expected).digest();
  return async (request): Promise<void> => {
    const authorization = request.headers.authorization;
    const actualDigest = createHash("sha256")
      .update(typeof authorization === "string" ? authorization : "")
      .digest();
    if (!timingSafeEqual(actualDigest, expectedDigest)) {
      const error = new Error("unauthorized") as Error & { statusCode: number };
      error.statusCode = 401;
      throw error;
    }
  };
}
