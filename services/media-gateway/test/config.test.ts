import { randomBytes } from "node:crypto";
import { chmod, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadMediaGatewayConfig } from "../src/config.js";
import { pixelDecoderSha256 } from "../src/decoder.js";

const temporaryDirectories: string[] = [];

async function privateFile(directory: string, name: string, value: string): Promise<string> {
  const path = join(directory, name);
  await writeFile(path, value, { mode: 0o600 });
  return path;
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true })));
});

describe("media gateway configuration", () => {
  it("loads only exact private secrets and the reviewed decoder digest", async () => {
    const directory = await mkdtemp(join(tmpdir(), "topomare-media-config-"));
    temporaryDirectories.push(directory);
    const tokenFile = await privateFile(directory, "token", "T".repeat(48));
    const retentionTokenFile = await privateFile(directory, "retention-token", "R".repeat(48));
    const merginTokenFile = await privateFile(directory, "mergin-token", "M".repeat(48));
    const promotionTokenFile = await privateFile(directory, "promotion-token", "O".repeat(48));
    const drawpileTokenFile = await privateFile(directory, "drawpile-token", "D".repeat(48));
    const catalogTokenFile = await privateFile(directory, "catalog-token", "C".repeat(48));
    const catalogCopyTokenFile = await privateFile(directory, "catalog-copy-token", "P".repeat(48));
    const keyFile = await privateFile(directory, "key", randomBytes(32).toString("base64"));
    await expect(loadMediaGatewayConfig({
      PATH: "/usr/bin",
      UNRELATED_RUNTIME_VALUE: "must-not-enter-the-contract",
      TOPOMARE_MEDIA_GATEWAY_PUBLIC_ORIGIN: "https://media.test.invalid",
      TOPOMARE_MEDIA_GATEWAY_ROCKDEV_ORIGIN: "https://rockdev.test.invalid",
      TOPOMARE_MEDIA_GATEWAY_DATA_ROOT: directory,
      TOPOMARE_MEDIA_GATEWAY_SERVICE_TOKEN_FILE: tokenFile,
      TOPOMARE_MEDIA_GATEWAY_RETENTION_SERVICE_TOKEN_FILE: retentionTokenFile,
      TOPOMARE_MEDIA_GATEWAY_MERGIN_IMPORT_TOKEN_FILE: merginTokenFile,
      TOPOMARE_MEDIA_GATEWAY_MERGIN_PROTECTED_PROMOTION_TOKEN_FILE: promotionTokenFile,
      TOPOMARE_MEDIA_GATEWAY_DRAWPILE_EXPORT_WRITE_TOKEN_FILE: drawpileTokenFile,
      TOPOMARE_MEDIA_GATEWAY_CATALOG_SOURCE_READ_TOKEN_FILE: catalogTokenFile,
      TOPOMARE_MEDIA_GATEWAY_CATALOG_COPY_TOKEN_FILE: catalogCopyTokenFile,
      TOPOMARE_MEDIA_GATEWAY_CATALOG_COPY_VERIFIER_ID: "media-gateway-catalog-copy-test-v1",
      TOPOMARE_MEDIA_GATEWAY_CAPABILITY_HMAC_KEY_FILE: keyFile,
      TOPOMARE_MEDIA_GATEWAY_EXPECTED_PIXEL_DECODER_SHA256: pixelDecoderSha256(),
    })).resolves.toMatchObject({
      publicOrigin: "https://media.test.invalid",
      rockdevOrigin: "https://rockdev.test.invalid",
      pixelDecoderSha256: pixelDecoderSha256(),
      maxUploadBytes: 25_000_000,
      maxConcurrentSourceWrites: 2,
      maxConcurrentSourceReads: 4,
      maxConcurrentCatalogCopies: 2,
    });
  });

  it("rejects plaintext, decoder drift, permissive files, and symlink secrets", async () => {
    const directory = await mkdtemp(join(tmpdir(), "topomare-media-config-"));
    temporaryDirectories.push(directory);
    const tokenFile = await privateFile(directory, "token", "T".repeat(48));
    const retentionTokenFile = await privateFile(directory, "retention-token", "R".repeat(48));
    const merginTokenFile = await privateFile(directory, "mergin-token", "M".repeat(48));
    const promotionTokenFile = await privateFile(directory, "promotion-token", "O".repeat(48));
    const drawpileTokenFile = await privateFile(directory, "drawpile-token", "D".repeat(48));
    const catalogTokenFile = await privateFile(directory, "catalog-token", "C".repeat(48));
    const catalogCopyTokenFile = await privateFile(directory, "catalog-copy-token", "P".repeat(48));
    const keyFile = await privateFile(directory, "key", randomBytes(32).toString("base64"));
    const base = {
      TOPOMARE_MEDIA_GATEWAY_PUBLIC_ORIGIN: "https://media.test.invalid",
      TOPOMARE_MEDIA_GATEWAY_ROCKDEV_ORIGIN: "https://rockdev.test.invalid",
      TOPOMARE_MEDIA_GATEWAY_DATA_ROOT: directory,
      TOPOMARE_MEDIA_GATEWAY_SERVICE_TOKEN_FILE: tokenFile,
      TOPOMARE_MEDIA_GATEWAY_RETENTION_SERVICE_TOKEN_FILE: retentionTokenFile,
      TOPOMARE_MEDIA_GATEWAY_MERGIN_IMPORT_TOKEN_FILE: merginTokenFile,
      TOPOMARE_MEDIA_GATEWAY_MERGIN_PROTECTED_PROMOTION_TOKEN_FILE: promotionTokenFile,
      TOPOMARE_MEDIA_GATEWAY_DRAWPILE_EXPORT_WRITE_TOKEN_FILE: drawpileTokenFile,
      TOPOMARE_MEDIA_GATEWAY_CATALOG_SOURCE_READ_TOKEN_FILE: catalogTokenFile,
      TOPOMARE_MEDIA_GATEWAY_CATALOG_COPY_TOKEN_FILE: catalogCopyTokenFile,
      TOPOMARE_MEDIA_GATEWAY_CATALOG_COPY_VERIFIER_ID: "media-gateway-catalog-copy-test-v1",
      TOPOMARE_MEDIA_GATEWAY_CAPABILITY_HMAC_KEY_FILE: keyFile,
      TOPOMARE_MEDIA_GATEWAY_EXPECTED_PIXEL_DECODER_SHA256: pixelDecoderSha256(),
    };
    await expect(loadMediaGatewayConfig({
      ...base,
      TOPOMARE_MEDIA_GATEWAY_PUBLIC_ORIGIN: "http://media.test.invalid",
    })).rejects.toThrow(/HTTPS/u);
    await expect(loadMediaGatewayConfig({
      ...base,
      TOPOMARE_MEDIA_GATEWAY_PUBLIC_ORIGIN: "https://rockdev.test.invalid:8443",
    })).rejects.toThrow(/distinct hostnames/u);
    await expect(loadMediaGatewayConfig({
      ...base,
      TOPOMARE_MEDIA_GATEWAY_EXPECTED_PIXEL_DECODER_SHA256: "0".repeat(64),
    })).rejects.toThrow(/reviewed release/u);
    await expect(loadMediaGatewayConfig({
      ...base,
      TOPOMARE_MEDIA_GATEWAY_RETENTION_SERVICE_TOKEN_FILE: tokenFile,
    })).rejects.toThrow(/distinct service tokens/u);
    await expect(loadMediaGatewayConfig({
      ...base,
      TOPOMARE_MEDIA_GATEWAY_DRAWPILE_EXPORT_WRITE_TOKEN_FILE: merginTokenFile,
    })).rejects.toThrow(/distinct service tokens/u);
    await expect(loadMediaGatewayConfig({
      ...base,
      TOPOMARE_MEDIA_GATEWAY_MERGIN_PROTECTED_PROMOTION_TOKEN_FILE: merginTokenFile,
    })).rejects.toThrow(/distinct service tokens/u);
    await expect(loadMediaGatewayConfig({
      ...base,
      TOPOMARE_MEDIA_GATEWAY_CATALOG_COPY_TOKEN_FILE: catalogTokenFile,
    })).rejects.toThrow(/distinct service tokens/u);

    await chmod(tokenFile, 0o644);
    await expect(loadMediaGatewayConfig(base)).rejects.toThrow(/could not be read/u);
    await chmod(tokenFile, 0o600);
    const linkPath = join(directory, "token-link");
    await symlink(tokenFile, linkPath);
    await expect(loadMediaGatewayConfig({
      ...base,
      TOPOMARE_MEDIA_GATEWAY_SERVICE_TOKEN_FILE: linkPath,
    })).rejects.toThrow(/could not be read/u);
    await expect(loadMediaGatewayConfig({
      ...base,
      TOPOMARE_MEDIA_GATEWAY_MERGIN_IMPORT_TOKEN_FILE: linkPath,
    })).rejects.toThrow(/could not be read/u);
  });
});
