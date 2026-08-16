import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  compareMerginManifestPaths,
  MerginCe2025_7_3HttpTransport,
  MerginCeHttpTransportError,
  ROCKDEV_VERSION_COMPANION_PATH,
  type MerginCeFetch,
} from "../src/rockdev/mergin-ce-2025-7-3-http-transport.js";

/*
 * Fixture shapes are pinned to Mergin Maps Server tag 2025.7.3:
 * - server/mergin/tests/test_config.py and server/mergin/app.py (`/config`)
 * - server/mergin/auth/controller.py plus Python client 0.14.2 (`session` login)
 * - server/mergin/sync/public_api.yaml and schemas.py (project/version/raw)
 */
const fixtureDirectory = new URL("./fixtures/mergin-ce-2025-7-3/", import.meta.url);
const [
  configFixture,
  loginFixture,
  currentProjectFixture,
  projectV4Fixture,
  versionV4Fixture,
  companionV4Fixture,
  currentProjectV0Fixture,
  projectV0Fixture,
  versionV0Fixture,
] =
  await Promise.all(
    [
      "config.json",
      "login.json",
      "project-current.json",
      "project-v4.json",
      "version-v4.json",
      "companion-v4.json",
      "project-current-v0.json",
      "project-v0.json",
      "version-v0.json",
    ].map((name) => readFile(new URL(name, fixtureDirectory), "utf8")),
  );

const FIXED_NOW = Date.parse("2026-08-16T12:00:00Z");
const PROVIDER_NAMESPACE = "topomare-ce";
const PROJECT_PATH = "field/rockdev";
const PROJECT_ID = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d20";

interface CapturedRequest {
  url: URL;
  method: string;
  headers: Headers;
  body: string | null;
}

type FixtureOverride = (
  request: CapturedRequest,
  requestNumber: number,
) => Response | undefined | Promise<Response | undefined>;

