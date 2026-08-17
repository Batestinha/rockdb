import { constants } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { z } from "zod";

const MAXIMUM_SECRET_BYTES = 16 * 1024;

const EnvironmentSchema = z
  .object({
    TOPOMARE_DRAWPILE_WORKER_DATABASE_URL_FILE: z.string().min(1).refine(isAbsolute),
    TOPOMARE_DRAWPILE_COMMAND_AGENT_ORIGIN: z.string().url(),
    TOPOMARE_DRAWPILE_COMMAND_AGENT_TOKEN_FILE: z.string().min(1).refine(isAbsolute),
    TOPOMARE_DRAWPILE_MEDIA_GATEWAY_ORIGIN: z.string().url(),
    TOPOMARE_DRAWPILE_MEDIA_READ_ORIGIN: z.string().url(),
    TOPOMARE_DRAWPILE_MEDIA_GATEWAY_TOKEN_FILE: z.string().min(1).refine(isAbsolute),
    TOPOMARE_DRAWPILE_WORKER_INSTANCE_ID: z
      .string()
      .regex(/^[a-z0-9][a-z0-9._-]{0,127}$/u),
    TOPOMARE_DRAWPILE_POLL_INTERVAL_MS: z.coerce
      .number()
      .int()
      .min(1_000)
      .max(300_000)
      .default(5_000),
    TOPOMARE_DRAWPILE_RECOVERY_AFTER_SECONDS: z.coerce
      .number()
      .int()
      .min(30)
      .max(86_400)
      .default(300),
    TOPOMARE_DRAWPILE_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(8),
    TOPOMARE_DRAWPILE_RETRY_BASE_SECONDS: z.coerce
      .number()
      .int()
      .min(1)
      .max(86_400)
      .default(15),
    TOPOMARE_DRAWPILE_RETRY_MAX_SECONDS: z.coerce
      .number()
      .int()
      .min(1)
      .max(604_800)
      .default(3_600),
    TOPOMARE_DRAWPILE_REQUEST_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(250)
      .max(60_000)
      .default(15_000),
    TOPOMARE_DRAWPILE_MINIMUM_READ_AUTHORIZATION_LIFETIME_MS: z.coerce
      .number()
      .int()
      .min(5_000)
      .max(300_000)
      .default(30_000),
  })
  .strict();

export interface DrawpileOutboxWorkerConfig {
  databaseUrl: string;
  commandAgentOrigin: string;
  commandAgentToken: string;
  mediaGatewayOrigin: string;
  mediaReadOrigin: string;
  mediaGatewayToken: string;
  workerInstanceId: string;
  pollIntervalMs: number;
  recoveryAfterSeconds: number;
  maxAttempts: number;
  retryBaseSeconds: number;
  retryMaxSeconds: number;
  requestTimeoutMs: number;
  minimumReadAuthorizationLifetimeMs: number;
}

