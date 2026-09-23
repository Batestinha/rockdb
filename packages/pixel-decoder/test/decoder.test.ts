import {
  decodeCanonicalImage,
  pixelDecoderManifestJson,
  pixelDecoderSha256,
  verifyPixelDecoderKnownAnswer,
} from "../src/index.js";
import sharp from "sharp";
import { describe, expect, it } from "vitest";

const opaquePng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVQImWMQ1Y38D8IMMAYAM+YGaW/gw7sAAAAASUVORK5CYII=",
  "base64",
);

describe("shared canonical pixel decoder", () => {
  it("pins the executable opaque known answer and reviewed manifest", async () => {
    await expect(verifyPixelDecoderKnownAnswer()).resolves.toBeUndefined();
    expect(pixelDecoderSha256()).toBe(
      "92e7108cdffa41c5a4e465a2f12088bc529a50aa58b2879b140cacf6022c1759",
    );
    expect(pixelDecoderManifestJson()).toContain('"alpha":"opaque-only"');
    await expect(decodeCanonicalImage(opaquePng, 100)).resolves.toMatchObject({
      mimeType: "image/png",
      width: 2,
      height: 2,
      canonicalPixelSha256:
        "cbf6bf51fff5d3809d7df963af5c55f605980451d9114cfb83761b88cf6d1ec4",
    });
  });

  it("rejects non-opaque pixels before they cross the Drawpile boundary", async () => {
    const transparentPng = await sharp({
      create: {
        width: 1,
        height: 1,
        channels: 4,
        background: { r: 1, g: 2, b: 3, alpha: 0.5 },
      },
    }).png().toBuffer();
    await expect(decodeCanonicalImage(transparentPng, 100)).rejects.toThrow(
      /non-opaque/u,
    );
  });
});
