import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, normalize } from "node:path";
import { z } from "zod";

const ServiceTokenSchema = z.string().regex(/^[A-Za-z0-9._~-]{32,512}$/u);
const DatabasePasswordSchema = z.string().regex(/^[A-Za-z0-9._~-]{32,255}$/u);
const InternalOriginSchema = z.string().url().superRefine((value, context) => {
  const url = new URL(value);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname.toLowerCase());
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "gateway origin must use HTTPS except on an exact loopback host",
    });
  }
  if (value !== url.origin || url.username || url.password || url.search || url.hash) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "gateway origin must be one exact credential-free origin",
    });
  }
});

const EnvironmentSchema = z
  .object({
    TOPOMARE_MEDIA_RETENTION_DATABASE_URL_FILE: z.string().min(1),
    TOPOMARE_MEDIA_RETENTION_GATEWAY_ORIGIN: InternalOriginSchema,
    TOPOMARE_MEDIA_RETENTION_GATEWAY_TOKEN_FILE: z.string().min(1),
    TOPOMARE_MEDIA_RETENTION_POLL_MILLISECONDS: z.coerce
      .number().int().min(250).max(60_000).default(5_000),
    TOPOMARE_MEDIA_RETENTION_LEASE_SECONDS: z.coerce
      .number().int().min(30).max(900).default(300),
    TOPOMARE_MEDIA_RETENTION_GATEWAY_TIMEOUT_MILLISECONDS: z.coerce
      .number().int().min(250).max(30_000).default(10_000),
  })
  .strict();

export interface MediaRetentionWorkerConfig {
  databaseUrl: string;
  gatewayOrigin: string;
  gatewayToken: string;
  pollMilliseconds: number;
  leaseSeconds: number;
  gatewayTimeoutMilliseconds: number;
}

interface PrivateFileValue {
  value: string;
  identity: string;
}

async function readPrivateFile(path: string, maximumBytes: number): Promise<PrivateFileValue> {
  let handle;
  try {
    if (!isAbsolute(path) || normalize(path) !== path) throw new Error("invalid private path");
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = await handle.stat();
    const currentUid = process.getuid?.();
    if (
      !stat.isFile() ||
      stat.size <= 0 ||
      stat.size > maximumBytes ||
      (stat.mode & 0o077) !== 0 ||
      (currentUid !== undefined && stat.uid !== currentUid)
    ) {
      throw new Error("invalid private file");
    }
    const raw = await handle.readFile({ encoding: "utf8" });
    const value = raw.endsWith("\n") ? raw.slice(0, -1) : raw;
    if (!value || /[\0\r\n]/u.test(value)) throw new Error("invalid private file");
    return { value, identity: `${stat.dev}:${stat.ino}` };
  } catch {
    throw new Error("media retention private configuration could not be read");
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

export async function loadMediaRetentionWorkerConfig(
  environment: NodeJS.ProcessEnv = process.env,
): Promise<MediaRetentionWorkerConfig> {
  const parsed = EnvironmentSchema.parse({
    TOPOMARE_MEDIA_RETENTION_DATABASE_URL_FILE:
      environment.TOPOMARE_MEDIA_RETENTION_DATABASE_URL_FILE,
    TOPOMARE_MEDIA_RETENTION_GATEWAY_ORIGIN:
      environment.TOPOMARE_MEDIA_RETENTION_GATEWAY_ORIGIN,
    TOPOMARE_MEDIA_RETENTION_GATEWAY_TOKEN_FILE:
      environment.TOPOMARE_MEDIA_RETENTION_GATEWAY_TOKEN_FILE,
    TOPOMARE_MEDIA_RETENTION_POLL_MILLISECONDS:
      environment.TOPOMARE_MEDIA_RETENTION_POLL_MILLISECONDS,
    TOPOMARE_MEDIA_RETENTION_LEASE_SECONDS:
      environment.TOPOMARE_MEDIA_RETENTION_LEASE_SECONDS,
    TOPOMARE_MEDIA_RETENTION_GATEWAY_TIMEOUT_MILLISECONDS:
      environment.TOPOMARE_MEDIA_RETENTION_GATEWAY_TIMEOUT_MILLISECONDS,
  });
  const [databaseUrlFile, gatewayTokenFile] = await Promise.all([
    readPrivateFile(parsed.TOPOMARE_MEDIA_RETENTION_DATABASE_URL_FILE, 4_096),
    readPrivateFile(parsed.TOPOMARE_MEDIA_RETENTION_GATEWAY_TOKEN_FILE, 1_024),
  ]);
  if (databaseUrlFile.identity === gatewayTokenFile.identity) {
    throw new Error("media retention private configuration files must be distinct");
  }
  const databaseUrlText = databaseUrlFile.value;
  const gatewayToken = ServiceTokenSchema.parse(gatewayTokenFile.value);
  let databaseUrl: URL;
  try {
    databaseUrl = new URL(databaseUrlText);
  } catch {
    throw new Error("media retention database URL is invalid");
  }
  if (
    databaseUrl.protocol !== "postgresql:" ||
    databaseUrl.username !== "topomare_media_retention_worker" ||
    !DatabasePasswordSchema.safeParse(databaseUrl.password).success ||
    databaseUrl.hostname !== "database" ||
    databaseUrl.port !== "5432" ||
    databaseUrl.pathname !== "/topomare" ||
    databaseUrl.search ||
    databaseUrl.hash ||
    databaseUrl.searchParams.size !== 0
  ) {
    throw new Error(
      "media retention database URL must use only the dedicated worker login on the exact internal database endpoint",
    );
  }
  if (databaseUrl.password === gatewayToken) {
    throw new Error("media retention database and gateway credentials must differ");
  }
  if (
    parsed.TOPOMARE_MEDIA_RETENTION_LEASE_SECONDS * 1_000 <
      parsed.TOPOMARE_MEDIA_RETENTION_GATEWAY_TIMEOUT_MILLISECONDS + 30_000
  ) {
    throw new Error("media retention lease must exceed the gateway timeout by 30 seconds");
  }
  return {
    databaseUrl: databaseUrl.toString(),
    gatewayOrigin: parsed.TOPOMARE_MEDIA_RETENTION_GATEWAY_ORIGIN,
    gatewayToken,
    pollMilliseconds: parsed.TOPOMARE_MEDIA_RETENTION_POLL_MILLISECONDS,
    leaseSeconds: parsed.TOPOMARE_MEDIA_RETENTION_LEASE_SECONDS,
    gatewayTimeoutMilliseconds:
      parsed.TOPOMARE_MEDIA_RETENTION_GATEWAY_TIMEOUT_MILLISECONDS,
  };
}
