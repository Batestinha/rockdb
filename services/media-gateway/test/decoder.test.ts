import { describe, expect, it } from "vitest";
import sharp from "sharp";
import {
  CANONICAL_PIXEL_CONTRACT,
  decodeImageEvidence,
  pixelDecoderManifestJson,
  pixelDecoderSha256,
  verifyPixelDecoderKnownAnswer,
} from "../src/decoder.js";
import {
  ANIMATED_WEBP_BASE64,
  ICC_ALPHA_PNG_BASE64,
  KNOWN_ANSWER_JPEG_BASE64,
  KNOWN_ANSWER_PNG_BASE64,
  KNOWN_ANSWER_WEBP_BASE64,
  ORIENTED_JPEG_BASE64,
  TRANSPARENT_PNG_BASE64,
} from "./fixtures/decoder-fixtures.js";

const reviewedManifestSha256 =
  "92e7108cdffa41c5a4e465a2f12088bc529a50aa58b2879b140cacf6022c1759";

describe("canonical protected-image decoder", () => {
  it.each([
    [
      "jpeg",
      "image/jpeg",
      KNOWN_ANSWER_JPEG_BASE64,
      "cbf6bf51fff5d3809d7df963af5c55f605980451d9114cfb83761b88cf6d1ec4",
    ],
    [
      "png",
      "image/png",
      KNOWN_ANSWER_PNG_BASE64,
      "cbf6bf51fff5d3809d7df963af5c55f605980451d9114cfb83761b88cf6d1ec4",
    ],
    [
      "webp",
      "image/webp",
      KNOWN_ANSWER_WEBP_BASE64,
      "91d947b597bae8bd01afdd9427ea4dda1ef9c1748fb6f23804108f4efc864394",
    ],
  ] as const)("matches the fixed opaque %s known answer", async (
    _format,
    mimeType,
    inputBase64,
    canonicalPixelSha256,
  ) => {
    const bytes = Buffer.from(inputBase64, "base64");
    const first = await decodeImageEvidence(bytes, 100);
    const second = await decodeImageEvidence(bytes, 100);
    expect(first).toEqual(second);
    expect(first).toEqual({
      mimeType,
      width: 2,
      height: 2,
      canonicalPixelSha256,
      pixelDecoderSha256: pixelDecoderSha256(),
    });
  });

  it("pins the complete decoder manifest and rejects non-raster or oversized input", async () => {
    expect(pixelDecoderManifestJson()).toContain(CANONICAL_PIXEL_CONTRACT);
    expect(pixelDecoderSha256()).toBe(reviewedManifestSha256);
    await expect(verifyPixelDecoderKnownAnswer()).resolves.toBeUndefined();
    await expect(decodeImageEvidence(Buffer.from("not an image"), 100)).rejects.toThrow();
    const image = await sharp({
      create: { width: 11, height: 10, channels: 3, background: "black" },
    }).png().toBuffer();
    await expect(decodeImageEvidence(image, 100)).rejects.toThrow();
  });

  it("rejects transparent and half-alpha decoded pixels", async () => {
    await expect(
      decodeImageEvidence(Buffer.from(TRANSPARENT_PNG_BASE64, "base64"), 100),
    ).rejects.toThrow(/non-opaque/u);
    await expect(
      decodeImageEvidence(Buffer.from(ICC_ALPHA_PNG_BASE64, "base64"), 100),
    ).rejects.toThrow(/non-opaque/u);
  });

  it("matches fixed reviewed EXIF auto-orientation evidence", async () => {
    await expect(
      decodeImageEvidence(Buffer.from(ORIENTED_JPEG_BASE64, "base64"), 100),
    ).resolves.toMatchObject({
      mimeType: "image/jpeg",
      width: 3,
      height: 2,
      canonicalPixelSha256: "b73e407e232c17b6cd7cea4ef2c885805e6409ab92f49a5b9962cc72ce0f97c5",
    });
  });

  it("rejects animation, truncation, trailing polyglots, and non-allowlisted signatures", async () => {
    await expect(
      decodeImageEvidence(Buffer.from(ANIMATED_WEBP_BASE64, "base64"), 100),
    ).rejects.toThrow(/animated/u);
    const png = Buffer.from(KNOWN_ANSWER_PNG_BASE64, "base64");
    await expect(decodeImageEvidence(png.subarray(0, -4), 100)).rejects.toThrow();
    await expect(
      decodeImageEvidence(Buffer.concat([png, Buffer.from("<svg/>")]), 100),
    ).rejects.toThrow(/signature/u);
    await expect(
      decodeImageEvidence(Buffer.from("GIF89a0000000000", "ascii"), 100),
    ).rejects.toThrow(/signature/u);
    await expect(
      decodeImageEvidence(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>", "utf8"), 100),
    ).rejects.toThrow(/signature/u);
    await expect(
      decodeImageEvidence(Buffer.from("49492a0008000000", "hex"), 100),
    ).rejects.toThrow(/signature/u);
  });
});
