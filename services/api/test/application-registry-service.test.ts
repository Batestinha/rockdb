import type { ApplicationRegistryV1 } from "@topomare/contracts";
import type { DatabasePool } from "../src/database.js";
import {
  ApplicationRegistryReconciliationError,
  ApplicationRegistryService,
} from "../src/application-registry-service.js";
import { describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";

const registry: ApplicationRegistryV1 = {
  schemaVersion: 1,
  applications: [
    {
      key: "operator-console",
      label: "Operator console",
      launchUrl: "https://wabpconsole.topomare.de",
      enabled: true,
      autoRedirectEligible: true,
      sortOrder: 90,
    },
    {
      key: "hub",
      label: "Topo Mare",
      launchUrl: null,
      enabled: true,
      autoRedirectEligible: false,
      sortOrder: 0,
    },
  ],
};

const hubRow = {
  key: "hub",
  label: "Topo Mare",
  launch_url: null,
  enabled: true,
  auto_redirect_eligible: false,
  sort_order: 0,
};

const disabledConsoleRow = {
  key: "operator-console",
  label: "Operator console",
  launch_url: null,
  enabled: false,
  auto_redirect_eligible: false,
  sort_order: 90,
};

const enabledConsoleRow = {
  ...disabledConsoleRow,
  launch_url: "https://wabpconsole.topomare.de",
  enabled: true,
  auto_redirect_eligible: true,
};

function compactSql(value: unknown): string {
  if (typeof value !== "string") throw new TypeError("expected SQL string");
  return value.replace(/\s+/gu, " ").trim();
}

function mockService(input: {
  storedRows: unknown[];
  auditRows?: unknown[];
  updateRowCount?: number;
}): {
  service: ApplicationRegistryService;
  connect: ReturnType<typeof vi.fn>;
  query: ReturnType<typeof vi.fn>;
  release: ReturnType<typeof vi.fn>;
} {
  const query = vi.fn(async (sqlValue: unknown) => {
    const sql = compactSql(sqlValue);
    if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [] };
    if (sql.startsWith("SELECT key, label, launch_url")) return { rows: input.storedRows };
    if (sql.startsWith("UPDATE iam.applications")) {
      return { rows: [], rowCount: input.updateRowCount ?? 1 };
    }
    if (sql.startsWith("INSERT INTO audit.events")) {
      return { rows: input.auditRows ?? [{ audit_event_id: "41" }], rowCount: 1 };
    }
    throw new Error(`unexpected test query: ${sql}`);
  });
  const release = vi.fn();
  const connect = vi.fn().mockResolvedValue({ query, release });
  const pool = { connect } as unknown as Pick<DatabasePool, "connect">;
  return { service: new ApplicationRegistryService(pool), connect, query, release };
}

