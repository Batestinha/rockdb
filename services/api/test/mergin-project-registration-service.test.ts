import type { DatabasePool } from "../src/database.js";
import {
  MerginProjectRegistrationService,
  type MerginProjectRegistrationRequest,
} from "../src/rockdev/mergin-project-registration-service.js";
import { describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";

const request: MerginProjectRegistrationRequest = {
  projectId: "rockdev-field",
  providerNamespace: "topomare-ce",
  upstreamProjectId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d20",
  projectPath: "field/rockdev",
  fieldSchemaVersion: "rockdev-qgis-v1",
  registrarUserId: "91000000-0000-4000-8000-000000000001",
  provisioningOperationId: 41,
  enabled: false,
};

function serviceWithRows(rows: unknown[]): {
  service: MerginProjectRegistrationService;
  query: ReturnType<typeof vi.fn>;
} {
  const query = vi.fn().mockResolvedValue({ rows });
  const pool = { query } as unknown as Pick<DatabasePool, "query">;
  return { service: new MerginProjectRegistrationService(pool), query };
}

function compactSql(sql: unknown): string {
  if (typeof sql !== "string") throw new TypeError("expected SQL string");
  return sql.replace(/\s+/gu, " ").trim();
}

describe("MerginProjectRegistrationService", () => {
  it("calls only the final database registration function with the exact identity", async () => {
    const { service, query } = serviceWithRows([{ project_id: request.projectId }]);

    await expect(service.register(request)).resolves.toEqual({
      projectId: request.projectId,
    });

    expect(query).toHaveBeenCalledTimes(1);
    const [sql, values] = query.mock.calls[0] ?? [];
    expect(compactSql(sql)).toBe(
      "SELECT rockdev.register_mergin_project( $1::text, $2::text, $3::uuid, $4::text, $5::text, $6::uuid, $7::bigint, $8::boolean ) AS project_id",
    );
    expect(values).toEqual([
      request.projectId,
      request.providerNamespace,
      request.upstreamProjectId,
      request.projectPath,
      request.fieldSchemaVersion,
      request.registrarUserId,
      request.provisioningOperationId,
      request.enabled,
    ]);
  });

  it("rejects unknown request fields before reaching the database", async () => {
    const { service, query } = serviceWithRows([{ project_id: request.projectId }]);

    await expect(
      service.register({ ...request, legacyProjectPath: request.projectPath }),
    ).rejects.toBeInstanceOf(ZodError);
    expect(query).not.toHaveBeenCalled();
  });

  it("rejects immediate enablement before reaching the database", async () => {
    const { service, query } = serviceWithRows([{ project_id: request.projectId }]);

    await expect(service.register({ ...request, enabled: true })).rejects.toBeInstanceOf(
      ZodError,
    );
    expect(query).not.toHaveBeenCalled();
  });

  it.each([
    { label: "no row", rows: [] },
    {
      label: "an extra result field",
      rows: [{ project_id: request.projectId, fallback_id: request.projectId }],
    },
    {
      label: "more than one row",
      rows: [{ project_id: request.projectId }, { project_id: request.projectId }],
    },
  ])("rejects $label from the final database schema", async ({ rows }) => {
    const { service, query } = serviceWithRows(rows);

    await expect(service.register(request)).rejects.toBeInstanceOf(ZodError);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("propagates a registration-function failure without another database path", async () => {
    const databaseError = new Error("registration denied");
    const query = vi.fn().mockRejectedValue(databaseError);
    const pool = { query } as unknown as Pick<DatabasePool, "query">;
    const service = new MerginProjectRegistrationService(pool);

    await expect(service.register(request)).rejects.toBe(databaseError);
    expect(query).toHaveBeenCalledTimes(1);
  });
});
