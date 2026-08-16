import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";

const baseEnvironment = {
  TOPOMARE_DATABASE_URL: "postgresql://platform:secret@database.test.invalid/topomare",
  TOPOMARE_OIDC_ISSUER: "https://accounts.test.invalid/realms/topomare",
  TOPOMARE_OIDC_AUDIENCE: "topomare-api",
  TOPOMARE_HUB_ORIGIN: "https://topomare.test",
  TOPOMARE_HUB_OIDC_CLIENT_ID: "topomare-hub",
  TOPOMARE_HUB_OIDC_CLIENT_SECRET_FILE: "/not-read-for-invalid-config",
  TOPOMARE_CATALOG_ORIGIN: "https://catalog.test.invalid",
  TOPOMARE_CATALOG_OIDC_CLIENT_ID: "topomare-catalog",
  TOPOMARE_CATALOG_OIDC_CLIENT_SECRET_FILE: "/not-read-for-invalid-config",
};

describe("API configuration", () => {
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
  });
});
