import { generateKeyPairSync } from "node:crypto";
import { chmod, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";

const baseEnvironment = {
  TOPOMARE_DATABASE_URL: "postgresql://topomare_runtime:runtime-secret@database.test.invalid/topomare",
  TOPOMARE_CATALOG_DATABASE_URL:
    "postgresql://topomare_catalog_publisher:catalog-secret@database.test.invalid/topomare",
  TOPOMARE_OIDC_ISSUER: "https://accounts.test.invalid/realms/topomare",
  TOPOMARE_OIDC_AUDIENCE: "topomare-api",
  TOPOMARE_HUB_ORIGIN: "https://topomare.test",
  TOPOMARE_HUB_OIDC_CLIENT_ID: "topomare-hub",
  TOPOMARE_HUB_OIDC_CLIENT_SECRET_FILE: "/not-read-for-invalid-config",
  TOPOMARE_GALLERY_ORIGIN: "https://gallery.test.invalid",
  TOPOMARE_GALLERY_OIDC_CLIENT_ID: "topomare-gallery",
  TOPOMARE_GALLERY_OIDC_CLIENT_SECRET_FILE: "/not-read-for-invalid-config",
  TOPOMARE_PIWIGO_PROVIDER_NAMESPACE: "piwigo-production",
  TOPOMARE_WABP_PROVIDER_NAMESPACE: "wabp-production",
  TOPOMARE_WABP_GALLERY_SERVICE_OIDC_CLIENT_ID: "topomare-wabp-gallery-service",
  TOPOMARE_CATALOG_ORIGIN: "https://catalog.test.invalid",
  TOPOMARE_CATALOG_OIDC_CLIENT_ID: "topomare-catalog",
  TOPOMARE_CATALOG_OIDC_CLIENT_SECRET_FILE: "/not-read-for-invalid-config",
  TOPOMARE_ROCKDEV_ORIGIN: "https://rockdev.test.invalid",
  TOPOMARE_ROCKDEV_DRAWPILE_CLIENT_URL: "https://rockdevdraw.topomare.de",
  TOPOMARE_ROCKDEV_OIDC_CLIENT_ID: "topomare-rockdev",
  TOPOMARE_ROCKDEV_OIDC_CLIENT_SECRET_FILE: "/not-read-for-invalid-config",
  TOPOMARE_OPERATOR_CONSOLE_ORIGIN: "https://wabp.topomare.de",
  TOPOMARE_OPERATOR_CONSOLE_TAILSCALE_ORIGIN:
    "https://wa-bot-operator-console.example.ts.net",
  TOPOMARE_OPERATOR_CONSOLE_OWNER_USER_ID: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a",
  TOPOMARE_OPERATOR_CONSOLE_OIDC_CLIENT_ID: "topomare-operator-console",
  TOPOMARE_OPERATOR_CONSOLE_OIDC_CLIENT_SECRET_FILE: "/not-read-for-invalid-config",
  TOPOMARE_CLIMBING_INGEST_ORIGIN: "https://rockingest.topomare.de",
  TOPOMARE_CLIMBING_INGEST_TAILSCALE_ORIGIN:
    "https://climbing-ingest.example.ts.net",
  TOPOMARE_CLIMBING_INGEST_OIDC_CLIENT_ID: "topomare-climbing-ingest",
  TOPOMARE_CLIMBING_INGEST_OIDC_CLIENT_SECRET_FILE: "/not-read-for-invalid-config",
  TOPOMARE_CATALOG_MEDIA_GATEWAY_CONTROL_ORIGIN: "http://media-gateway:59090",
  TOPOMARE_CATALOG_MEDIA_GATEWAY_COPY_TOKEN_FILE: "/not-read-for-invalid-config",
};

describe("API configuration", () => {
  it("requires distinct exact-role credentials on one exact database endpoint", async () => {
    await expect(
      loadConfig({
        ...baseEnvironment,
        TOPOMARE_DATABASE_URL:
          "postgresql://topomare_catalog_publisher:runtime-secret@database.test.invalid/topomare",
      }),
    ).rejects.toThrow(/exact runtime and Catalog publisher roles/u);
    await expect(
      loadConfig({
        ...baseEnvironment,
        TOPOMARE_CATALOG_DATABASE_URL:
          "postgresql://topomare_runtime:catalog-secret@database.test.invalid/topomare",
      }),
    ).rejects.toThrow(/exact runtime and Catalog publisher roles/u);
    await expect(
      loadConfig({
        ...baseEnvironment,
        TOPOMARE_CATALOG_DATABASE_URL:
          "postgresql://topomare_catalog_publisher:runtime-secret@database.test.invalid/topomare",
      }),
    ).rejects.toThrow(/distinct credentials/u);
    await expect(
      loadConfig({
        ...baseEnvironment,
        TOPOMARE_CATALOG_DATABASE_URL:
          "postgresql://topomare_catalog_publisher:catalog-secret@other-database.test.invalid/topomare",
      }),
    ).rejects.toThrow(/one exact database endpoint/u);
    await expect(
      loadConfig({
        ...baseEnvironment,
        TOPOMARE_CATALOG_DATABASE_URL:
          "postgresql://topomare_catalog_publisher:catalog-secret@database.test.invalid/other",
      }),
    ).rejects.toThrow(/one exact database endpoint/u);
  });

  it("rejects application origins with paths", async () => {
    await expect(
      loadConfig({ ...baseEnvironment, TOPOMARE_HUB_ORIGIN: "https://topomare.test/hub" }),
    ).rejects.toThrow(/origin/u);
  });

  it("rejects plaintext HTTP outside loopback development hosts", async () => {
    await expect(
      loadConfig({ ...baseEnvironment, TOPOMARE_HUB_ORIGIN: "http://topomare.test" }),
    ).rejects.toThrow(/HTTPS except on loopback/u);
    await expect(
      loadConfig({
        ...baseEnvironment,
        TOPOMARE_OIDC_ISSUER: "http://accounts.test.invalid/realms/topomare",
      }),
    ).rejects.toThrow(/HTTPS except on loopback/u);
  });

  it("rejects duplicate application hosts and OIDC clients", async () => {
    await expect(
      loadConfig({
        ...baseEnvironment,
        TOPOMARE_CATALOG_ORIGIN: "https://topomare.test",
      }),
    ).rejects.toThrow(/distinct cookie hostnames/u);
    await expect(
      loadConfig({
        ...baseEnvironment,
        TOPOMARE_HUB_ORIGIN: "https://shared.test.invalid:5173",
        TOPOMARE_CATALOG_ORIGIN: "https://shared.test.invalid:5174",
      }),
    ).rejects.toThrow(/distinct cookie hostnames/u);
    await expect(
      loadConfig({
        ...baseEnvironment,
        TOPOMARE_CATALOG_OIDC_CLIENT_ID: "topomare-hub",
      }),
    ).rejects.toThrow(/distinct OIDC client/u);
    await expect(
      loadConfig({
        ...baseEnvironment,
        TOPOMARE_GALLERY_ORIGIN: "https://catalog.test.invalid",
      }),
    ).rejects.toThrow(/distinct cookie hostnames/u);
    await expect(
      loadConfig({
        ...baseEnvironment,
        TOPOMARE_WABP_GALLERY_SERVICE_OIDC_CLIENT_ID: "topomare-gallery",
      }),
    ).rejects.toThrow(/distinct from browser clients/u);
    await expect(
      loadConfig({
        ...baseEnvironment,
        TOPOMARE_WABP_GALLERY_SERVICE_OIDC_CLIENT_ID: "topomare-api",
      }),
    ).rejects.toThrow(/distinct from browser clients/u);
    await expect(
      loadConfig({
        ...baseEnvironment,
        TOPOMARE_ROCKDEV_ORIGIN: "https://catalog.test.invalid:8443",
      }),
    ).rejects.toThrow(/distinct cookie hostnames/u);
    await expect(
      loadConfig({
        ...baseEnvironment,
        TOPOMARE_OPERATOR_CONSOLE_OIDC_CLIENT_ID: "topomare-rockdev",
      }),
    ).rejects.toThrow(/distinct OIDC client/u);
    await expect(
      loadConfig({
        ...baseEnvironment,
        TOPOMARE_CLIMBING_INGEST_TAILSCALE_ORIGIN:
          "https://wa-bot-operator-console.example.ts.net",
      }),
    ).rejects.toThrow(/distinct cookie hostnames/u);
    await expect(
      loadConfig({
        ...baseEnvironment,
        TOPOMARE_CLIMBING_INGEST_OIDC_CLIENT_ID: "topomare-operator-console",
      }),
    ).rejects.toThrow(/distinct OIDC client/u);
  });

  it("requires the exact canonical climbing-ingest origin and one exact Tailscale alternate", async () => {
    await expect(
      loadConfig({
        ...baseEnvironment,
        TOPOMARE_CLIMBING_INGEST_ORIGIN: "https://climbing-ingest.topomare.de",
      }),
    ).rejects.toThrow();
    for (const tailscaleOrigin of [
      "http://climbing-ingest.example.ts.net",
      "https://climbing-ingest.example.ts.net/",
      "https://climbing-ingest.example.ts.net/ingest",
      "https://climbing-ingest.example.ts.net:8443",
      "https://climbing-ingest.example.invalid",
    ]) {
      await expect(
        loadConfig({
          ...baseEnvironment,
          TOPOMARE_CLIMBING_INGEST_TAILSCALE_ORIGIN: tailscaleOrigin,
        }),
      ).rejects.toThrow();
    }
  });

  it("requires the exact canonical console origin and one exact Tailscale alternate", async () => {
    await expect(
      loadConfig({
        ...baseEnvironment,
        TOPOMARE_OPERATOR_CONSOLE_ORIGIN: "https://console.topomare.de",
      }),
    ).rejects.toThrow();
    for (const tailscaleOrigin of [
      "http://wa-bot-operator-console.example.ts.net",
      "https://wa-bot-operator-console.example.ts.net/",
      "https://wa-bot-operator-console.example.ts.net/console",
      "https://console.example.invalid",
    ]) {
      await expect(
        loadConfig({
          ...baseEnvironment,
          TOPOMARE_OPERATOR_CONSOLE_TAILSCALE_ORIGIN: tailscaleOrigin,
        }),
      ).rejects.toThrow();
    }
  });

  it("rejects a partial Drawpile signer configuration", async () => {
    await expect(
      loadConfig({
        ...baseEnvironment,
        TOPOMARE_DRAWPILE_EXTAUTH_GROUP: "topomare-rockdev",
      }),
    ).rejects.toThrow(/complete set/u);
  });

  it("requires the exact Rockdev Drawpile browser origin", async () => {
    await expect(
      loadConfig({
        ...baseEnvironment,
        TOPOMARE_ROCKDEV_DRAWPILE_CLIENT_URL: "https://drawpile.topomare.de",
      }),
    ).rejects.toThrow();
  });

  it("rejects a partial protected-media gateway configuration", async () => {
    await expect(
      loadConfig({
        ...baseEnvironment,
        TOPOMARE_ROCKDEV_MEDIA_GATEWAY_CONTROL_ORIGIN: "http://media-gateway:59090",
      }),
    ).rejects.toThrow(/provided together/u);
    await expect(loadConfig({
      ...baseEnvironment,
      TOPOMARE_ROCKDEV_MEDIA_GATEWAY_CONTROL_ORIGIN: "http://media-gateway:59090",
      TOPOMARE_ROCKDEV_MEDIA_GATEWAY_PUBLIC_ORIGIN: "https://media.test.invalid",
      TOPOMARE_ROCKDEV_MEDIA_GATEWAY_TOKEN_FILE: "/not-read-for-invalid-config-2",
    })).rejects.toThrow();
    await expect(loadConfig({
      ...baseEnvironment,
      TOPOMARE_ROCKDEV_MEDIA_GATEWAY_CONTROL_ORIGIN: "http://media-gateway:59091",
      TOPOMARE_ROCKDEV_MEDIA_GATEWAY_PUBLIC_ORIGIN: "https://rockdevphotos.topomare.de",
      TOPOMARE_ROCKDEV_MEDIA_GATEWAY_TOKEN_FILE: "/not-read-for-invalid-config-2",
    })).rejects.toThrow();
  });

  it("requires a private dedicated Catalog-copy client credential", async () => {
    await expect(loadConfig({
      ...baseEnvironment,
      TOPOMARE_CATALOG_MEDIA_GATEWAY_COPY_TOKEN_FILE: undefined,
    })).rejects.toThrow();
    await expect(loadConfig({
      ...baseEnvironment,
      TOPOMARE_ROCKDEV_MEDIA_GATEWAY_CONTROL_ORIGIN: "http://media-gateway:59090",
      TOPOMARE_ROCKDEV_MEDIA_GATEWAY_PUBLIC_ORIGIN: "https://rockdevphotos.topomare.de",
      TOPOMARE_ROCKDEV_MEDIA_GATEWAY_TOKEN_FILE:
        baseEnvironment.TOPOMARE_CATALOG_MEDIA_GATEWAY_COPY_TOKEN_FILE,
    })).rejects.toThrow(/distinct token files/u);
    await expect(loadConfig({
      ...baseEnvironment,
      TOPOMARE_ROCKDEV_MEDIA_GATEWAY_CONTROL_ORIGIN: "http://127.0.0.1:59090",
      TOPOMARE_ROCKDEV_MEDIA_GATEWAY_PUBLIC_ORIGIN: "https://rockdevphotos.topomare.de",
      TOPOMARE_ROCKDEV_MEDIA_GATEWAY_TOKEN_FILE: "/not-read-for-invalid-config-2",
    })).rejects.toThrow(/one exact media gateway/u);
  });

  it("loads isolated browser, Drawpile signer, and protected-media boundaries", async () => {
    const directory = await mkdtemp(join(tmpdir(), "topomare-api-config-"));
    const hubSecretFile = join(directory, "hub-secret");
    const gallerySecretFile = join(directory, "gallery-secret");
    const catalogSecretFile = join(directory, "catalog-secret");
    const rockdevSecretFile = join(directory, "rockdev-secret");
    const operatorConsoleSecretFile = join(directory, "operator-console-secret");
    const climbingIngestSecretFile = join(directory, "climbing-ingest-secret");
    const drawpileKeyFile = join(directory, "drawpile-private.pem");
    const mediaGatewayTokenFile = join(directory, "media-gateway-token");
    const catalogCopyTokenFile = join(directory, "catalog-copy-token");
    const privateKey = generateKeyPairSync("ed25519").privateKey.export({
      format: "pem",
      type: "pkcs8",
    });
    try {
      await Promise.all([
        writeFile(hubSecretFile, "hub-secret"),
        writeFile(gallerySecretFile, "gallery-secret"),
        writeFile(catalogSecretFile, "catalog-secret"),
        writeFile(rockdevSecretFile, "rockdev-secret"),
        writeFile(operatorConsoleSecretFile, "operator-console-secret"),
        writeFile(climbingIngestSecretFile, "climbing-ingest-secret"),
        writeFile(drawpileKeyFile, privateKey),
        writeFile(mediaGatewayTokenFile, "media-gateway-token"),
        writeFile(
          catalogCopyTokenFile,
          "catalog-copy-token-that-is-at-least-thirty-two-bytes",
          { mode: 0o600 },
        ),
      ]);
      const config = await loadConfig({
        ...baseEnvironment,
        TOPOMARE_HUB_OIDC_CLIENT_SECRET_FILE: hubSecretFile,
        TOPOMARE_GALLERY_OIDC_CLIENT_SECRET_FILE: gallerySecretFile,
        TOPOMARE_CATALOG_OIDC_CLIENT_SECRET_FILE: catalogSecretFile,
        TOPOMARE_ROCKDEV_OIDC_CLIENT_SECRET_FILE: rockdevSecretFile,
        TOPOMARE_OPERATOR_CONSOLE_OIDC_CLIENT_SECRET_FILE: operatorConsoleSecretFile,
        TOPOMARE_CLIMBING_INGEST_OIDC_CLIENT_SECRET_FILE: climbingIngestSecretFile,
        TOPOMARE_DRAWPILE_EXTAUTH_GROUP: "topomare-rockdev",
        TOPOMARE_DRAWPILE_SIGNING_KEY_ID: "drawpile-test-1",
        TOPOMARE_DRAWPILE_SIGNING_PRIVATE_KEY_FILE: drawpileKeyFile,
        TOPOMARE_ROCKDEV_MEDIA_GATEWAY_CONTROL_ORIGIN: "http://media-gateway:59090",
        TOPOMARE_ROCKDEV_MEDIA_GATEWAY_PUBLIC_ORIGIN: "https://rockdevphotos.topomare.de",
        TOPOMARE_ROCKDEV_MEDIA_GATEWAY_TOKEN_FILE: mediaGatewayTokenFile,
        TOPOMARE_ROCKDEV_MEDIA_GATEWAY_TIMEOUT_MS: "2500",
        TOPOMARE_CATALOG_MEDIA_GATEWAY_CONTROL_ORIGIN: "http://media-gateway:59090",
        TOPOMARE_CATALOG_MEDIA_GATEWAY_COPY_TOKEN_FILE: catalogCopyTokenFile,
        TOPOMARE_CATALOG_MEDIA_GATEWAY_TIMEOUT_MS: "3500",
        TOPOMARE_CATALOG_MEDIA_IMPORT_ENABLED: "1",
      });

      expect(config.webApplications.map((application) => application.applicationKey)).toEqual([
        "hub",
        "gallery",
        "catalog",
        "rockdev",
        "rockdev",
        "operator-console",
        "operator-console",
        "climbing-ingest",
        "climbing-ingest",
      ]);
      expect(config.catalogDatabaseUrl).toBe(
        "postgresql://topomare_catalog_publisher:catalog-secret@database.test.invalid/topomare",
      );
      expect(config.webApplications.slice(-4)).toEqual([
        {
          applicationKey: "operator-console",
          origin: "https://wabp.topomare.de",
          oidcClientId: "topomare-operator-console",
          oidcClientSecret: "operator-console-secret",
          sessionAuthorization: {
            exactUserId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a",
            requiredPermissions: ["app.launch", "operator_console.full"],
          },
        },
        {
          applicationKey: "operator-console",
          origin: "https://wa-bot-operator-console.example.ts.net",
          oidcClientId: "topomare-operator-console",
          oidcClientSecret: "operator-console-secret",
          sessionAuthorization: {
            exactUserId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a",
            requiredPermissions: ["app.launch", "operator_console.full"],
          },
        },
        {
          applicationKey: "climbing-ingest",
          origin: "https://rockingest.topomare.de",
          oidcClientId: "topomare-climbing-ingest",
          oidcClientSecret: "climbing-ingest-secret",
          sessionAuthorization: {
            requiredPermissions: ["climbing_ingest.submit"],
          },
        },
        {
          applicationKey: "climbing-ingest",
          origin: "https://climbing-ingest.example.ts.net",
          oidcClientId: "topomare-climbing-ingest",
          oidcClientSecret: "climbing-ingest-secret",
          sessionAuthorization: {
            requiredPermissions: ["climbing_ingest.submit"],
          },
        },
      ]);
      expect(config.webApplications[4]).toEqual({
        applicationKey: "rockdev",
        origin: "https://rockdevdraw.topomare.de",
        oidcClientId: "topomare-rockdev",
        oidcClientSecret: "rockdev-secret",
      });
      expect(config.drawpileExternalAuth).toEqual({
        origin: "https://rockdevdraw.topomare.de",
        group: "topomare-rockdev",
        keyId: "drawpile-test-1",
        privateKey: privateKey.trim(),
      });
      expect(config.rockdevMediaGateway).toEqual({
        controlOrigin: "http://media-gateway:59090",
        publicOrigin: "https://rockdevphotos.topomare.de",
        serviceToken: "media-gateway-token",
        timeoutMs: 2_500,
      });
      expect(config.catalogMediaGateway).toEqual({
        controlOrigin: "http://media-gateway:59090",
        copyToken: "catalog-copy-token-that-is-at-least-thirty-two-bytes",
        timeoutMs: 3_500,
      });
      expect(config.catalogMediaImportEnabled).toBe(true);
      expect(config.piwigoProviderNamespace).toBe("piwigo-production");
      expect(config.wabpGalleryService).toEqual({
        providerNamespace: "wabp-production",
        oidcClientId: "topomare-wabp-gallery-service",
      });

      await chmod(catalogCopyTokenFile, 0o644);
      await expect(loadConfig({
        ...baseEnvironment,
        TOPOMARE_HUB_OIDC_CLIENT_SECRET_FILE: hubSecretFile,
        TOPOMARE_GALLERY_OIDC_CLIENT_SECRET_FILE: gallerySecretFile,
        TOPOMARE_CATALOG_OIDC_CLIENT_SECRET_FILE: catalogSecretFile,
        TOPOMARE_ROCKDEV_OIDC_CLIENT_SECRET_FILE: rockdevSecretFile,
        TOPOMARE_OPERATOR_CONSOLE_OIDC_CLIENT_SECRET_FILE: operatorConsoleSecretFile,
        TOPOMARE_CLIMBING_INGEST_OIDC_CLIENT_SECRET_FILE: climbingIngestSecretFile,
        TOPOMARE_CATALOG_MEDIA_GATEWAY_COPY_TOKEN_FILE: catalogCopyTokenFile,
      })).rejects.toThrow(/copy-token file could not be read/u);
      await chmod(catalogCopyTokenFile, 0o600);
      const catalogCopyTokenLink = join(directory, "catalog-copy-token-link");
      await symlink(catalogCopyTokenFile, catalogCopyTokenLink);
      await expect(loadConfig({
        ...baseEnvironment,
        TOPOMARE_HUB_OIDC_CLIENT_SECRET_FILE: hubSecretFile,
        TOPOMARE_GALLERY_OIDC_CLIENT_SECRET_FILE: gallerySecretFile,
        TOPOMARE_CATALOG_OIDC_CLIENT_SECRET_FILE: catalogSecretFile,
        TOPOMARE_ROCKDEV_OIDC_CLIENT_SECRET_FILE: rockdevSecretFile,
        TOPOMARE_OPERATOR_CONSOLE_OIDC_CLIENT_SECRET_FILE: operatorConsoleSecretFile,
        TOPOMARE_CLIMBING_INGEST_OIDC_CLIENT_SECRET_FILE: climbingIngestSecretFile,
        TOPOMARE_CATALOG_MEDIA_GATEWAY_COPY_TOKEN_FILE: catalogCopyTokenLink,
      })).rejects.toThrow(/copy-token file could not be read/u);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
