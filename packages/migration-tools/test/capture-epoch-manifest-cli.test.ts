import {
  chmod,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalJson } from "@topomare/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { runCaptureEpochManifestCli } from "../src/capture-epoch-manifest-cli.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) =>
    rm(path, { recursive: true, force: true })
  ));
});

describe("capture epoch manifest CLI", () => {
  it("writes exact canonical 0600 bytes from only explicit operator inputs", async () => {
    const directory = await privateDirectory();
    const artifact = join(directory, "capture-epoch.json");
    let stdout = "";
    await runCaptureEpochManifestCli(argumentsFor(artifact), {
      writeStdout: (message) => { stdout += message; },
    });

    const payload = await readFile(artifact, "utf8");
    expect((await stat(artifact)).mode & 0o777).toBe(0o600);
    expect(payload).toBe(canonicalJson(JSON.parse(payload)));
    expect(JSON.parse(payload)).toEqual({
      schemaVersion: 1,
      manifestType: "TOPOMARE_COORDINATED_FREEZE",
      captureEpochUuid: "0198b63a-c716-7ced-a969-7e11f03a9085",
      writesFrozenAt: "2026-08-17T14:15:16.123Z",
      sourceReceipts: {
        keycloakRealmSnapshotSha256: "1".repeat(64),
        piwigoDatabaseSnapshotSha256: "2".repeat(64),
        wabpPostgresSnapshotSha256: "3".repeat(64),
        wabpGalleryStoreSetSnapshotSha256: "4".repeat(64),
      },
    });
    expect(stdout).toBe("capture epoch manifest written securely\n");
  });

  it("requires every explicit field and has no clock or digest defaults", async () => {
    const directory = await privateDirectory();
    const artifact = join(directory, "capture-epoch.json");
    for (const option of [
      "--capture-epoch-uuid",
      "--writes-frozen-at",
      "--keycloak-realm-snapshot-sha256",
      "--piwigo-database-snapshot-sha256",
      "--wabp-postgres-snapshot-sha256",
      "--wabp-gallery-store-set-snapshot-sha256",
      "--artifact",
    ]) {
      await expect(runCaptureEpochManifestCli(
        withoutOption(argumentsFor(artifact), option),
      )).rejects.toThrow();
    }
    await expect(stat(artifact)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rejects noncanonical instants, relative output, and overwrite", async () => {
    const directory = await privateDirectory();
    const artifact = join(directory, "capture-epoch.json");
    const badInstant = argumentsFor(artifact);
    badInstant[badInstant.indexOf("--writes-frozen-at") + 1] =
      "2026-08-17T14:15:16Z";
    await expect(runCaptureEpochManifestCli(badInstant)).rejects.toThrow();
    await expect(runCaptureEpochManifestCli(
      argumentsFor("relative-capture-epoch.json"),
    )).rejects.toMatchObject({ code: "INVALID_ARTIFACT_PATH" });

    await writeFile(artifact, "operator-owned", { mode: 0o600, flag: "wx" });
    await expect(runCaptureEpochManifestCli(
      argumentsFor(artifact),
    )).rejects.toMatchObject({ code: "ARTIFACT_ALREADY_EXISTS" });
    expect(await readFile(artifact, "utf8")).toBe("operator-owned");
  });
});

function argumentsFor(artifact: string): string[] {
  return [
    "--capture-epoch-uuid", "0198b63a-c716-7ced-a969-7e11f03a9085",
    "--writes-frozen-at", "2026-08-17T14:15:16.123Z",
    "--keycloak-realm-snapshot-sha256", "1".repeat(64),
    "--piwigo-database-snapshot-sha256", "2".repeat(64),
    "--wabp-postgres-snapshot-sha256", "3".repeat(64),
    "--wabp-gallery-store-set-snapshot-sha256", "4".repeat(64),
    "--artifact", artifact,
  ];
}

function withoutOption(argv: string[], option: string): string[] {
  const index = argv.indexOf(option);
  return [...argv.slice(0, index), ...argv.slice(index + 2)];
}

async function privateDirectory(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "topomare-capture-epoch-"));
  temporaryDirectories.push(path);
  await chmod(path, 0o700);
  return path;
}
