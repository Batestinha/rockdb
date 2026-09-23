import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { z } from "zod";
import { pixelDecoderSha256, verifyPixelDecoderKnownAnswer } from "./decoder.js";

const ServiceOriginSchema = z.string().url().superRefine((value, context) => {
  const url = new URL(value);
  const loopback = ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
  const dockerServiceName = /^[a-z][a-z0-9-]{0,62}$/u.test(url.hostname);
  if (
    value !== url.origin ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !(url.protocol === "https:" || (url.protocol === "http:" && (loopback || dockerServiceName)))
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "source origin must be exact private HTTP or HTTPS",
    });
  }
});

const ConfigSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    ROCKDB_MEDIA_HTTP_HOST: z.string().min(1),
    ROCKDB_MEDIA_HTTP_PORT: z.coerce.number().int().min(1).max(65_535),
    ROCKDB_MEDIA_DATA_ROOT: z.string().min(1),
    ROCKDB_MEDIA_ROCKDEV_SOURCE_ORIGIN: ServiceOriginSchema,
    ROCKDB_MEDIA_ROCKDEV_SOURCE_TOKEN_FILE: z.string().min(1),
    ROCKDB_MEDIA_ROCKINGEST_SOURCE_ORIGIN: ServiceOriginSchema.optional(),
    ROCKDB_MEDIA_ROCKINGEST_SOURCE_TOKEN_FILE: z.string().min(1).optional(),
    ROCKDB_MEDIA_COPY_TOKEN_FILE: z.string().min(1),
    ROCKDB_SOURCE_COPY_TOKEN_FILE: z.string().min(1).optional(),
    ROCKDB_MEDIA_EXPECTED_PIXEL_DECODER_SHA256: z.string().regex(/^[a-f0-9]{64}$/u),
    ROCKDB_MEDIA_COPY_VERIFIER_ID: z
      .string()
      .regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,254}$/u),
    ROCKDB_MEDIA_MAX_OBJECT_BYTES: z.coerce.number().int().min(1_024).max(1_073_741_824),
    ROCKDB_MEDIA_MAX_PIXELS: z.coerce.number().int().min(1).max(1_000_000_000),
    ROCKDB_MEDIA_MAX_CONCURRENT_COPIES: z.coerce.number().int().min(1).max(32).default(2),
    ROCKDB_MEDIA_PROVIDER_TIMEOUT_MS: z.coerce.number().int().min(250).max(120_000).default(30_000),
  })
  .passthrough();

async function readSecret(path: string, production: boolean): Promise<string> {
  if (production && !isAbsolute(path)) {
    throw new Error("production media secret files must be absolute");
  }
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size < 32 || stat.size > 4_096) {
      throw new Error("media secret must be a bounded regular file");
    }
    if (production && (stat.mode & 0o077) !== 0) {
      throw new Error("production media secret must be private");
    }
    const value = (await handle.readFile("utf8")).trim();
    if (!/^[A-Za-z0-9._~-]{32,512}$/u.test(value)) {
      throw new Error("media secret token is invalid");
    }
    return value;
  } finally {
    await handle.close();
  }
}

export interface MediaGatewayConfig {
  httpHost: string;
  httpPort: number;
  dataRoot: string;
  rockdevSourceOrigin: string;
  rockdevSourceToken: string;
  rockingestSource?: { origin: string; token: string };
  catalogCopyToken: string;
  sourceCopyToken?: string;
  catalogCopyVerifierId: string;
  pixelDecoderSha256: string;
  maxObjectBytes: number;
  maxPixels: number;
  maxConcurrentCatalogCopies: number;
  providerTimeoutMs: number;
}

