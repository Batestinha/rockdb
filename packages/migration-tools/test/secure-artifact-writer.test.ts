import { createHash } from "node:crypto";
import {
  chmod,
  lstat,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  SecureArtifactWriterError,
  writeNewPrivateArtifact,
} from "../src/secure-artifact-writer.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe("secure artifact writer", () => {
  it("publishes exact canonical bytes once with owner-only permissions", async () => {
    const directory = await privateTemporaryDirectory();
    const path = join(directory, "keycloak-evidence.json");
    const canonicalPayload = '{"schemaVersion":1,"unicode":"serra-çã"}';
    const expectedSha256 = sha256(canonicalPayload);

    const result = await writeNewPrivateArtifact({
      path,
      canonicalPayload,
      expectedSha256,
    });

    expect(await readFile(path, "utf8")).toBe(canonicalPayload);
    expect(result).toEqual({
      sha256: expectedSha256,
      byteLength: Buffer.byteLength(canonicalPayload, "utf8"),
    });
    expect((await lstat(path)).mode & 0o777).toBe(0o600);
    expect(await readdir(directory)).toEqual(["keycloak-evidence.json"]);
  });

  it("does not replace an existing destination and cleans its temporary file", async () => {
    const directory = await privateTemporaryDirectory();
    const path = join(directory, "existing.json");
    await writeFile(path, "operator-owned-existing-bytes", { mode: 0o600 });
    const canonicalPayload = '{"new":"evidence"}';

    await expect(
      writeNewPrivateArtifact({
        path,
        canonicalPayload,
        expectedSha256: sha256(canonicalPayload),
      }),
    ).rejects.toMatchObject({
      code: "ARTIFACT_ALREADY_EXISTS",
    });

    expect(await readFile(path, "utf8")).toBe("operator-owned-existing-bytes");
    expect(await readdir(directory)).toEqual(["existing.json"]);
  });

  it("does not follow or replace a destination symlink", async () => {
    const directory = await privateTemporaryDirectory();
    const targetPath = join(directory, "target.json");
    const artifactPath = join(directory, "artifact.json");
    await writeFile(targetPath, "protected-target", { mode: 0o600 });
    await symlink(targetPath, artifactPath);
    const canonicalPayload = '{"new":"evidence"}';

    await expect(
      writeNewPrivateArtifact({
        path: artifactPath,
        canonicalPayload,
        expectedSha256: sha256(canonicalPayload),
      }),
    ).rejects.toMatchObject({ code: "ARTIFACT_ALREADY_EXISTS" });

    expect(await readFile(targetPath, "utf8")).toBe("protected-target");
    expect((await lstat(artifactPath)).isSymbolicLink()).toBe(true);
    expect((await readdir(directory)).sort()).toEqual(["artifact.json", "target.json"]);
  });

  it("rejects a digest mismatch before creating any file", async () => {
    const directory = await privateTemporaryDirectory();
    const path = join(directory, "artifact.json");
    const secretPayload = '{"email":"private-person@example.test"}';

    let caught: unknown;
    try {
      await writeNewPrivateArtifact({
        path,
        canonicalPayload: secretPayload,
        expectedSha256: "0".repeat(64),
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(SecureArtifactWriterError);
    expect(caught).toMatchObject({ code: "ARTIFACT_DIGEST_MISMATCH" });
    expect((caught as Error).message).not.toContain(secretPayload);
    expect((caught as Error).message).not.toContain(path);
    expect(await readdir(directory)).toEqual([]);
  });

  it("requires an existing owner-private output directory", async () => {
    const directory = await privateTemporaryDirectory();
    await chmod(directory, 0o750);
    const path = join(directory, "artifact.json");
    const canonicalPayload = '{"schemaVersion":1}';

    await expect(
      writeNewPrivateArtifact({
        path,
        canonicalPayload,
        expectedSha256: sha256(canonicalPayload),
      }),
    ).rejects.toMatchObject({ code: "INSECURE_OUTPUT_DIRECTORY" });
    expect(await readdir(directory)).toEqual([]);
  });

  it("rejects relative and non-canonical destination paths", async () => {
    const canonicalPayload = '{"schemaVersion":1}';
    const expectedSha256 = sha256(canonicalPayload);
    for (const path of ["artifact.json", "/tmp/topomare/../artifact.json"] as const) {
      await expect(
        writeNewPrivateArtifact({ path, canonicalPayload, expectedSha256 }),
      ).rejects.toMatchObject({ code: "INVALID_ARTIFACT_PATH" });
    }
  });
});

async function privateTemporaryDirectory(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "topomare-secure-artifact-"));
  temporaryDirectories.push(path);
  return path;
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}
