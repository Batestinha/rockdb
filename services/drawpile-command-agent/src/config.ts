import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import {
  pixelDecoderSha256,
  verifyPixelDecoderKnownAnswer,
} from "@topomare/pixel-decoder";
import { z } from "zod";
import {
  assertNormalizedAbsolutePath,
  decodePrivateUtf8,
  readStablePrivateFileWithIdentity,
  type StablePrivateFile,
} from "./private-files.js";

const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/u);
const BindHostSchema = z.string().superRefine((value, context) => {
  if (value === "127.0.0.1") return;
  const octets = value.split(".").map(Number);
  if (
    octets.length !== 4 ||
    octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255) ||
    !(octets[0] === 10 ||
      (octets[0] === 172 && octets[1]! >= 16 && octets[1]! <= 31) ||
      (octets[0] === 192 && octets[1] === 168))
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "expected loopback or one private IPv4 bind address",
    });
  }
});
const PathSchema = z.string().min(1).refine(
  (value) => isAbsolute(value) && resolve(value) === value && value !== "/",
  "expected normalized absolute non-root path",
);
const OriginSchema = z.string().url().superRefine((value, context) => {
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.origin !== value ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "expected one canonical credential-free HTTPS origin",
    });
  }
});

const EnvironmentSchema = z
  .object({
    TOPOMARE_DRAWPILE_AGENT_HTTPS_HOST: BindHostSchema.default("127.0.0.1"),
    TOPOMARE_DRAWPILE_AGENT_HTTPS_PORT: z.coerce
      .number()
      .int()
      .min(1)
      .max(65_535)
      .default(59443),
    TOPOMARE_DRAWPILE_AGENT_STATE_ROOT: PathSchema,
    TOPOMARE_DRAWPILE_AGENT_SERVICE_TOKEN_FILE: PathSchema,
    TOPOMARE_DRAWPILE_AGENT_TLS_KEY_FILE: PathSchema,
    TOPOMARE_DRAWPILE_AGENT_TLS_CERTIFICATE_FILE: PathSchema,
    TOPOMARE_DRAWPILE_AGENT_ACCOUNT_PASSWORD_FILE: PathSchema,
    TOPOMARE_DRAWPILE_AGENT_OPERATOR_ROOT_FILE: PathSchema,
    TOPOMARE_DRAWPILE_AGENT_SERVER_CERTIFICATE_FILE: PathSchema,
    TOPOMARE_DRAWPILE_AGENT_NATIVE_EXECUTABLE: PathSchema,
    TOPOMARE_DRAWPILE_AGENT_PROTECTED_MEDIA_ORIGIN: OriginSchema,
    TOPOMARE_DRAWPILE_AGENT_EXPECTED_PIXEL_DECODER_SHA256: Sha256Schema,
    TOPOMARE_DRAWPILE_AGENT_MAXIMUM_BACKGROUND_BYTES: z.coerce
      .number()
      .int()
      .min(1_024)
      .max(100_000_000)
      .default(25_000_000),
    TOPOMARE_DRAWPILE_AGENT_MAXIMUM_PIXELS: z.coerce
      .number()
      .int()
      .min(1)
      .max(20_000_000)
      .default(20_000_000),
    TOPOMARE_DRAWPILE_AGENT_MEDIA_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(250)
      .max(30_000)
      .default(10_000),
    TOPOMARE_DRAWPILE_AGENT_NATIVE_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1_000)
      .max(55_000)
      .default(40_000),
    TOPOMARE_DRAWPILE_AGENT_READINESS_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(250)
      .max(5_000)
      .default(2_000),
    TOPOMARE_DRAWPILE_AGENT_MINIMUM_AUTHORIZATION_LIFETIME_MS: z.coerce
      .number()
      .int()
      .min(5_000)
      .max(60_000)
      .default(15_000),
    TOPOMARE_DRAWPILE_AGENT_MAXIMUM_CONCURRENT_COMMANDS: z.coerce
      .number()
      .int()
      .min(1)
      .max(2)
      .default(2),
    TOPOMARE_DRAWPILE_AGENT_MAXIMUM_CONNECTIONS: z.coerce
      .number()
      .int()
      .min(1)
      .max(128)
      .default(32),
    TOPOMARE_DRAWPILE_AGENT_REQUEST_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1_000)
      .max(60_000)
      .default(58_000),
  })
  .strict();

