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
  const sourceGateway = join(directory, "source-gateway-token");
  const promotionGateway = join(directory, "promotion-gateway-token");
  await Promise.all([
    writeFile(
      database,
      "postgresql://topomare_mergin_attachment_worker:attachment-db-password-aaaaaaaaaaaaaaaa@database:5432/topomare",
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
    writeFile(sourceGateway, "mergin-import-token-cccccccccccccccccccccccccccccccc", {
      mode: 0o600,
    }),
    writeFile(promotionGateway, "mergin-promotion-token-dddddddddddddddddddddddddddd", {
      mode: 0o600,
    }),
  ]);
  const environment: NodeJS.ProcessEnv = {
    TOPOMARE_MERGIN_ATTACHMENT_DATABASE_URL_FILE: database,
    TOPOMARE_MERGIN_ATTACHMENT_MERGIN_ORIGIN: "http://mergin-server:5000",
    TOPOMARE_MERGIN_ATTACHMENT_PROVIDER_NAMESPACE: "topomare-ce",
    TOPOMARE_MERGIN_ATTACHMENT_READER_CREDENTIAL_FILE: reader,
    TOPOMARE_MERGIN_ATTACHMENT_GATEWAY_ORIGIN: "http://media-gateway:59090",
    TOPOMARE_MERGIN_ATTACHMENT_SOURCE_GATEWAY_TOKEN_FILE: sourceGateway,
    TOPOMARE_MERGIN_ATTACHMENT_PROMOTION_GATEWAY_TOKEN_FILE: promotionGateway,
    TOPOMARE_MERGIN_ATTACHMENT_WORKER_INSTANCE_ID: "attachment.test-1",
    TOPOMARE_MERGIN_ATTACHMENT_LEASE_SECONDS: "300",
    TOPOMARE_MERGIN_ATTACHMENT_REQUEST_TIMEOUT_MS: "10000",
  };
  return { directory, database, reader, sourceGateway, promotionGateway, environment };
}

describe("Mergin attachment worker private configuration", () => {
  it("accepts only the dedicated role and four separated credential files", async () => {
    const input = await fixture();
    const config = await loadMerginAttachmentWorkerConfig(input.environment);
    const database = new URL(config.databaseUrl);
    expect(database.username).toBe("topomare_mergin_attachment_worker");
    expect(database.hostname).toBe("database");
    expect(database.port).toBe("5432");
    expect(database.search).toBe("");
    await expect(config.readCredential()).resolves.toEqual({
      login: "attachment-reader",
      password: "attachment-reader-password-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    });
    expect(config.sourceGatewayToken).toBe(
      "mergin-import-token-cccccccccccccccccccccccccccccccc",
    );
    expect(config.promotionGatewayToken).toBe(
      "mergin-promotion-token-dddddddddddddddddddddddddddd",
    );
  });

  it("rejects a hard-linked credential even when its paths differ", async () => {
    const input = await fixture();
    await rm(input.promotionGateway);
    await link(input.reader, input.promotionGateway);
    await expect(loadMerginAttachmentWorkerConfig(input.environment)).rejects.toThrow(
      /must be distinct/u,
    );
  });

  it("rejects non-owner-only files and the normal reconciliation role", async () => {
    const loose = await fixture();
    await chmod(loose.sourceGateway, 0o640);
    await expect(loadMerginAttachmentWorkerConfig(loose.environment)).rejects.toThrow(
      /could not be read/u,
    );

    const shared = await fixture();
    await writeFile(
      shared.database,
      "postgresql://topomare_mergin_worker:shared-db-password-dddddddddddddd@database:5432/topomare",
      { mode: 0o600 },
    );
    await expect(loadMerginAttachmentWorkerConfig(shared.environment)).rejects.toThrow(
      /dedicated worker login/u,
    );
  });

  it("rejects TLS query parameters and non-canonical database endpoints", async () => {
    const tls = await fixture();
    await writeFile(
      tls.database,
      "postgresql://topomare_mergin_attachment_worker:attachment-db-password-aaaaaaaaaaaaaaaa@database:5432/topomare?sslmode=require",
      { mode: 0o600 },
    );
    await expect(loadMerginAttachmentWorkerConfig(tls.environment)).rejects.toThrow(
      /exact internal database endpoint/u,
    );

    const loopback = await fixture();
    await writeFile(
      loopback.database,
      "postgresql://topomare_mergin_attachment_worker:attachment-db-password-aaaaaaaaaaaaaaaa@127.0.0.1:5432/topomare",
      { mode: 0o600 },
    );
    await expect(loadMerginAttachmentWorkerConfig(loopback.environment)).rejects.toThrow(
      /exact internal database endpoint/u,
    );

    const wrongPort = await fixture();
    await writeFile(
      wrongPort.database,
      "postgresql://topomare_mergin_attachment_worker:attachment-db-password-aaaaaaaaaaaaaaaa@database:5433/topomare",
      { mode: 0o600 },
    );
    await expect(loadMerginAttachmentWorkerConfig(wrongPort.environment)).rejects.toThrow(
      /exact internal database endpoint/u,
    );

    const shortPassword = await fixture();
    await writeFile(
      shortPassword.database,
      "postgresql://topomare_mergin_attachment_worker:too-short@database:5432/topomare",
      { mode: 0o600 },
    );
    await expect(loadMerginAttachmentWorkerConfig(shortPassword.environment)).rejects.toThrow(
      /exact internal database endpoint/u,
    );
  });

  it("rejects credential-value reuse and a lease shorter than the bounded HTTP sequence", async () => {
    const reused = await fixture();
    await writeFile(
      reused.sourceGateway,
      "attachment-reader-password-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      { mode: 0o600 },
    );
    await expect(loadMerginAttachmentWorkerConfig(reused.environment)).rejects.toThrow(
      /credentials must differ/u,
    );

    const gatewayReuse = await fixture();
    await writeFile(
      gatewayReuse.promotionGateway,
      "mergin-import-token-cccccccccccccccccccccccccccccccc",
      { mode: 0o600 },
    );
    await expect(loadMerginAttachmentWorkerConfig(gatewayReuse.environment)).rejects.toThrow(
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

  it("accepts only the two exact internal control origins", async () => {
    const publicMergin = await fixture();
    publicMergin.environment.TOPOMARE_MERGIN_ATTACHMENT_MERGIN_ORIGIN =
      "https://rockdevmap.topomare.de";
    await expect(loadMerginAttachmentWorkerConfig(publicMergin.environment)).rejects.toThrow();

    const arbitraryMergin = await fixture();
    arbitraryMergin.environment.TOPOMARE_MERGIN_ATTACHMENT_MERGIN_ORIGIN =
      "http://server:5000";
    await expect(loadMerginAttachmentWorkerConfig(arbitraryMergin.environment)).rejects.toThrow();

    const publicGateway = await fixture();
    publicGateway.environment.TOPOMARE_MERGIN_ATTACHMENT_GATEWAY_ORIGIN =
      "https://rockdevphotos.topomare.de";
    await expect(loadMerginAttachmentWorkerConfig(publicGateway.environment)).rejects.toThrow();

    const arbitraryGateway = await fixture();
    arbitraryGateway.environment.TOPOMARE_MERGIN_ATTACHMENT_GATEWAY_ORIGIN =
      "http://media-gateway:59091";
    await expect(loadMerginAttachmentWorkerConfig(arbitraryGateway.environment)).rejects.toThrow();
  });
});