export async function loadMediaGatewayConfig(
  environment: NodeJS.ProcessEnv = process.env,
): Promise<MediaGatewayConfig> {
  const parsed = ConfigSchema.parse(environment);
  const production = parsed.NODE_ENV === "production";
  if ((parsed.ROCKDB_MEDIA_ROCKINGEST_SOURCE_ORIGIN === undefined) !== (parsed.ROCKDB_MEDIA_ROCKINGEST_SOURCE_TOKEN_FILE === undefined)) {
    throw new Error("Rockingest media provider origin and token must be commissioned together");
  }
  if (production && parsed.ROCKDB_MEDIA_ROCKINGEST_SOURCE_ORIGIN && new URL(parsed.ROCKDB_MEDIA_ROCKINGEST_SOURCE_ORIGIN).protocol !== "https:") {
    throw new Error("production Rockingest media source requires an HTTPS origin");
  }
  if (production && !isAbsolute(parsed.ROCKDB_MEDIA_DATA_ROOT)) {
    throw new Error("production catalog media root must be absolute");
  }
  if (production && parsed.ROCKDB_MEDIA_HTTP_HOST === "127.0.0.1") {
    throw new Error("production catalog media must bind to its container network");
  }
  if (
    production &&
    new URL(parsed.ROCKDB_MEDIA_ROCKDEV_SOURCE_ORIGIN).protocol !== "https:"
  ) {
    throw new Error("production Rockdev media source requires an HTTPS origin");
  }
  if (
    production &&
    (
      parsed.ROCKDB_MEDIA_MAX_OBJECT_BYTES > 67_108_864 ||
      parsed.ROCKDB_MEDIA_MAX_PIXELS > 25_000_000 ||
      parsed.ROCKDB_MEDIA_MAX_CONCURRENT_COPIES > 2
    )
  ) {
    throw new Error("production media limits exceed the reviewed 2 GiB memory budget");
  }
  if (
    production &&
    !/^rockdb-media\/sha256:[a-f0-9]{64}$/u.test(parsed.ROCKDB_MEDIA_COPY_VERIFIER_ID)
  ) {
    throw new Error("production media verifier must identify one immutable media image digest");
  }
  const [rockdevSourceToken, catalogCopyToken] = await Promise.all([
    readSecret(parsed.ROCKDB_MEDIA_ROCKDEV_SOURCE_TOKEN_FILE, production),
    readSecret(parsed.ROCKDB_MEDIA_COPY_TOKEN_FILE, production),
  ]);
  const rockingestSourceToken = parsed.ROCKDB_MEDIA_ROCKINGEST_SOURCE_TOKEN_FILE
    ? await readSecret(parsed.ROCKDB_MEDIA_ROCKINGEST_SOURCE_TOKEN_FILE, production) : undefined;
  const sourceCopyToken = parsed.ROCKDB_SOURCE_COPY_TOKEN_FILE
    ? await readSecret(parsed.ROCKDB_SOURCE_COPY_TOKEN_FILE, production) : undefined;
  const tokens=[rockdevSourceToken,catalogCopyToken,...(rockingestSourceToken?[rockingestSourceToken]:[]),...(sourceCopyToken?[sourceCopyToken]:[])];
  if (new Set(tokens).size !== tokens.length) {
    throw new Error("Rockdev source and RockDB copy tokens must be distinct");
  }
  await verifyPixelDecoderKnownAnswer();
  const digest = pixelDecoderSha256();
  if (digest !== parsed.ROCKDB_MEDIA_EXPECTED_PIXEL_DECODER_SHA256) {
    throw new Error("pixel decoder digest does not match the reviewed release");
  }
  return {
    httpHost: parsed.ROCKDB_MEDIA_HTTP_HOST,
    httpPort: parsed.ROCKDB_MEDIA_HTTP_PORT,
    dataRoot: resolve(parsed.ROCKDB_MEDIA_DATA_ROOT),
    rockdevSourceOrigin: parsed.ROCKDB_MEDIA_ROCKDEV_SOURCE_ORIGIN,
    rockdevSourceToken,
    ...(rockingestSourceToken && parsed.ROCKDB_MEDIA_ROCKINGEST_SOURCE_ORIGIN ? {
      rockingestSource: { origin: parsed.ROCKDB_MEDIA_ROCKINGEST_SOURCE_ORIGIN, token: rockingestSourceToken },
    } : {}),
    catalogCopyToken,
    ...(sourceCopyToken?{sourceCopyToken}:{}),
    catalogCopyVerifierId: parsed.ROCKDB_MEDIA_COPY_VERIFIER_ID,
    pixelDecoderSha256: digest,
    maxObjectBytes: parsed.ROCKDB_MEDIA_MAX_OBJECT_BYTES,
    maxPixels: parsed.ROCKDB_MEDIA_MAX_PIXELS,
    maxConcurrentCatalogCopies: parsed.ROCKDB_MEDIA_MAX_CONCURRENT_COPIES,
    providerTimeoutMs: parsed.ROCKDB_MEDIA_PROVIDER_TIMEOUT_MS,
  };
}
