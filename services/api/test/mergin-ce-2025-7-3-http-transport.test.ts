import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import {
  compareMerginManifestPaths,
  MerginCe2025_7_3HttpTransport,
  MerginCeHttpTransportError,
  MerginGeoPackageExtractionError,
  type MerginCeFetch,
  type MerginGeoPackageExtractor,
} from "../src/rockdev/mergin-ce-2025-7-3-http-transport.js";

const fixtureDirectory = new URL("./fixtures/mergin-ce-2025-7-3/", import.meta.url);
const [
  configFixture,
  loginFixture,
  currentProjectFixture,
  projectV4Fixture,
  versionV4Fixture,
  currentProjectV0Fixture,
  projectV0Fixture,
  versionV0Fixture,
] = await Promise.all(
  [
    "config.json",
    "login.json",
    "project-current.json",
    "project-v4.json",
    "version-v4.json",
    "project-current-v0.json",
    "project-v0.json",
    "version-v0.json",
  ].map((name) => readFile(new URL(name, fixtureDirectory), "utf8")),
);

const FIXED_NOW = Date.parse("2026-08-16T12:00:00Z");
const PROVIDER_NAMESPACE = "topomare-ce";
const PROJECT_PATH = "field/rockdev";
const PROJECT_ID = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d20";
const FIELD_SCHEMA_VERSION = "rockdev-qgis-v1";
const FEATURE_ID = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2d";
const SOURCE_BYTES = new Uint8Array(2048).fill(0x52);
const SOURCE_SHA1 = createHash("sha1").update(SOURCE_BYTES).digest("hex");
const PREVIOUS_SOURCE_SHA1 = "0".repeat(40);
const SOURCE_SHA256 = createHash("sha256").update(SOURCE_BYTES).digest("hex");
const ATTACHMENT_PATH = "photos/target.png";
const ATTACHMENT_MTIME = "2026-08-16T10:30:00Z";
const projectV3Fixture = JSON.stringify({
  ...(JSON.parse(projectV4Fixture) as Record<string, unknown>),
  version: "v3",
  files: [{
    ...((JSON.parse(projectV4Fixture) as { files: Array<Record<string, unknown>> }).files[0]!),
    checksum: PREVIOUS_SOURCE_SHA1,
  }],
});
const NATIVE_CHANGESET = [
  {
    table: "development_sites",
    type: "update" as const,
    changes: [
      { column: 4, name: "site_state", type: "text", old: "POTENTIAL_UNVISITED", new: "SCOUTED" },
    ],
  },
];
const EXTRACTED_CHANGES = [
  {
    operation: "UPSERT" as const,
    entityKind: "SITE" as const,
    featureId: FEATURE_ID,
    payload: { name: "Fixture boulder field", siteState: "SCOUTED", potential: 2 },
  },
];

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

interface MerginFileFixture {
  path: string;
  size: number;
  checksum: string;
  mtime: string;
}

interface AttachmentHistoryFixtureInput {
  added?: MerginFileFixture[];
  updated?: MerginFileFixture[];
  removed?: MerginFileFixture[];
  previousFiles?: MerginFileFixture[];
  snapshotFile?: MerginFileFixture;
  versionOverrides?: Record<string, unknown>;
  previousProjectOverrides?: Record<string, unknown>;
}

function attachmentFile(
  checksum = SOURCE_SHA1,
  overrides: Partial<MerginFileFixture> = {},
): MerginFileFixture {
  return {
    path: ATTACHMENT_PATH,
    size: SOURCE_BYTES.byteLength,
    checksum,
    mtime: ATTACHMENT_MTIME,
    ...overrides,
  };
}