export interface DrawpileCommandAgentConfig {
  httpsHost: string;
  httpsPort: number;
  stateRoot: string;
  serviceToken: string;
  tlsKey: Buffer;
  tlsCertificate: Buffer;
  accountPassword: Buffer;
  operatorRootSecret: Buffer;
  serverCertificate: Buffer;
  nativeExecutable: string;
  protectedMediaOrigin: string;
  expectedPixelDecoderSha256: string;
  maximumBackgroundBytes: number;
  maximumPixels: number;
  mediaTimeoutMs: number;
  nativeTimeoutMs: number;
  readinessTimeoutMs: number;
  minimumAuthorizationLifetimeMs: number;
  maximumConcurrentCommands: number;
  maximumConnections: number;
  requestTimeoutMs: number;
}

export async function loadDrawpileCommandAgentConfig(
  environment: NodeJS.ProcessEnv = process.env,
): Promise<DrawpileCommandAgentConfig> {
  const parsed = EnvironmentSchema.parse({
    TOPOMARE_DRAWPILE_AGENT_HTTPS_HOST:
      environment.TOPOMARE_DRAWPILE_AGENT_HTTPS_HOST,
    TOPOMARE_DRAWPILE_AGENT_HTTPS_PORT:
      environment.TOPOMARE_DRAWPILE_AGENT_HTTPS_PORT,
    TOPOMARE_DRAWPILE_AGENT_STATE_ROOT:
      environment.TOPOMARE_DRAWPILE_AGENT_STATE_ROOT,
    TOPOMARE_DRAWPILE_AGENT_SERVICE_TOKEN_FILE:
      environment.TOPOMARE_DRAWPILE_AGENT_SERVICE_TOKEN_FILE,
    TOPOMARE_DRAWPILE_AGENT_TLS_KEY_FILE:
      environment.TOPOMARE_DRAWPILE_AGENT_TLS_KEY_FILE,
    TOPOMARE_DRAWPILE_AGENT_TLS_CERTIFICATE_FILE:
      environment.TOPOMARE_DRAWPILE_AGENT_TLS_CERTIFICATE_FILE,
    TOPOMARE_DRAWPILE_AGENT_ACCOUNT_PASSWORD_FILE:
      environment.TOPOMARE_DRAWPILE_AGENT_ACCOUNT_PASSWORD_FILE,
    TOPOMARE_DRAWPILE_AGENT_OPERATOR_ROOT_FILE:
      environment.TOPOMARE_DRAWPILE_AGENT_OPERATOR_ROOT_FILE,
    TOPOMARE_DRAWPILE_AGENT_SERVER_CERTIFICATE_FILE:
      environment.TOPOMARE_DRAWPILE_AGENT_SERVER_CERTIFICATE_FILE,
    TOPOMARE_DRAWPILE_AGENT_NATIVE_EXECUTABLE:
      environment.TOPOMARE_DRAWPILE_AGENT_NATIVE_EXECUTABLE,
    TOPOMARE_DRAWPILE_AGENT_PROTECTED_MEDIA_ORIGIN:
      environment.TOPOMARE_DRAWPILE_AGENT_PROTECTED_MEDIA_ORIGIN,
    TOPOMARE_DRAWPILE_AGENT_EXPECTED_PIXEL_DECODER_SHA256:
      environment.TOPOMARE_DRAWPILE_AGENT_EXPECTED_PIXEL_DECODER_SHA256,
    TOPOMARE_DRAWPILE_AGENT_MAXIMUM_BACKGROUND_BYTES:
      environment.TOPOMARE_DRAWPILE_AGENT_MAXIMUM_BACKGROUND_BYTES,
    TOPOMARE_DRAWPILE_AGENT_MAXIMUM_PIXELS:
      environment.TOPOMARE_DRAWPILE_AGENT_MAXIMUM_PIXELS,
    TOPOMARE_DRAWPILE_AGENT_MEDIA_TIMEOUT_MS:
      environment.TOPOMARE_DRAWPILE_AGENT_MEDIA_TIMEOUT_MS,
    TOPOMARE_DRAWPILE_AGENT_NATIVE_TIMEOUT_MS:
      environment.TOPOMARE_DRAWPILE_AGENT_NATIVE_TIMEOUT_MS,
    TOPOMARE_DRAWPILE_AGENT_READINESS_TIMEOUT_MS:
      environment.TOPOMARE_DRAWPILE_AGENT_READINESS_TIMEOUT_MS,
    TOPOMARE_DRAWPILE_AGENT_MINIMUM_AUTHORIZATION_LIFETIME_MS:
      environment.TOPOMARE_DRAWPILE_AGENT_MINIMUM_AUTHORIZATION_LIFETIME_MS,
    TOPOMARE_DRAWPILE_AGENT_MAXIMUM_CONCURRENT_COMMANDS:
      environment.TOPOMARE_DRAWPILE_AGENT_MAXIMUM_CONCURRENT_COMMANDS,
    TOPOMARE_DRAWPILE_AGENT_MAXIMUM_CONNECTIONS:
      environment.TOPOMARE_DRAWPILE_AGENT_MAXIMUM_CONNECTIONS,
    TOPOMARE_DRAWPILE_AGENT_REQUEST_TIMEOUT_MS:
      environment.TOPOMARE_DRAWPILE_AGENT_REQUEST_TIMEOUT_MS,
  });

  const privatePaths = [
    parsed.TOPOMARE_DRAWPILE_AGENT_SERVICE_TOKEN_FILE,
    parsed.TOPOMARE_DRAWPILE_AGENT_TLS_KEY_FILE,
    parsed.TOPOMARE_DRAWPILE_AGENT_TLS_CERTIFICATE_FILE,
    parsed.TOPOMARE_DRAWPILE_AGENT_ACCOUNT_PASSWORD_FILE,
    parsed.TOPOMARE_DRAWPILE_AGENT_OPERATOR_ROOT_FILE,
    parsed.TOPOMARE_DRAWPILE_AGENT_SERVER_CERTIFICATE_FILE,
  ];
  if (new Set(privatePaths).size !== privatePaths.length) {
    throw new Error("Drawpile command-agent private files must use distinct paths");
  }
  const fileSpecifications: ReadonlyArray<readonly [number, string]> = [
    [1_024, "service token"],
    [64 * 1_024, "TLS private key"],
    [64 * 1_024, "TLS certificate"],
    [255, "Drawpile account password"],
    [64, "Drawpile operator root"],
    [64 * 1_024, "Drawpile server certificate"],
  ];
  const privateFiles: StablePrivateFile[] = [];
  try {
    for (let index = 0; index < privatePaths.length; index += 1) {
      const [maximumBytes, label] = fileSpecifications[index]!;
      privateFiles.push(
        await readStablePrivateFileWithIdentity(
          privatePaths[index]!,
          maximumBytes,
          label,
        ),
      );
    }
  } catch (error) {
    for (const file of privateFiles) file.bytes.fill(0);
    throw error;
  }
  if (
    new Set(privateFiles.map((file) => `${file.device}:${file.inode}`)).size !==
    privateFiles.length
  ) {
    for (const file of privateFiles) file.bytes.fill(0);
    throw new Error("Drawpile command-agent private files must use distinct inodes");
  }
  const tokenBytes = privateFiles[0]!.bytes;
  const tlsKey = privateFiles[1]!.bytes;
  const tlsCertificate = privateFiles[2]!.bytes;
  const accountPassword = privateFiles[3]!.bytes;
  const operatorRootSecret = privateFiles[4]!.bytes;
  const serverCertificate = privateFiles[5]!.bytes;
  try {
    const serviceToken = stripOneLine(tokenBytes, "service token");
    tokenBytes.fill(0);
    if (!/^[A-Za-z0-9._~-]{32,512}$/u.test(serviceToken)) {
      throw new Error("Drawpile command-agent service token is invalid");
    }
    const accountPasswordValue = stripOneLineBytes(accountPassword);
    if (
      accountPasswordValue.length < 16 ||
      accountPasswordValue.length > 255 ||
      accountPasswordValue.some((byte) => byte < 0x21 || byte > 0x7e)
    ) {
      throw new Error("Drawpile command-agent account password is invalid");
    }
    if (
      operatorRootSecret.length < 32 ||
      operatorRootSecret.length > 64 ||
      operatorRootSecret.includes(0) ||
      operatorRootSecret.includes(0x0a) ||
      operatorRootSecret.includes(0x0d)
    ) {
      throw new Error("Drawpile command-agent operator root is invalid");
    }
    assertPem(tlsKey, "PRIVATE KEY", "TLS private key");
    assertPem(tlsCertificate, "CERTIFICATE", "TLS certificate");
    assertPem(serverCertificate, "CERTIFICATE", "Drawpile server certificate");
    await assertExecutable(parsed.TOPOMARE_DRAWPILE_AGENT_NATIVE_EXECUTABLE);
    await verifyPixelDecoderKnownAnswer();
    const decoderDigest = pixelDecoderSha256();
    if (decoderDigest !== parsed.TOPOMARE_DRAWPILE_AGENT_EXPECTED_PIXEL_DECODER_SHA256) {
      throw new Error("Drawpile command-agent pixel decoder differs from the reviewed release");
    }
    if (
      parsed.TOPOMARE_DRAWPILE_AGENT_MEDIA_TIMEOUT_MS +
        parsed.TOPOMARE_DRAWPILE_AGENT_NATIVE_TIMEOUT_MS +
        2_000 >
      parsed.TOPOMARE_DRAWPILE_AGENT_REQUEST_TIMEOUT_MS
    ) {
      throw new Error("request timeout does not bound media and native execution");
    }

    const accountPasswordCopy = Buffer.from(accountPasswordValue);
    accountPassword.fill(0);
    return {
      httpsHost: parsed.TOPOMARE_DRAWPILE_AGENT_HTTPS_HOST,
      httpsPort: parsed.TOPOMARE_DRAWPILE_AGENT_HTTPS_PORT,
      stateRoot: parsed.TOPOMARE_DRAWPILE_AGENT_STATE_ROOT,
      serviceToken,
      tlsKey,
      tlsCertificate,
      accountPassword: accountPasswordCopy,
      operatorRootSecret,
      serverCertificate,
      nativeExecutable: parsed.TOPOMARE_DRAWPILE_AGENT_NATIVE_EXECUTABLE,
      protectedMediaOrigin: parsed.TOPOMARE_DRAWPILE_AGENT_PROTECTED_MEDIA_ORIGIN,
      expectedPixelDecoderSha256: decoderDigest,
      maximumBackgroundBytes: parsed.TOPOMARE_DRAWPILE_AGENT_MAXIMUM_BACKGROUND_BYTES,
      maximumPixels: parsed.TOPOMARE_DRAWPILE_AGENT_MAXIMUM_PIXELS,
      mediaTimeoutMs: parsed.TOPOMARE_DRAWPILE_AGENT_MEDIA_TIMEOUT_MS,
      nativeTimeoutMs: parsed.TOPOMARE_DRAWPILE_AGENT_NATIVE_TIMEOUT_MS,
      readinessTimeoutMs: parsed.TOPOMARE_DRAWPILE_AGENT_READINESS_TIMEOUT_MS,
      minimumAuthorizationLifetimeMs:
        parsed.TOPOMARE_DRAWPILE_AGENT_MINIMUM_AUTHORIZATION_LIFETIME_MS,
      maximumConcurrentCommands:
        parsed.TOPOMARE_DRAWPILE_AGENT_MAXIMUM_CONCURRENT_COMMANDS,
      maximumConnections: parsed.TOPOMARE_DRAWPILE_AGENT_MAXIMUM_CONNECTIONS,
      requestTimeoutMs: parsed.TOPOMARE_DRAWPILE_AGENT_REQUEST_TIMEOUT_MS,
    };
  } catch (error) {
    tokenBytes.fill(0);
    tlsKey.fill(0);
    tlsCertificate.fill(0);
    accountPassword.fill(0);
    operatorRootSecret.fill(0);
    serverCertificate.fill(0);
    throw error;
  }
}

