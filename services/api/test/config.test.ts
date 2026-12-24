import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe("RockDB API configuration", () => {
  it("loads a dedicated Platform OIDC service client instead of a static JWT", async () => {
    const environment = await developmentEnvironment();
    const config = await loadConfig(environment);
    expect(config.platformProvider).toEqual({
      origin: "http://platform-provider:3100",
      ascentOrigin: "http://platform-provider:3100",
      oidcIssuer: "http://platform-provider:3100/realms/topomare",
      oidcAudience: "topomare-api",
      oidcClientId: "topomare-rockdb-api-service",
      oidcClientSecret: "p".repeat(40),
    });
    expect(environment.ROCKDB_PLATFORM_PROVIDER_TOKEN_FILE).toBeUndefined();
  });

  it("keeps ascent delivery on the Platform origin when reads use a private one", async () => {
    const config = await loadConfig({
      ...await developmentEnvironment(),
      ROCKDB_PLATFORM_PRIVATE_PROVIDER_ORIGIN: "http://platform-private:3100",
    });
    expect(config.platformProvider).toMatchObject({
      origin: "http://platform-private:3100",
      ascentOrigin: "http://platform-provider:3100",
    });
  });

  it("accepts standard Base64 characters in an OIDC client secret", async () => {
    const environment = await developmentEnvironment();
    await writeFile(
      environment.ROCKDB_PLATFORM_PROVIDER_OIDC_CLIENT_SECRET_FILE!,
      "p+/".repeat(16),
      { mode: 0o600 },
    );
    const config = await loadConfig(environment);
    expect(config.platformProvider.oidcClientSecret).toBe("p+/".repeat(16));
  });

  it("requires production HTTPS, the Topomare realm, and distinct credentials", async () => {
    const environment = await developmentEnvironment();
    environment.NODE_ENV = "production";
    environment.ROCKDB_PLATFORM_PROVIDER_ORIGIN =
      "https://platform.internal.example.test";
    environment.ROCKDB_ROCKDEV_EVIDENCE_ORIGIN =
      "https://rockdev.internal.example.test";
    environment.ROCKDB_PLATFORM_OIDC_ISSUER =
      "https://identity.example.test/realms/other";
    await expect(loadConfig(environment)).rejects.toThrow(/Topomare realm/u);

    environment.ROCKDB_PLATFORM_OIDC_ISSUER =
      "https://identity.example.test/realms/topomare";
    environment.ROCKDB_EXPLORER_PROVIDER_ORIGIN = "http://rockdev-explorer:8443";
    await expect(loadConfig(environment)).rejects.toThrow(/HTTPS/u);
    environment.ROCKDB_EXPLORER_PROVIDER_ORIGIN = "https://rockdev-explorer:8443";
    environment.ROCKDB_PLATFORM_PROVIDER_OIDC_CLIENT_ID = "topomare-api";
    await expect(loadConfig(environment)).rejects.toThrow(/differ/u);
  });
});

async function developmentEnvironment(): Promise<NodeJS.ProcessEnv> {
  const directory = await mkdtemp(join(tmpdir(), "rockdb-api-config-"));
  directories.push(directory);
  const platformSecret = join(directory, "platform-client-secret");
  const rockdevToken = join(directory, "rockdev-token");
  const mediaToken = join(directory, "media-token");
  await Promise.all([
    writeFile(platformSecret, "p".repeat(40), { mode: 0o600 }),
    writeFile(rockdevToken, "r".repeat(40), { mode: 0o600 }),
    writeFile(mediaToken, "m".repeat(40), { mode: 0o600 }),
  ]);
  return {
    NODE_ENV: "development",
    ROCKDB_DATABASE_URL:
      "postgresql://rockdb_read:development-password@postgres:5432/rockdb",
    ROCKDB_PUBLISHER_DATABASE_URL:
      "postgresql://rockdb_write:development-password@postgres:5432/rockdb",
    ROCKDB_HTTP_HOST: "0.0.0.0",
    ROCKDB_HTTP_PORT: "3200",
    ROCKDB_PLATFORM_PROVIDER_ORIGIN: "http://platform-provider:3100",
    ROCKDB_PLATFORM_OIDC_ISSUER:
      "http://platform-provider:3100/realms/topomare",
    ROCKDB_PLATFORM_OIDC_AUDIENCE: "topomare-api",
    ROCKDB_PLATFORM_PROVIDER_OIDC_CLIENT_ID:
      "topomare-rockdb-api-service",
    ROCKDB_PLATFORM_PROVIDER_OIDC_CLIENT_SECRET_FILE: platformSecret,
    ROCKDB_ROCKDEV_EVIDENCE_ORIGIN: "http://rockdev-provider:3300",
    ROCKDB_ROCKDEV_EVIDENCE_TOKEN_FILE: rockdevToken,
    ROCKDB_MEDIA_ORIGIN: "http://media:3201",
    ROCKDB_MEDIA_COPY_TOKEN_FILE: mediaToken,
    ROCKDB_PROVIDER_TIMEOUT_MS: "5000",
    ROCKDB_MEDIA_COPY_TIMEOUT_MS: "60000",
  };
}
