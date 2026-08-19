import { chmod, link, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadMerginAttachmentWorkerConfig } from "../src/index.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "topomare-attachment-config-"));
  temporaryDirectories.push(directory);
  const database = join(directory, "database-url");
  const reader = join(directory, "reader.json");
  const gateway = join(directory, "gateway-token");
  await Promise.all([
    writeFile(
      database,
      "postgresql://topomare_mergin_attachment_worker:attachment-db-password-aaaaaaaaaaaaaaaa@127.0.0.1:5432/topomare?sslmode=disable",
      { mode: 0o600 },
    ),
    writeFile(
      reader,
      JSON.stringify({
        login: "attachment-reader",
        password: "attachment-reader-password-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      }),
      { mode: 0o600 },
    ),
    writeFile(gateway, "mergin-import-token-cccccccccccccccccccccccccccccccc", {
      mode: 0o600,
    }),
  ]);
  const environment: NodeJS.ProcessEnv = {
    TOPOMARE_MERGIN_ATTACHMENT_DATABASE_URL_FILE: database,
    TOPOMARE_MERGIN_ATTACHMENT_MERGIN_ORIGIN: "http://127.0.0.1:5000",
    TOPOMARE_MERGIN_ATTACHMENT_PROVIDER_NAMESPACE: "topomare-ce",
    TOPOMARE_MERGIN_ATTACHMENT_READER_CREDENTIAL_FILE: reader,
    TOPOMARE_MERGIN_ATTACHMENT_GATEWAY_ORIGIN: "http://127.0.0.1:5001",
    TOPOMARE_MERGIN_ATTACHMENT_GATEWAY_TOKEN_FILE: gateway,
    TOPOMARE_MERGIN_ATTACHMENT_WORKER_INSTANCE_ID: "attachment.test-1",
    TOPOMARE_MERGIN_ATTACHMENT_LEASE_SECONDS: "300",
    TOPOMARE_MERGIN_ATTACHMENT_REQUEST_TIMEOUT_MS: "10000",
  };
  return { directory, database, reader, gateway, environment };
}

describe("Mergin attachment worker private configuration", () => {
  it("accepts only the dedicated role and three separated credentials", async () => {
    const input = await fixture();
    const config = await loadMerginAttachmentWorkerConfig(input.environment);
    expect(new URL(config.databaseUrl).username).toBe(
      "topomare_mergin_attachment_worker",
    );
    await expect(config.readCredential()).resolves.toEqual({
      login: "attachment-reader",
      password: "attachment-reader-password-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    });
    expect(config.gatewayToken).toBe(
      "mergin-import-token-cccccccccccccccccccccccccccccccc",
    );
  });

  it("rejects a hard-linked credential even when its paths differ", async () => {
    const input = await fixture();
    await rm(input.gateway);
    await link(input.reader, input.gateway);
    await expect(loadMerginAttachmentWorkerConfig(input.environment)).rejects.toThrow(
      /must be distinct/u,
    );
  });

  it("rejects non-owner-only files and the normal reconciliation role", async () => {
    const loose = await fixture();
    await chmod(loose.gateway, 0o640);
    await expect(loadMerginAttachmentWorkerConfig(loose.environment)).rejects.toThrow(
      /could not be read/u,
    );

    const shared = await fixture();
    await writeFile(
      shared.database,
      "postgresql://topomare_mergin_worker:shared-db-password-dddddddddddddd@127.0.0.1:5432/topomare?sslmode=disable",
      { mode: 0o600 },
    );
    await expect(loadMerginAttachmentWorkerConfig(shared.environment)).rejects.toThrow(
      /dedicated worker login/u,
    );
  });

  it("rejects credential-value reuse and a lease shorter than the bounded HTTP sequence", async () => {
    const reused = await fixture();
    await writeFile(
      reused.gateway,
      "attachment-reader-password-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      { mode: 0o600 },
    );
    await expect(loadMerginAttachmentWorkerConfig(reused.environment)).rejects.toThrow(
      /credentials must differ/u,
    );

    const rotated = await fixture();
    const loaded = await loadMerginAttachmentWorkerConfig(rotated.environment);
    await writeFile(
      rotated.reader,
      JSON.stringify({
        login: "attachment-reader",
        password: "mergin-import-token-cccccccccccccccccccccccccccccccc",
      }),
      { mode: 0o600 },
    );
    await expect(loaded.readCredential()).rejects.toThrow(/credential is invalid/u);

    const shortLease = await fixture();
    shortLease.environment.TOPOMARE_MERGIN_ATTACHMENT_LEASE_SECONDS = "30";
    shortLease.environment.TOPOMARE_MERGIN_ATTACHMENT_REQUEST_TIMEOUT_MS = "10000";
    await expect(loadMerginAttachmentWorkerConfig(shortLease.environment)).rejects.toThrow(
      /lease must cover/u,
    );
  });
});
