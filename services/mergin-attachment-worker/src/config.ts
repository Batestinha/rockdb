import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, normalize } from "node:path";
import { NonEmptyIdentifierSchema } from "@topomare/contracts";
import { z } from "zod";

const ServiceTokenSchema = z.string().regex(/^[A-Za-z0-9._~-]{32,512}$/u);
const ReaderCredentialSchema = z
  .object({
    login: z.string().min(1).max(255),
    password: z.string().min(32).max(4096),
  })
  .strict();

const ExactOriginSchema = z.string().url().superRefine((value, context) => {
  const url = new URL(value);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(
    url.hostname.toLowerCase(),
  );
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "origin must use HTTPS except on an exact loopback host",
    });
  }
  if (value !== url.origin || url.username || url.password || url.search || url.hash) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "origin must be one exact credential-free origin",
    });
  }
});

const EnvironmentSchema = z
  .object({
    TOPOMARE_MERGIN_ATTACHMENT_DATABASE_URL_FILE: z.string().min(1),
    TOPOMARE_MERGIN_ATTACHMENT_MERGIN_ORIGIN: ExactOriginSchema,
    TOPOMARE_MERGIN_ATTACHMENT_PROVIDER_NAMESPACE: NonEmptyIdentifierSchema,
    TOPOMARE_MERGIN_ATTACHMENT_READER_CREDENTIAL_FILE: z.string().min(1),
    TOPOMARE_MERGIN_ATTACHMENT_GATEWAY_ORIGIN: ExactOriginSchema,
    TOPOMARE_MERGIN_ATTACHMENT_SOURCE_GATEWAY_TOKEN_FILE: z.string().min(1),
    TOPOMARE_MERGIN_ATTACHMENT_PROMOTION_GATEWAY_TOKEN_FILE: z.string().min(1),
    TOPOMARE_MERGIN_ATTACHMENT_WORKER_INSTANCE_ID: z
      .string()
      .regex(/^[a-z0-9][a-z0-9._-]{0,127}$/u),
    TOPOMARE_MERGIN_ATTACHMENT_POLL_MS: z.coerce
      .number().int().min(250).max(60_000).default(5_000),
    TOPOMARE_MERGIN_ATTACHMENT_LEASE_SECONDS: z.coerce
      .number().int().min(30).max(900).default(300),
    TOPOMARE_MERGIN_ATTACHMENT_REQUEST_TIMEOUT_MS: z.coerce
      .number().int().min(250).max(30_000).default(10_000),
    TOPOMARE_MERGIN_ATTACHMENT_METADATA_MAX_BYTES: z.coerce
      .number().int().min(256).max(33_554_432).default(8_388_608),
    TOPOMARE_MERGIN_ATTACHMENT_MAX_BYTES: z.coerce
      .number().int().min(256).max(25_000_000).default(25_000_000),
    TOPOMARE_MERGIN_ATTACHMENT_MAX_PIXELS: z.coerce
      .number().int().min(1).max(20_000_000).default(20_000_000),
  })
  .strict();

interface PrivateFileValue {
  value: string;
  identity: string;
}

