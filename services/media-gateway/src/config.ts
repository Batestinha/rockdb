import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { z } from "zod";
import { pixelDecoderSha256 } from "./decoder.js";

const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/u);
const ServiceTokenSchema = z.string().regex(/^[A-Za-z0-9._~-]{32,512}$/u);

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
  })
  .strict();

export interface MediaGatewayConfig {
  httpHost: string;
  httpPort: number;
  publicOrigin: string;
  rockdevOrigin: string;
  dataRoot: string;
  serviceToken: string;
  capabilityHmacKey: Buffer;
  pixelDecoderSha256: string;
  maxUploadBytes: number;
  maxPixels: number;
  maxUploadAuthorizationSeconds: number;
  readAuthorizationSeconds: number;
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
  });
  if (
    !isAbsolute(parsed.TOPOMARE_MEDIA_GATEWAY_DATA_ROOT) ||
    resolve(parsed.TOPOMARE_MEDIA_GATEWAY_DATA_ROOT) !== parsed.TOPOMARE_MEDIA_GATEWAY_DATA_ROOT ||
    parsed.TOPOMARE_MEDIA_GATEWAY_DATA_ROOT === "/"
  ) {
    throw new Error("media gateway data root must be one normalized absolute non-root path");
  }
  if (parsed.TOPOMARE_MEDIA_GATEWAY_PUBLIC_ORIGIN === parsed.TOPOMARE_MEDIA_GATEWAY_ROCKDEV_ORIGIN) {
    throw new Error("media gateway and Rockdev must use distinct origins");
  }

  const [serviceTokenText, hmacKeyText] = await Promise.all([
    readPrivateFile(parsed.TOPOMARE_MEDIA_GATEWAY_SERVICE_TOKEN_FILE, 1_024),
    readPrivateFile(parsed.TOPOMARE_MEDIA_GATEWAY_CAPABILITY_HMAC_KEY_FILE, 1_024),
  ]);
  const serviceToken = ServiceTokenSchema.parse(serviceTokenText);
  if (!/^[A-Za-z0-9+/]+={0,2}$/u.test(hmacKeyText)) {
    throw new Error("media gateway capability key must be canonical base64");
  }
  const capabilityHmacKey = Buffer.from(hmacKeyText, "base64");
  if (
    capabilityHmacKey.length < 32 ||
    capabilityHmacKey.length > 64 ||
    capabilityHmacKey.toString("base64") !== hmacKeyText
  ) {
    throw new Error("media gateway capability key must decode to 32 through 64 bytes");
  }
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
    capabilityHmacKey,
    pixelDecoderSha256: decoderDigest,
    maxUploadBytes: parsed.TOPOMARE_MEDIA_GATEWAY_MAX_UPLOAD_BYTES,
    maxPixels: parsed.TOPOMARE_MEDIA_GATEWAY_MAX_PIXELS,
    maxUploadAuthorizationSeconds: parsed.TOPOMARE_MEDIA_GATEWAY_MAX_UPLOAD_AUTH_SECONDS,
    readAuthorizationSeconds: parsed.TOPOMARE_MEDIA_GATEWAY_READ_AUTH_SECONDS,
  };
}
