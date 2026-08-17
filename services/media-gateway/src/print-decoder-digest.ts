import { pixelDecoderManifestJson, pixelDecoderSha256 } from "./decoder.js";

process.stdout.write(`${pixelDecoderSha256()}  ${pixelDecoderManifestJson()}\n`);
