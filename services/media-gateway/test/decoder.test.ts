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
  KNOWN_ANSWER_PNG_BASE64,
  ORIENTED_JPEG_BASE64,
} from "./fixtures/decoder-fixtures.js";

const reviewedManifestSha256 =
  "e3badd3e61ac1b3ad7a967be0039054d75f772576d417cc5360138925cb6c416";

describe("canonical protected-image decoder", () => {
  it.each([
    ["jpeg", "image/jpeg"],
    ["png", "image/png"],
    ["webp", "image/webp"],
  ] as const)("measures exact %s bytes and deterministic RGBA pixels", async (format, mimeType) => {
    const pipeline = sharp({
      create: { width: 3, height: 2, channels: 3, background: { r: 21, g: 45, b: 89 } },
    });
    const bytes = await pipeline[format]().toBuffer();
    const first = await decodeImageEvidence(bytes, 100);
    const second = await decodeImageEvidence(bytes, 100);
    expect(first).toEqual(second);
    expect(first).toMatchObject({
      mimeType,
      width: 3,
      height: 2,
      pixelDecoderSha256: pixelDecoderSha256(),
    });
    expect(first.canonicalPixelSha256).toMatch(/^[a-f0-9]{64}$/u);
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

  it("matches fixed reviewed alpha, ICC, and EXIF auto-orientation evidence", async () => {
    await expect(
      decodeImageEvidence(Buffer.from(KNOWN_ANSWER_PNG_BASE64, "base64"), 100),
    ).resolves.toEqual({
      mimeType: "image/png",
      width: 2,
      height: 2,
      canonicalPixelSha256: "e11e3f5a07a70faae6f44b46823366501dea7f3728c66790d71a76675732fbd8",
      pixelDecoderSha256: reviewedManifestSha256,
    });
    await expect(
      decodeImageEvidence(Buffer.from(ICC_ALPHA_PNG_BASE64, "base64"), 100),
    ).resolves.toMatchObject({
      mimeType: "image/png",
      width: 2,
      height: 2,
      canonicalPixelSha256: "a8f42e28358f73eebb6f4237c1ab055bb1a41e5a83ca55cdc63ddbc51db3f3d4",
    });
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
