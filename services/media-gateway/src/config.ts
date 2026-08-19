import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { z } from "zod";
import { pixelDecoderSha256, verifyPixelDecoderKnownAnswer } from "./decoder.js";

const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/u);
const ServiceTokenSchema = z.string().regex(/^[A-Za-z0-9._~-]{32,512}$/u);
const VerifierIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,254}$/u);

const OriginSchema = z.string().url().superRefine((value, context) => {
  const url = new URL(value);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname.toLowerCase());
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
    TOPOMARE_MEDIA_GATEWAY_HTTP_HOST: z.string().min(1).default("127.0.0.1"),
    TOPOMARE_MEDIA_GATEWAY_HTTP_PORT: z.coerce.number().int().min(1).max(65_535).default(59090),
    TOPOMARE_MEDIA_GATEWAY_PUBLIC_ORIGIN: OriginSchema,
    TOPOMARE_MEDIA_GATEWAY_ROCKDEV_ORIGIN: OriginSchema,
    TOPOMARE_MEDIA_GATEWAY_DATA_ROOT: z.string().min(1),
    TOPOMARE_MEDIA_GATEWAY_SERVICE_TOKEN_FILE: z.string().min(1),
    TOPOMARE_MEDIA_GATEWAY_RETENTION_SERVICE_TOKEN_FILE: z.string().min(1),
    TOPOMARE_MEDIA_GATEWAY_MERGIN_IMPORT_TOKEN_FILE: z.string().min(1),
    TOPOMARE_MEDIA_GATEWAY_MERGIN_PROTECTED_PROMOTION_TOKEN_FILE: z.string().min(1),
    TOPOMARE_MEDIA_GATEWAY_DRAWPILE_EXPORT_WRITE_TOKEN_FILE: z.string().min(1),
    TOPOMARE_MEDIA_GATEWAY_CATALOG_SOURCE_READ_TOKEN_FILE: z.string().min(1),
    TOPOMARE_MEDIA_GATEWAY_CATALOG_COPY_TOKEN_FILE: z.string().min(1),
    TOPOMARE_MEDIA_GATEWAY_CATALOG_COPY_VERIFIER_ID: VerifierIdSchema,
    TOPOMARE_MEDIA_GATEWAY_CAPABILITY_HMAC_KEY_FILE: z.string().min(1),
    TOPOMARE_MEDIA_GATEWAY_EXPECTED_PIXEL_DECODER_SHA256: Sha256Schema,
    TOPOMARE_MEDIA_GATEWAY_MAX_UPLOAD_BYTES: z.coerce
      .number()
      .int()
      .min(1_024)
      .max(250_000_000)
      .default(25_000_000),
    TOPOMARE_MEDIA_GATEWAY_MAX_PIXELS: z.coerce
      .number()
      .int()
      .min(1)
      .max(100_000_000)
      .default(20_000_000),
    TOPOMARE_MEDIA_GATEWAY_MAX_UPLOAD_AUTH_SECONDS: z.coerce
      .number()
      .int()
      .min(60)
      .max(3_600)
      .default(900),
    TOPOMARE_MEDIA_GATEWAY_READ_AUTH_SECONDS: z.coerce
      .number()
      .int()
      .min(30)
      .max(900)
      .default(300),
    TOPOMARE_MEDIA_GATEWAY_MAX_CONCURRENT_FINALIZATIONS: z.coerce
      .number()
      .int()
      .min(1)
      .max(16)
      .default(2),
    TOPOMARE_MEDIA_GATEWAY_MAX_CONCURRENT_UPLOADS: z.coerce
      .number()
      .int()
      .min(1)
      .max(32)
      .default(4),
    TOPOMARE_MEDIA_GATEWAY_MAX_CONCURRENT_READS: z.coerce
      .number()
      .int()
      .min(1)
      .max(64)
      .default(8),
    TOPOMARE_MEDIA_GATEWAY_MAX_CONCURRENT_SOURCE_WRITES: z.coerce
      .number()
      .int()
      .min(1)
      .max(16)
      .default(2),
    TOPOMARE_MEDIA_GATEWAY_MAX_CONCURRENT_SOURCE_READS: z.coerce
      .number()
      .int()
      .min(1)
      .max(32)
      .default(4),
    TOPOMARE_MEDIA_GATEWAY_MAX_CONCURRENT_CATALOG_COPIES: z.coerce
      .number()
      .int()
      .min(1)
      .max(16)
      .default(2),
  })
  .strict();

