import { chmod, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect } from "node:util";
import type { DatabasePool } from "../../services/api/src/database.js";
import {
  MerginCe2025_7_3ProvisioningTransport,
  MerginProvisioningManifestSchema,
  MerginProvisioningService,
  merginEmailForUser,
  merginUsernameForUser,
  readMode0600Json,
  type MerginProvisioningTransport,
} from "../lib/mergin-provisioning.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const ADMIN_TOKEN = "operator-token";
const ACCOUNT_TOKEN = "account-token";
const OPERATOR_ID = 7;
const ACCOUNT_ID = 17;
const TOPOMARE_OPERATOR_ID = "91000000-0000-4000-8000-000000000001";
const TOPOMARE_ACCOUNT_ID = "91000000-0000-4000-8000-000000000002";
const PROJECT_ID = "92000000-0000-4000-8000-000000000001";
const accountUsername = merginUsernameForUser(TOPOMARE_ACCOUNT_ID);
const accountEmail = merginEmailForUser(TOPOMARE_ACCOUNT_ID);
const workspaces: string[] = [];

afterEach(async () => {
  await Promise.all(workspaces.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function noContent(status: number): Response {
  return new Response(null, { status });
}

function globalLockClient(): {
  query: ReturnType<typeof vi.fn>;
  release: ReturnType<typeof vi.fn>;
} {
  return {
    query: vi.fn(async (sqlInput: string) => {
      const sql = sqlInput.replace(/\s+/gu, " ").trim();
      if (sql.includes("pg_try_advisory_lock")) return { rows: [{ acquired: true }] };
      if (sql.includes("pg_advisory_unlock")) return { rows: [{ released: true }] };
      throw new Error(`unexpected global lock query: ${sql}`);
    }),
    release: vi.fn(),
  };
}

function login(id: number, username: string, email: string, token: string): unknown {
  return {
    id,
    username,
    email,
    session: { token, expire: "2035-01-01T00:00:00Z" },
  };
}

function adminUser(active = true): unknown {
  return {
    id: ACCOUNT_ID,
    username: accountUsername,
    email: accountEmail,
    active,
    is_admin: false,
  };
}

function project(): unknown {
  return {
    id: PROJECT_ID,
    name: "rockdev",
    namespace: "field",
    version: "v0",
    creator: OPERATOR_ID,
    files: [],
    access: { public: false },
  };
}

function owner(): unknown {
  return {
    id: OPERATOR_ID,
    username: "operator",
    email: "operator@example.invalid",
    workspace_role: "owner",
    project_role: "owner",
    role: "owner",
  };
}

function member(): unknown {
  return {
    id: ACCOUNT_ID,
    username: accountUsername,
    email: accountEmail,
    workspace_role: "guest",
    project_role: "writer",
    role: "writer",
  };
}

describe("Mergin provisioning manifest and credentials", () => {
  it("keeps the disposable gate aligned with CE reader least privilege", async () => {
    const provisioningGuide = (
      await readFile(
        new URL("../../ops/mergin-production/PROVISIONING.md", import.meta.url),
        "utf8",
      )
    ).replace(/\s+/gu, " ");

    expect(provisioningGuide).not.toContain("push one version as each account");
    expect(provisioningGuide).toMatch(
      /push one version as the writer.*authenticate and download as the reader.*rejects that reader's push without creating another version/u,
    );
  });

  it("derives the opaque provider identity only from the canonical UUID", () => {
    expect(accountUsername).toBe("tm-91000000000040008000000000000002");
    expect(accountEmail).toBe("tm-91000000000040008000000000000002@example.com");
  });

  it("requires a complete strict lifecycle declaration", () => {
    const base = {
      schemaVersion: 1,
      providerNamespace: "mergin-production",
      merginOrigin: "https://mergin.example.invalid",
      databaseCredentialFile: "/run/secrets/database.json",
      operatorCredentialFile: "/run/secrets/operator.json",
      operatorTopomareUserId: TOPOMARE_OPERATOR_ID,
      workspaceName: "field",
      accounts: [
        {
          topomareUserId: TOPOMARE_ACCOUNT_ID,
          credentialFile: "/run/secrets/account.json",
          credentialSecretRef: "secret://mergin/accounts/one",
          state: "active",
          disableReason: null,
        },
      ],
      projects: [
        {
          localProjectId: "rockdev-field",
          projectName: "rockdev",
          fieldSchemaVersion: "rockdev-field-v1",
          state: "active",
          disableReason: null,
          memberships: [
            {
              topomareUserId: TOPOMARE_ACCOUNT_ID,
              role: "writer",
              state: "active",
              revokeReason: null,
            },
          ],
        },
      ],
    };
    expect(MerginProvisioningManifestSchema.parse(base)).toEqual(base);
    expect(() => MerginProvisioningManifestSchema.parse({ ...base, legacyFallback: true })).toThrow();
    expect(() =>
      MerginProvisioningManifestSchema.parse({
        ...base,
        accounts: [{ ...base.accounts[0], state: "disabled", disableReason: null }],
      }),
    ).toThrow(/reason/u);
    expect(() =>
      MerginProvisioningManifestSchema.parse({
        ...base,
        projects: [{ ...base.projects[0], projectName: "nested/project" }],
      }),
    ).toThrow(/segment/u);
    expect(() =>
      MerginProvisioningManifestSchema.parse({
        ...base,
        operatorTopomareUserId: "aa000000-0000-4000-8000-000000000001".toUpperCase(),
      }),
    ).toThrow(/lowercase/u);
  });

  it("accepts only regular mode-0600 JSON credential files", async () => {
    const directory = await mkdtemp(join(tmpdir(), "topomare-mergin-credential-test-"));
    workspaces.push(directory);
    const path = join(directory, "credential.json");
    await writeFile(path, JSON.stringify({ password: "test-password" }), { mode: 0o600 });
    await expect(
      readMode0600Json(path, z.object({ password: z.string() }).strict()),
    ).resolves.toEqual({ password: "test-password" });
    await chmod(path, 0o640);
    await expect(
      readMode0600Json(path, z.object({ password: z.string() }).strict()),
    ).rejects.toThrow(/0600/u);

    await chmod(path, 0o600);
    const symlinkPath = join(directory, "credential-link.json");
    await symlink(path, symlinkPath);
    await expect(
      readMode0600Json(symlinkPath, z.object({ password: z.string() }).strict()),
    ).rejects.toThrow();
  });

  it("does not retain malformed credential contents in the surfaced error", async () => {
    const directory = await mkdtemp(join(tmpdir(), "topomare-mergin-credential-error-test-"));
    workspaces.push(directory);
    const path = join(directory, "credential.json");
    await writeFile(path, '{"password":credential-must-not-escape}', { mode: 0o600 });
    let error: unknown;
    try {
      await readMode0600Json(path, z.object({ password: z.string() }).strict());
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(Error);
    expect(inspect(error)).not.toContain("credential-must-not-escape");
    expect(inspect(error)).toContain(path);
  });
});

describe("Mergin CE 2025.7.3 provisioning transport", () => {
  it("uses exact account, project, and UUID collaborator identities", async () => {
    const requests: Array<{ path: string; method: string; token: string | null; body: unknown }> = [];
    let accountExists = false;
    let accountActive = true;
    let projectExists = false;
    let membershipExists = false;
    const fetch = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = new URL(input.toString());
      const method = init?.method ?? "GET";
      const headers = new Headers(init?.headers);
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
      requests.push({ path: url.pathname, method, token: headers.get("authorization"), body });
      if (url.pathname === "/config") {
        return json({
          server_type: "ce",
          version: "2025.6.2",
          build_hash: "8e650d6ba51695ba3071b0a7ed34e864e1773aa8",
          server_configured: true,
        });
      }
      if (url.pathname === "/v1/auth/login") {
        if ((body as { login?: string }).login === "operator") {
          return json(login(OPERATOR_ID, "operator", "operator@example.invalid", ADMIN_TOKEN));
        }
        return json(login(ACCOUNT_ID, accountUsername, accountEmail, ACCOUNT_TOKEN));
      }
      if (url.pathname === "/app/admin/user/operator") {
        return json({
          id: OPERATOR_ID,
          username: "operator",
          email: "operator@example.invalid",
          active: true,
          is_admin: true,
        });
      }
      if (url.pathname === "/v1/user/profile") {
        if (headers.get("authorization") === `Bearer ${ADMIN_TOKEN}`) {
          return json({
            id: OPERATOR_ID,
            username: "operator",
            email: "operator@example.invalid",
            workspaces: [{ id: 3, name: "field", role: "owner" }],
          });
        }
        return json({
          id: ACCOUNT_ID,
          username: accountUsername,
          email: accountEmail,
          workspaces: [{ id: 3, name: "field", role: "guest" }],
        });
      }
      if (url.pathname === `/app/admin/user/${accountUsername}`) {
        if (method === "PATCH") {
          accountActive = false;
          return json(adminUser(false));
        }
        return accountExists ? json(adminUser(accountActive)) : json({}, 404);
      }
      if (url.pathname === "/v2/users" && method === "POST") {
        accountExists = true;
        return json({ id: ACCOUNT_ID, username: accountUsername, email: accountEmail }, 201);
      }
      if (url.pathname === "/v1/project/field" && method === "POST") {
        projectExists = true;
        return noContent(200);
      }
      if (url.pathname === "/v1/project/field/rockdev") {
        return projectExists ? json(project()) : json({}, 404);
      }
      if (url.pathname === `/v2/projects/${PROJECT_ID}/collaborators`) {
        if (method === "POST") {
          membershipExists = true;
          return json(member(), 201);
        }
        return json(membershipExists ? [owner(), member()] : [owner()]);
      }
      if (
        url.pathname === `/v2/projects/${PROJECT_ID}/collaborators/${String(ACCOUNT_ID)}` &&
        method === "DELETE"
      ) {
        membershipExists = false;
        return noContent(204);
      }
      throw new Error(`unexpected request ${method} ${url.pathname}`);
    });
    const transport = new MerginCe2025_7_3ProvisioningTransport({
      merginOrigin: "http://127.0.0.1:5000",
      fetch,
    });

    await expect(
      transport.prepareOperator({
        credential: { login: "operator", password: "operator-password" },
        workspaceName: "field",
      }),
    ).resolves.toEqual({
      upstreamUserId: OPERATOR_ID,
      username: "operator",
      workspaceId: 3,
      token: ADMIN_TOKEN,
    });
    await expect(transport.readAccount(accountUsername)).resolves.toBeNull();
    await expect(
      transport.createAccount({
        username: accountUsername,
        email: accountEmail,
        password: "account-password",
        workspaceId: 3,
      }),
    ).resolves.toMatchObject({ id: ACCOUNT_ID, username: accountUsername, active: true });
    await expect(
      transport.verifyAccountCredential({
        username: accountUsername,
        email: accountEmail,
        password: "account-password",
        upstreamUserId: ACCOUNT_ID,
        workspaceName: "field",
      }),
    ).resolves.toBeUndefined();
    await expect(transport.readProject("field", "rockdev")).resolves.toBeNull();
    await expect(transport.createProject("field", "rockdev")).resolves.toMatchObject({
      id: PROJECT_ID,
      version: "v0",
      files: [],
    });
    await expect(
      transport.addProjectMember({
        upstreamProjectId: PROJECT_ID,
        username: accountUsername,
        role: "writer",
      }),
    ).resolves.toMatchObject({ id: ACCOUNT_ID, project_role: "writer", role: "writer" });
    await expect(transport.listProjectMembers(PROJECT_ID)).resolves.toHaveLength(2);
    await expect(transport.removeProjectMember(PROJECT_ID, ACCOUNT_ID)).resolves.toBeUndefined();
    await expect(transport.disableAccount(accountUsername)).resolves.toMatchObject({ active: false });

    const createAccount = requests.find((request) => request.path === "/v2/users");
    expect(createAccount).toEqual({
      path: "/v2/users",
      method: "POST",
      token: `Bearer ${ADMIN_TOKEN}`,
      body: {
        username: accountUsername,
        email: accountEmail,
        password: "account-password",
        workspace_id: 3,
        role: "guest",
        notify_user: false,
      },
    });
    expect(requests).toContainEqual({
      path: `/v2/projects/${PROJECT_ID}/collaborators/${String(ACCOUNT_ID)}`,
      method: "DELETE",
      token: `Bearer ${ADMIN_TOKEN}`,
      body: null,
    });
  });

  it("suppresses upstream response bodies and credentials from failures", async () => {
    const transport = new MerginCe2025_7_3ProvisioningTransport({
      merginOrigin: "http://127.0.0.1:5000",
      fetch: async () => json({ secret: "must-not-escape" }, 401),
    });
    let error: unknown;
    try {
      await transport.prepareOperator({
        credential: { login: "operator", password: "credential-must-not-escape" },
        workspaceName: "field",
      });
    } catch (caught) {
      error = caught;
    }
    expect(String(error)).not.toContain("must-not-escape");
    expect(error).toMatchObject({ code: "compatibility_document_invalid", status: 401 });

    const malformedTransport = new MerginCe2025_7_3ProvisioningTransport({
      merginOrigin: "http://127.0.0.1:5000",
      fetch: async () => new Response('{"credential":upstream-must-not-escape}', {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    });
    let malformedError: unknown;
    try {
      await malformedTransport.prepareOperator({
        credential: { login: "operator", password: "credential-must-not-escape" },
        workspaceName: "field",
      });
    } catch (caught) {
      malformedError = caught;
    }
    expect(inspect(malformedError)).not.toContain("upstream-must-not-escape");
    expect(malformedError).toMatchObject({ code: "compatibility_document_invalid_invalid_json" });
  });
});

describe("Mergin provisioning orchestration", () => {
  it("rejects a runtime database credential before contacting CE", async () => {
    const pool = {
      query: vi.fn().mockResolvedValue({
        rows: [
          {
            current_user: "topomare_runtime",
            current_database: "topomare",
            migration_applied: true,
          },
        ],
      }),
    } as unknown as DatabasePool;
    const prepareOperator = vi.fn();
    const transport = { prepareOperator } as unknown as MerginProvisioningTransport;
    const manifest = MerginProvisioningManifestSchema.parse({
      schemaVersion: 1,
      providerNamespace: "mergin-test",
      merginOrigin: "http://127.0.0.1:5000",
      databaseCredentialFile: "/tmp/database.json",
      operatorCredentialFile: "/tmp/operator.json",
      operatorTopomareUserId: TOPOMARE_OPERATOR_ID,
      workspaceName: "field",
      accounts: [],
      projects: [],
    });

    await expect(
      new MerginProvisioningService(pool, transport).run({
        manifest,
        operatorCredential: { login: "operator", password: "operator-password" },
        accountCredentials: new Map(),
        mode: "dry-run",
      }),
    ).rejects.toThrow(/topomare_owner/u);
    expect(prepareOperator).not.toHaveBeenCalled();
  });

  it("fails fast on a concurrent provisioning run before contacting CE", async () => {
    const query = vi.fn().mockResolvedValue({
      rows: [
        {
          current_user: "topomare_owner",
          current_database: "topomare",
          migration_applied: true,
        },
      ],
    });
    const release = vi.fn();
    const lockQuery = vi.fn().mockResolvedValue({ rows: [{ acquired: false }] });
    const pool = {
      query,
      connect: vi.fn().mockResolvedValue({ query: lockQuery, release }),
    } as unknown as DatabasePool;
    const prepareOperator = vi.fn();
    const transport = { prepareOperator } as unknown as MerginProvisioningTransport;
    const manifest = MerginProvisioningManifestSchema.parse({
      schemaVersion: 1,
      providerNamespace: "mergin-test",
      merginOrigin: "http://127.0.0.1:5000",
      databaseCredentialFile: "/tmp/database.json",
      operatorCredentialFile: "/tmp/operator.json",
      operatorTopomareUserId: TOPOMARE_OPERATOR_ID,
      workspaceName: "field",
      accounts: [],
      projects: [],
    });

    await expect(
      new MerginProvisioningService(pool, transport).run({
        manifest,
        operatorCredential: { login: "operator", password: "operator-password" },
        accountCredentials: new Map(),
        mode: "dry-run",
      }),
    ).rejects.toThrow(/already holds the global lock/u);
    expect(prepareOperator).not.toHaveBeenCalled();
    expect(lockQuery).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledWith(false);
  });

  it("rejects an unauthorized Topomare operator before contacting CE", async () => {
    const query = vi.fn(async (sql: string) => {
      if (/SELECT current_user/u.test(sql)) {
        return {
          rows: [
            {
              current_user: "topomare_owner",
              current_database: "topomare",
              migration_applied: true,
            },
          ],
        };
      }
      if (/require_mergin_provisioning_admin/u.test(sql)) {
        throw new Error("Mergin provisioner lacks effective rockdev.admin permission");
      }
      throw new Error("unexpected database query");
    });
    const pool = {
      query,
      connect: vi.fn().mockResolvedValue(globalLockClient()),
    } as unknown as DatabasePool;
    const prepareOperator = vi.fn();
    const transport = { prepareOperator } as unknown as MerginProvisioningTransport;
    const manifest = MerginProvisioningManifestSchema.parse({
      schemaVersion: 1,
      providerNamespace: "mergin-test",
      merginOrigin: "http://127.0.0.1:5000",
      databaseCredentialFile: "/tmp/database.json",
      operatorCredentialFile: "/tmp/operator.json",
      operatorTopomareUserId: TOPOMARE_OPERATOR_ID,
      workspaceName: "field",
      accounts: [],
      projects: [],
    });

    await expect(
      new MerginProvisioningService(pool, transport).run({
        manifest,
        operatorCredential: { login: "operator", password: "operator-password" },
        accountCredentials: new Map(),
        mode: "dry-run",
      }),
    ).rejects.toThrow(/rockdev\.admin/u);
    expect(prepareOperator).not.toHaveBeenCalled();
  });

  it("rejects an incomplete database declaration before contacting CE", async () => {
    const query = vi.fn(async (sql: string) => {
      if (/SELECT current_user/u.test(sql)) {
        return {
          rows: [
            {
              current_user: "topomare_owner",
              current_database: "topomare",
              migration_applied: true,
            },
          ],
        };
      }
      if (/require_mergin_provisioning_admin/u.test(sql)) return { rows: [{}] };
      if (/FROM rockdev\.mergin_account_projections[\s\S]*provider_namespace/u.test(sql)) {
        return { rows: [{ user_id: TOPOMARE_ACCOUNT_ID }] };
      }
      return { rows: [] };
    });
    const pool = {
      query,
      connect: vi.fn().mockResolvedValue(globalLockClient()),
    } as unknown as DatabasePool;
    const prepareOperator = vi.fn();
    const transport = { prepareOperator } as unknown as MerginProvisioningTransport;
    const manifest = MerginProvisioningManifestSchema.parse({
      schemaVersion: 1,
      providerNamespace: "mergin-test",
      merginOrigin: "http://127.0.0.1:5000",
      databaseCredentialFile: "/tmp/database.json",
      operatorCredentialFile: "/tmp/operator.json",
      operatorTopomareUserId: TOPOMARE_OPERATOR_ID,
      workspaceName: "field",
      accounts: [],
      projects: [],
    });

    await expect(
      new MerginProvisioningService(pool, transport).run({
        manifest,
        operatorCredential: { login: "operator", password: "operator-password" },
        accountCredentials: new Map(),
        mode: "apply",
      }),
    ).rejects.toThrow(/omits a database Mergin account projection/u);
    expect(prepareOperator).not.toHaveBeenCalled();
  });

  it.each([
    { label: "missing", userRows: [] },
    {
      label: "suspended",
      userRows: [{ id: TOPOMARE_ACCOUNT_ID, status: "SUSPENDED" }],
    },
  ])("rejects a $label active Topomare account before contacting CE", async ({ userRows }) => {
    const query = vi.fn(async (sql: string) => {
      if (/SELECT current_user/u.test(sql)) {
        return {
          rows: [
            {
              current_user: "topomare_owner",
              current_database: "topomare",
              migration_applied: true,
            },
          ],
        };
      }
      if (/require_mergin_provisioning_admin/u.test(sql)) return { rows: [{}] };
      if (/FROM iam\.users/u.test(sql)) return { rows: userRows };
      return { rows: [] };
    });
    const pool = {
      query,
      connect: vi.fn().mockResolvedValue(globalLockClient()),
    } as unknown as DatabasePool;
    const prepareOperator = vi.fn();
    const transport = { prepareOperator } as unknown as MerginProvisioningTransport;
    const manifest = MerginProvisioningManifestSchema.parse({
      schemaVersion: 1,
      providerNamespace: "mergin-test",
      merginOrigin: "http://127.0.0.1:5000",
      databaseCredentialFile: "/tmp/database.json",
      operatorCredentialFile: "/tmp/operator.json",
      operatorTopomareUserId: TOPOMARE_OPERATOR_ID,
      workspaceName: "field",
      accounts: [
        {
          topomareUserId: TOPOMARE_ACCOUNT_ID,
          credentialFile: "/tmp/account.json",
          credentialSecretRef: "secret://mergin/test/account",
          state: "active",
          disableReason: null,
        },
      ],
      projects: [],
    });

    await expect(
      new MerginProvisioningService(pool, transport).run({
        manifest,
        operatorCredential: { login: "operator", password: "operator-password" },
        accountCredentials: new Map([
          [TOPOMARE_ACCOUNT_ID, { password: "account-password" }],
        ]),
        mode: "apply",
      }),
    ).rejects.toThrow(/Topomare user/u);
    expect(prepareOperator).not.toHaveBeenCalled();
  });

  it("refuses to adopt an unregistered upstream project after native empty v0", async () => {
    const query = vi.fn(async (sql: string) => {
      if (/SELECT current_user/u.test(sql)) {
        return {
          rows: [
            {
              current_user: "topomare_owner",
              current_database: "topomare",
              migration_applied: true,
            },
          ],
        };
      }
      if (/FROM iam\.users/u.test(sql)) {
        return { rows: [{ id: TOPOMARE_ACCOUNT_ID, status: "ACTIVE" }] };
      }
      return { rows: [] };
    });
    const pool = {
      query,
      connect: vi.fn().mockResolvedValue(globalLockClient()),
    } as unknown as DatabasePool;
    const transport: MerginProvisioningTransport = {
      prepareOperator: vi.fn().mockResolvedValue({
        upstreamUserId: OPERATOR_ID,
        username: "operator",
        workspaceId: 3,
        token: ADMIN_TOKEN,
      }),
      readAccount: vi.fn().mockResolvedValue(adminUser()),
      createAccount: vi.fn(),
      verifyAccountCredential: vi.fn(),
      disableAccount: vi.fn(),
      readProject: vi.fn().mockResolvedValue({
        ...(project() as Record<string, unknown>),
        version: "v1",
        files: [{ path: "rockdev.gpkg" }],
      }),
      createProject: vi.fn(),
      listProjectMembers: vi.fn(),
      addProjectMember: vi.fn(),
      removeProjectMember: vi.fn(),
    };
    const manifest = MerginProvisioningManifestSchema.parse({
      schemaVersion: 1,
      providerNamespace: "mergin-test",
      merginOrigin: "http://127.0.0.1:5000",
      databaseCredentialFile: "/tmp/database.json",
      operatorCredentialFile: "/tmp/operator.json",
      operatorTopomareUserId: TOPOMARE_OPERATOR_ID,
      workspaceName: "field",
      accounts: [
        {
          topomareUserId: TOPOMARE_ACCOUNT_ID,
          credentialFile: "/tmp/account.json",
          credentialSecretRef: "secret://mergin/test/account",
          state: "active",
          disableReason: null,
        },
      ],
      projects: [
        {
          localProjectId: "rockdev-field",
          projectName: "rockdev",
          fieldSchemaVersion: "rockdev-field-v1",
          state: "active",
          disableReason: null,
          memberships: [],
        },
      ],
    });

    await expect(
      new MerginProvisioningService(pool, transport).run({
        manifest,
        operatorCredential: { login: "operator", password: "operator-password" },
        accountCredentials: new Map([
          [TOPOMARE_ACCOUNT_ID, { password: "account-password" }],
        ]),
        mode: "dry-run",
      }),
    ).rejects.toThrow(/project identity conflicts/u);
    expect(transport.listProjectMembers).not.toHaveBeenCalled();
  });

  it("rejects inherited workspace project access outside the declared collaborator set", async () => {
    const query = vi.fn(async (sql: string) => {
      if (/SELECT current_user/u.test(sql)) {
        return {
          rows: [
            {
              current_user: "topomare_owner",
              current_database: "topomare",
              migration_applied: true,
            },
          ],
        };
      }
      return { rows: [] };
    });
    const pool = {
      query,
      connect: vi.fn().mockResolvedValue(globalLockClient()),
    } as unknown as DatabasePool;
    const transport: MerginProvisioningTransport = {
      prepareOperator: vi.fn().mockResolvedValue({
        upstreamUserId: OPERATOR_ID,
        username: "operator",
        workspaceId: 3,
        token: ADMIN_TOKEN,
      }),
      readAccount: vi.fn(),
      createAccount: vi.fn(),
      verifyAccountCredential: vi.fn(),
      disableAccount: vi.fn(),
      readProject: vi.fn().mockResolvedValue(project()),
      createProject: vi.fn(),
      listProjectMembers: vi.fn().mockResolvedValue([
        owner(),
        {
          id: 99,
          username: "workspace-reader",
          email: "workspace-reader@example.com",
          workspace_role: "reader",
          project_role: null,
          role: "reader",
        },
      ]),
      addProjectMember: vi.fn(),
      removeProjectMember: vi.fn(),
    };
    const manifest = MerginProvisioningManifestSchema.parse({
      schemaVersion: 1,
      providerNamespace: "mergin-test",
      merginOrigin: "http://127.0.0.1:5000",
      databaseCredentialFile: "/tmp/database.json",
      operatorCredentialFile: "/tmp/operator.json",
      operatorTopomareUserId: TOPOMARE_OPERATOR_ID,
      workspaceName: "field",
      accounts: [],
      projects: [
        {
          localProjectId: "rockdev-field",
          projectName: "rockdev",
          fieldSchemaVersion: "rockdev-field-v1",
          state: "active",
          disableReason: null,
          memberships: [],
        },
      ],
    });

    await expect(
      new MerginProvisioningService(pool, transport).run({
        manifest,
        operatorCredential: { login: "operator", password: "operator-password" },
        accountCredentials: new Map(),
        mode: "check",
      }),
    ).rejects.toThrow(/inherited workspace access/u);
    expect(transport.addProjectMember).not.toHaveBeenCalled();
    expect(transport.removeProjectMember).not.toHaveBeenCalled();
  });

  it("applies fresh CE identities before one disabled-first database registration", async () => {
    const events: string[] = [];
    let accountRow: Record<string, unknown> | null = null;
    let projectRow: Record<string, unknown> | null = null;
    let membershipRow: Record<string, unknown> | null = null;
    const query = vi.fn(async (sqlInput: string) => {
      const sql = sqlInput.replace(/\s+/gu, " ").trim();
      if (sql.includes("SELECT current_user")) {
        return {
          rows: [
            {
              current_user: "topomare_owner",
              current_database: "topomare",
              migration_applied: true,
            },
          ],
        };
      }
      if (sql.includes("require_mergin_provisioning_admin")) return { rows: [{}] };
      if (sql.includes("FROM iam.users")) {
        return { rows: [{ id: TOPOMARE_ACCOUNT_ID, status: "ACTIVE" }] };
      }
      if (sql.startsWith("SELECT user_id::text FROM rockdev.mergin_account_projections")) {
        return { rows: accountRow === null ? [] : [{ user_id: TOPOMARE_ACCOUNT_ID }] };
      }
      if (sql.startsWith("SELECT id FROM rockdev.mergin_projects")) {
        return { rows: projectRow === null ? [] : [{ id: "rockdev-field" }] };
      }
      if (sql.startsWith("SELECT user_id::text FROM rockdev.mergin_project_memberships")) {
        return {
          rows: membershipRow === null ? [] : [{ user_id: TOPOMARE_ACCOUNT_ID }],
        };
      }
      if (sql.includes("FROM rockdev.mergin_account_projections") && sql.includes("WHERE user_id")) {
        return { rows: accountRow === null ? [] : [accountRow] };
      }
      if (sql.includes("FROM rockdev.mergin_projects WHERE id")) {
        return { rows: projectRow === null ? [] : [projectRow] };
      }
      if (sql.includes("FROM rockdev.mergin_project_memberships") && sql.includes("AND user_id")) {
        return { rows: membershipRow === null ? [] : [membershipRow] };
      }
      throw new Error(`unexpected pool query: ${sql}`);
    });
    const clientQuery = vi.fn(async (sqlInput: string, values?: unknown[]) => {
      const sql = sqlInput.replace(/\s+/gu, " ").trim();
      if (sql.startsWith("BEGIN") || sql.startsWith("SELECT pg_advisory_xact_lock")) {
        return { rows: [] };
      }
      if (sql.includes("apply_mergin_account_projection")) {
        events.push("database.account.project");
        accountRow = {
          user_id: TOPOMARE_ACCOUNT_ID,
          provider_namespace: "mergin-test",
          upstream_user_id: String(ACCOUNT_ID),
          mergin_username: accountUsername,
          credential_secret_ref: "secret://mergin/test/account",
          provisioned_by_user_id: TOPOMARE_OPERATOR_ID,
          active: true,
          revocation_reason: null,
        };
        return { rows: [{ mergin_username: accountUsername }] };
      }
      if (sql.includes("register_mergin_project")) {
        events.push("database.project.register");
        expect(values?.[6]).toBe(false);
        projectRow = {
          id: "rockdev-field",
          provider_namespace: "mergin-test",
          upstream_project_id: PROJECT_ID,
          project_path: "field/rockdev",
          field_schema_version: "rockdev-field-v1",
          registrar_user_id: TOPOMARE_OPERATOR_ID,
          enabled: false,
          disable_reason: null,
        };
        return { rows: [{ project_id: "rockdev-field" }] };
      }
      if (sql.includes("apply_mergin_project_membership")) {
        events.push("database.membership.grant");
        membershipRow = {
          project_id: "rockdev-field",
          user_id: TOPOMARE_ACCOUNT_ID,
          upstream_user_id: String(ACCOUNT_ID),
          mergin_username: accountUsername,
          role: "writer",
          granted_by_user_id: TOPOMARE_OPERATOR_ID,
          active: true,
          revocation_reason: null,
        };
        return { rows: [{ mergin_username: accountUsername }] };
      }
      if (sql.includes("activate_mergin_project")) {
        events.push("database.project.activate");
        projectRow = { ...projectRow, enabled: true };
        return { rows: [{ activate_mergin_project: "rockdev-field" }] };
      }
      if (sql === "COMMIT") {
        events.push("database.commit");
        return { rows: [] };
      }
      if (sql === "ROLLBACK") return { rows: [] };
      throw new Error(`unexpected client query: ${sql}`);
    });
    const release = vi.fn();
    const lockClient = globalLockClient();
    const pool = {
      query,
      connect: vi.fn()
        .mockResolvedValueOnce(lockClient)
        .mockResolvedValueOnce({ query: clientQuery, release }),
    } as unknown as DatabasePool;
    let accountExists = false;
    let projectExists = false;
    let memberExists = false;
    const accountIdentity = adminUser() as ReturnType<typeof adminUser> & Record<string, unknown>;
    const projectIdentity = project() as Record<string, unknown>;
    const transport: MerginProvisioningTransport = {
      prepareOperator: vi.fn().mockResolvedValue({
        upstreamUserId: OPERATOR_ID,
        username: "operator",
        workspaceId: 3,
        token: ADMIN_TOKEN,
      }),
      readAccount: vi.fn(async () => accountExists ? accountIdentity as never : null),
      createAccount: vi.fn(async () => {
        events.push("upstream.account.create");
        accountExists = true;
        return accountIdentity as never;
      }),
      verifyAccountCredential: vi.fn(async () => {
        events.push("upstream.account.verify");
      }),
      disableAccount: vi.fn(),
      readProject: vi.fn(async () => projectExists ? projectIdentity as never : null),
      createProject: vi.fn(async () => {
        events.push("upstream.project.create");
        projectExists = true;
        return projectIdentity as never;
      }),
      listProjectMembers: vi.fn(async () =>
        (memberExists ? [owner(), member()] : [owner()]) as never,
      ),
      addProjectMember: vi.fn(async () => {
        events.push("upstream.membership.grant");
        memberExists = true;
        return member() as never;
      }),
      removeProjectMember: vi.fn(),
    };
    const manifest = MerginProvisioningManifestSchema.parse({
      schemaVersion: 1,
      providerNamespace: "mergin-test",
      merginOrigin: "http://127.0.0.1:5000",
      databaseCredentialFile: "/tmp/database.json",
      operatorCredentialFile: "/tmp/operator.json",
      operatorTopomareUserId: TOPOMARE_OPERATOR_ID,
      workspaceName: "field",
      accounts: [
        {
          topomareUserId: TOPOMARE_ACCOUNT_ID,
          credentialFile: "/tmp/account.json",
          credentialSecretRef: "secret://mergin/test/account",
          state: "active",
          disableReason: null,
        },
      ],
      projects: [
        {
          localProjectId: "rockdev-field",
          projectName: "rockdev",
          fieldSchemaVersion: "rockdev-field-v1",
          state: "active",
          disableReason: null,
          memberships: [
            {
              topomareUserId: TOPOMARE_ACCOUNT_ID,
              role: "writer",
              state: "active",
              revokeReason: null,
            },
          ],
        },
      ],
    });

    const report = await new MerginProvisioningService(pool, transport).run({
      manifest,
      operatorCredential: { login: "operator", password: "o".repeat(32) },
      accountCredentials: new Map([[TOPOMARE_ACCOUNT_ID, { password: "a".repeat(32) }]]),
      mode: "apply",
    });

    expect(report.verified).toBe(true);
    expect(events).toEqual([
      "upstream.account.create",
      "upstream.account.verify",
      "upstream.project.create",
      "upstream.membership.grant",
      "database.account.project",
      "database.project.register",
      "database.membership.grant",
      "database.project.activate",
      "database.commit",
    ]);
    expect(release).toHaveBeenCalledOnce();
    expect(lockClient.release).toHaveBeenCalledWith(false);
  });

  it("keeps dry-run read-only and reports missing upstream and database identities", async () => {
    const query = vi.fn(async (sql: string) => {
      if (/SELECT current_user/u.test(sql)) {
        return {
          rows: [
            {
              current_user: "topomare_owner",
              current_database: "topomare",
              migration_applied: true,
            },
          ],
        };
      }
      if (/FROM iam\.users/u.test(sql)) {
        return { rows: [{ id: TOPOMARE_ACCOUNT_ID, status: "ACTIVE" }] };
      }
      if (/SELECT/u.test(sql)) return { rows: [] };
      throw new Error("dry-run attempted a database mutation");
    });
    const lockClient = globalLockClient();
    const connect = vi.fn().mockResolvedValue(lockClient);
    const pool = { query, connect } as unknown as DatabasePool;
    const transport: MerginProvisioningTransport = {
      prepareOperator: vi.fn().mockResolvedValue({
        upstreamUserId: OPERATOR_ID,
        username: "operator",
        workspaceId: 3,
        token: ADMIN_TOKEN,
      }),
      readAccount: vi.fn().mockResolvedValue(null),
      createAccount: vi.fn(),
      verifyAccountCredential: vi.fn(),
      disableAccount: vi.fn(),
      readProject: vi.fn().mockResolvedValue(null),
      createProject: vi.fn(),
      listProjectMembers: vi.fn(),
      addProjectMember: vi.fn(),
      removeProjectMember: vi.fn(),
    };
    const manifest = MerginProvisioningManifestSchema.parse({
      schemaVersion: 1,
      providerNamespace: "mergin-test",
      merginOrigin: "http://127.0.0.1:5000",
      databaseCredentialFile: "/tmp/database.json",
      operatorCredentialFile: "/tmp/operator.json",
      operatorTopomareUserId: TOPOMARE_OPERATOR_ID,
      workspaceName: "field",
      accounts: [
        {
          topomareUserId: TOPOMARE_ACCOUNT_ID,
          credentialFile: "/tmp/account.json",
          credentialSecretRef: "secret://mergin/test/account",
          state: "active",
          disableReason: null,
        },
      ],
      projects: [
        {
          localProjectId: "rockdev-field",
          projectName: "rockdev",
          fieldSchemaVersion: "rockdev-field-v1",
          state: "active",
          disableReason: null,
          memberships: [
            {
              topomareUserId: TOPOMARE_ACCOUNT_ID,
              role: "writer",
              state: "active",
              revokeReason: null,
            },
          ],
        },
      ],
    });
    const report = await new MerginProvisioningService(pool, transport).run({
      manifest,
      operatorCredential: { login: "operator", password: "operator-password" },
      accountCredentials: new Map([
        [TOPOMARE_ACCOUNT_ID, { password: "account-password" }],
      ]),
      mode: "dry-run",
    });

    expect(report.verified).toBe(false);
    expect(report.actions).toEqual([
      `database.account.project:${TOPOMARE_ACCOUNT_ID}`,
      `database.membership.grant:rockdev-field:${TOPOMARE_ACCOUNT_ID}`,
      "database.project.activate:rockdev-field",
      "database.project.register:rockdev-field",
      `upstream.account.create:${TOPOMARE_ACCOUNT_ID}`,
      `upstream.membership.grant:rockdev-field:${TOPOMARE_ACCOUNT_ID}`,
      "upstream.project.create:rockdev-field",
    ]);
    expect(transport.createAccount).not.toHaveBeenCalled();
    expect(transport.createProject).not.toHaveBeenCalled();
    expect(connect).toHaveBeenCalledOnce();
    expect(lockClient.release).toHaveBeenCalledWith(false);
  });
});
