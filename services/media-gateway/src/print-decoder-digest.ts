import {
  pixelDecoderManifestJson,
  pixelDecoderSha256,
  verifyPixelDecoderKnownAnswer,
} from "./decoder.js";

await verifyPixelDecoderKnownAnswer();
process.stdout.write(`${pixelDecoderSha256()}  ${pixelDecoderManifestJson()}\n`);
