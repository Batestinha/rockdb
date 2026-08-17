import { describe, expect, it } from "vitest";
import sharp from "sharp";
import {
  CANONICAL_PIXEL_CONTRACT,
  decodeImageEvidence,
  pixelDecoderManifestJson,
  pixelDecoderSha256,
} from "../src/decoder.js";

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
    expect(pixelDecoderSha256()).toMatch(/^[a-f0-9]{64}$/u);
    await expect(decodeImageEvidence(Buffer.from("not an image"), 100)).rejects.toThrow();
    const image = await sharp({
      create: { width: 11, height: 10, channels: 3, background: "black" },
    }).png().toBuffer();
    await expect(decodeImageEvidence(image, 100)).rejects.toThrow();
  });
});