export async function loadDrawpileOutboxWorkerConfig(
  environment: NodeJS.ProcessEnv = process.env,
): Promise<DrawpileOutboxWorkerConfig> {
  if (typeof process.getuid !== "function") {
    throw new Error("Drawpile worker requires a POSIX runtime identity");
  }
  const expectedSecretUid = process.getuid();
  const parsed = EnvironmentSchema.parse({
    TOPOMARE_DRAWPILE_WORKER_DATABASE_URL_FILE:
      environment.TOPOMARE_DRAWPILE_WORKER_DATABASE_URL_FILE,
    TOPOMARE_DRAWPILE_COMMAND_AGENT_ORIGIN:
      environment.TOPOMARE_DRAWPILE_COMMAND_AGENT_ORIGIN,
    TOPOMARE_DRAWPILE_COMMAND_AGENT_TOKEN_FILE:
      environment.TOPOMARE_DRAWPILE_COMMAND_AGENT_TOKEN_FILE,
    TOPOMARE_DRAWPILE_MEDIA_GATEWAY_ORIGIN:
      environment.TOPOMARE_DRAWPILE_MEDIA_GATEWAY_ORIGIN,
    TOPOMARE_DRAWPILE_MEDIA_READ_ORIGIN:
      environment.TOPOMARE_DRAWPILE_MEDIA_READ_ORIGIN,
    TOPOMARE_DRAWPILE_MEDIA_GATEWAY_TOKEN_FILE:
      environment.TOPOMARE_DRAWPILE_MEDIA_GATEWAY_TOKEN_FILE,
    TOPOMARE_DRAWPILE_WORKER_INSTANCE_ID:
      environment.TOPOMARE_DRAWPILE_WORKER_INSTANCE_ID,
    TOPOMARE_DRAWPILE_POLL_INTERVAL_MS: environment.TOPOMARE_DRAWPILE_POLL_INTERVAL_MS,
    TOPOMARE_DRAWPILE_RECOVERY_AFTER_SECONDS:
      environment.TOPOMARE_DRAWPILE_RECOVERY_AFTER_SECONDS,
    TOPOMARE_DRAWPILE_MAX_ATTEMPTS: environment.TOPOMARE_DRAWPILE_MAX_ATTEMPTS,
    TOPOMARE_DRAWPILE_RETRY_BASE_SECONDS:
      environment.TOPOMARE_DRAWPILE_RETRY_BASE_SECONDS,
    TOPOMARE_DRAWPILE_RETRY_MAX_SECONDS:
      environment.TOPOMARE_DRAWPILE_RETRY_MAX_SECONDS,
    TOPOMARE_DRAWPILE_REQUEST_TIMEOUT_MS:
      environment.TOPOMARE_DRAWPILE_REQUEST_TIMEOUT_MS,
    TOPOMARE_DRAWPILE_MINIMUM_READ_AUTHORIZATION_LIFETIME_MS:
      environment.TOPOMARE_DRAWPILE_MINIMUM_READ_AUTHORIZATION_LIFETIME_MS,
  });
  if (
    parsed.TOPOMARE_DRAWPILE_RETRY_BASE_SECONDS >
    parsed.TOPOMARE_DRAWPILE_RETRY_MAX_SECONDS
  ) {
    throw new Error("Drawpile retry base cannot exceed retry maximum");
  }
  if (
    parsed.TOPOMARE_DRAWPILE_RECOVERY_AFTER_SECONDS * 1_000 <
    parsed.TOPOMARE_DRAWPILE_REQUEST_TIMEOUT_MS + 15_000
  ) {
    throw new Error("Drawpile recovery interval must exceed the request lease margin");
  }
  if (
    parsed.TOPOMARE_DRAWPILE_MINIMUM_READ_AUTHORIZATION_LIFETIME_MS <
    parsed.TOPOMARE_DRAWPILE_REQUEST_TIMEOUT_MS + 5_000
  ) {
    throw new Error("Drawpile read authorization must outlive the request timeout");
  }
  if (
    new Set([
      parsed.TOPOMARE_DRAWPILE_WORKER_DATABASE_URL_FILE,
      parsed.TOPOMARE_DRAWPILE_COMMAND_AGENT_TOKEN_FILE,
      parsed.TOPOMARE_DRAWPILE_MEDIA_GATEWAY_TOKEN_FILE,
    ]).size !== 3
  ) {
    throw new Error("Drawpile worker credential files must be distinct");
  }

  const databaseUrl = await readSecret(
    parsed.TOPOMARE_DRAWPILE_WORKER_DATABASE_URL_FILE,
    "database URL",
    expectedSecretUid,
  );
  let database: URL;
  try {
    database = new URL(databaseUrl);
  } catch {
    throw new Error("Drawpile worker database URL is invalid");
  }
  let databasePassword: string;
  try {
    databasePassword = decodeURIComponent(database.password);
  } catch {
    throw new Error("Drawpile worker database URL has invalid credential encoding");
  }
  if (
    !["postgres:", "postgresql:"].includes(database.protocol) ||
    database.username !== "topomare_drawpile_worker" ||
    !/^[A-Za-z0-9._~-]{32,255}$/u.test(database.password) ||
    databasePassword !== database.password ||
    !database.hostname ||
    database.pathname !== "/topomare" ||
    database.search ||
    database.hash ||
    database.toString() !== databaseUrl
  ) {
    throw new Error("Drawpile worker database URL is not the exact runtime credential shape");
  }

  const commandAgentOrigin = productionHttpsOrigin(
    parsed.TOPOMARE_DRAWPILE_COMMAND_AGENT_ORIGIN,
    "Drawpile command-agent origin",
  );
  const mediaGatewayOrigin = productionHttpsOrigin(
    parsed.TOPOMARE_DRAWPILE_MEDIA_GATEWAY_ORIGIN,
    "Drawpile media-gateway origin",
  );
  const mediaReadOrigin = productionHttpsOrigin(
    parsed.TOPOMARE_DRAWPILE_MEDIA_READ_ORIGIN,
    "Drawpile media-read origin",
  );
  if (new Set([commandAgentOrigin, mediaGatewayOrigin, mediaReadOrigin]).size !== 3) {
    throw new Error("Drawpile command-agent and media origins must be distinct");
  }
  const commandAgentToken = await readServiceToken(
    parsed.TOPOMARE_DRAWPILE_COMMAND_AGENT_TOKEN_FILE,
    "Drawpile command-agent token",
    expectedSecretUid,
  );
  const mediaGatewayToken = await readServiceToken(
    parsed.TOPOMARE_DRAWPILE_MEDIA_GATEWAY_TOKEN_FILE,
    "Drawpile media-gateway token",
    expectedSecretUid,
  );
  if (
    commandAgentToken === mediaGatewayToken ||
    commandAgentToken === databasePassword ||
    mediaGatewayToken === databasePassword
  ) {
    throw new Error("Drawpile command-agent, media, and database credentials must be distinct");
  }

  return {
    databaseUrl,
    commandAgentOrigin,
    commandAgentToken,
    mediaGatewayOrigin,
    mediaReadOrigin,
    mediaGatewayToken,
    workerInstanceId: parsed.TOPOMARE_DRAWPILE_WORKER_INSTANCE_ID,
    pollIntervalMs: parsed.TOPOMARE_DRAWPILE_POLL_INTERVAL_MS,
    recoveryAfterSeconds: parsed.TOPOMARE_DRAWPILE_RECOVERY_AFTER_SECONDS,
    maxAttempts: parsed.TOPOMARE_DRAWPILE_MAX_ATTEMPTS,
    retryBaseSeconds: parsed.TOPOMARE_DRAWPILE_RETRY_BASE_SECONDS,
    retryMaxSeconds: parsed.TOPOMARE_DRAWPILE_RETRY_MAX_SECONDS,
    requestTimeoutMs: parsed.TOPOMARE_DRAWPILE_REQUEST_TIMEOUT_MS,
    minimumReadAuthorizationLifetimeMs:
      parsed.TOPOMARE_DRAWPILE_MINIMUM_READ_AUTHORIZATION_LIFETIME_MS,
  };
}