function fixtureFetch(override?: FixtureOverride): {
  fetch: MerginCeFetch;
  requests: CapturedRequest[];
} {
  const requests: CapturedRequest[] = [];
  const fetch: MerginCeFetch = async (input, init) => {
    const request: CapturedRequest = {
      url: new URL(input.toString()),
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? init.body : null,
    };
    requests.push(request);
    const replacement = await override?.(request, requests.length);
    if (replacement) return replacement;

    if (request.url.pathname === "/config") return jsonResponse(configFixture);
    if (request.url.pathname === "/v1/auth/login") return jsonResponse(loginFixture);
    if (request.url.pathname === "/v1/project/field/rockdev") {
      return request.url.searchParams.get("version") === "v4"
        ? jsonResponse(projectV4Fixture)
        : jsonResponse(currentProjectFixture);
    }
    if (
      request.url.pathname ===
      "/v1/project/version/018fd3dd-7f55-7c33-b2c7-66c6f7f14d20/v4"
    ) {
      return jsonResponse(versionV4Fixture);
    }
    if (request.url.pathname === "/v1/project/raw/field/rockdev") {
      return new Response(companionV4Fixture, {
        status: 200,
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }
    throw new Error(`unexpected fixture request: ${request.method} ${request.url.pathname}`);
  };
  return { fetch, requests };
}

function transport(fetch: MerginCeFetch, input?: {
  readCredential?: () => Promise<unknown>;
  requestTimeoutMs?: number;
  metadataMaxBytes?: number;
}): MerginCe2025_7_3HttpTransport {
  return new MerginCe2025_7_3HttpTransport({
    baseUrl: "http://127.0.0.1:5000",
    providerNamespace: PROVIDER_NAMESPACE,
    readCredential:
      input?.readCredential ??
      (async () => ({ login: "rockdev-reader", password: "reader-password" })),
    fetch,
    now: () => FIXED_NOW,
    ...(input?.requestTimeoutMs === undefined
      ? {}
      : { requestTimeoutMs: input.requestTimeoutMs }),
    ...(input?.metadataMaxBytes === undefined
      ? {}
      : { metadataMaxBytes: input.metadataMaxBytes }),
  });
}

async function readV4(instance: MerginCe2025_7_3HttpTransport): Promise<unknown | null> {
  return instance.readFinalProjectVersion({
    providerNamespace: PROVIDER_NAMESPACE,
    expectedProjectId: PROJECT_ID,
    projectPath: PROJECT_PATH,
    expectedVersion: 4,
  });
}

describe("Mergin CE 2025.7.3 HTTP transport", () => {
  it("authenticates and binds the Topomare companion to the exact immutable upstream version", async () => {
    const fixture = fixtureFetch();
    const instance = transport(fixture.fetch);

    await expect(instance.readCompatibilityDocument()).resolves.toEqual({
      product: "Mergin Maps Server",
      edition: "CE",
      version: "2025.7.3",
    });
    await expect(readV4(instance)).resolves.toEqual({
      schemaVersion: 1,
      finalized: true,
      provenanceKind: "ROCKDEV_VERSION_COMPANION_V1",
      providerNamespace: PROVIDER_NAMESPACE,
      upstreamProjectId: PROJECT_ID,
      projectPath: PROJECT_PATH,
      projectVersion: 4,
      versionManifestSha256: "d9f5c517abe3e2a6e26eeecbcb98c63705e264c6a54930d7a6b3e6328a4210dd",
      fieldSchemaVersion: "rockdev-qgis-v1",
      merginAuthor: "field-scout",
      changes: [
        {
          operation: "UPSERT",
          entityKind: "SITE",
          featureId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2d",
          payload: { name: "Fixture boulder field", siteState: "POTENTIAL" },
        },
      ],
    });

    expect(fixture.requests.map((request) => request.url.pathname)).toEqual([
      "/config",
      "/v1/auth/login",
      "/v1/project/field/rockdev",
      "/v1/project/field/rockdev",
      "/v1/project/version/018fd3dd-7f55-7c33-b2c7-66c6f7f14d20/v4",
      "/v1/project/raw/field/rockdev",
    ]);
    expect(fixture.requests[1]?.method).toBe("POST");
    expect(JSON.parse(fixture.requests[1]?.body ?? "null")).toEqual({
      login: "rockdev-reader",
      password: "reader-password",
    });
    for (const request of fixture.requests.slice(2)) {
      expect(request.headers.get("authorization")).toBe("Bearer fixture-reader-token");
    }
    expect(fixture.requests[3]?.url.searchParams.get("version")).toBe("v4");
    expect(fixture.requests[5]?.url.searchParams.get("file")).toBe(
      ROCKDEV_VERSION_COMPANION_PATH,
    );
    expect(fixture.requests[5]?.url.searchParams.get("version")).toBe("v4");
  });

  it("verifies and emits native empty Mergin v0 without a fictional companion", async () => {
    const fixture = fixtureFetch((request) => {
      if (request.url.pathname === "/v1/project/field/rockdev") {
        return request.url.searchParams.get("version") === "v0"
          ? jsonResponse(projectV0Fixture)
          : jsonResponse(currentProjectV0Fixture);
      }
      if (request.url.pathname === `/v1/project/version/${PROJECT_ID}/v0`) {
        return jsonResponse(versionV0Fixture);
      }
      return undefined;
    });

    await expect(
      transport(fixture.fetch).readFinalProjectVersion({
        providerNamespace: PROVIDER_NAMESPACE,
        expectedProjectId: PROJECT_ID,
        projectPath: PROJECT_PATH,
        expectedVersion: 0,
      }),
    ).resolves.toEqual({
      schemaVersion: 1,
      finalized: true,
      provenanceKind: "MERGIN_NATIVE_EMPTY_V0",
      providerNamespace: PROVIDER_NAMESPACE,
      upstreamProjectId: PROJECT_ID,
      projectPath: PROJECT_PATH,
      projectVersion: 0,
      versionManifestSha256: "a4224498b380b6a2f916f6e3361d9e64ce12e1797080913ad92340e4a15ae716",
      merginAuthor: "project-creator",
      changes: [],
    });
    expect(fixture.requests.map((request) => request.url.pathname)).toEqual([
      "/config",
      "/v1/auth/login",
      "/v1/project/field/rockdev",
      "/v1/project/field/rockdev",
      `/v1/project/version/${PROJECT_ID}/v0`,
    ]);
    expect(
      fixture.requests.some((request) => request.url.pathname.includes("/raw/")),
    ).toBe(false);
  });

  it("rejects a non-empty v0 instead of treating it as a trusted baseline", async () => {
    const nonEmptyV0 = JSON.stringify({
      ...(JSON.parse(projectV0Fixture) as Record<string, unknown>),
      files: [
        {
          path: "unexpected.gpkg",
          size: 1,
          checksum: "1".repeat(40),
        },
      ],
    });
    const fixture = fixtureFetch((request) => {
      if (request.url.pathname === "/v1/project/field/rockdev") {
        return request.url.searchParams.get("version") === "v0"
          ? jsonResponse(nonEmptyV0)
          : jsonResponse(currentProjectV0Fixture);
      }
      if (request.url.pathname === `/v1/project/version/${PROJECT_ID}/v0`) {
        return jsonResponse(versionV0Fixture);
      }
      return undefined;
    });

    await expect(
      transport(fixture.fetch).readFinalProjectVersion({
        providerNamespace: PROVIDER_NAMESPACE,
        expectedProjectId: PROJECT_ID,
        projectPath: PROJECT_PATH,
        expectedVersion: 0,
      }),
    ).rejects.toMatchObject({ code: "invalid_native_v0_baseline" });
  });

  it("compares the immutable upstream UUID before deciding the cursor is current", async () => {
    const replacementId = "118fd3dd-7f55-7c33-b2c7-66c6f7f14d20";
    const fixture = fixtureFetch((request) => {
      if (request.url.pathname === "/v1/project/field/rockdev" && !request.url.search) {
        return jsonResponse(
          currentProjectFixture
            .replace(PROJECT_ID, replacementId)
            .replace('"version": "v5"', '"version": "v3"'),
        );
      }
      return undefined;
    });

    await expect(readV4(transport(fixture.fetch))).rejects.toMatchObject({
      code: "upstream_project_identity_mismatch",
    });
    expect(fixture.requests).toHaveLength(3);
  });

  it("orders Unicode manifest paths by code point independently of locale data", () => {
    const paths = ["中.gpkg", "é.gpkg", "z.gpkg", "😀.gpkg", "e\u0301.gpkg", "Ω.gpkg"];
    expect(paths.sort(compareMerginManifestPaths)).toEqual([
      "e\u0301.gpkg",
      "z.gpkg",
      "é.gpkg",
      "Ω.gpkg",
      "中.gpkg",
      "😀.gpkg",
    ]);
  });

  it("derives one Unicode manifest digest regardless of upstream file order", async () => {
    const project = JSON.parse(projectV4Fixture) as {
      files: Array<{ path: string; size: number; checksum: string }>;
    };
    const unicodeFiles = [
      { path: "中.gpkg", size: 10, checksum: "2".repeat(40) },
      { path: "é.gpkg", size: 11, checksum: "3".repeat(40) },
      { path: "e\u0301.gpkg", size: 12, checksum: "4".repeat(40) },
      { path: "😀.gpkg", size: 13, checksum: "5".repeat(40) },
    ];
    const digestFor = async (
      files: Array<{ path: string; size: number; checksum: string }>,
    ): Promise<string> => {
      const fixture = fixtureFetch((request) => {
        if (
          request.url.pathname === "/v1/project/field/rockdev" &&
          request.url.searchParams.get("version") === "v4"
        ) {
          return jsonResponse(JSON.stringify({ ...project, files }));
        }
        return undefined;
      });
      const result = (await readV4(transport(fixture.fetch))) as {
        versionManifestSha256: string;
      };
      return result.versionManifestSha256;
    };
    const inventory = [...project.files, ...unicodeFiles];

    const forward = await digestFor(inventory);
    const reverse = await digestFor([...inventory].reverse());
    expect(forward).toMatch(/^[a-f0-9]{64}$/u);
    expect(reverse).toBe(forward);
  });

  it("returns null only when the registered sequential version has not been created yet", async () => {
    const fixture = fixtureFetch((request) => {
      if (request.url.pathname !== "/v1/project/field/rockdev" || request.url.search) {
        return undefined;
      }
      return jsonResponse(currentProjectFixture.replace('"version": "v5"', '"version": "v3"'));
    });

    await expect(readV4(transport(fixture.fetch))).resolves.toBeNull();
    expect(fixture.requests.map((request) => request.url.pathname)).toEqual([
      "/config",
      "/v1/auth/login",
      "/v1/project/field/rockdev",
    ]);
  });

  it("fails closed on an expected-version gap once Mergin reports a later version", async () => {
    const fixture = fixtureFetch((request) => {
      if (
        request.url.pathname === "/v1/project/field/rockdev" &&
        request.url.searchParams.get("version") === "v4"
      ) {
        return new Response(null, { status: 404 });
      }
      return undefined;
    });

    await expect(readV4(transport(fixture.fetch))).rejects.toMatchObject({
      code: "project_version_gap",
      status: 404,
    });
  });

  it("rejects config drift and oversized responses at strict response boundaries", async () => {
    const driftedConfig = JSON.stringify({
      ...(JSON.parse(configFixture) as Record<string, unknown>),
      undocumented_future_field: true,
    });
    const driftFixture = fixtureFetch((request) =>
      request.url.pathname === "/config" ? jsonResponse(driftedConfig) : undefined,
    );
    await expect(
      transport(driftFixture.fetch).readCompatibilityDocument(),
    ).rejects.toMatchObject({ code: "invalid_mergin_response" });

    const largeFixture = fixtureFetch((request) =>
      request.url.pathname === "/config"
        ? new Response("{}", {
            status: 200,
            headers: { "content-type": "application/json", "content-length": "257" },
          })
        : undefined,
    );
    await expect(
      transport(largeFixture.fetch, { metadataMaxBytes: 256 }).readCompatibilityDocument(),
    ).rejects.toMatchObject({ code: "response_too_large" });
  });

  it("verifies the raw companion against Mergin's exact-version size and SHA-1 metadata", async () => {
    const fixture = fixtureFetch((request) => {
      if (request.url.pathname === "/v1/project/raw/field/rockdev") {
        return new Response(companionV4Fixture.replace("Fixture", "FixturE"), {
          status: 200,
          headers: { "content-type": "text/plain" },
        });
      }
      return undefined;
    });

    await expect(readV4(transport(fixture.fetch))).rejects.toMatchObject({
      code: "version_companion_integrity_failure",
    });
  });

  it("rejects a carried-forward companion that was not written by the expected version", async () => {
    const version = JSON.parse(versionV4Fixture) as {
      changes: { updated: Array<{ path: string }> };
    };
    version.changes.updated = version.changes.updated.filter(
      (file) => file.path !== ROCKDEV_VERSION_COMPANION_PATH,
    );
    const fixture = fixtureFetch((request) =>
      request.url.pathname.startsWith("/v1/project/version/")
        ? jsonResponse(JSON.stringify(version))
        : undefined,
    );

    await expect(readV4(transport(fixture.fetch))).rejects.toMatchObject({
      code: "invalid_final_version_companion",
    });
  });

  it("refreshes one rejected bearer session without changing API shape", async () => {
    let loginCount = 0;
    let currentProjectCount = 0;
    const fixture = fixtureFetch((request) => {
      if (request.url.pathname === "/v1/auth/login") {
        loginCount += 1;
        return jsonResponse(
          loginFixture.replace(
            "fixture-reader-token",
            loginCount === 1 ? "rejected-reader-token" : "refreshed-reader-token",
          ),
        );
      }
      if (request.url.pathname === "/v1/project/field/rockdev" && !request.url.search) {
        currentProjectCount += 1;
        if (currentProjectCount === 1) return new Response(null, { status: 401 });
      }
      return undefined;
    });

    await expect(readV4(transport(fixture.fetch))).resolves.toMatchObject({ projectVersion: 4 });
    expect(loginCount).toBe(2);
    expect(
      fixture.requests
        .filter((request) => request.url.pathname === "/v1/project/field/rockdev")
        .map((request) => request.headers.get("authorization")),
    ).toEqual([
      "Bearer rejected-reader-token",
      "Bearer refreshed-reader-token",
      "Bearer refreshed-reader-token",
    ]);
  });

  it("times out bounded requests and never exposes credentials or upstream error bodies", async () => {
    const hangingFetch: MerginCeFetch = async (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("internal timeout detail")), {
          once: true,
        });
      });
    await expect(
      transport(hangingFetch, { requestTimeoutMs: 25 }).readCompatibilityDocument(),
    ).rejects.toMatchObject({ code: "upstream_timeout" });

    const loginBodySecret = "server-echoed-reader-password-and-token";
    const credential = { login: "secret-login", password: "secret-password" };
    const fixture = fixtureFetch((request) =>
      request.url.pathname === "/v1/auth/login"
        ? new Response(loginBodySecret, { status: 401, headers: { "content-type": "text/plain" } })
        : undefined,
    );
    let caught: unknown;
    try {
      await readV4(
        transport(fixture.fetch, {
          readCredential: async () => credential,
        }),
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(MerginCeHttpTransportError);
    const rendered = `${String(caught)} ${JSON.stringify(caught)}`;
    expect(rendered).not.toContain(credential.login);
    expect(rendered).not.toContain(credential.password);
    expect(rendered).not.toContain(loginBodySecret);
    expect(rendered).not.toContain("fixture-reader-token");
  });

  it("requires HTTPS outside explicit loopback development origins", () => {
    expect(
      () =>
        new MerginCe2025_7_3HttpTransport({
          baseUrl: "http://mergin.example.invalid",
          providerNamespace: PROVIDER_NAMESPACE,
          readCredential: async () => ({ login: "reader", password: "password" }),
          fetch: fixtureFetch().fetch,
        }),
    ).toThrow(/HTTPS except on loopback/u);
    expect(
      () =>
        new MerginCe2025_7_3HttpTransport({
          baseUrl: "http://127.attacker.example.invalid",
          providerNamespace: PROVIDER_NAMESPACE,
          readCredential: async () => ({ login: "reader", password: "password" }),
          fetch: fixtureFetch().fetch,
        }),
    ).toThrow(/HTTPS except on loopback/u);
    expect(
      () =>
        new MerginCe2025_7_3HttpTransport({
          baseUrl: "https://user:secret@mergin.example.invalid/private?token=secret",
          providerNamespace: PROVIDER_NAMESPACE,
          readCredential: async () => ({ login: "reader", password: "password" }),
          fetch: fixtureFetch().fetch,
        }),
    ).toThrow(/without credentials or a path/u);
  });
});

function jsonResponse(body: string): Response {
  return new Response(body, {
    status: 200,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}
