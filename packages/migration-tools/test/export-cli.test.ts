import { chmod, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runMigrationEvidenceExportCli } from "../src/export-cli.js";
import {
  captureEpochManifestPayload,
  sha256,
} from "./capture-epoch-test-helper.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(temporaryDirectories.splice(0).map((path) =>
    rm(path, { recursive: true, force: true })
  ));
});

async function privateDirectory(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "topomare-evidence-export-"));
  temporaryDirectories.push(path);
  await chmod(path, 0o700);
  return path;
}

async function privateSecret(path: string, value: string): Promise<void> {
  await writeFile(path, value, { mode: 0o600, flag: "wx" });
}

function keycloakArguments(input: {
  manifest: string;
  tokenFile: string;
  artifact: string;
}): string[] {
  return [
    "keycloak",
    "--capture-epoch-manifest",
    input.manifest,
    "--issuer",
    "https://accounts.topomare.test/realms/topomare",
    "--admin-base-url",
    "https://isolated-keycloak.topomare.test",
    "--admin-token-file",
    input.tokenFile,
    "--artifact",
    input.artifact,
  ];
}

describe("migration evidence export CLI", () => {
  it("writes exact private Keycloak evidence without logging profile data", async () => {
    const directory = await privateDirectory();
    const manifest = join(directory, "capture-epoch.json");
    const tokenFile = join(directory, "keycloak-token");
    const artifact = join(directory, "keycloak-enrollment.json");
    const manifestPayload = captureEpochManifestPayload();
    await privateSecret(manifest, manifestPayload);
    await privateSecret(tokenFile, "canary-private-bearer-token\n");
    const requestedUrls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      requestedUrls.push(url.toString());
      let payload: unknown;
      if (url.pathname.endsWith("/.well-known/openid-configuration")) {
        payload = { issuer: "https://accounts.topomare.test/realms/topomare" };
      } else if (url.pathname === "/admin/realms/topomare") {
        payload = { registrationAllowed: false };
      } else if (url.pathname.endsWith("/components")) {
        payload = [];
      } else if (url.pathname.endsWith("/identity-provider/instances")) {
        payload = [];
      } else if (url.pathname.endsWith("/users/count")) {
        payload = 1;
      } else if (url.pathname.endsWith("/users")) {
        payload = [{
          id: "opaque-keycloak-subject",
          username: "canary-private-username",
          email: "canary-private@example.test",
          enabled: true,
          emailVerified: true,
          federationLink: null,
          requiredActions: [],
        }];
      } else if (url.pathname.endsWith("/users/opaque-keycloak-subject/credentials")) {
        payload = [{
          type: "password",
          secretData: "canary-credential-secret",
          credentialData: "canary-credential-data",
        }];
      } else if (url.pathname.endsWith(
        "/users/opaque-keycloak-subject/role-mappings/realm",
      )) {
        payload = [{ name: "platform-operator-bootstrap" }];
      } else {
        throw new Error("unexpected URL");
      }
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }));
    let stdout = "";
    await runMigrationEvidenceExportCli(keycloakArguments({ manifest, tokenFile, artifact }), {
      writeStdout: (message) => { stdout += message; },
    });

    const payload = await readFile(artifact, "utf8");
    expect((await stat(artifact)).mode & 0o777).toBe(0o600);
    expect(payload.endsWith("\n")).toBe(false);
    expect(JSON.parse(payload)).toMatchObject({
      source: "KEYCLOAK",
      subjects: [{ subject: "opaque-keycloak-subject", credentialTypes: ["password"] }],
    });
    for (const forbidden of [
      "canary-private-username",
      "canary-private@example.test",
      "canary-credential-secret",
      "canary-credential-data",
      "canary-private-bearer-token",
    ]) {
      expect(payload).not.toContain(forbidden);
      expect(stdout).not.toContain(forbidden);
    }
    expect(stdout).toBe("migration evidence artifact written securely\n");
    expect(requestedUrls).toHaveLength(16);
    expect(JSON.parse(payload)).toMatchObject({
      captureEpochSha256: sha256(manifestPayload),
    });
  });

  it("rejects non-private and symlinked secret files before source access", async () => {
    const directory = await privateDirectory();
    const manifest = join(directory, "capture-epoch.json");
    const realToken = join(directory, "token-real");
    const tokenLink = join(directory, "token-link");
    const artifact = join(directory, "evidence.json");
    await privateSecret(manifest, captureEpochManifestPayload());
    await privateSecret(realToken, "private-token");
    await symlink(realToken, tokenLink);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(runMigrationEvidenceExportCli(
      keycloakArguments({ manifest, tokenFile: tokenLink, artifact }),
    )).rejects.toThrow(/private migration secret/u);
    expect(fetchMock).not.toHaveBeenCalled();
    await expect(stat(artifact)).rejects.toMatchObject({ code: "ENOENT" });

    await chmod(realToken, 0o644);
    await expect(runMigrationEvidenceExportCli(
      keycloakArguments({ manifest, tokenFile: realToken, artifact }),
    )).rejects.toThrow(/private migration secret/u);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("requires a file-only exact WABP join key and creates no artifact on failure", async () => {
    const directory = await privateDirectory();
    const manifest = join(directory, "capture-epoch.json");
    const databaseUrlFile = join(directory, "database-url");
    const joinKeyFile = join(directory, "join-key");
    const artifact = join(directory, "piwigo.json");
    await privateSecret(manifest, captureEpochManifestPayload());
    await privateSecret(
      databaseUrlFile,
      "mariadb://snapshot:private@127.0.0.1:3306/piwigo_clone",
    );
    await privateSecret(joinKeyFile, "not-a-key");
    await expect(runMigrationEvidenceExportCli([
      "piwigo",
      "--capture-epoch-manifest",
      manifest,
      "--provider-namespace",
      "topomare-piwigo-production",
      "--database-url-file",
      databaseUrlFile,
      "--table-prefix",
      "piwigo_",
      "--source-time-zone",
      "Europe/Lisbon",
      "--wabp-join-key-file",
      joinKeyFile,
      "--artifact",
      artifact,
    ])).rejects.toThrow(/join key/u);
    await expect(stat(artifact)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rejects inline secret and compatibility options", async () => {
    await expect(runMigrationEvidenceExportCli([
      "keycloak",
      "--token",
      "inline-secret",
    ])).rejects.toThrow();
    await expect(runMigrationEvidenceExportCli([
      "piwigo",
      "--force",
    ])).rejects.toThrow();
  });

  it("rejects missing, noncanonical, and symlinked manifests before source access", async () => {
    const directory = await privateDirectory();
    const tokenFile = join(directory, "keycloak-token");
    const artifact = join(directory, "keycloak-enrollment.json");
    await privateSecret(tokenFile, "private-token");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(runMigrationEvidenceExportCli([
      "keycloak",
      "--issuer", "https://accounts.topomare.test/realms/topomare",
      "--admin-base-url", "https://isolated-keycloak.topomare.test",
      "--admin-token-file", tokenFile,
      "--artifact", artifact,
    ])).rejects.toThrow(/invalid migration evidence export invocation/u);
    expect(fetchMock).not.toHaveBeenCalled();

    const noncanonical = join(directory, "noncanonical.json");
    await privateSecret(
      noncanonical,
      `${JSON.stringify(JSON.parse(captureEpochManifestPayload()), null, 2)}\n`,
    );
    await expect(runMigrationEvidenceExportCli(keycloakArguments({
      manifest: noncanonical,
      tokenFile,
      artifact,
    }))).rejects.toThrow(/noncanonical/u);
    expect(fetchMock).not.toHaveBeenCalled();

    const realManifest = join(directory, "manifest-real.json");
    const manifestLink = join(directory, "manifest-link.json");
    await privateSecret(realManifest, captureEpochManifestPayload());
    await symlink(realManifest, manifestLink);
    await expect(runMigrationEvidenceExportCli(keycloakArguments({
      manifest: manifestLink,
      tokenFile,
      artifact,
    }))).rejects.toMatchObject({ code: "INSECURE_INPUT_ARTIFACT" });
    expect(fetchMock).not.toHaveBeenCalled();

    const insecureManifest = join(directory, "manifest-insecure.json");
    await privateSecret(insecureManifest, captureEpochManifestPayload());
    await chmod(insecureManifest, 0o640);
    await expect(runMigrationEvidenceExportCli(keycloakArguments({
      manifest: insecureManifest,
      tokenFile,
      artifact,
    }))).rejects.toMatchObject({ code: "INSECURE_INPUT_ARTIFACT" });
    expect(fetchMock).not.toHaveBeenCalled();
    await expect(stat(artifact)).rejects.toMatchObject({ code: "ENOENT" });
  });
});