function productionHttpsOrigin(value: string, label: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${label} is invalid`);
  }
  const reserved =
    url.hostname.endsWith(".invalid") ||
    url.hostname.endsWith(".test") ||
    url.hostname.endsWith(".example") ||
    url.hostname === "example.com" ||
    url.hostname.endsWith(".example.com");
  if (
    url.protocol !== "https:" ||
    url.origin !== value ||
    url.pathname !== "/" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    reserved
  ) {
    throw new Error(`${label} must be one canonical non-reserved HTTPS origin`);
  }
  return value;
}

async function readServiceToken(
  path: string,
  label: string,
  expectedUid: number,
): Promise<string> {
  const value = await readSecret(path, label, expectedUid);
  if (value.length < 32 || value.length > 4_096 || value !== value.trim()) {
    throw new Error(`${label} is invalid`);
  }
  return value;
}

async function readSecret(
  path: string,
  label: string,
  expectedUid: number,
): Promise<string> {
  let file: FileHandle;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    throw new Error(`${label} file is unavailable`);
  }
  let bytes: Buffer;
  try {
    const before = await file.stat({ bigint: true });
    const privateMode = Number(before.mode & 0o7777n);
    if (
      !before.isFile() ||
      before.uid !== BigInt(expectedUid) ||
      (privateMode !== 0o400 && privateMode !== 0o600) ||
      before.size < 1n ||
      before.size > BigInt(MAXIMUM_SECRET_BYTES)
    ) {
      throw new Error(`${label} file ownership, mode, type, or size is invalid`);
    }
    bytes = Buffer.alloc(Number(before.size) + 1);
    let bytesRead = 0;
    while (bytesRead < bytes.byteLength) {
      const result = await file.read(bytes, bytesRead, bytes.byteLength - bytesRead, bytesRead);
      if (result.bytesRead === 0) break;
      bytesRead += result.bytesRead;
    }
    const after = await file.stat({ bigint: true });
    if (
      bytesRead !== Number(before.size) ||
      before.dev !== after.dev ||
      before.ino !== after.ino ||
      before.size !== after.size ||
      before.mode !== after.mode ||
      before.uid !== after.uid ||
      before.mtimeNs !== after.mtimeNs ||
      before.ctimeNs !== after.ctimeNs
    ) {
      throw new Error(`${label} file changed while it was read`);
    }
    bytes = bytes.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
  let decoded: string;
  try {
    decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error(`${label} file is not valid UTF-8`);
  }
  const value = decoded.endsWith("\n") ? decoded.slice(0, -1) : decoded;
  if (!value || value !== value.trim() || /[\r\n\0]/u.test(value)) {
    throw new Error(`${label} file must contain one non-empty line`);
  }
  return value;
}