export interface MediaGatewayConfig {
  httpHost: string;
  httpPort: number;
  publicOrigin: string;
  rockdevOrigin: string;
  dataRoot: string;
  serviceToken: string;
  retentionServiceToken: string;
  merginImportToken: string;
  merginProtectedPromotionToken: string;
  drawpileExportWriteToken: string;
  catalogSourceReadToken: string;
  catalogCopyToken: string;
  catalogCopyVerifierId: string;
  capabilityHmacKey: Buffer;
  pixelDecoderSha256: string;
  maxUploadBytes: number;
  maxPixels: number;
  maxUploadAuthorizationSeconds: number;
  readAuthorizationSeconds: number;
  maxConcurrentFinalizations: number;
  maxConcurrentUploads: number;
  maxConcurrentReads: number;
  maxConcurrentSourceWrites: number;
  maxConcurrentSourceReads: number;
  maxConcurrentCatalogCopies: number;
}

async function readPrivateFile(path: string, maximumBytes: number): Promise<string> {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size <= 0 || stat.size > maximumBytes || (stat.mode & 0o077) !== 0) {
      throw new Error("invalid private file");
    }
    const value = await handle.readFile({ encoding: "utf8" });
    if (/\0/u.test(value)) throw new Error("invalid private file");
    return value.endsWith("\r\n")
      ? value.slice(0, -2)
      : value.endsWith("\n")
        ? value.slice(0, -1)
        : value;
  } catch {
    throw new Error("media gateway private configuration could not be read");
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

export async function loadMediaGatewayConfig(
  environment: NodeJS.ProcessEnv = process.env,
): Promise<MediaGatewayConfig> {
  const parsed = EnvironmentSchema.parse({
    TOPOMARE_MEDIA_GATEWAY_HTTP_HOST: environment.TOPOMARE_MEDIA_GATEWAY_HTTP_HOST,
    TOPOMARE_MEDIA_GATEWAY_HTTP_PORT: environment.TOPOMARE_MEDIA_GATEWAY_HTTP_PORT,
    TOPOMARE_MEDIA_GATEWAY_PUBLIC_ORIGIN: environment.TOPOMARE_MEDIA_GATEWAY_PUBLIC_ORIGIN,
    TOPOMARE_MEDIA_GATEWAY_ROCKDEV_ORIGIN: environment.TOPOMARE_MEDIA_GATEWAY_ROCKDEV_ORIGIN,
    TOPOMARE_MEDIA_GATEWAY_DATA_ROOT: environment.TOPOMARE_MEDIA_GATEWAY_DATA_ROOT,
    TOPOMARE_MEDIA_GATEWAY_SERVICE_TOKEN_FILE:
      environment.TOPOMARE_MEDIA_GATEWAY_SERVICE_TOKEN_FILE,
    TOPOMARE_MEDIA_GATEWAY_RETENTION_SERVICE_TOKEN_FILE:
      environment.TOPOMARE_MEDIA_GATEWAY_RETENTION_SERVICE_TOKEN_FILE,
    TOPOMARE_MEDIA_GATEWAY_MERGIN_IMPORT_TOKEN_FILE:
      environment.TOPOMARE_MEDIA_GATEWAY_MERGIN_IMPORT_TOKEN_FILE,
    TOPOMARE_MEDIA_GATEWAY_MERGIN_PROTECTED_PROMOTION_TOKEN_FILE:
      environment.TOPOMARE_MEDIA_GATEWAY_MERGIN_PROTECTED_PROMOTION_TOKEN_FILE,
    TOPOMARE_MEDIA_GATEWAY_DRAWPILE_EXPORT_WRITE_TOKEN_FILE:
      environment.TOPOMARE_MEDIA_GATEWAY_DRAWPILE_EXPORT_WRITE_TOKEN_FILE,
    TOPOMARE_MEDIA_GATEWAY_CATALOG_SOURCE_READ_TOKEN_FILE:
      environment.TOPOMARE_MEDIA_GATEWAY_CATALOG_SOURCE_READ_TOKEN_FILE,
    TOPOMARE_MEDIA_GATEWAY_CATALOG_COPY_TOKEN_FILE:
      environment.TOPOMARE_MEDIA_GATEWAY_CATALOG_COPY_TOKEN_FILE,
    TOPOMARE_MEDIA_GATEWAY_CATALOG_COPY_VERIFIER_ID:
      environment.TOPOMARE_MEDIA_GATEWAY_CATALOG_COPY_VERIFIER_ID,
    TOPOMARE_MEDIA_GATEWAY_CAPABILITY_HMAC_KEY_FILE:
      environment.TOPOMARE_MEDIA_GATEWAY_CAPABILITY_HMAC_KEY_FILE,
    TOPOMARE_MEDIA_GATEWAY_EXPECTED_PIXEL_DECODER_SHA256:
      environment.TOPOMARE_MEDIA_GATEWAY_EXPECTED_PIXEL_DECODER_SHA256,
    TOPOMARE_MEDIA_GATEWAY_MAX_UPLOAD_BYTES:
      environment.TOPOMARE_MEDIA_GATEWAY_MAX_UPLOAD_BYTES,
    TOPOMARE_MEDIA_GATEWAY_MAX_PIXELS: environment.TOPOMARE_MEDIA_GATEWAY_MAX_PIXELS,
    TOPOMARE_MEDIA_GATEWAY_MAX_UPLOAD_AUTH_SECONDS:
      environment.TOPOMARE_MEDIA_GATEWAY_MAX_UPLOAD_AUTH_SECONDS,
    TOPOMARE_MEDIA_GATEWAY_READ_AUTH_SECONDS:
      environment.TOPOMARE_MEDIA_GATEWAY_READ_AUTH_SECONDS,
    TOPOMARE_MEDIA_GATEWAY_MAX_CONCURRENT_FINALIZATIONS:
      environment.TOPOMARE_MEDIA_GATEWAY_MAX_CONCURRENT_FINALIZATIONS,
    TOPOMARE_MEDIA_GATEWAY_MAX_CONCURRENT_UPLOADS:
      environment.TOPOMARE_MEDIA_GATEWAY_MAX_CONCURRENT_UPLOADS,
    TOPOMARE_MEDIA_GATEWAY_MAX_CONCURRENT_READS:
      environment.TOPOMARE_MEDIA_GATEWAY_MAX_CONCURRENT_READS,
    TOPOMARE_MEDIA_GATEWAY_MAX_CONCURRENT_SOURCE_WRITES:
      environment.TOPOMARE_MEDIA_GATEWAY_MAX_CONCURRENT_SOURCE_WRITES,
    TOPOMARE_MEDIA_GATEWAY_MAX_CONCURRENT_SOURCE_READS:
      environment.TOPOMARE_MEDIA_GATEWAY_MAX_CONCURRENT_SOURCE_READS,
    TOPOMARE_MEDIA_GATEWAY_MAX_CONCURRENT_CATALOG_COPIES:
      environment.TOPOMARE_MEDIA_GATEWAY_MAX_CONCURRENT_CATALOG_COPIES,
  });
  if (
    !isAbsolute(parsed.TOPOMARE_MEDIA_GATEWAY_DATA_ROOT) ||
    resolve(parsed.TOPOMARE_MEDIA_GATEWAY_DATA_ROOT) !== parsed.TOPOMARE_MEDIA_GATEWAY_DATA_ROOT ||
    parsed.TOPOMARE_MEDIA_GATEWAY_DATA_ROOT === "/"
  ) {
    throw new Error("media gateway data root must be one normalized absolute non-root path");
  }
  if (
    new URL(parsed.TOPOMARE_MEDIA_GATEWAY_PUBLIC_ORIGIN).hostname ===
      new URL(parsed.TOPOMARE_MEDIA_GATEWAY_ROCKDEV_ORIGIN).hostname
  ) {
    throw new Error("media gateway and Rockdev must use distinct hostnames");
  }

  const [
    serviceTokenText,
    retentionServiceTokenText,
    merginImportTokenText,
    merginProtectedPromotionTokenText,
    drawpileExportWriteTokenText,
    catalogSourceReadTokenText,
    catalogCopyTokenText,
    hmacKeyText,
  ] = await Promise.all([
    readPrivateFile(parsed.TOPOMARE_MEDIA_GATEWAY_SERVICE_TOKEN_FILE, 1_024),
    readPrivateFile(parsed.TOPOMARE_MEDIA_GATEWAY_RETENTION_SERVICE_TOKEN_FILE, 1_024),
    readPrivateFile(parsed.TOPOMARE_MEDIA_GATEWAY_MERGIN_IMPORT_TOKEN_FILE, 1_024),
    readPrivateFile(
      parsed.TOPOMARE_MEDIA_GATEWAY_MERGIN_PROTECTED_PROMOTION_TOKEN_FILE,
      1_024,
    ),
    readPrivateFile(parsed.TOPOMARE_MEDIA_GATEWAY_DRAWPILE_EXPORT_WRITE_TOKEN_FILE, 1_024),
    readPrivateFile(parsed.TOPOMARE_MEDIA_GATEWAY_CATALOG_SOURCE_READ_TOKEN_FILE, 1_024),
    readPrivateFile(parsed.TOPOMARE_MEDIA_GATEWAY_CATALOG_COPY_TOKEN_FILE, 1_024),
    readPrivateFile(parsed.TOPOMARE_MEDIA_GATEWAY_CAPABILITY_HMAC_KEY_FILE, 1_024),
  ]);
  const serviceToken = ServiceTokenSchema.parse(serviceTokenText);
  const retentionServiceToken = ServiceTokenSchema.parse(retentionServiceTokenText);
  const merginImportToken = ServiceTokenSchema.parse(merginImportTokenText);
  const merginProtectedPromotionToken = ServiceTokenSchema.parse(
    merginProtectedPromotionTokenText,
  );
  const drawpileExportWriteToken = ServiceTokenSchema.parse(drawpileExportWriteTokenText);
  const catalogSourceReadToken = ServiceTokenSchema.parse(catalogSourceReadTokenText);
  const catalogCopyToken = ServiceTokenSchema.parse(catalogCopyTokenText);
  if (
    new Set([
      serviceToken,
      retentionServiceToken,
      merginImportToken,
      merginProtectedPromotionToken,
      drawpileExportWriteToken,
      catalogSourceReadToken,
      catalogCopyToken,
    ]).size !== 7
  ) {
    throw new Error("media gateway authorities require distinct service tokens");
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/u.test(hmacKeyText)) {
    throw new Error("media gateway capability key must be canonical base64");
  }
  const capabilityHmacKey = Buffer.from(hmacKeyText, "base64");
  if (
    capabilityHmacKey.length !== 32 ||
    capabilityHmacKey.toString("base64") !== hmacKeyText
  ) {
    throw new Error("media gateway capability key must decode to exactly 32 bytes");
  }
  await verifyPixelDecoderKnownAnswer();
  const decoderDigest = pixelDecoderSha256();
  if (decoderDigest !== parsed.TOPOMARE_MEDIA_GATEWAY_EXPECTED_PIXEL_DECODER_SHA256) {
    throw new Error("media gateway pixel decoder digest does not match the reviewed release");
  }

  return {
    httpHost: parsed.TOPOMARE_MEDIA_GATEWAY_HTTP_HOST,
    httpPort: parsed.TOPOMARE_MEDIA_GATEWAY_HTTP_PORT,
    publicOrigin: parsed.TOPOMARE_MEDIA_GATEWAY_PUBLIC_ORIGIN,
    rockdevOrigin: parsed.TOPOMARE_MEDIA_GATEWAY_ROCKDEV_ORIGIN,
    dataRoot: parsed.TOPOMARE_MEDIA_GATEWAY_DATA_ROOT,
    serviceToken,
    retentionServiceToken,
    merginImportToken,
    merginProtectedPromotionToken,
    drawpileExportWriteToken,
    catalogSourceReadToken,
    catalogCopyToken,
    catalogCopyVerifierId: parsed.TOPOMARE_MEDIA_GATEWAY_CATALOG_COPY_VERIFIER_ID,
    capabilityHmacKey,
    pixelDecoderSha256: decoderDigest,
    maxUploadBytes: parsed.TOPOMARE_MEDIA_GATEWAY_MAX_UPLOAD_BYTES,
    maxPixels: parsed.TOPOMARE_MEDIA_GATEWAY_MAX_PIXELS,
    maxUploadAuthorizationSeconds: parsed.TOPOMARE_MEDIA_GATEWAY_MAX_UPLOAD_AUTH_SECONDS,
    readAuthorizationSeconds: parsed.TOPOMARE_MEDIA_GATEWAY_READ_AUTH_SECONDS,
    maxConcurrentFinalizations:
      parsed.TOPOMARE_MEDIA_GATEWAY_MAX_CONCURRENT_FINALIZATIONS,
    maxConcurrentUploads: parsed.TOPOMARE_MEDIA_GATEWAY_MAX_CONCURRENT_UPLOADS,
    maxConcurrentReads: parsed.TOPOMARE_MEDIA_GATEWAY_MAX_CONCURRENT_READS,
    maxConcurrentSourceWrites:
      parsed.TOPOMARE_MEDIA_GATEWAY_MAX_CONCURRENT_SOURCE_WRITES,
    maxConcurrentSourceReads:
      parsed.TOPOMARE_MEDIA_GATEWAY_MAX_CONCURRENT_SOURCE_READS,
    maxConcurrentCatalogCopies:
      parsed.TOPOMARE_MEDIA_GATEWAY_MAX_CONCURRENT_CATALOG_COPIES,
  };
}
