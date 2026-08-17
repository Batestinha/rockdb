import { createHash } from "node:crypto";
import { canonicalJson } from "@topomare/contracts";
import sharp from "sharp";
import { sha256Hex } from "./capability.js";

export const CANONICAL_PIXEL_CONTRACT = "TOPOMARE_RGBA8_SRGB_AUTO_ORIENTED_V1";

const DECODER_KNOWN_ANSWER_INPUT_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAFUlEQVQI12P4z8DwHwgbGIA0CDAAAEPTCHnmUl2kAAAAAElFTkSuQmCC";
const DECODER_KNOWN_ANSWER_INPUT_SHA256 =
  "3a368916518828abd97730e4002cca8983307501af9914d6b98b553a0b39ec56";
const DECODER_KNOWN_ANSWER_PIXEL_SHA256 =
  "e11e3f5a07a70faae6f44b46823366501dea7f3728c66790d71a76675732fbd8";

sharp.concurrency(1);
sharp.cache({ memory: 32, files: 0, items: 16 });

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
  runtimePolicy: {
    concurrency: 1,
    cacheMemoryMb: 32,
    cacheFiles: 0,
    cacheItems: 16,
  },
  executableKnownAnswer: {
    inputEncoding: "base64",
    inputSha256: DECODER_KNOWN_ANSWER_INPUT_SHA256,
    inputByteSize: 99,
    maximumPixels: 100,
    expectedMimeType: "image/png",
    expectedWidth: 2,
    expectedHeight: 2,
    expectedCanonicalPixelSha256: DECODER_KNOWN_ANSWER_PIXEL_SHA256,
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

type AcceptedFormat = keyof typeof formatMimeTypes;

interface DecodedPixels {
  format: AcceptedFormat;
  width: number;
  height: number;
  canonicalPixelSha256: string;
}

function sniffAcceptedFormat(input: Buffer): AcceptedFormat {
  if (
    input.length >= 20 &&
    input.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) &&
    input.subarray(-12).equals(
      Buffer.from([0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]),
    )
  ) {
    return "png";
  }
  if (
    input.length >= 5 &&
    input[0] === 0xff &&
    input[1] === 0xd8 &&
    input[2] === 0xff &&
    input[input.length - 2] === 0xff &&
    input[input.length - 1] === 0xd9
  ) {
    return "jpeg";
  }
  if (
    input.length >= 12 &&
    input.subarray(0, 4).toString("ascii") === "RIFF" &&
    input.subarray(8, 12).toString("ascii") === "WEBP" &&
    input.readUInt32LE(4) + 8 === input.length
  ) {
    return "webp";
  }
  throw new Error("unsupported image signature");
}

async function decodeCanonicalPixels(
  input: Buffer,
  maximumPixels: number,
): Promise<DecodedPixels> {
  const sniffedFormat = sniffAcceptedFormat(input);
  const metadata = await sharp(input, {
    failOn: "warning",
    limitInputPixels: maximumPixels,
    sequentialRead: true,
  }).metadata();
  if (metadata.format !== sniffedFormat) {
    throw new Error("image signature and decoder format differ");
  }
  if ((metadata.pages ?? 1) !== 1) {
    throw new Error("multi-page or animated images are not accepted");
  }

  const decoded = await sharp(input, {
    failOn: "warning",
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

  return { format: sniffedFormat, width, height, canonicalPixelSha256 };
}

let decoderKnownAnswerVerification: Promise<void> | undefined;

export async function verifyPixelDecoderKnownAnswer(): Promise<void> {
  decoderKnownAnswerVerification ??= (async () => {
    const input = Buffer.from(DECODER_KNOWN_ANSWER_INPUT_BASE64, "base64");
    if (
      input.length !== decoderManifest.executableKnownAnswer.inputByteSize ||
      createHash("sha256").update(input).digest("hex") !==
        decoderManifest.executableKnownAnswer.inputSha256
    ) {
      throw new Error("pixel decoder known-answer input is corrupt");
    }
    const actual = await decodeCanonicalPixels(
      input,
      decoderManifest.executableKnownAnswer.maximumPixels,
    );
    if (
      formatMimeTypes[actual.format] !== decoderManifest.executableKnownAnswer.expectedMimeType ||
      actual.width !== decoderManifest.executableKnownAnswer.expectedWidth ||
      actual.height !== decoderManifest.executableKnownAnswer.expectedHeight ||
      actual.canonicalPixelSha256 !==
        decoderManifest.executableKnownAnswer.expectedCanonicalPixelSha256
    ) {
      throw new Error("pixel decoder known-answer output differs from the reviewed release");
    }
  })();
  return decoderKnownAnswerVerification;
}

export async function decodeImageEvidence(
  input: Buffer,
  maximumPixels: number,
): Promise<DecodedImageEvidence> {
  const decoded = await decodeCanonicalPixels(input, maximumPixels);

  return {
    mimeType: formatMimeTypes[decoded.format],
    width: decoded.width,
    height: decoded.height,
    canonicalPixelSha256: decoded.canonicalPixelSha256,
    pixelDecoderSha256: pixelDecoderSha256(),
  };
}
