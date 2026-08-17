import { createHash } from "node:crypto";
import { canonicalJson } from "@topomare/contracts";
import sharp from "sharp";
import { sha256Hex } from "./capability.js";

export const CANONICAL_PIXEL_CONTRACT = "TOPOMARE_RGBA8_SRGB_AUTO_ORIENTED_V1";

const decoderManifest = {
  schemaVersion: 1,
  implementation: "sharp",
  canonicalPixelContract: CANONICAL_PIXEL_CONTRACT,
  acceptedFormats: ["jpeg", "png", "webp"],
  output: {
    colourspace: "srgb",
    channels: 4,
    depth: "uchar",
    orientation: "auto",
  },
  versions: sharp.versions,
} as const;

export function pixelDecoderManifestJson(): string {
  return canonicalJson(decoderManifest);
}

export function pixelDecoderSha256(): string {
  return sha256Hex(pixelDecoderManifestJson());
}

export interface DecodedImageEvidence {
  mimeType: "image/jpeg" | "image/png" | "image/webp";
  width: number;
  height: number;
  canonicalPixelSha256: string;
  pixelDecoderSha256: string;
}

const formatMimeTypes = {
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
} as const;

export async function decodeImageEvidence(
  input: Buffer,
  maximumPixels: number,
): Promise<DecodedImageEvidence> {
  const metadata = await sharp(input, {
    failOn: "error",
    limitInputPixels: maximumPixels,
    sequentialRead: true,
  }).metadata();
  if (!(metadata.format && metadata.format in formatMimeTypes)) {
    throw new Error("unsupported image format");
  }
  if ((metadata.pages ?? 1) !== 1) {
    throw new Error("multi-page or animated images are not accepted");
  }

  const decoded = await sharp(input, {
    failOn: "error",
    limitInputPixels: maximumPixels,
    sequentialRead: true,
  })
    .autoOrient()
    .toColourspace("srgb")
    .ensureAlpha(1)
    .raw({ depth: "uchar" })
    .toBuffer({ resolveWithObject: true });

  const { width, height, channels } = decoded.info;
  if (
    !Number.isInteger(width) || width <= 0 ||
    !Number.isInteger(height) || height <= 0 ||
    channels !== 4 ||
    width * height > maximumPixels ||
    decoded.data.length !== width * height * 4
  ) {
    throw new Error("decoded image shape is invalid");
  }
  const pixelHeader = Buffer.from(
    `${canonicalJson({
      schemaVersion: 1,
      contract: CANONICAL_PIXEL_CONTRACT,
      width,
      height,
      channels: 4,
    })}\n`,
    "utf8",
  );
  const canonicalPixelSha256 = createHash("sha256")
    .update(pixelHeader)
    .update(decoded.data)
    .digest("hex");

  return {
    mimeType: formatMimeTypes[metadata.format as keyof typeof formatMimeTypes],
    width,
    height,
    canonicalPixelSha256,
    pixelDecoderSha256: pixelDecoderSha256(),
  };
}