function attachmentHistoryFixture(input: AttachmentHistoryFixtureInput): {
  fetch: MerginCeFetch;
  requests: CapturedRequest[];
} {
  const project = JSON.parse(projectV4Fixture) as {
    files: MerginFileFixture[];
    [key: string]: unknown;
  };
  const version = JSON.parse(versionV4Fixture) as {
    changes: {
      added: MerginFileFixture[];
      updated: MerginFileFixture[];
      removed: MerginFileFixture[];
    };
    [key: string]: unknown;
  };
  const previousProject = JSON.parse(projectV3Fixture) as {
    files: MerginFileFixture[];
    [key: string]: unknown;
  };
  const currentProjectBody = JSON.stringify({
    ...project,
    files: [...project.files, input.snapshotFile ?? attachmentFile()],
  });
  const versionBody = JSON.stringify({
    ...version,
    ...input.versionOverrides,
    changes: {
      added: [...version.changes.added, ...(input.added ?? [])],
      updated: [...version.changes.updated, ...(input.updated ?? [])],
      removed: [...version.changes.removed, ...(input.removed ?? [])],
    },
  });
  const previousProjectBody = JSON.stringify({
    ...previousProject,
    ...input.previousProjectOverrides,
    files: [...previousProject.files, ...(input.previousFiles ?? [])],
  });
  return fixtureFetch((request) => {
    if (request.url.pathname === "/v1/project/field/rockdev") {
      const requestedVersion = request.url.searchParams.get("version");
      if (requestedVersion === "v4") return jsonResponse(currentProjectBody);
      if (requestedVersion === "v3") return jsonResponse(previousProjectBody);
    }
    if (request.url.pathname === `/v1/project/version/${PROJECT_ID}/v4`) {
      return jsonResponse(versionBody);
    }
    return undefined;
  });
}

async function attachmentHistoryManifest(
  instance: MerginCe2025_7_3HttpTransport,
): Promise<string> {
  const version = (await readV4(instance)) as { versionManifestSha256: string };
  return version.versionManifestSha256;
}

function readAttachmentHistory(
  instance: MerginCe2025_7_3HttpTransport,
  expectedVersionManifestSha256: string,
): ReturnType<MerginCe2025_7_3HttpTransport["readHistoricalAttachment"]> {
  return instance.readHistoricalAttachment({
    providerNamespace: PROVIDER_NAMESPACE,
    expectedProjectId: PROJECT_ID,
    projectPath: PROJECT_PATH,
    expectedVersion: 4,
    expectedVersionManifestSha256,
    expectedMerginAuthor: "field-scout",
    relativePath: ATTACHMENT_PATH,
  });
}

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
      const requestedVersion = request.url.searchParams.get("version");
      if (requestedVersion === "v4") return jsonResponse(projectV4Fixture);
      if (requestedVersion === "v3") return jsonResponse(projectV3Fixture);
      return jsonResponse(currentProjectFixture);
    }
    if (request.url.pathname === `/v1/project/version/${PROJECT_ID}/v4`) {
      return jsonResponse(versionV4Fixture);
    }
    if (request.url.pathname === "/v1/project/raw/field/rockdev") {
      return binaryResponse(SOURCE_BYTES);
    }
    if (request.url.pathname === "/v1/resource/changesets/field/rockdev/v4") {
      return jsonResponse(JSON.stringify(NATIVE_CHANGESET));
    }
    throw new Error(`unexpected fixture request: ${request.method} ${request.url.pathname}`);
  };
  return { fetch, requests };
}

function defaultExtractor(): MerginGeoPackageExtractor {
  return async () => ({
    fieldSchemaVersion: FIELD_SCHEMA_VERSION,
    changes: EXTRACTED_CHANGES,
  });
}

function transport(
  fetch: MerginCeFetch,
  input?: {
    readCredential?: () => Promise<unknown>;
    extractGeoPackage?: MerginGeoPackageExtractor;
    requestTimeoutMs?: number;
    metadataMaxBytes?: number;
    geoPackageMaxBytes?: number;
    attachmentMaxBytes?: number;
  },
): MerginCe2025_7_3HttpTransport {
  return new MerginCe2025_7_3HttpTransport({
    baseUrl: "http://127.0.0.1:5000",
    providerNamespace: PROVIDER_NAMESPACE,
    readCredential:
      input?.readCredential ??
      (async () => ({ login: "rockdev-reader", password: "reader-password" })),
    extractGeoPackage: input?.extractGeoPackage ?? defaultExtractor(),
    fetch,
    now: () => FIXED_NOW,
    ...(input?.requestTimeoutMs === undefined
      ? {}
      : { requestTimeoutMs: input.requestTimeoutMs }),
    ...(input?.metadataMaxBytes === undefined
      ? {}
      : { metadataMaxBytes: input.metadataMaxBytes }),
    ...(input?.geoPackageMaxBytes === undefined
      ? {}
      : { geoPackageMaxBytes: input.geoPackageMaxBytes }),
    ...(input?.attachmentMaxBytes === undefined
      ? {}
      : { attachmentMaxBytes: input.attachmentMaxBytes }),
  });
}