function stripOneLine(bytes: Buffer, label: string): string {
  const text = decodePrivateUtf8(bytes, label);
  if (/\0/u.test(text)) throw new Error(`${label} contains a NUL byte`);
  return text.endsWith("\r\n")
    ? text.slice(0, -2)
    : text.endsWith("\n")
      ? text.slice(0, -1)
      : text;
}

function stripOneLineBytes(bytes: Buffer): Buffer {
  if (bytes.length >= 2 && bytes.at(-2) === 0x0d && bytes.at(-1) === 0x0a) {
    return bytes.subarray(0, bytes.length - 2);
  }
  if (bytes.at(-1) === 0x0a) return bytes.subarray(0, bytes.length - 1);
  return bytes;
}

function assertPem(bytes: Buffer, type: "PRIVATE KEY" | "CERTIFICATE", label: string): void {
  const begin = Buffer.from(`-----BEGIN ${type}-----`, "ascii");
  const end = Buffer.from(`-----END ${type}-----`, "ascii");
  if (
    bytes.includes(0) ||
    bytes.some((byte) => byte !== 0x0a && byte !== 0x0d && (byte < 0x20 || byte > 0x7e)) ||
    !bytes.includes(begin) ||
    !bytes.includes(end)
  ) {
    throw new Error(`${label} is not a bounded PEM document`);
  }
}

async function assertExecutable(path: string): Promise<void> {
  assertNormalizedAbsolutePath(path, "native executable");
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile() || Number(stat.mode & 0o111n) === 0) {
      throw new Error("native executable is not a regular executable file");
    }
  } finally {
    await handle?.close().catch(() => undefined);
  }
}
