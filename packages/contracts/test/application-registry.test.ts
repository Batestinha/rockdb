import { readFile } from "node:fs/promises";
import { ApplicationRegistryV1Schema } from "../src/application-registry.js";
import { describe, expect, it } from "vitest";

const registry = {
  schemaVersion: 1 as const,
  applications: [
    {
      key: "hub",
      label: "Topo Mare",
      launchUrl: null,
      enabled: true,
      autoRedirectEligible: false,
      sortOrder: 0,
    },
    {
      key: "gallery",
      label: "Gallery",
      launchUrl: "https://gallery.topomare.test",
      enabled: true,
      autoRedirectEligible: true,
      sortOrder: 10,
    },
    {
      key: "rockdev",
      label: "Rock development",
      launchUrl: "https://rockdev.topomare.test",
      enabled: true,
      autoRedirectEligible: true,
      sortOrder: 20,
    },
    {
      key: "catalog",
      label: "Climbing catalog",
      launchUrl: "https://catalog.topomare.test",
      enabled: true,
      autoRedirectEligible: true,
      sortOrder: 30,
    },
    {
      key: "operator-console",
      label: "Operator console",
      launchUrl: "https://wabpconsole.topomare.de",
      enabled: true,
      autoRedirectEligible: true,
      sortOrder: 90,
    },
  ],
};

const exampleRegistry = JSON.parse(
  await readFile(
    new URL("../../../ops/application-registry/applications.example.json", import.meta.url),
    "utf8",
  ),
) as unknown;

describe("application registry v1 contract", () => {
  it("accepts the exact WABP console origin and non-launchable hub", () => {
    expect(ApplicationRegistryV1Schema.parse(registry)).toEqual(registry);
  });

  it("keeps the checked-in environment example complete and parseable", () => {
    const parsed = ApplicationRegistryV1Schema.parse(exampleRegistry);
    expect(parsed.applications.map((application) => application.key).sort()).toEqual([
      "catalog",
      "climbing-ingest",
      "gallery",
      "hub",
      "operator-console",
      "rockdev",
    ]);
  });

  it("rejects duplicate keys and unknown compatibility fields", () => {
    expect(
      ApplicationRegistryV1Schema.safeParse({
        ...registry,
        applications: [...registry.applications, registry.applications[1]],
      }).success,
    ).toBe(false);
    expect(
      ApplicationRegistryV1Schema.safeParse({
        ...registry,
        legacyConsoleUrl: "https://console.topomare.de",
      }).success,
    ).toBe(false);
  });

  it.each([
    "http://wabpconsole.topomare.de",
    "https://user@wabpconsole.topomare.de",
    "https://wabpconsole.topomare.de/console",
    "https://wabpconsole.topomare.de?legacy=1",
    "https://wabpconsole.topomare.de/",
  ])("rejects a non-canonical application origin: %s", (launchUrl) => {
    expect(
      ApplicationRegistryV1Schema.safeParse({
        ...registry,
        applications: registry.applications.map((application) =>
          application.key === "operator-console" ? { ...application, launchUrl } : application,
        ),
      }).success,
    ).toBe(false);
  });

  it("requires an enabled launchable application for automatic redirect", () => {
    for (const override of [
      { enabled: false },
      { launchUrl: null },
    ]) {
      expect(
        ApplicationRegistryV1Schema.safeParse({
          ...registry,
          applications: registry.applications.map((application) =>
            application.key === "operator-console"
              ? { ...application, ...override }
              : application,
          ),
        }).success,
      ).toBe(false);
    }
  });
});