async function readV4(instance: MerginCe2025_7_3HttpTransport): Promise<unknown | null> {
  return instance.readFinalProjectVersion({
    providerNamespace: PROVIDER_NAMESPACE,
    expectedProjectId: PROJECT_ID,
    projectPath: PROJECT_PATH,
    expectedVersion: 4,
    fieldSchemaVersion: FIELD_SCHEMA_VERSION,
  });
}

describe("Mergin CE 2025.7.3 HTTP transport", () => {
  it("re-fetches one exact historical manifest entry and verifies its bytes", async () => {
    const fixture = fixtureFetch();
    const instance = transport(fixture.fetch);
    const version = (await readV4(instance)) as { versionManifestSha256: string };

    await expect(instance.readHistoricalAttachment({
      providerNamespace: PROVIDER_NAMESPACE,
      expectedProjectId: PROJECT_ID,
      projectPath: PROJECT_PATH,
      expectedVersion: 4,
      expectedVersionManifestSha256: version.versionManifestSha256,
      expectedMerginAuthor: "field-scout",
      relativePath: "rockdev.gpkg",
    })).resolves.toMatchObject({
      schemaVersion: 1,
      providerNamespace: PROVIDER_NAMESPACE,
      upstreamProjectId: PROJECT_ID,
      projectPath: PROJECT_PATH,
      projectVersion: 4,
      versionManifestSha256: version.versionManifestSha256,
      merginAuthor: "field-scout",
      versionCreatedAt: "2026-08-16T10:30:00.000Z",
      relativePath: "rockdev.gpkg",
      manifestFileChangeKind: "UPDATED",
      previousManifestFileSha1: PREVIOUS_SOURCE_SHA1,
      manifestFileSha1: SOURCE_SHA1,
      manifestFileByteSize: SOURCE_BYTES.byteLength,
      bytes: SOURCE_BYTES,
    });
    const historicalRaw = fixture.requests.at(-1);
    expect(historicalRaw?.url.pathname).toBe("/v1/project/raw/field/rockdev");
    expect(historicalRaw?.url.searchParams.get("file")).toBe("rockdev.gpkg");
    expect(historicalRaw?.url.searchParams.get("version")).toBe("v4");
  });

  it("proves an ADDED attachment was absent from the exact prior snapshot", async () => {
    const fixture = attachmentHistoryFixture({
      added: [attachmentFile()],
      removed: [attachmentFile("4".repeat(40), { path: "photos/old-name.png" })],
    });
    const instance = transport(fixture.fetch);
    const manifest = await attachmentHistoryManifest(instance);

    await expect(readAttachmentHistory(instance, manifest)).resolves.toMatchObject({
      relativePath: ATTACHMENT_PATH,
      manifestFileChangeKind: "ADDED",
      previousManifestFileSha1: null,
      manifestFileSha1: SOURCE_SHA1,
      manifestFileByteSize: SOURCE_BYTES.byteLength,
      bytes: SOURCE_BYTES,
    });
  });

  it("proves an UPDATED attachment had a distinct SHA1 in the exact prior snapshot", async () => {
    const fixture = attachmentHistoryFixture({
      updated: [attachmentFile()],
      previousFiles: [attachmentFile(PREVIOUS_SOURCE_SHA1)],
    });
    const instance = transport(fixture.fetch);
    const manifest = await attachmentHistoryManifest(instance);

    await expect(readAttachmentHistory(instance, manifest)).resolves.toMatchObject({
      relativePath: ATTACHMENT_PATH,
      manifestFileChangeKind: "UPDATED",
      previousManifestFileSha1: PREVIOUS_SOURCE_SHA1,
      manifestFileSha1: SOURCE_SHA1,
      manifestFileByteSize: SOURCE_BYTES.byteLength,
      bytes: SOURCE_BYTES,
    });
  });

  it.each([
    ["omitted from all vN change sets", {}],
    ["listed as REMOVED", { removed: [attachmentFile()] }],
    [
      "listed as both ADDED and REMOVED",
      { added: [attachmentFile()], removed: [attachmentFile()] },
    ],
    [
      "listed as both ADDED and UPDATED",
      { added: [attachmentFile()], updated: [attachmentFile()] },
    ],
    [
      "duplicated in the ADDED list",
      { added: [attachmentFile(), attachmentFile()] },
    ],
    [
      "duplicated in the UPDATED list",
      {
        updated: [attachmentFile(), attachmentFile()],
        previousFiles: [attachmentFile(PREVIOUS_SOURCE_SHA1)],
      },
    ],
    [
      "declared ADDED despite a pre-existing prior path",
      {
        added: [attachmentFile()],
        previousFiles: [attachmentFile(PREVIOUS_SOURCE_SHA1)],
      },
    ],
    ["declared UPDATED despite a missing prior path", { updated: [attachmentFile()] }],
    [
      "declared UPDATED with an identical prior SHA1",
      { updated: [attachmentFile()], previousFiles: [attachmentFile()] },
    ],
    [
      "bound to a change descriptor with a different SHA1",
      {
        updated: [attachmentFile("1".repeat(40))],
        previousFiles: [attachmentFile(PREVIOUS_SOURCE_SHA1)],
      },
    ],
    [
      "bound to a change descriptor with a different byte size",
      {
        updated: [attachmentFile(SOURCE_SHA1, { size: SOURCE_BYTES.byteLength + 1 })],
        previousFiles: [attachmentFile(PREVIOUS_SOURCE_SHA1)],
      },
    ],
  ] satisfies Array<[string, AttachmentHistoryFixtureInput]>) (
    "rejects an attachment target $0",
    async (_label, input) => {
      const fixture = attachmentHistoryFixture(input);
      const instance = transport(fixture.fetch);
      const manifest = await attachmentHistoryManifest(instance);

      await expect(readAttachmentHistory(instance, manifest)).rejects.toMatchObject({
        code: "historical_attachment_identity_mismatch",
      });
    },
  );

  it.each([
    [
      "project UUID",
      { id: "118fd3dd-7f55-7c33-b2c7-66c6f7f14d20" },
      "project_version_identity_mismatch",
    ],
    ["project namespace", { namespace: "another-field" }, "project_identity_mismatch"],
    ["project name", { name: "another-project" }, "project_identity_mismatch"],
    ["project version", { version: "v2" }, "project_version_identity_mismatch"],
  ])("rejects prior-snapshot $0 drift", async (
    _label,
    previousProjectOverrides,
    expectedCode,
  ) => {
    const fixture = attachmentHistoryFixture({
      updated: [attachmentFile()],
      previousFiles: [attachmentFile(PREVIOUS_SOURCE_SHA1)],
      previousProjectOverrides,
    });
    const instance = transport(fixture.fetch);
    const manifest = await attachmentHistoryManifest(instance);

    await expect(readAttachmentHistory(instance, manifest)).rejects.toMatchObject({
      code: expectedCode,
    });
  });

  it("rejects duplicate prior-snapshot paths and a cross-author claim", async () => {
    const duplicateFixture = attachmentHistoryFixture({
      updated: [attachmentFile()],
      previousFiles: [
        attachmentFile(PREVIOUS_SOURCE_SHA1),
        attachmentFile("2".repeat(40)),
      ],
    });
    const duplicateInstance = transport(duplicateFixture.fetch);
    const duplicateManifest = await attachmentHistoryManifest(duplicateInstance);
    await expect(
      readAttachmentHistory(duplicateInstance, duplicateManifest),
    ).rejects.toMatchObject({ code: "invalid_mergin_response" });

    const authorFixture = attachmentHistoryFixture({
      updated: [attachmentFile()],
      previousFiles: [attachmentFile(PREVIOUS_SOURCE_SHA1)],
      versionOverrides: { author: "another-author" },
    });
    const authorInstance = transport(authorFixture.fetch);
    const authorManifest = await attachmentHistoryManifest(authorInstance);
    await expect(readAttachmentHistory(authorInstance, authorManifest)).rejects.toMatchObject({
      code: "historical_attachment_identity_mismatch",
    });
  });

  it("rejects historical manifest, author, byte, and size drift", async () => {
    const baselineFixture = fixtureFetch();
    const baseline = transport(baselineFixture.fetch);
    const version = (await readV4(baseline)) as { versionManifestSha256: string };
    await expect(baseline.readHistoricalAttachment({
      providerNamespace: PROVIDER_NAMESPACE,
      expectedProjectId: PROJECT_ID,
      projectPath: PROJECT_PATH,
      expectedVersion: 4,
      expectedVersionManifestSha256: "0".repeat(64),
      expectedMerginAuthor: "field-scout",
      relativePath: "rockdev.gpkg",
    })).rejects.toMatchObject({ code: "historical_attachment_identity_mismatch" });

    const corruptFixture = fixtureFetch((request, requestNumber) =>
      request.url.pathname === "/v1/project/raw/field/rockdev" && requestNumber > 7
        ? binaryResponse(new Uint8Array(SOURCE_BYTES).fill(0x51))
        : undefined,
    );
    const corrupt = transport(corruptFixture.fetch);
    await readV4(corrupt);
    await expect(corrupt.readHistoricalAttachment({
      providerNamespace: PROVIDER_NAMESPACE,
      expectedProjectId: PROJECT_ID,
      projectPath: PROJECT_PATH,
      expectedVersion: 4,
      expectedVersionManifestSha256: version.versionManifestSha256,
      expectedMerginAuthor: "field-scout",
      relativePath: "rockdev.gpkg",
    })).rejects.toMatchObject({ code: "historical_attachment_integrity_failure" });

    const boundedFixture = fixtureFetch();
    const bounded = transport(boundedFixture.fetch, { attachmentMaxBytes: 1024 });
    await expect(bounded.readHistoricalAttachment({
      providerNamespace: PROVIDER_NAMESPACE,
      expectedProjectId: PROJECT_ID,
      projectPath: PROJECT_PATH,
      expectedVersion: 4,
      expectedVersionManifestSha256: version.versionManifestSha256,
      expectedMerginAuthor: "field-scout",
      relativePath: "rockdev.gpkg",
    })).rejects.toMatchObject({ code: "response_too_large" });
  });

  it("binds an integrity-checked historical GeoPackage and native GeoDiff to one immutable version", async () => {
    const fixture = fixtureFetch();
    const extractor = vi.fn(defaultExtractor());
    const instance = transport(fixture.fetch, { extractGeoPackage: extractor });

    await expect(instance.readCompatibilityDocument()).resolves.toEqual({
      product: "Mergin Maps Server",
      edition: "CE",
      imageTargetTag: "2025.7.3",
      reportedVersion: "2025.6.2",
      buildHash: "8e650d6ba51695ba3071b0a7ed34e864e1773aa8",
    });
    await expect(readV4(instance)).resolves.toMatchObject({
      schemaVersion: 1,
      finalized: true,
      provenanceKind: "MERGIN_NATIVE_GPKG_V1",
      providerNamespace: PROVIDER_NAMESPACE,
      upstreamProjectId: PROJECT_ID,
      projectPath: PROJECT_PATH,
      projectVersion: 4,
      versionManifestSha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
      fieldSchemaVersion: FIELD_SCHEMA_VERSION,
      merginAuthor: "field-scout",
      sourceGeoPackagePath: "rockdev.gpkg",
      sourceGeoPackageSize: SOURCE_BYTES.byteLength,
      sourceGeoPackageSha1: SOURCE_SHA1,
      sourceGeoPackageSha256: SOURCE_SHA256,
      sourceChangeKind: "UPDATED",
      nativeChangesetSha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
      changes: EXTRACTED_CHANGES,
    });

    expect(extractor).toHaveBeenCalledOnce();
    expect(extractor.mock.calls[0]?.[0]).toMatchObject({
      providerNamespace: PROVIDER_NAMESPACE,
      upstreamProjectId: PROJECT_ID,
      projectPath: PROJECT_PATH,
      projectVersion: 4,
      expectedFieldSchemaVersion: FIELD_SCHEMA_VERSION,
      merginAuthor: "field-scout",
      sourceGeoPackage: {
        path: "rockdev.gpkg",
        size: SOURCE_BYTES.byteLength,
        sha1: SOURCE_SHA1,
        sha256: SOURCE_SHA256,
        changeKind: "UPDATED",
      },
      nativeChangeset: NATIVE_CHANGESET,
      nativeChangesetSha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
    });
    expect(extractor.mock.calls[0]?.[0].sourceGeoPackage.bytes).not.toBe(SOURCE_BYTES);
    expect(fixture.requests.map((request) => request.url.pathname)).toEqual([
      "/config",
      "/v1/auth/login",
      "/v1/project/field/rockdev",
      "/v1/project/field/rockdev",
      `/v1/project/version/${PROJECT_ID}/v4`,
      "/v1/project/raw/field/rockdev",
      "/v1/resource/changesets/field/rockdev/v4",
    ]);
    expect(fixture.requests[5]?.url.searchParams.get("file")).toBe("rockdev.gpkg");
    expect(fixture.requests[5]?.url.searchParams.get("version")).toBe("v4");
    expect(fixture.requests[6]?.url.searchParams.get("path")).toBe("rockdev.gpkg");
  });

  it("emits the native empty v0 without reading a source file or invoking extraction", async () => {
    const extractor = vi.fn(defaultExtractor());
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
      transport(fixture.fetch, { extractGeoPackage: extractor }).readFinalProjectVersion({
        providerNamespace: PROVIDER_NAMESPACE,
        expectedProjectId: PROJECT_ID,
        projectPath: PROJECT_PATH,
        expectedVersion: 0,
        fieldSchemaVersion: FIELD_SCHEMA_VERSION,
      }),
    ).resolves.toMatchObject({
      provenanceKind: "MERGIN_NATIVE_EMPTY_V0",
      projectVersion: 0,
      versionManifestSha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
      merginAuthor: "project-creator",
      changes: [],
    });
    expect(extractor).not.toHaveBeenCalled();
    expect(fixture.requests.some((request) => request.url.pathname.includes("/raw/"))).toBe(false);
  });

  it("advances a file-unchanged version as an explicit domain no-op", async () => {
    const version = JSON.parse(versionV4Fixture) as {
      changes: { added: unknown[]; updated: unknown[]; removed: unknown[] };
    };
    version.changes.updated = [];
    const extractor = vi.fn(defaultExtractor());
    const fixture = fixtureFetch((request) =>
      request.url.pathname === `/v1/project/version/${PROJECT_ID}/v4`
        ? jsonResponse(JSON.stringify(version))
        : undefined,
    );

    await expect(
      readV4(transport(fixture.fetch, { extractGeoPackage: extractor })),
    ).resolves.toMatchObject({
      sourceChangeKind: "UNCHANGED",
      nativeChangesetSha256: null,
      changes: [],
      sourceGeoPackageSha256: SOURCE_SHA256,
    });
    expect(extractor).not.toHaveBeenCalled();
    expect(
      fixture.requests.some((request) => request.url.pathname.includes("/changesets/")),
    ).toBe(false);
  });

  it("extracts an added GeoPackage without inventing a native update changeset", async () => {
    const version = JSON.parse(versionV4Fixture) as {
      changes: { added: unknown[]; updated: unknown[]; removed: unknown[] };
    };
    version.changes.added = version.changes.updated;
    version.changes.updated = [];
    const extractor = vi.fn(defaultExtractor());
    const fixture = fixtureFetch((request) =>
      request.url.pathname === `/v1/project/version/${PROJECT_ID}/v4`
        ? jsonResponse(JSON.stringify(version))
        : undefined,
    );

    await expect(
      readV4(transport(fixture.fetch, { extractGeoPackage: extractor })),
    ).resolves.toMatchObject({ sourceChangeKind: "ADDED", nativeChangesetSha256: null });
    expect(extractor.mock.calls[0]?.[0].sourceGeoPackage.changeKind).toBe("ADDED");
    expect(extractor.mock.calls[0]?.[0].nativeChangeset).toBeNull();
    expect(
      fixture.requests.some((request) => request.url.pathname.includes("/changesets/")),
    ).toBe(false);
  });

  it("rejects an invalid or schema-mismatched extractor result", async () => {
    const fixture = fixtureFetch();
    await expect(
      readV4(transport(fixture.fetch, { extractGeoPackage: async () => ({ changes: [] }) })),
    ).rejects.toMatchObject({ code: "invalid_geopackage_extraction" });

    const secondFixture = fixtureFetch();
    await expect(
      readV4(
        transport(secondFixture.fetch, {
          extractGeoPackage: async () => ({ fieldSchemaVersion: "another-schema", changes: [] }),
        }),
      ),
    ).rejects.toMatchObject({ code: "field_schema_version_mismatch" });

    const driftFixture = fixtureFetch();
    await expect(
      readV4(
        transport(driftFixture.fetch, {
          extractGeoPackage: async () => {
            throw new MerginGeoPackageExtractionError("geopackage_schema_drift");
          },
        }),
      ),
    ).rejects.toMatchObject({ code: "geopackage_schema_drift" });
  });

  it("fails closed when raw bytes or native GeoDiff do not match the immutable metadata", async () => {
    const corruptFixture = fixtureFetch((request) =>
      request.url.pathname === "/v1/project/raw/field/rockdev"
        ? binaryResponse(new Uint8Array(SOURCE_BYTES).fill(0x53))
        : undefined,
    );
    await expect(readV4(transport(corruptFixture.fetch))).rejects.toMatchObject({
      code: "source_geopackage_integrity_failure",
    });

    const missingDiffFixture = fixtureFetch((request) =>
      request.url.pathname.includes("/v1/resource/changesets/")
        ? new Response(null, { status: 404 })
        : undefined,
    );
    await expect(readV4(transport(missingDiffFixture.fetch))).rejects.toMatchObject({
      code: "native_changeset_unavailable",
      status: 404,
    });
  });

  it("rejects a non-empty native v0 baseline", async () => {
    const nonEmptyV0 = JSON.stringify({
      ...(JSON.parse(projectV0Fixture) as Record<string, unknown>),
      files: [{ path: "unexpected.gpkg", size: 1, checksum: "1".repeat(40) }],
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
        fieldSchemaVersion: FIELD_SCHEMA_VERSION,
      }),
    ).rejects.toMatchObject({ code: "invalid_native_v0_baseline" });
  });

  it("compares the immutable project UUID before deciding the cursor is current", async () => {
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
  });

  it("orders manifest paths by Unicode scalar value independently of locale data", () => {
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

  it("derives one manifest digest regardless of upstream file order", async () => {
    const project = JSON.parse(projectV4Fixture) as {
      files: Array<{ path: string; size: number; checksum: string }>;
    };
    const additional = [
      { path: "中.gpkg", size: 10, checksum: "2".repeat(40) },
      { path: "é.gpkg", size: 11, checksum: "3".repeat(40) },
      { path: "e\u0301.gpkg", size: 12, checksum: "4".repeat(40) },
      { path: "😀.gpkg", size: 13, checksum: "5".repeat(40) },
    ];
    const digestFor = async (files: typeof project.files): Promise<string> => {
      const fixture = fixtureFetch((request) =>
        request.url.pathname === "/v1/project/field/rockdev" &&
        request.url.searchParams.get("version") === "v4"
          ? jsonResponse(JSON.stringify({ ...project, files }))
          : undefined,
      );
      const result = (await readV4(transport(fixture.fetch))) as {
        versionManifestSha256: string;
      };
      return result.versionManifestSha256;
    };
    const inventory = [...project.files, ...additional];
    expect(await digestFor([...inventory].reverse())).toBe(await digestFor(inventory));
  });

  it("returns null only before the registered sequential version exists and fails on a gap", async () => {
    const absentFixture = fixtureFetch((request) =>
      request.url.pathname === "/v1/project/field/rockdev" && !request.url.search
        ? jsonResponse(currentProjectFixture.replace('"version": "v5"', '"version": "v3"'))
        : undefined,
    );
    await expect(readV4(transport(absentFixture.fetch))).resolves.toBeNull();

    const gapFixture = fixtureFetch((request) =>
      request.url.pathname === "/v1/project/field/rockdev" &&
      request.url.searchParams.get("version") === "v4"
        ? new Response(null, { status: 404 })
        : undefined,
    );
    await expect(readV4(transport(gapFixture.fetch))).rejects.toMatchObject({
      code: "project_version_gap",
      status: 404,
    });
  });

  it("rejects config drift and oversized responses at strict boundaries", async () => {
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

  it("refreshes one rejected bearer session", async () => {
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
  });

  it("times out requests and never exposes credentials or upstream error bodies", async () => {
    const hangingFetch: MerginCeFetch = async (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("internal timeout")), {
          once: true,
        });
      });
    await expect(
      transport(hangingFetch, { requestTimeoutMs: 25 }).readCompatibilityDocument(),
    ).rejects.toMatchObject({ code: "upstream_timeout" });

    const echoedSecret = "server-echoed-reader-password-and-token";
    const credential = { login: "secret-login", password: "secret-password" };
    const fixture = fixtureFetch((request) =>
      request.url.pathname === "/v1/auth/login"
        ? new Response(echoedSecret, { status: 401, headers: { "content-type": "text/plain" } })
        : undefined,
    );
    let caught: unknown;
    try {
      await readV4(transport(fixture.fetch, { readCredential: async () => credential }));
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(MerginCeHttpTransportError);
    const rendered = `${String(caught)} ${JSON.stringify(caught)}`;
    expect(rendered).not.toContain(credential.login);
    expect(rendered).not.toContain(credential.password);
    expect(rendered).not.toContain(echoedSecret);
  });

  it("requires a deterministic extractor and HTTPS outside loopback", () => {
    expect(
      () =>
        new MerginCe2025_7_3HttpTransport({
          baseUrl: "http://127.0.0.1:5000",
          providerNamespace: PROVIDER_NAMESPACE,
          readCredential: async () => ({ login: "reader", password: "password" }),
          extractGeoPackage: undefined as never,
          fetch: fixtureFetch().fetch,
        }),
    ).toThrow(/extractor callback is required/u);
    expect(
      () =>
        new MerginCe2025_7_3HttpTransport({
          baseUrl: "http://mergin.example.invalid",
          providerNamespace: PROVIDER_NAMESPACE,
          readCredential: async () => ({ login: "reader", password: "password" }),
          extractGeoPackage: defaultExtractor(),
          fetch: fixtureFetch().fetch,
        }),
    ).toThrow(/HTTPS except on loopback or the exact internal control origin/u);
    expect(
      () =>
        new MerginCe2025_7_3HttpTransport({
          baseUrl: "http://mergin-server:5000",
          providerNamespace: PROVIDER_NAMESPACE,
          readCredential: async () => ({ login: "reader", password: "password" }),
          extractGeoPackage: defaultExtractor(),
          fetch: fixtureFetch().fetch,
        }),
    ).not.toThrow();
    expect(
      () =>
        new MerginCe2025_7_3HttpTransport({
          baseUrl: "https://user:secret@mergin.example.invalid/private?token=secret",
          providerNamespace: PROVIDER_NAMESPACE,
          readCredential: async () => ({ login: "reader", password: "password" }),
          extractGeoPackage: defaultExtractor(),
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

function binaryResponse(bytes: Uint8Array): Response {
  return new Response(bytes.slice(), {
    status: 200,
    headers: {
      "content-type": "application/octet-stream",
      "content-length": String(bytes.byteLength),
    },
  });
}