describe("ApplicationRegistryService", () => {
  it("locks in stable order, updates drift, and audits the exact WABP console origin", async () => {
    const { service, query, release } = mockService({
      storedRows: [hubRow, disabledConsoleRow],
    });

    const result = await service.reconcile(registry);

    expect(result).toMatchObject({
      schemaVersion: 1,
      changedApplicationKeys: ["operator-console"],
      unchangedApplicationKeys: ["hub"],
      auditEventId: "41",
    });
    expect(result.registrySha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(query.mock.calls.map(([sql]) => compactSql(sql))).toEqual([
      "BEGIN",
      expect.stringMatching(/^SELECT key, label, launch_url/u),
      expect.stringMatching(/^UPDATE iam\.applications/u),
      expect.stringMatching(/^INSERT INTO audit\.events/u),
      "COMMIT",
    ]);
    expect(query.mock.calls[1]?.[1]).toBeUndefined();
    expect(query.mock.calls[2]?.[1]).toEqual([
      "operator-console",
      "Operator console",
      "https://wabpconsole.topomare.de",
      true,
      true,
      90,
    ]);
    const auditValues = query.mock.calls[3]?.[1] as unknown[];
    expect(auditValues[0]).toBe("topomare-application-registry-reconciler");
    expect(auditValues[1]).toBe(result.registrySha256);
    expect(JSON.parse(String(auditValues[2]))).toEqual({
      changedApplicationKeys: ["operator-console"],
      changes: [
        {
          after: {
            autoRedirectEligible: true,
            enabled: true,
            label: "Operator console",
            launchUrl: "https://wabpconsole.topomare.de",
            sortOrder: 90,
          },
          before: {
            autoRedirectEligible: false,
            enabled: false,
            label: "Operator console",
            launchUrl: null,
            sortOrder: 90,
          },
          key: "operator-console",
        },
      ],
      registrySha256: result.registrySha256,
      schemaVersion: 1,
      unchangedApplicationKeys: ["hub"],
    });
    expect(release).toHaveBeenCalledOnce();
  });

  it("records an audited no-op without issuing application updates", async () => {
    const { service, query } = mockService({
      storedRows: [hubRow, enabledConsoleRow],
      auditRows: [{ audit_event_id: "42" }],
    });

    await expect(service.reconcile(registry)).resolves.toMatchObject({
      changedApplicationKeys: [],
      unchangedApplicationKeys: ["hub", "operator-console"],
      auditEventId: "42",
    });
    expect(
      query.mock.calls.some(([sql]) => compactSql(sql).startsWith("UPDATE iam.applications")),
    ).toBe(false);
    expect(query.mock.calls.at(-1)?.[0]).toBe("COMMIT");
  });

  it("derives one registry digest independently of declaration order", async () => {
    const first = mockService({
      storedRows: [hubRow, enabledConsoleRow],
      auditRows: [{ audit_event_id: "43" }],
    });
    const second = mockService({
      storedRows: [hubRow, enabledConsoleRow],
      auditRows: [{ audit_event_id: "44" }],
    });

    const firstResult = await first.service.reconcile(registry);
    const secondResult = await second.service.reconcile({
      ...registry,
      applications: [...registry.applications].reverse(),
    });

    expect(secondResult.registrySha256).toBe(firstResult.registrySha256);
    expect(second.query.mock.calls[1]?.[1]).toBeUndefined();
  });

  it("fails closed and rolls back before mutation when a declared migration row is missing", async () => {
    const { service, query, release } = mockService({ storedRows: [hubRow] });

    await expect(service.reconcile(registry)).rejects.toMatchObject<
      Partial<ApplicationRegistryReconciliationError>
    >({ code: "application_missing" });
    expect(query.mock.calls.map(([sql]) => compactSql(sql))).toEqual([
      "BEGIN",
      expect.stringMatching(/^SELECT key, label, launch_url/u),
      "ROLLBACK",
    ]);
    expect(release).toHaveBeenCalledOnce();
  });

  it("fails closed when a migrated application is omitted from the declaration", async () => {
    const { service, query } = mockService({
      storedRows: [
        hubRow,
        enabledConsoleRow,
        {
          key: "undeclared-app",
          label: "Undeclared app",
          launch_url: null,
          enabled: false,
          auto_redirect_eligible: false,
          sort_order: 500,
        },
      ],
    });

    await expect(service.reconcile(registry)).rejects.toMatchObject({
      code: "application_undeclared",
    });
    expect(query.mock.calls.map(([sql]) => compactSql(sql))).toEqual([
      "BEGIN",
      expect.stringMatching(/^SELECT key, label, launch_url/u),
      "ROLLBACK",
    ]);
  });

  it("rolls back application drift when the immutable audit write is not exact", async () => {
    const { service, query } = mockService({
      storedRows: [hubRow, disabledConsoleRow],
      auditRows: [],
    });

    await expect(service.reconcile(registry)).rejects.toMatchObject<
      Partial<ApplicationRegistryReconciliationError>
    >({ code: "audit_write_failed" });
    expect(query.mock.calls.at(-1)?.[0]).toBe("ROLLBACK");
  });

  it("rejects unknown input fields before opening a database transaction", async () => {
    const { service, connect } = mockService({ storedRows: [] });

    await expect(
      service.reconcile({ ...registry, legacyFallback: true }),
    ).rejects.toBeInstanceOf(ZodError);
    expect(connect).not.toHaveBeenCalled();
  });
});