export interface MerginAttachmentWorkerConfig {
  databaseUrl: string;
  merginOrigin: string;
  providerNamespace: string;
  readCredential: () => Promise<{ login: string; password: string }>;
  gatewayOrigin: string;
  sourceGatewayToken: string;
  promotionGatewayToken: string;
  workerInstanceId: string;
  pollMilliseconds: number;
  leaseSeconds: number;
  requestTimeoutMilliseconds: number;
  metadataMaxBytes: number;
  attachmentMaxBytes: number;
  maximumPixels: number;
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
      (stat.mode & 0o7777) !== 0o600 ||
      (currentUid !== undefined && stat.uid !== currentUid)
    ) {
      throw new Error("invalid private file");
    }
    const raw = await handle.readFile({ encoding: "utf8" });
    const after = await handle.stat();
    if (
      after.dev !== stat.dev ||
      after.ino !== stat.ino ||
      after.size !== stat.size ||
      after.mode !== stat.mode ||
      after.uid !== stat.uid ||
      after.mtimeMs !== stat.mtimeMs ||
      after.ctimeMs !== stat.ctimeMs
    ) {
      throw new Error("private file changed while it was read");
    }
    const value = raw.endsWith("\n") ? raw.slice(0, -1) : raw;
    if (!value || /[\0\r\n]/u.test(value)) throw new Error("invalid private file");
    return { value, identity: `${stat.dev}:${stat.ino}` };
  } catch {
    throw new Error("Mergin attachment private configuration could not be read");
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

export async function loadMerginAttachmentWorkerConfig(
  environment: NodeJS.ProcessEnv = process.env,
): Promise<MerginAttachmentWorkerConfig> {
  const parsed = EnvironmentSchema.parse({
    TOPOMARE_MERGIN_ATTACHMENT_DATABASE_URL_FILE:
      environment.TOPOMARE_MERGIN_ATTACHMENT_DATABASE_URL_FILE,
    TOPOMARE_MERGIN_ATTACHMENT_MERGIN_ORIGIN:
      environment.TOPOMARE_MERGIN_ATTACHMENT_MERGIN_ORIGIN,
    TOPOMARE_MERGIN_ATTACHMENT_PROVIDER_NAMESPACE:
      environment.TOPOMARE_MERGIN_ATTACHMENT_PROVIDER_NAMESPACE,
    TOPOMARE_MERGIN_ATTACHMENT_READER_CREDENTIAL_FILE:
      environment.TOPOMARE_MERGIN_ATTACHMENT_READER_CREDENTIAL_FILE,
    TOPOMARE_MERGIN_ATTACHMENT_GATEWAY_ORIGIN:
      environment.TOPOMARE_MERGIN_ATTACHMENT_GATEWAY_ORIGIN,
    TOPOMARE_MERGIN_ATTACHMENT_SOURCE_GATEWAY_TOKEN_FILE:
      environment.TOPOMARE_MERGIN_ATTACHMENT_SOURCE_GATEWAY_TOKEN_FILE,
    TOPOMARE_MERGIN_ATTACHMENT_PROMOTION_GATEWAY_TOKEN_FILE:
      environment.TOPOMARE_MERGIN_ATTACHMENT_PROMOTION_GATEWAY_TOKEN_FILE,
    TOPOMARE_MERGIN_ATTACHMENT_WORKER_INSTANCE_ID:
      environment.TOPOMARE_MERGIN_ATTACHMENT_WORKER_INSTANCE_ID,
    TOPOMARE_MERGIN_ATTACHMENT_POLL_MS:
      environment.TOPOMARE_MERGIN_ATTACHMENT_POLL_MS,
    TOPOMARE_MERGIN_ATTACHMENT_LEASE_SECONDS:
      environment.TOPOMARE_MERGIN_ATTACHMENT_LEASE_SECONDS,
    TOPOMARE_MERGIN_ATTACHMENT_REQUEST_TIMEOUT_MS:
      environment.TOPOMARE_MERGIN_ATTACHMENT_REQUEST_TIMEOUT_MS,
    TOPOMARE_MERGIN_ATTACHMENT_METADATA_MAX_BYTES:
      environment.TOPOMARE_MERGIN_ATTACHMENT_METADATA_MAX_BYTES,
    TOPOMARE_MERGIN_ATTACHMENT_MAX_BYTES:
      environment.TOPOMARE_MERGIN_ATTACHMENT_MAX_BYTES,
    TOPOMARE_MERGIN_ATTACHMENT_MAX_PIXELS:
      environment.TOPOMARE_MERGIN_ATTACHMENT_MAX_PIXELS,
  });

  const [databaseFile, credentialFile, sourceTokenFile, promotionTokenFile] = await Promise.all([
    readPrivateFile(parsed.TOPOMARE_MERGIN_ATTACHMENT_DATABASE_URL_FILE, 4_096),
    readPrivateFile(parsed.TOPOMARE_MERGIN_ATTACHMENT_READER_CREDENTIAL_FILE, 16_384),
    readPrivateFile(parsed.TOPOMARE_MERGIN_ATTACHMENT_SOURCE_GATEWAY_TOKEN_FILE, 1_024),
    readPrivateFile(parsed.TOPOMARE_MERGIN_ATTACHMENT_PROMOTION_GATEWAY_TOKEN_FILE, 1_024),
  ]);
  if (new Set([
    databaseFile.identity,
    credentialFile.identity,
    sourceTokenFile.identity,
    promotionTokenFile.identity,
  ]).size !== 4) {
    throw new Error("Mergin attachment private configuration files must be distinct");
  }

  let database: URL;
  try {
    database = new URL(databaseFile.value);
  } catch {
    throw new Error("Mergin attachment database URL is invalid");
  }
  if (
    database.protocol !== "postgresql:" ||
    database.username !== "topomare_mergin_attachment_worker" ||
    !/^[A-Za-z0-9._~-]{32,255}$/u.test(database.password) ||
    database.hostname !== "database" ||
    database.port !== "5432" ||
    database.pathname !== "/topomare" ||
    database.search ||
    database.hash ||
    database.searchParams.size !== 0
  ) {
    throw new Error(
      "Mergin attachment database URL must use only the dedicated worker login on the exact internal database endpoint",
    );
  }

  let credential: z.infer<typeof ReaderCredentialSchema>;
  try {
    credential = ReaderCredentialSchema.parse(JSON.parse(credentialFile.value) as unknown);
  } catch {
    throw new Error("Mergin attachment reader credential is invalid");
  }
  const sourceGatewayToken = ServiceTokenSchema.parse(sourceTokenFile.value);
  const promotionGatewayToken = ServiceTokenSchema.parse(promotionTokenFile.value);
  if (
    new Set([
      database.password,
      credential.login,
      credential.password,
      sourceGatewayToken,
      promotionGatewayToken,
    ]).size !== 5
  ) {
    throw new Error("Mergin attachment database, reader, and gateway credentials must differ");
  }
  if (
    parsed.TOPOMARE_MERGIN_ATTACHMENT_MERGIN_ORIGIN ===
    parsed.TOPOMARE_MERGIN_ATTACHMENT_GATEWAY_ORIGIN
  ) {
    throw new Error("Mergin and source-image gateway origins must be distinct");
  }
  if (
    // Worst-case recovery performs source-receipt reconciliation; CE config,
    // login, current, vN, version-detail, vN-1, and raw reads; source PUT; and
    // protected promotion: ten independently bounded HTTP operations.
    parsed.TOPOMARE_MERGIN_ATTACHMENT_LEASE_SECONDS * 1_000 <
      parsed.TOPOMARE_MERGIN_ATTACHMENT_REQUEST_TIMEOUT_MS * 10 + 30_000
  ) {
    throw new Error(
      "Mergin attachment lease must cover the bounded historical and gateway sequence plus 30 seconds",
    );
  }

  const credentialIdentity = credentialFile.identity;
  return {
    databaseUrl: database.toString(),
    merginOrigin: parsed.TOPOMARE_MERGIN_ATTACHMENT_MERGIN_ORIGIN,
    providerNamespace: parsed.TOPOMARE_MERGIN_ATTACHMENT_PROVIDER_NAMESPACE,
    readCredential: async () => {
      const current = await readPrivateFile(
        parsed.TOPOMARE_MERGIN_ATTACHMENT_READER_CREDENTIAL_FILE,
        16_384,
      );
      if (current.identity !== credentialIdentity) {
        throw new Error("Mergin attachment reader credential changed during this process");
      }
      try {
        const rotated = ReaderCredentialSchema.parse(JSON.parse(current.value) as unknown);
        if (new Set([
          database.password,
          rotated.login,
          rotated.password,
          sourceGatewayToken,
          promotionGatewayToken,
        ]).size !== 5) {
          throw new Error("credential reuse");
        }
        return rotated;
      } catch {
        throw new Error("Mergin attachment reader credential is invalid");
      }
    },
    gatewayOrigin: parsed.TOPOMARE_MERGIN_ATTACHMENT_GATEWAY_ORIGIN,
    sourceGatewayToken,
    promotionGatewayToken,
    workerInstanceId: parsed.TOPOMARE_MERGIN_ATTACHMENT_WORKER_INSTANCE_ID,
    pollMilliseconds: parsed.TOPOMARE_MERGIN_ATTACHMENT_POLL_MS,
    leaseSeconds: parsed.TOPOMARE_MERGIN_ATTACHMENT_LEASE_SECONDS,
    requestTimeoutMilliseconds:
      parsed.TOPOMARE_MERGIN_ATTACHMENT_REQUEST_TIMEOUT_MS,
    metadataMaxBytes: parsed.TOPOMARE_MERGIN_ATTACHMENT_METADATA_MAX_BYTES,
    attachmentMaxBytes: parsed.TOPOMARE_MERGIN_ATTACHMENT_MAX_BYTES,
    maximumPixels: parsed.TOPOMARE_MERGIN_ATTACHMENT_MAX_PIXELS,
  };
}
