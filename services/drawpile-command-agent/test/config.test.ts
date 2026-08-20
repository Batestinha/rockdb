import { chmod, link, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { pixelDecoderSha256 } from "@topomare/pixel-decoder";
import { afterEach, describe, expect, it } from "vitest";
import { loadDrawpileCommandAgentConfig } from "../src/config.js";

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((path) => rm(path, { recursive: true })));
});

describe("Drawpile command-agent private configuration", () => {
  it("loads only owner-private regular files and pins the opaque decoder", async () => {
    const fixture = await createConfigFixture();
    const config = await loadDrawpileCommandAgentConfig(fixture.environment);
    expect(config.serviceToken).toHaveLength(51);
    expect(config.accountPassword.toString("ascii")).toBe("account-password-1234567890");
    expect(config.expectedPixelDecoderSha256).toBe(pixelDecoderSha256());
    expect(config.nativeExecutable).toBe(fixture.executable);
    expect(config.httpsHost).toBe("172.31.0.2");
  });

  it("rejects symlink, public-mode, duplicate, and decoder-drift inputs", async () => {
    const symlinkFixture = await createConfigFixture();
    const linkPath = join(symlinkFixture.root, "token-link");
    await symlink(symlinkFixture.environment.TOPOMARE_DRAWPILE_AGENT_SERVICE_TOKEN_FILE!, linkPath);
    await expect(
      loadDrawpileCommandAgentConfig({
        ...symlinkFixture.environment,
        TOPOMARE_DRAWPILE_AGENT_SERVICE_TOKEN_FILE: linkPath,
      }),
    ).rejects.toThrow(/safely/u);

    const modeFixture = await createConfigFixture();
    await chmod(modeFixture.environment.TOPOMARE_DRAWPILE_AGENT_ACCOUNT_PASSWORD_FILE!, 0o644);
    await expect(loadDrawpileCommandAgentConfig(modeFixture.environment)).rejects.toThrow(/safely/u);

    const duplicateFixture = await createConfigFixture();
    await expect(
      loadDrawpileCommandAgentConfig({
        ...duplicateFixture.environment,
        TOPOMARE_DRAWPILE_AGENT_SERVER_CERTIFICATE_FILE:
          duplicateFixture.environment.TOPOMARE_DRAWPILE_AGENT_TLS_CERTIFICATE_FILE,
      }),
    ).rejects.toThrow(/distinct/u);

    const hardlinkFixture = await createConfigFixture();
    const hardlinkPath = join(hardlinkFixture.root, "server-certificate-hardlink");
    await link(
      hardlinkFixture.environment.TOPOMARE_DRAWPILE_AGENT_TLS_CERTIFICATE_FILE!,
      hardlinkPath,
    );
    await expect(
      loadDrawpileCommandAgentConfig({
        ...hardlinkFixture.environment,
        TOPOMARE_DRAWPILE_AGENT_SERVER_CERTIFICATE_FILE: hardlinkPath,
      }),
    ).rejects.toThrow(/distinct inodes/u);

    const executableModeFixture = await createConfigFixture();
    await chmod(
      executableModeFixture.environment.TOPOMARE_DRAWPILE_AGENT_OPERATOR_ROOT_FILE!,
      0o700,
    );
    await expect(
      loadDrawpileCommandAgentConfig(executableModeFixture.environment),
    ).rejects.toThrow(/safely/u);

    const digestFixture = await createConfigFixture();
    await expect(
      loadDrawpileCommandAgentConfig({
        ...digestFixture.environment,
        TOPOMARE_DRAWPILE_AGENT_EXPECTED_PIXEL_DECODER_SHA256: "f".repeat(64),
      }),
    ).rejects.toThrow(/reviewed release/u);

    const wildcardFixture = await createConfigFixture();
    await expect(
      loadDrawpileCommandAgentConfig({
        ...wildcardFixture.environment,
        TOPOMARE_DRAWPILE_AGENT_HTTPS_HOST: "0.0.0.0",
      }),
    ).rejects.toThrow(/private IPv4/u);
  });
});

async function createConfigFixture(): Promise<{
  root: string;
  executable: string;
  environment: NodeJS.ProcessEnv;
}> {
  const root = await mkdtemp(join(tmpdir(), "topomare-agent-config-"));
  temporaryRoots.push(root);
  const tlsKey = await readFile(
    fileURLToPath(new URL("./fixtures/test-tls-key.pem", import.meta.url)),
  );
  const tlsCertificate = await readFile(
    fileURLToPath(new URL("./fixtures/test-tls-certificate.pem", import.meta.url)),
  );
  const files: Record<string, Buffer | string> = {
    token: "service-token-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx\n",
    "tls-key": tlsKey,
    "tls-certificate": tlsCertificate,
    "account-password": "account-password-1234567890\n",
    "operator-root": "operator-root-123456789012345678901234567890",
    "server-certificate": tlsCertificate,
  };
  for (const [name, value] of Object.entries(files)) {
    const path = join(root, name);
    await writeFile(path, value, { mode: 0o600 });
  }
  const executable = fileURLToPath(
    new URL("./fixtures/fake-native-companion.mjs", import.meta.url),
  );
  return {
    root,
    executable,
    environment: {
      TOPOMARE_DRAWPILE_AGENT_HTTPS_HOST: "172.31.0.2",
      TOPOMARE_DRAWPILE_AGENT_STATE_ROOT: join(root, "state"),
      TOPOMARE_DRAWPILE_AGENT_SERVICE_TOKEN_FILE: join(root, "token"),
      TOPOMARE_DRAWPILE_AGENT_TLS_KEY_FILE: join(root, "tls-key"),
      TOPOMARE_DRAWPILE_AGENT_TLS_CERTIFICATE_FILE: join(root, "tls-certificate"),
      TOPOMARE_DRAWPILE_AGENT_ACCOUNT_PASSWORD_FILE: join(root, "account-password"),
      TOPOMARE_DRAWPILE_AGENT_OPERATOR_ROOT_FILE: join(root, "operator-root"),
      TOPOMARE_DRAWPILE_AGENT_SERVER_CERTIFICATE_FILE: join(root, "server-certificate"),
      TOPOMARE_DRAWPILE_AGENT_NATIVE_EXECUTABLE: executable,
      TOPOMARE_DRAWPILE_AGENT_PROTECTED_MEDIA_ORIGIN: "https://media.test",
      TOPOMARE_DRAWPILE_AGENT_EXPECTED_PIXEL_DECODER_SHA256: pixelDecoderSha256(),
    },
  };
}
