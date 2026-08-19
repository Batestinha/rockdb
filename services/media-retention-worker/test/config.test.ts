import { chmod, link, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadMediaRetentionWorkerConfig } from "../src/config.js";

const temporaryDirectories: string[] = [];
const databasePassword = "retention-db-password-aaaaaaaaaaaaaaaa";
const databaseUrl =
  `postgresql://topomare_media_retention_worker:${databasePassword}@database:5432/topomare`;

async function privateFile(directory: string, name: string, value: string): Promise<string> {
  const path = join(directory, name);
  await writeFile(path, value, { mode: 0o600 });
  return path;
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true })));
});

describe("media retention worker configuration", () => {
  it("loads one dedicated database URL and gateway token from private files", async () => {
    const directory = await mkdtemp(join(tmpdir(), "topomare-retention-config-"));
    temporaryDirectories.push(directory);
    const databaseFile = await privateFile(
      directory,
      "database-url",
      databaseUrl,
    );
    const tokenFile = await privateFile(directory, "gateway-token", "R".repeat(48));
    await expect(loadMediaRetentionWorkerConfig({
      TOPOMARE_MEDIA_RETENTION_DATABASE_URL_FILE: databaseFile,
      TOPOMARE_MEDIA_RETENTION_GATEWAY_CONTROL_ORIGIN: "http://media-gateway:59090",
      TOPOMARE_MEDIA_RETENTION_GATEWAY_TOKEN_FILE: tokenFile,
    })).resolves.toMatchObject({
      gatewayControlOrigin: "http://media-gateway:59090",
      databaseUrl,
      leaseSeconds: 300,
      pollMilliseconds: 5_000,
    });
  });

  it("rejects any non-dedicated remote origin and permissive or symlink secrets", async () => {
    const directory = await mkdtemp(join(tmpdir(), "topomare-retention-config-"));
    temporaryDirectories.push(directory);
    const databaseFile = await privateFile(
      directory,
      "database-url",
      databaseUrl,
    );
    const tokenFile = await privateFile(directory, "gateway-token", "R".repeat(48));
    const base = {
      TOPOMARE_MEDIA_RETENTION_DATABASE_URL_FILE: databaseFile,
      TOPOMARE_MEDIA_RETENTION_GATEWAY_CONTROL_ORIGIN: "http://media-gateway:59090",
      TOPOMARE_MEDIA_RETENTION_GATEWAY_TOKEN_FILE: tokenFile,
    };
    await expect(loadMediaRetentionWorkerConfig({
      ...base,
      TOPOMARE_MEDIA_RETENTION_GATEWAY_CONTROL_ORIGIN: "http://media-internal.test.invalid",
    })).rejects.toThrow(/dedicated service/u);
    await chmod(tokenFile, 0o644);
    await expect(loadMediaRetentionWorkerConfig(base)).rejects.toThrow(/could not be read/u);
    await chmod(tokenFile, 0o600);
    const link = join(directory, "gateway-token-link");
    await symlink(tokenFile, link);
    await expect(loadMediaRetentionWorkerConfig({
      ...base,
      TOPOMARE_MEDIA_RETENTION_GATEWAY_TOKEN_FILE: link,
    })).rejects.toThrow(/could not be read/u);
  });

  it("rejects the wrong database role, endpoint, query, password, paths, and lease budget", async () => {
    const directory = await mkdtemp(join(tmpdir(), "topomare-retention-config-"));
    temporaryDirectories.push(directory);
    const tokenFile = await privateFile(directory, "gateway-token", "R".repeat(48));
    const databaseFile = await privateFile(
      directory,
      "database-url",
      `postgresql://topomare_runtime:${databasePassword}@database:5432/topomare`,
    );
    const base = {
      TOPOMARE_MEDIA_RETENTION_DATABASE_URL_FILE: databaseFile,
      TOPOMARE_MEDIA_RETENTION_GATEWAY_CONTROL_ORIGIN: "http://media-gateway:59090",
      TOPOMARE_MEDIA_RETENTION_GATEWAY_TOKEN_FILE: tokenFile,
    };
    await expect(loadMediaRetentionWorkerConfig(base)).rejects.toThrow(/database URL/u);
    await writeFile(
      databaseFile,
      `postgresql://topomare_owner:${databasePassword}@database:5432/topomare`,
    );
    await expect(loadMediaRetentionWorkerConfig(base)).rejects.toThrow(/database URL/u);
    await writeFile(
      databaseFile,
      `postgresql://topomare_media_retention_worker:${databasePassword}@database:5432/another`,
    );
    await expect(loadMediaRetentionWorkerConfig(base)).rejects.toThrow(/database URL/u);
    await writeFile(
      databaseFile,
      `${databaseUrl}?sslmode=require`,
    );
    await expect(loadMediaRetentionWorkerConfig(base)).rejects.toThrow(/exact internal/u);
    await writeFile(
      databaseFile,
      `postgresql://topomare_media_retention_worker:${databasePassword}@127.0.0.1:5432/topomare`,
    );
    await expect(loadMediaRetentionWorkerConfig(base)).rejects.toThrow(/exact internal/u);
    await writeFile(
      databaseFile,
      `postgresql://topomare_media_retention_worker:${databasePassword}@database:5433/topomare`,
    );
    await expect(loadMediaRetentionWorkerConfig(base)).rejects.toThrow(/exact internal/u);
    await writeFile(
      databaseFile,
      "postgresql://topomare_media_retention_worker:too-short@database:5432/topomare",
    );
    await expect(loadMediaRetentionWorkerConfig(base)).rejects.toThrow(/exact internal/u);
    await writeFile(databaseFile, `${databaseUrl}\n\n`);
    await expect(loadMediaRetentionWorkerConfig(base)).rejects.toThrow(/could not be read/u);
    await writeFile(databaseFile, databaseUrl);
    await expect(loadMediaRetentionWorkerConfig({
      ...base,
      TOPOMARE_MEDIA_RETENTION_DATABASE_URL_FILE: "database-url",
    })).rejects.toThrow(/could not be read/u);
    await expect(loadMediaRetentionWorkerConfig({
      ...base,
      TOPOMARE_MEDIA_RETENTION_LEASE_SECONDS: "30",
      TOPOMARE_MEDIA_RETENTION_GATEWAY_TIMEOUT_MILLISECONDS: "30000",
    })).rejects.toThrow(/exceed the gateway timeout/u);
  });

  it("requires separate regular files owned by the worker account", async () => {
    const directory = await mkdtemp(join(tmpdir(), "topomare-retention-config-"));
    temporaryDirectories.push(directory);
    const databaseFile = await privateFile(
      directory,
      "database-url",
      databaseUrl,
    );
    const tokenFile = join(directory, "gateway-token-hardlink");
    await link(databaseFile, tokenFile);
    const base = {
      TOPOMARE_MEDIA_RETENTION_DATABASE_URL_FILE: databaseFile,
      TOPOMARE_MEDIA_RETENTION_GATEWAY_CONTROL_ORIGIN: "http://media-gateway:59090",
      TOPOMARE_MEDIA_RETENTION_GATEWAY_TOKEN_FILE: tokenFile,
    };
    await expect(loadMediaRetentionWorkerConfig(base)).rejects.toThrow(/must be distinct/u);

    await rm(tokenFile);
    const independentToken = await privateFile(directory, "gateway-token", "R".repeat(48));
    const getuid = process.getuid;
    if (getuid) {
      const owner = getuid();
      const ownerSpy = vi.spyOn(process, "getuid").mockReturnValue(owner + 1);
      await expect(loadMediaRetentionWorkerConfig({
        ...base,
        TOPOMARE_MEDIA_RETENTION_GATEWAY_TOKEN_FILE: independentToken,
      })).rejects.toThrow(/could not be read/u);
      ownerSpy.mockRestore();
    }
  });

  it("rejects reuse of the database password as the gateway credential", async () => {
    const directory = await mkdtemp(join(tmpdir(), "topomare-retention-config-"));
    temporaryDirectories.push(directory);
    const databaseFile = await privateFile(directory, "database-url", databaseUrl);
    const tokenFile = await privateFile(directory, "gateway-token", databasePassword);
    await expect(loadMediaRetentionWorkerConfig({
      TOPOMARE_MEDIA_RETENTION_DATABASE_URL_FILE: databaseFile,
      TOPOMARE_MEDIA_RETENTION_GATEWAY_CONTROL_ORIGIN: "http://media-gateway:59090",
      TOPOMARE_MEDIA_RETENTION_GATEWAY_TOKEN_FILE: tokenFile,
    })).rejects.toThrow(/credentials must differ/u);
  });

  it("rejects a gateway token with more than one trailing newline", async () => {
    const directory = await mkdtemp(join(tmpdir(), "topomare-retention-config-"));
    temporaryDirectories.push(directory);
    const databaseFile = await privateFile(directory, "database-url", databaseUrl);
    const tokenFile = await privateFile(directory, "gateway-token", `${"R".repeat(48)}\n\n`);
    await expect(loadMediaRetentionWorkerConfig({
      TOPOMARE_MEDIA_RETENTION_DATABASE_URL_FILE: databaseFile,
      TOPOMARE_MEDIA_RETENTION_GATEWAY_CONTROL_ORIGIN: "http://media-gateway:59090",
      TOPOMARE_MEDIA_RETENTION_GATEWAY_TOKEN_FILE: tokenFile,
    })).rejects.toThrow(/could not be read/u);
  });
});
