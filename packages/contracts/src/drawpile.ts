import { z } from "zod";
import { Sha256Schema, UuidSchema } from "./common.js";

export const DrawpileGroupSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/u);

export const DrawpileKeyIdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/u);

// Drawpile 2.3.0 rejects usernames longer than 22 UTF-16 code units. The
// canonical Topomare projection below is exactly 22 ASCII base64url bytes.
export const DrawpileUsernameSchema = z.string().regex(/^[A-Za-z0-9_-]{22}$/u);

// The server serializes its non-zero quint64 nonce with
// QString::number(value, 16), so leading zeroes are omitted.
export const DrawpileNonceSchema = z.string().regex(/^[1-9a-f][0-9a-f]{0,15}$/u);

const DrawpileOriginSchema = z
  .string()
  .url()
  .max(2_048)
  .refine((value) => {
    try {
      return new URL(value).origin === value;
    } catch {
      return false;
    }
  }, "expected a canonical URL origin");

export const DrawpileExternalAuthRequestSchema = z
  .object({
    username: DrawpileUsernameSchema,
    nonce: DrawpileNonceSchema,
    group: DrawpileGroupSchema,
  })
  .strict();
export type DrawpileExternalAuthRequest = z.infer<typeof DrawpileExternalAuthRequestSchema>;

export const DrawpileExternalAuthResponseSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("auth"), token: z.string().min(1).max(16_384) }).strict(),
  z.object({ status: z.literal("outgroup"), ingroup: DrawpileGroupSchema }).strict(),
  z.object({ status: z.literal("banned") }).strict(),
]);
export type DrawpileExternalAuthResponse = z.infer<typeof DrawpileExternalAuthResponseSchema>;

export const DrawpileExternalAuthContractSchema = z
  .object({
    schemaVersion: z.literal(1),
    service: z.literal("topomare-drawpile-extauth"),
    route: z.literal("/v1/drawpile/auth"),
    origin: DrawpileOriginSchema,
    group: DrawpileGroupSchema,
    keyId: DrawpileKeyIdSchema,
    publicKeySha256: Sha256Schema,
    credentialMode: z.literal("same-origin-session"),
    csrfProtected: z.literal(true),
    tokenVersion: z.literal(1),
    tokenFlags: z.tuple([z.literal("WEB")]),
    requestFields: z.tuple([
      z.literal("username"),
      z.literal("nonce"),
      z.literal("group"),
    ]),
  })
  .strict();
export type DrawpileExternalAuthContract = z.infer<
  typeof DrawpileExternalAuthContractSchema
>;

export const DrawpileAuthenticateMessageSchema = z
  .object({
    type: z.literal("auth-authenticate"),
    args: z
      .object({
        nonce: DrawpileNonceSchema,
        s: z.string().min(1).max(255),
        group: DrawpileGroupSchema,
      })
      .strict(),
  })
  .strict();
export type DrawpileAuthenticateMessage = z.infer<typeof DrawpileAuthenticateMessageSchema>;

export const DrawpileUsernameSelectedMessageSchema = z
  .object({
    type: z.literal("auth-username-selected"),
    username: DrawpileUsernameSchema,
  })
  .strict();

export const DrawpileIdentifiedMessageSchema = z
  .object({
    type: z.literal("auth-identified"),
    token: z.string().min(1).max(16_384),
  })
  .strict();

export function topomareDrawpileUsername(userId: string): string {
  const hex = UuidSchema.parse(userId).replaceAll("-", "").toLowerCase();
  const bytes = Array.from({ length: 16 }, (_, index) =>
    Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16),
  );
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  let encoded = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index]!;
    const second = bytes[index + 1];
    const third = bytes[index + 2];
    encoded += alphabet[first >> 2];
    encoded += alphabet[((first & 0x03) << 4) | ((second ?? 0) >> 4)];
    if (second !== undefined) {
      encoded += alphabet[((second & 0x0f) << 2) | ((third ?? 0) >> 6)];
    }
    if (third !== undefined) {
      encoded += alphabet[third & 0x3f];
    }
  }
  return DrawpileUsernameSchema.parse(encoded);
}
