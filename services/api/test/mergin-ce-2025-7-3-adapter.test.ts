import { describe, expect, it } from "vitest";
import {
  MERGIN_CE_SUPPORTED_VERSION,
  MerginCe2025_7_3Adapter,
  MerginCeAdapterError,
  type MerginCeNetworkTransport,
  type RegisteredMerginProject,
} from "../src/rockdev/mergin-ce-2025-7-3-adapter.js";

const project: RegisteredMerginProject = {
  id: "rockdev-field",
  providerNamespace: "topomare-ce",
  upstreamProjectId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d20",
  projectPath: "field/rockdev",
  fieldSchemaVersion: "rockdev-qgis-v1",
  nextVersion: 4,
};

const finalVersion = {
  schemaVersion: 1 as const,
  finalized: true as const,
  provenanceKind: "ROCKDEV_VERSION_COMPANION_V1" as const,
  providerNamespace: project.providerNamespace,
  upstreamProjectId: project.upstreamProjectId,
  projectPath: project.projectPath,
  projectVersion: 4,
  versionManifestSha256: "a".repeat(64),
  fieldSchemaVersion: project.fieldSchemaVersion,
  merginAuthor: "field-scout",
  changes: [
    {
      operation: "UPSERT",
      entityKind: "SITE",
      featureId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2d",
      payload: { untrusted: "the reconciler will validate this" },
    },
  ],
};

function transport(input?: {
  compatibility?: unknown;
  version?: unknown | null;
  expectedVersion?: number;
}): MerginCeNetworkTransport {
  return {
    async readCompatibilityDocument() {
      return (
        input?.compatibility ?? {
          product: "Mergin Maps Server",
          edition: "CE",
          version: MERGIN_CE_SUPPORTED_VERSION,
        }
      );
    },
    async readFinalProjectVersion(request) {
      expect(request).toEqual({
        providerNamespace: project.providerNamespace,
        expectedProjectId: project.upstreamProjectId,
        projectPath: project.projectPath,
        expectedVersion: input?.expectedVersion ?? project.nextVersion,
      });
      return input && "version" in input ? input.version : finalVersion;
    },
  };
}

describe("Mergin CE 2025.7.3 adapter", () => {
  it("accepts only a finalized project-scoped companion and derives its exact digest", async () => {
    const first = await new MerginCe2025_7_3Adapter(transport()).readFinalVersion(project);
    const second = await new MerginCe2025_7_3Adapter(transport()).readFinalVersion(project);

    expect(first).not.toBeNull();
    expect(first).toMatchObject({
      projectVersion: 4,
      merginAuthor: "field-scout",
      changes: finalVersion.changes,
    });
    expect(first?.changesetSha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(second?.changesetSha256).toBe(first?.changesetSha256);
  });

  it("normalizes an explicitly verified native empty v0 baseline without companion fields", async () => {
    const baselineProject = { ...project, nextVersion: 0 };
    const baseline = await new MerginCe2025_7_3Adapter(
      transport({
        expectedVersion: 0,
        version: {
          schemaVersion: 1,
          finalized: true,
          provenanceKind: "MERGIN_NATIVE_EMPTY_V0",
          providerNamespace: project.providerNamespace,
          upstreamProjectId: project.upstreamProjectId,
          projectPath: project.projectPath,
          projectVersion: 0,
          versionManifestSha256: "b".repeat(64),
          merginAuthor: "upstream-project-creator",
          changes: [],
        },
      }),
    ).readFinalVersion(baselineProject);

    expect(baseline).toMatchObject({
      provenanceKind: "MERGIN_NATIVE_EMPTY_V0",
      upstreamProjectId: project.upstreamProjectId,
      projectVersion: 0,
      fieldSchemaVersion: project.fieldSchemaVersion,
      merginAuthor: "upstream-project-creator",
      changes: [],
    });
    expect(baseline?.canonicalPayload).not.toContain("fieldSchemaVersion");
  });

  it.each([
    { product: "Mergin Maps Server", edition: "EE", version: "2025.7.3" },
    { product: "Mergin Maps Server", edition: "CE", version: "2025.7.4" },
  ])("fails closed for unsupported server identity %#", async (compatibility) => {
    await expect(
      new MerginCe2025_7_3Adapter(transport({ compatibility })).readFinalVersion(project),
    ).rejects.toMatchObject<MerginCeAdapterError>({ code: "incompatible_mergin_server" });
  });

  it("rejects companion records that cannot be represented truthfully in quarantine", async () => {
    await expect(
      new MerginCe2025_7_3Adapter(
        transport({
          version: {
            ...finalVersion,
            changes: [
              {
                operation: "UPSERT",
                entityKind: "FUTURE_UNKNOWN_KIND",
                featureId: finalVersion.changes[0]?.featureId,
                payload: {},
              },
            ],
          },
        }),
      ).readFinalVersion(project),
    ).rejects.toMatchObject<MerginCeAdapterError>({
      code: "invalid_final_version_companion",
    });
  });

  it("returns null without advancing any state when the next immutable version is absent", async () => {
    await expect(
      new MerginCe2025_7_3Adapter(transport({ version: null })).readFinalVersion(project),
    ).resolves.toBeNull();
  });
});
