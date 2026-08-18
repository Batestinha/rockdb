import { constants as fsConstants } from "node:fs";
import { open, readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import {
  NonEmptyIdentifierSchema,
  UuidSchema,
} from "@topomare/contracts";
import type { PoolClient } from "pg";
import { z } from "zod";
import type { DatabasePool } from "../../services/api/src/database.js";
import { MerginProjectRegistrationService } from "../../services/api/src/rockdev/mergin-project-registration-service.js";
import {
  MERGIN_CE_IMAGE_TARGET_TAG,
  MERGIN_CE_REPORTED_BUILD_HASH,
  MERGIN_CE_REPORTED_VERSION,
} from "../../services/api/src/rockdev/mergin-ce-2025-7-3-adapter.js";

const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_CREDENTIAL_FILE_BYTES = 16 * 1024;
const DEFAULT_TIMEOUT_MS = 10_000;
const GLOBAL_PROVISIONING_LOCK_KEY = "rockdev.mergin-provisioning.v1";
const CanonicalTopomareUuidSchema = UuidSchema.refine(
  (value) => value === value.toLowerCase(),
  "Topomare UUIDs must use canonical lowercase text",
);
const NormalizedUpstreamUuidSchema = UuidSchema.transform((value) => value.toLowerCase());
const MerginSegmentSchema = z
  .string()
  .min(1)
  .max(50)
  .refine(
    (value) =>
      value === value.trim() &&
      value !== "." &&
      value !== ".." &&
      !value.includes("/") &&
      !value.includes("\\") &&
      !/[\u0000-\u001f\u007f]/u.test(value),
    "invalid Mergin path segment",
  );
const AbsoluteFileSchema = z
  .string()
  .min(1)
  .max(4096)
  .refine(isAbsolute, "credential paths must be absolute");
const ReasonSchema = z
  .string()
  .min(1)
  .max(1000)
  .refine((value) => value === value.trim(), "reason must not contain surrounding whitespace");
const AccountStateSchema = z.enum(["active", "disabled"]);
const ProjectStateSchema = z.enum(["active", "disabled"]);
const MembershipStateSchema = z.enum(["active", "revoked"]);
export const MerginProjectRoleSchema = z.enum(["writer", "editor", "reader"]);

const AccountManifestSchema = z
  .object({
    topomareUserId: CanonicalTopomareUuidSchema,
    credentialFile: AbsoluteFileSchema,
    credentialSecretRef: z
      .string()
      .min(1)
      .max(1000)
      .refine(
        (value) => value === value.trim(),
        "credential secret reference must not contain surrounding whitespace",
      ),
    state: AccountStateSchema,
    disableReason: ReasonSchema.nullable(),
  })
  .strict()
  .superRefine((account, context) => {
    if ((account.state === "disabled") !== (account.disableReason !== null)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["disableReason"],
        message: "disabled accounts require one reason and active accounts require null",
      });
    }
  });

const MembershipManifestSchema = z
  .object({
    topomareUserId: CanonicalTopomareUuidSchema,
    role: MerginProjectRoleSchema,
    state: MembershipStateSchema,
    revokeReason: ReasonSchema.nullable(),
  })
  .strict()
  .superRefine((membership, context) => {
    if ((membership.state === "revoked") !== (membership.revokeReason !== null)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["revokeReason"],
        message: "revoked memberships require one reason and active memberships require null",
      });
    }
  });

const ProjectManifestSchema = z
  .object({
    localProjectId: NonEmptyIdentifierSchema,
    projectName: MerginSegmentSchema,
    fieldSchemaVersion: NonEmptyIdentifierSchema,
    state: ProjectStateSchema,
    disableReason: ReasonSchema.nullable(),
    memberships: z.array(MembershipManifestSchema).max(10_000),
  })
  .strict()
  .superRefine((project, context) => {
    if ((project.state === "disabled") !== (project.disableReason !== null)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["disableReason"],
        message: "disabled projects require one reason and active projects require null",
      });
    }
    const users = new Set<string>();
    project.memberships.forEach((membership, index) => {
      if (users.has(membership.topomareUserId)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["memberships", index, "topomareUserId"],
          message: "a project may declare each Topomare user only once",
        });
      }
      users.add(membership.topomareUserId);
    });
  });

export const MerginProvisioningManifestSchema = z
  .object({
    schemaVersion: z.literal(1),
    providerNamespace: NonEmptyIdentifierSchema,
    merginOrigin: z.string().url().max(2048),
    databaseCredentialFile: AbsoluteFileSchema,
    operatorCredentialFile: AbsoluteFileSchema,
    operatorTopomareUserId: CanonicalTopomareUuidSchema,
    workspaceName: MerginSegmentSchema,
    accounts: z.array(AccountManifestSchema).max(10_000),
    projects: z.array(ProjectManifestSchema).max(1000),
  })
  .strict()
  .superRefine((manifest, context) => {
    try {
      parseMerginOrigin(manifest.merginOrigin);
    } catch (error) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["merginOrigin"],
        message: error instanceof Error ? error.message : "invalid Mergin origin",
      });
    }
    const accountIds = new Set<string>();
    manifest.accounts.forEach((account, index) => {
      if (accountIds.has(account.topomareUserId)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["accounts", index, "topomareUserId"],
          message: "each Topomare user may have only one Mergin account declaration",
        });
      }
      accountIds.add(account.topomareUserId);
    });
    const projectIds = new Set<string>();
    const projectNames = new Set<string>();
    manifest.projects.forEach((project, projectIndex) => {
      if (projectIds.has(project.localProjectId)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["projects", projectIndex, "localProjectId"],
          message: "local project IDs must be unique",
        });
      }
      if (projectNames.has(project.projectName)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["projects", projectIndex, "projectName"],
          message: "project names must be unique inside the declared workspace",
        });
      }
      projectIds.add(project.localProjectId);
      projectNames.add(project.projectName);
      project.memberships.forEach((membership, membershipIndex) => {
        if (!accountIds.has(membership.topomareUserId)) {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["projects", projectIndex, "memberships", membershipIndex, "topomareUserId"],
            message: "every project membership must reference a declared Mergin account",
          });
        }
        const account = manifest.accounts.find(
          (candidate) => candidate.topomareUserId === membership.topomareUserId,
        );
        if (account?.state === "disabled" && membership.state === "active") {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["projects", projectIndex, "memberships", membershipIndex, "state"],
            message: "a disabled account cannot retain an active project membership",
          });
        }
      });
    });
  });

export type MerginProvisioningManifest = z.infer<typeof MerginProvisioningManifestSchema>;
export type MerginProvisioningMode = "dry-run" | "apply" | "check";
export type MerginProjectRole = z.infer<typeof MerginProjectRoleSchema>;

const OperatorCredentialSchema = z
  .object({
    login: z
      .string()
      .min(1)
      .max(255)
      .refine((value) => value === value.trim(), "operator login must be exact"),
    password: z.string().min(32).max(4096),
  })
  .strict();
const AccountCredentialSchema = z.object({ password: z.string().min(32).max(4096) }).strict();
const DatabaseCredentialSchema = z.object({ databaseUrl: z.string().min(1).max(4096) }).strict();

export type OperatorCredential = z.infer<typeof OperatorCredentialSchema>;
export type AccountCredential = z.infer<typeof AccountCredentialSchema>;

function parseMerginOrigin(input: string): URL {
  const origin = new URL(input);
  const loopback =
    origin.hostname === "localhost" ||
    origin.hostname.endsWith(".localhost") ||
    origin.hostname === "[::1]" ||
    /^127(?:\.\d{1,3}){3}$/u.test(origin.hostname);
  if (origin.protocol !== "https:" && !(origin.protocol === "http:" && loopback)) {
    throw new Error("Mergin origin must use HTTPS except for an explicit loopback target");
  }
  if (
    origin.username ||
    origin.password ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash
  ) {
    throw new Error("Mergin origin must be a credential-free origin without path, query, or fragment");
  }
  return origin;
}

export function merginUsernameForUser(topomareUserId: string): string {
  return `tm-${UuidSchema.parse(topomareUserId).replaceAll("-", "").toLowerCase()}`;
}

export function merginEmailForUser(topomareUserId: string): string {
  return `${merginUsernameForUser(topomareUserId)}@example.com`;
}

export async function readMode0600Json<T>(
  path: string,
  schema: z.ZodType<T>,
): Promise<T> {
  if (!isAbsolute(path)) throw new Error("credential paths must be absolute");
  const handle = await open(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile()) {
      throw new Error(`credential file must be a regular non-symlink: ${path}`);
    }
    if ((metadata.mode & 0o7777) !== 0o600) {
      throw new Error(`credential file must have mode 0600: ${path}`);
    }
    if (metadata.size < 2 || metadata.size > MAX_CREDENTIAL_FILE_BYTES) {
      throw new Error(`credential file has an invalid size: ${path}`);
    }
    let value: unknown;
    try {
      value = JSON.parse(await handle.readFile("utf8"));
    } catch {
      throw new Error(`credential file is not valid JSON: ${path}`);
    }
    return schema.parse(value);
  } finally {
    await handle.close();
  }
}

export async function readMerginProvisioningInputs(manifestPath: string): Promise<{
  manifest: MerginProvisioningManifest;
  operatorCredential: OperatorCredential;
  accountCredentials: ReadonlyMap<string, AccountCredential>;
  databaseUrl: string;
}> {
  if (!isAbsolute(manifestPath)) throw new Error("manifest path must be absolute");
  const manifest = MerginProvisioningManifestSchema.parse(
    JSON.parse(await readFile(manifestPath, "utf8")),
  );
  const [operatorCredential, databaseCredential, accountEntries] = await Promise.all([
    readMode0600Json(manifest.operatorCredentialFile, OperatorCredentialSchema),
    readMode0600Json(manifest.databaseCredentialFile, DatabaseCredentialSchema),
    Promise.all(
      manifest.accounts.map(async (account) => [
        account.topomareUserId,
        await readMode0600Json(account.credentialFile, AccountCredentialSchema),
      ] as const),
    ),
  ]);
  return {
    manifest,
    operatorCredential,
    accountCredentials: new Map(accountEntries),
    databaseUrl: databaseCredential.databaseUrl,
  };
}

const ParseableDateTimeSchema = z
  .string()
  .min(1)
  .max(128)
  .refine((value) => Number.isFinite(Date.parse(value)), "invalid date-time");
const LoginResponseSchema = z
  .object({
    id: z.number().int().positive().safe(),
    username: z.string().min(1).max(255),
    email: z.string().email().max(320),
    session: z
      .object({ token: z.string().min(1).max(8192), expire: ParseableDateTimeSchema })
      .strict(),
  })
  .passthrough();
const CompatibilitySchema = z
  .object({
    server_type: z.literal("ce"),
    version: z.literal(MERGIN_CE_REPORTED_VERSION),
    build_hash: z.literal(MERGIN_CE_REPORTED_BUILD_HASH),
    server_configured: z.literal(true),
  })
  .passthrough();
const AdminUserSchema = z
  .object({
    id: z.number().int().positive().safe(),
    username: z.string().min(1).max(255),
    email: z.string().email().max(320),
    active: z.boolean(),
    is_admin: z.boolean(),
  })
  .passthrough();
const WorkspaceRoleSchema = z.enum(["owner", "admin", "writer", "editor", "reader", "guest"]);
const UserProfileSchema = z
  .object({
    id: z.number().int().positive().safe(),
    username: z.string().min(1).max(255),
    email: z.string().email().max(320),
    workspaces: z.array(
      z
        .object({
          id: z.number().int().positive().safe(),
          name: z.string().min(1).max(255),
          role: WorkspaceRoleSchema,
        })
        .passthrough(),
    ),
  })
  .passthrough();
const UpstreamProjectRoleSchema = z.enum(["owner", "writer", "editor", "reader"]);
const ProjectSchema = z
  .object({
    id: NormalizedUpstreamUuidSchema,
    name: MerginSegmentSchema,
    namespace: MerginSegmentSchema,
    version: z.string().regex(/^v(?:0|[1-9]\d*)$/u),
    creator: z.number().int().positive().safe(),
    files: z.array(z.unknown()).max(100_000),
    access: z.object({ public: z.boolean() }).passthrough(),
  })
  .passthrough();
const ProjectMemberSchema = z
  .object({
    id: z.number().int().positive().safe(),
    username: z.string().min(1).max(255),
    email: z.string().email().max(320),
    workspace_role: WorkspaceRoleSchema,
    project_role: UpstreamProjectRoleSchema.nullable(),
    role: UpstreamProjectRoleSchema,
  })
  .passthrough();

export type MerginAdminUser = z.infer<typeof AdminUserSchema>;
export type MerginProject = z.infer<typeof ProjectSchema>;
export type MerginProjectMember = z.infer<typeof ProjectMemberSchema>;

export interface PreparedMerginOperator {
  upstreamUserId: number;
  username: string;
  workspaceId: number;
  token: string;
}

export interface MerginProvisioningTransport {
  prepareOperator(input: {
    credential: OperatorCredential;
    workspaceName: string;
  }): Promise<PreparedMerginOperator>;
  readAccount(username: string): Promise<MerginAdminUser | null>;
  createAccount(input: {
    username: string;
    email: string;
    password: string;
    workspaceId: number;
  }): Promise<MerginAdminUser>;
  verifyAccountCredential(input: {
    username: string;
    email: string;
    password: string;
    upstreamUserId: number;
    workspaceName: string;
  }): Promise<void>;
  disableAccount(username: string): Promise<MerginAdminUser>;
  readProject(workspaceName: string, projectName: string): Promise<MerginProject | null>;
  createProject(workspaceName: string, projectName: string): Promise<MerginProject>;
  listProjectMembers(upstreamProjectId: string): Promise<MerginProjectMember[]>;
  addProjectMember(input: {
    upstreamProjectId: string;
    username: string;
    role: MerginProjectRole;
  }): Promise<MerginProjectMember>;
  removeProjectMember(upstreamProjectId: string, upstreamUserId: number): Promise<void>;
}

export class MerginProvisioningTransportError extends Error {
  override readonly name = "MerginProvisioningTransportError";
  constructor(
    readonly code: string,
    readonly status?: number,
    options?: ErrorOptions,
  ) {
    super(`Mergin provisioning transport failed: ${code}`, options);
  }
}

type MerginFetch = (input: string | URL, init?: RequestInit) => Promise<Response>;

export class MerginCe2025_7_3ProvisioningTransport implements MerginProvisioningTransport {
  readonly #origin: URL;
  readonly #fetch: MerginFetch;
  readonly #timeoutMs: number;
  #operator: PreparedMerginOperator | undefined;

  constructor(input: { merginOrigin: string; fetch?: MerginFetch; timeoutMs?: number }) {
    this.#origin = parseMerginOrigin(input.merginOrigin);
    this.#fetch = input.fetch ?? fetch;
    this.#timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  async prepareOperator(input: {
    credential: OperatorCredential;
    workspaceName: string;
  }): Promise<PreparedMerginOperator> {
    const compatibility = CompatibilitySchema.parse(
      await this.#json("config", { code: "compatibility_document_invalid" }),
    );
    void compatibility;
    const login = await this.#login(input.credential.login, input.credential.password);
    const admin = AdminUserSchema.parse(
      await this.#json(`app/admin/user/${encodeURIComponent(login.username)}`, {
        token: login.session.token,
        code: "operator_admin_identity_unavailable",
      }),
    );
    if (
      admin.id !== login.id ||
      admin.username !== login.username ||
      admin.email !== login.email ||
      !admin.active ||
      !admin.is_admin
    ) {
      throw new MerginProvisioningTransportError("operator_is_not_exact_active_ce_admin");
    }
    const profile = UserProfileSchema.parse(
      await this.#json("v1/user/profile", {
        token: login.session.token,
        code: "operator_profile_invalid",
      }),
    );
    const workspaces = profile.workspaces.filter((workspace) => workspace.name === input.workspaceName);
    const workspace = workspaces.length === 1 ? workspaces[0] : undefined;
    if (
      profile.id !== login.id ||
      profile.username !== login.username ||
      profile.email !== login.email ||
      workspace === undefined ||
      !["owner", "admin"].includes(workspace.role)
    ) {
      throw new MerginProvisioningTransportError("operator_workspace_identity_mismatch");
    }
    this.#operator = {
      upstreamUserId: login.id,
      username: login.username,
      workspaceId: workspace.id,
      token: login.session.token,
    };
    return this.#operator;
  }

  async readAccount(username: string): Promise<MerginAdminUser | null> {
    const response = await this.#jsonOrNotFound(
      `app/admin/user/${encodeURIComponent(username)}`,
      { token: this.#token(), code: "account_read_failed" },
    );
    return response === null ? null : AdminUserSchema.parse(response);
  }

  async createAccount(input: {
    username: string;
    email: string;
    password: string;
    workspaceId: number;
  }): Promise<MerginAdminUser> {
    await this.#json("v2/users", {
      method: "POST",
      token: this.#token(),
      body: {
        username: input.username,
        email: input.email,
        password: input.password,
        workspace_id: input.workspaceId,
        role: "guest",
        notify_user: false,
      },
      expectedStatus: 201,
      code: "account_create_failed",
    });
    const account = await this.readAccount(input.username);
    if (account === null) {
      throw new MerginProvisioningTransportError("created_account_not_readable");
    }
    return account;
  }

  async verifyAccountCredential(input: {
    username: string;
    email: string;
    password: string;
    upstreamUserId: number;
    workspaceName: string;
  }): Promise<void> {
    const login = await this.#login(input.username, input.password);
    if (
      login.id !== input.upstreamUserId ||
      login.username !== input.username ||
      login.email !== input.email
    ) {
      throw new MerginProvisioningTransportError("account_login_identity_mismatch");
    }
    const profile = UserProfileSchema.parse(
      await this.#json("v1/user/profile", {
        token: login.session.token,
        code: "account_profile_invalid",
      }),
    );
    const workspace = profile.workspaces.filter(
      (candidate) => candidate.name === input.workspaceName,
    );
    if (
      profile.id !== input.upstreamUserId ||
      profile.username !== input.username ||
      profile.email !== input.email ||
      workspace.length !== 1 ||
      workspace[0]?.role !== "guest"
    ) {
      throw new MerginProvisioningTransportError("account_workspace_identity_mismatch");
    }
  }

  async disableAccount(username: string): Promise<MerginAdminUser> {
    await this.#request(`app/admin/user/${encodeURIComponent(username)}`, {
      method: "PATCH",
      token: this.#token(),
      body: { active: false },
      code: "account_disable_failed",
      expectJson: false,
    });
    const account = await this.readAccount(username);
    if (account === null) {
      throw new MerginProvisioningTransportError("disabled_account_not_readable");
    }
    return account;
  }

  async readProject(workspaceName: string, projectName: string): Promise<MerginProject | null> {
    const value = await this.#jsonOrNotFound(
      `v1/project/${encodeURIComponent(workspaceName)}/${encodeURIComponent(projectName)}`,
      { token: this.#token(), code: "project_read_failed" },
    );
    return value === null ? null : ProjectSchema.parse(value);
  }

  async createProject(workspaceName: string, projectName: string): Promise<MerginProject> {
    await this.#request(`v1/project/${encodeURIComponent(workspaceName)}`, {
      method: "POST",
      token: this.#token(),
      body: { name: projectName, public: false },
      expectedStatus: 200,
      code: "project_create_failed",
      expectJson: false,
    });
    const project = await this.readProject(workspaceName, projectName);
    if (project === null) {
      throw new MerginProvisioningTransportError("created_project_not_readable");
    }
    if (project.version !== "v0" || project.files.length !== 0) {
      throw new MerginProvisioningTransportError("created_project_is_not_native_empty_v0");
    }
    return project;
  }

  async listProjectMembers(upstreamProjectId: string): Promise<MerginProjectMember[]> {
    return z.array(ProjectMemberSchema).max(100_000).parse(
      await this.#json(`v2/projects/${encodeURIComponent(upstreamProjectId)}/collaborators`, {
        token: this.#token(),
        code: "project_members_read_failed",
      }),
    );
  }

  async addProjectMember(input: {
    upstreamProjectId: string;
    username: string;
    role: MerginProjectRole;
  }): Promise<MerginProjectMember> {
    return ProjectMemberSchema.parse(
      await this.#json(
        `v2/projects/${encodeURIComponent(input.upstreamProjectId)}/collaborators`,
        {
          method: "POST",
          token: this.#token(),
          body: { user: input.username, role: input.role },
          expectedStatus: 201,
          code: "project_member_add_failed",
        },
      ),
    );
  }

  async removeProjectMember(upstreamProjectId: string, upstreamUserId: number): Promise<void> {
    await this.#request(
      `v2/projects/${encodeURIComponent(upstreamProjectId)}/collaborators/${String(upstreamUserId)}`,
      {
        method: "DELETE",
        token: this.#token(),
        expectedStatus: 204,
        code: "project_member_remove_failed",
        expectJson: false,
      },
    );
  }

  #token(): string {
    if (this.#operator === undefined) {
      throw new MerginProvisioningTransportError("operator_not_prepared");
    }
    return this.#operator.token;
  }

  async #login(login: string, password: string): Promise<z.infer<typeof LoginResponseSchema>> {
    return LoginResponseSchema.parse(
      await this.#json("v1/auth/login", {
        method: "POST",
        body: { login, password },
        code: "credential_login_failed",
      }),
    );
  }

  async #json(
    path: string,
    options: {
      method?: string;
      token?: string;
      body?: unknown;
      expectedStatus?: number;
      code: string;
    },
  ): Promise<unknown> {
    return this.#request(path, { ...options, expectJson: true });
  }

  async #jsonOrNotFound(
    path: string,
    options: { token?: string; code: string },
  ): Promise<unknown | null> {
    const result = await this.#request(path, {
      ...options,
      allowNotFound: true,
      expectJson: true,
    });
    return result;
  }

  async #request(
    path: string,
    options: {
      method?: string;
      token?: string;
      body?: unknown;
      expectedStatus?: number;
      allowNotFound?: boolean;
      expectJson: boolean;
      code: string;
    },
  ): Promise<unknown | null> {
    const headers = new Headers({ accept: "application/json" });
    if (options.token !== undefined) headers.set("authorization", `Bearer ${options.token}`);
    let body: string | undefined;
    if (options.body !== undefined) {
      headers.set("content-type", "application/json");
      body = JSON.stringify(options.body);
    }
    let response: Response;
    try {
      response = await this.#fetch(new URL(path, this.#origin), {
        method: options.method ?? "GET",
        headers,
        ...(body === undefined ? {} : { body }),
        redirect: "error",
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch (error) {
      throw new MerginProvisioningTransportError(options.code, undefined, { cause: error });
    }
    if (options.allowNotFound === true && response.status === 404) {
      await response.body?.cancel();
      return null;
    }
    const expectedStatus = options.expectedStatus ?? 200;
    if (response.status !== expectedStatus) {
      await response.body?.cancel();
      throw new MerginProvisioningTransportError(options.code, response.status);
    }
    const declaredLength = response.headers.get("content-length");
    if (declaredLength !== null) {
      const parsedLength = Number(declaredLength);
      if (
        !Number.isSafeInteger(parsedLength) ||
        parsedLength < 0 ||
        parsedLength > MAX_RESPONSE_BYTES
      ) {
        await response.body?.cancel();
        throw new MerginProvisioningTransportError(`${options.code}_oversized`);
      }
    }
    const bytes = await this.#readBoundedResponse(response, options.code);
    if (!options.expectJson) return null;
    const contentType = response.headers.get("content-type")?.split(";", 1)[0]?.trim();
    if (contentType !== "application/json") {
      throw new MerginProvisioningTransportError(`${options.code}_not_json`);
    }
    try {
      return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch {
      throw new MerginProvisioningTransportError(`${options.code}_invalid_json`);
    }
  }

  async #readBoundedResponse(response: Response, code: string): Promise<Uint8Array> {
    if (response.body === null) return new Uint8Array();
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let length = 0;
    try {
      while (true) {
        const next = await reader.read();
        if (next.done) break;
        length += next.value.byteLength;
        if (length > MAX_RESPONSE_BYTES) {
          await reader.cancel().catch(() => undefined);
          throw new MerginProvisioningTransportError(`${code}_oversized`);
        }
        chunks.push(next.value);
      }
    } catch (error) {
      if (error instanceof MerginProvisioningTransportError) throw error;
      throw new MerginProvisioningTransportError(`${code}_read_failed`, undefined, {
        cause: error,
      });
    } finally {
      reader.releaseLock();
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  }
}

export class MerginProvisioningError extends Error {
  override readonly name = "MerginProvisioningError";
}

interface AccountDatabaseRow {
  user_id: string;
  provider_namespace: string;
  upstream_user_id: string;
  mergin_username: string;
  credential_secret_ref: string;
  provisioned_by_user_id: string;
  active: boolean;
  revocation_reason: string | null;
}

interface ProjectDatabaseRow {
  id: string;
  provider_namespace: string;
  upstream_project_id: string;
  project_path: string;
  field_schema_version: string;
  registrar_user_id: string;
  enabled: boolean;
  disable_reason: string | null;
}

interface MembershipDatabaseRow {
  project_id: string;
  user_id: string;
  upstream_user_id: string;
  mergin_username: string;
  role: MerginProjectRole;
  granted_by_user_id: string;
  active: boolean;
  revocation_reason: string | null;
}

export interface MerginProvisioningReport {
  schemaVersion: 1;
  mode: MerginProvisioningMode;
  providerNamespace: string;
  workspaceName: string;
  actions: string[];
  accountCount: number;
  projectCount: number;
  membershipCount: number;
  verified: boolean;
}

interface UpstreamAccountIdentity {
  upstreamUserId: number;
  username: string;
  email: string;
  active: boolean;
}

interface UpstreamProjectIdentity {
  upstreamProjectId: string;
  projectPath: string;
}

export class MerginProvisioningService {
  constructor(
    private readonly pool: DatabasePool,
    private readonly transport: MerginProvisioningTransport,
  ) {}

  async run(input: {
    manifest: MerginProvisioningManifest;
    operatorCredential: OperatorCredential;
    accountCredentials: ReadonlyMap<string, AccountCredential>;
    mode: MerginProvisioningMode;
  }): Promise<MerginProvisioningReport> {
    const manifest = MerginProvisioningManifestSchema.parse(input.manifest);
    await this.#assertOperatorDatabase();
    return this.#withGlobalProvisioningLock(async () => {
      return this.#runLocked(manifest, input);
    });
  }

  async #runLocked(
    manifest: MerginProvisioningManifest,
    input: {
      operatorCredential: OperatorCredential;
      accountCredentials: ReadonlyMap<string, AccountCredential>;
      mode: MerginProvisioningMode;
    },
  ): Promise<MerginProvisioningReport> {
    const actions: string[] = [];
    await this.#assertOperatorTopomareAuthorization(manifest.operatorTopomareUserId);
    await this.#assertDatabaseManifestCompatibility(manifest);
    const operator = await this.transport.prepareOperator({
      credential: input.operatorCredential,
      workspaceName: manifest.workspaceName,
    });
    const accounts = await this.#reconcileAccounts(
      manifest,
      operator,
      input.accountCredentials,
      input.mode,
      actions,
    );
    const projects = await this.#reconcileProjects(
      manifest,
      operator,
      accounts,
      input.mode,
      actions,
    );

    await this.#planDatabase(manifest, accounts, projects, actions);
    if (input.mode === "check" && actions.length > 0) {
      throw new MerginProvisioningError(
        `Mergin provisioning check found ${String(actions.length)} unapplied action(s)`,
      );
    }
    if (input.mode === "apply") {
      await this.#applyDatabase(manifest, accounts, projects);
      await this.#assertDatabaseExact(manifest, accounts, projects);
      await this.#assertUpstreamExact(manifest, operator, accounts, projects);
    }
    if (input.mode === "check") {
      await this.#assertDatabaseExact(manifest, accounts, projects);
      await this.#assertUpstreamExact(manifest, operator, accounts, projects);
    }

    return {
      schemaVersion: 1,
      mode: input.mode,
      providerNamespace: manifest.providerNamespace,
      workspaceName: manifest.workspaceName,
      actions: [...actions].sort(),
      accountCount: manifest.accounts.length,
      projectCount: manifest.projects.length,
      membershipCount: manifest.projects.reduce(
        (count, project) => count + project.memberships.length,
        0,
      ),
      verified: input.mode !== "dry-run",
    };
  }

  async #withGlobalProvisioningLock<T>(work: () => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let acquisitionCompleted = false;
    let lockStateUncertain = false;
    let locked = false;
    let primaryError: unknown;
    try {
      const result = await client.query<{ acquired: boolean }>(
        `SELECT pg_catalog.pg_try_advisory_lock(
           pg_catalog.hashtextextended($1::text, 0)
         ) AS acquired`,
        [GLOBAL_PROVISIONING_LOCK_KEY],
      );
      acquisitionCompleted = true;
      const acquired = result.rows.length === 1 ? result.rows[0]?.acquired : undefined;
      if (typeof acquired !== "boolean") {
        lockStateUncertain = true;
        throw new MerginProvisioningError(
          "Mergin provisioning global lock returned an invalid result",
        );
      }
      if (!acquired) {
        throw new MerginProvisioningError(
          "another Mergin provisioning run already holds the global lock",
        );
      }
      locked = true;
      return await work();
    } catch (error) {
      primaryError = error;
      throw error;
    } finally {
      let unlockFailed = false;
      if (locked) {
        try {
          const result = await client.query<{ released: boolean }>(
            `SELECT pg_catalog.pg_advisory_unlock(
               pg_catalog.hashtextextended($1::text, 0)
             ) AS released`,
            [GLOBAL_PROVISIONING_LOCK_KEY],
          );
          if (result.rows.length !== 1 || result.rows[0]?.released !== true) {
            unlockFailed = true;
          }
        } catch {
          unlockFailed = true;
        }
      }
      client.release(unlockFailed || !acquisitionCompleted || lockStateUncertain);
      if (primaryError === undefined && unlockFailed) {
        throw new MerginProvisioningError(
          "Mergin provisioning global lock could not be released cleanly",
        );
      }
    }
  }

  async #reconcileAccounts(
    manifest: MerginProvisioningManifest,
    operator: PreparedMerginOperator,
    credentials: ReadonlyMap<string, AccountCredential>,
    mode: MerginProvisioningMode,
    actions: string[],
  ): Promise<Map<string, UpstreamAccountIdentity>> {
    const identities = new Map<string, UpstreamAccountIdentity>();
    for (const account of [...manifest.accounts].sort((left, right) =>
      left.topomareUserId.localeCompare(right.topomareUserId),
    )) {
      const username = merginUsernameForUser(account.topomareUserId);
      const email = merginEmailForUser(account.topomareUserId);
      const credential = credentials.get(account.topomareUserId);
      if (credential === undefined) {
        throw new MerginProvisioningError("a declared account credential was not loaded");
      }
      let upstream = await this.transport.readAccount(username);
      const database = await this.#readAccountDatabase(account.topomareUserId);
      if (upstream === null) {
        if (database !== null || account.state === "disabled") {
          throw new MerginProvisioningError(
            `immutable Mergin account is missing upstream for ${account.topomareUserId}`,
          );
        }
        actions.push(`upstream.account.create:${account.topomareUserId}`);
        if (mode === "apply") {
          upstream = await this.transport.createAccount({
            username,
            email,
            password: credential.password,
            workspaceId: operator.workspaceId,
          });
        } else {
          continue;
        }
      }
      if (
        upstream.username !== username ||
        upstream.email !== email ||
        upstream.is_admin ||
        (database !== null && Number(database.upstream_user_id) !== upstream.id)
      ) {
        throw new MerginProvisioningError(
          `upstream Mergin account identity conflicts for ${account.topomareUserId}`,
        );
      }
      if (account.state === "active") {
        if (!upstream.active) {
          throw new MerginProvisioningError(
            `disabled Mergin account cannot be reactivated for ${account.topomareUserId}`,
          );
        }
        await this.transport.verifyAccountCredential({
          username,
          email,
          password: credential.password,
          upstreamUserId: upstream.id,
          workspaceName: manifest.workspaceName,
        });
      } else if (upstream.active) {
        actions.push(`upstream.account.disable:${account.topomareUserId}`);
      }
      identities.set(account.topomareUserId, {
        upstreamUserId: upstream.id,
        username,
        email,
        active: upstream.active,
      });
    }
    return identities;
  }

  async #reconcileProjects(
    manifest: MerginProvisioningManifest,
    operator: PreparedMerginOperator,
    accounts: ReadonlyMap<string, UpstreamAccountIdentity>,
    mode: MerginProvisioningMode,
    actions: string[],
  ): Promise<Map<string, UpstreamProjectIdentity>> {
    const identities = new Map<string, UpstreamProjectIdentity>();
    for (const project of [...manifest.projects].sort((left, right) =>
      left.localProjectId.localeCompare(right.localProjectId),
    )) {
      const path = `${manifest.workspaceName}/${project.projectName}`;
      const database = await this.#readProjectDatabase(project.localProjectId);
      let upstream = await this.transport.readProject(manifest.workspaceName, project.projectName);
      if (upstream === null) {
        if (database !== null || project.state === "disabled") {
          throw new MerginProvisioningError(
            `immutable Mergin project is missing upstream for ${project.localProjectId}`,
          );
        }
        actions.push(`upstream.project.create:${project.localProjectId}`);
        if (mode === "apply") {
          upstream = await this.transport.createProject(
            manifest.workspaceName,
            project.projectName,
          );
        } else {
          for (const membership of project.memberships.filter(
            (candidate) => candidate.state === "active",
          )) {
            actions.push(
              `upstream.membership.grant:${project.localProjectId}:${membership.topomareUserId}`,
            );
          }
          continue;
        }
      }
      if (
        upstream.name !== project.projectName ||
        upstream.namespace !== manifest.workspaceName ||
        upstream.creator !== operator.upstreamUserId ||
        upstream.access.public ||
        (database === null && (upstream.version !== "v0" || upstream.files.length !== 0)) ||
        (database !== null && database.upstream_project_id !== upstream.id)
      ) {
        throw new MerginProvisioningError(
          `upstream Mergin project identity conflicts for ${project.localProjectId}`,
        );
      }
      identities.set(project.localProjectId, { upstreamProjectId: upstream.id, projectPath: path });
      let members = await this.transport.listProjectMembers(upstream.id);
      if (members.some((member) => member.project_role === null)) {
        throw new MerginProvisioningError(
          `project ${project.localProjectId} has inherited workspace access outside the exact collaborator set`,
        );
      }
      const directMembers = members.filter((member) => member.project_role !== null);
      const declaredIds = new Set<number>([operator.upstreamUserId]);
      for (const membership of project.memberships) {
        const account = accounts.get(membership.topomareUserId);
        if (account === undefined) {
          if (mode !== "dry-run") {
            throw new MerginProvisioningError("project membership account identity is unavailable");
          }
          if (membership.state === "active") {
            actions.push(
              `upstream.membership.grant:${project.localProjectId}:${membership.topomareUserId}`,
            );
          }
          continue;
        }
        declaredIds.add(account.upstreamUserId);
        const matches = directMembers.filter((member) => member.id === account.upstreamUserId);
        if (matches.length > 1) {
          throw new MerginProvisioningError("duplicate upstream Mergin project collaborator identity");
        }
        const member = matches[0];
        if (membership.state === "active") {
          if (member === undefined) {
            actions.push(
              `upstream.membership.grant:${project.localProjectId}:${membership.topomareUserId}`,
            );
            if (mode === "apply") {
              await this.transport.addProjectMember({
                upstreamProjectId: upstream.id,
                username: account.username,
                role: membership.role,
              });
            }
          } else {
            this.#assertMemberIdentity(member, account, membership.role);
          }
        } else if (member !== undefined) {
          if (member.username !== account.username || member.email !== account.email) {
            throw new MerginProvisioningError("revoked collaborator identity conflicts upstream");
          }
          actions.push(
            `upstream.membership.revoke:${project.localProjectId}:${membership.topomareUserId}`,
          );
          if (mode === "apply") {
            await this.transport.removeProjectMember(upstream.id, account.upstreamUserId);
          }
        }
      }
      const extras = directMembers.filter((member) => !declaredIds.has(member.id));
      if (extras.length > 0) {
        throw new MerginProvisioningError(
          `project ${project.localProjectId} has an undeclared direct collaborator`,
        );
      }
      const owner = directMembers.filter((member) => member.id === operator.upstreamUserId);
      if (
        owner.length !== 1 ||
        owner[0]?.username !== operator.username ||
        owner[0]?.project_role !== "owner" ||
        owner[0]?.role !== "owner"
      ) {
        throw new MerginProvisioningError(
          `project ${project.localProjectId} does not retain the exact operator owner`,
        );
      }
      if (mode === "apply") {
        members = await this.transport.listProjectMembers(upstream.id);
        this.#assertExactMembers(project, operator, accounts, members);
      }
    }

    if (mode === "apply") {
      for (const account of manifest.accounts.filter((candidate) => candidate.state === "disabled")) {
        const identity = accounts.get(account.topomareUserId);
        if (identity === undefined) throw new MerginProvisioningError("disabled account identity missing");
        if (!identity.active) continue;
        const disabled = await this.transport.disableAccount(identity.username);
        if (
          disabled.id !== identity.upstreamUserId ||
          disabled.username !== identity.username ||
          disabled.email !== identity.email ||
          disabled.active ||
          disabled.is_admin
        ) {
          throw new MerginProvisioningError("Mergin account disablement identity mismatch");
        }
      }
    }
    return identities;
  }

  #assertMemberIdentity(
    member: MerginProjectMember,
    account: UpstreamAccountIdentity,
    role: MerginProjectRole,
  ): void {
    if (
      member.id !== account.upstreamUserId ||
      member.username !== account.username ||
      member.email !== account.email ||
      member.workspace_role !== "guest" ||
      member.project_role !== role ||
      member.role !== role
    ) {
      throw new MerginProvisioningError("upstream Mergin collaborator role or identity mismatch");
    }
  }

  #assertExactMembers(
    project: MerginProvisioningManifest["projects"][number],
    operator: PreparedMerginOperator,
    accounts: ReadonlyMap<string, UpstreamAccountIdentity>,
    members: MerginProjectMember[],
  ): void {
    const direct = members.filter((member) => member.project_role !== null);
    if (direct.length !== members.length) {
      throw new MerginProvisioningError(
        "Mergin project has inherited workspace access outside the exact collaborator set",
      );
    }
    const expected = new Set<number>([operator.upstreamUserId]);
    for (const membership of project.memberships.filter((candidate) => candidate.state === "active")) {
      const account = accounts.get(membership.topomareUserId);
      if (account === undefined) throw new MerginProvisioningError("active account identity missing");
      expected.add(account.upstreamUserId);
      const matches = direct.filter((member) => member.id === account.upstreamUserId);
      if (matches.length !== 1) {
        throw new MerginProvisioningError("active Mergin collaborator is not exact");
      }
      this.#assertMemberIdentity(matches[0]!, account, membership.role);
    }
    if (members.length !== expected.size || members.some((member) => !expected.has(member.id))) {
      throw new MerginProvisioningError("Mergin project direct collaborator set is not exact");
    }
  }

  async #planDatabase(
    manifest: MerginProvisioningManifest,
    accounts: ReadonlyMap<string, UpstreamAccountIdentity>,
    projects: ReadonlyMap<string, UpstreamProjectIdentity>,
    actions: string[],
  ): Promise<void> {
    await this.#assertDatabaseDeclarationSets(manifest);
    for (const account of manifest.accounts) {
      const identity = accounts.get(account.topomareUserId);
      const row = await this.#readAccountDatabase(account.topomareUserId);
      if (identity === undefined) {
        if (row === null && account.state === "active") {
          actions.push(`database.account.project:${account.topomareUserId}`);
          continue;
        }
        throw new MerginProvisioningError("database account cannot be checked without upstream identity");
      }
      if (row === null) {
        if (account.state === "disabled") {
          throw new MerginProvisioningError("disabled Mergin account has no immutable database projection");
        }
        actions.push(`database.account.project:${account.topomareUserId}`);
      } else {
        this.#assertAccountDatabaseIdentity(manifest, account, identity, row, true);
        if (account.state === "disabled" && row.active) {
          actions.push(`database.account.disable:${account.topomareUserId}`);
        }
      }
    }
    for (const project of manifest.projects) {
      const identity = projects.get(project.localProjectId);
      const row = await this.#readProjectDatabase(project.localProjectId);
      if (identity === undefined) {
        if (row === null && project.state === "active") {
          actions.push(`database.project.register:${project.localProjectId}`);
          actions.push(`database.project.activate:${project.localProjectId}`);
        } else {
          throw new MerginProvisioningError("database project cannot be checked without upstream identity");
        }
      } else if (row === null) {
        if (project.state === "disabled") {
          throw new MerginProvisioningError("disabled Mergin project has no immutable registration");
        }
        actions.push(`database.project.register:${project.localProjectId}`);
        actions.push(`database.project.activate:${project.localProjectId}`);
      } else {
        this.#assertProjectDatabaseIdentity(manifest, project, identity, row, true);
        if (project.state === "active" && !row.enabled) {
          actions.push(`database.project.activate:${project.localProjectId}`);
        }
        if (project.state === "disabled" && row.disable_reason === null) {
          actions.push(`database.project.disable:${project.localProjectId}`);
        }
      }
      for (const membership of project.memberships) {
        const accountIdentity = accounts.get(membership.topomareUserId);
        const membershipRow = await this.#readMembershipDatabase(
          project.localProjectId,
          membership.topomareUserId,
        );
        if (accountIdentity === undefined) {
          if (membershipRow === null && membership.state === "active") {
            actions.push(
              `database.membership.grant:${project.localProjectId}:${membership.topomareUserId}`,
            );
            continue;
          }
          throw new MerginProvisioningError("database membership lacks upstream account identity");
        }
        if (membershipRow === null) {
          if (membership.state === "revoked") {
            throw new MerginProvisioningError("revoked membership has no immutable database evidence");
          }
          actions.push(
            `database.membership.grant:${project.localProjectId}:${membership.topomareUserId}`,
          );
        } else {
          this.#assertMembershipDatabaseIdentity(
            manifest,
            project,
            membership,
            accountIdentity,
            membershipRow,
            true,
          );
          if (membership.state === "revoked" && membershipRow.active) {
            actions.push(
              `database.membership.revoke:${project.localProjectId}:${membership.topomareUserId}`,
            );
          }
        }
      }
    }
  }

  async #applyDatabase(
    manifest: MerginProvisioningManifest,
    accounts: ReadonlyMap<string, UpstreamAccountIdentity>,
    projects: ReadonlyMap<string, UpstreamProjectIdentity>,
  ): Promise<void> {
    const client = await this.pool.connect();
    let transactionOpen = false;
    try {
      await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
      transactionOpen = true;
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('rockdev.mergin-provisioning.v1:' || $1::text, 0))",
        [manifest.providerNamespace],
      );
      for (const account of manifest.accounts.filter((candidate) => candidate.state === "active")) {
        const identity = this.#requiredAccount(accounts, account.topomareUserId);
        await client.query(
          `SELECT rockdev.apply_mergin_account_projection(
             $1::uuid, $2::text, $3::bigint, $4::text, $5::uuid
           ) AS mergin_username`,
          [
            account.topomareUserId,
            manifest.providerNamespace,
            identity.upstreamUserId,
            account.credentialSecretRef,
            manifest.operatorTopomareUserId,
          ],
        );
      }
      const registrationService = new MerginProjectRegistrationService(
        client as unknown as Pick<DatabasePool, "query">,
      );
      for (const project of manifest.projects.filter((candidate) => candidate.state === "active")) {
        const identity = this.#requiredProject(projects, project.localProjectId);
        await registrationService.register({
          projectId: project.localProjectId,
          providerNamespace: manifest.providerNamespace,
          upstreamProjectId: identity.upstreamProjectId,
          projectPath: identity.projectPath,
          fieldSchemaVersion: project.fieldSchemaVersion,
          registrarUserId: manifest.operatorTopomareUserId,
          enabled: false,
        });
      }
      for (const project of manifest.projects) {
        for (const membership of project.memberships.filter(
          (candidate) => candidate.state === "active",
        )) {
          const identity = this.#requiredAccount(accounts, membership.topomareUserId);
          await client.query(
            `SELECT rockdev.apply_mergin_project_membership(
               $1::text, $2::uuid, $3::bigint, $4::text, $5::uuid
             ) AS mergin_username`,
            [
              project.localProjectId,
              membership.topomareUserId,
              identity.upstreamUserId,
              membership.role,
              manifest.operatorTopomareUserId,
            ],
          );
        }
      }
      for (const project of manifest.projects.filter((candidate) => candidate.state === "active")) {
        await client.query("SELECT rockdev.activate_mergin_project($1::text, $2::uuid)", [
          project.localProjectId,
          manifest.operatorTopomareUserId,
        ]);
      }
      for (const project of manifest.projects) {
        for (const membership of project.memberships.filter(
          (candidate) => candidate.state === "revoked",
        )) {
          await client.query(
            "SELECT rockdev.revoke_mergin_project_membership($1::text, $2::uuid, $3::uuid, $4::text)",
            [
              project.localProjectId,
              membership.topomareUserId,
              manifest.operatorTopomareUserId,
              membership.revokeReason,
            ],
          );
        }
      }
      for (const project of manifest.projects.filter((candidate) => candidate.state === "disabled")) {
        await client.query("SELECT rockdev.disable_mergin_project($1::text, $2::uuid, $3::text)", [
          project.localProjectId,
          manifest.operatorTopomareUserId,
          project.disableReason,
        ]);
      }
      for (const account of manifest.accounts.filter((candidate) => candidate.state === "disabled")) {
        await client.query(
          "SELECT rockdev.disable_mergin_account_projection($1::uuid, $2::uuid, $3::text)",
          [account.topomareUserId, manifest.operatorTopomareUserId, account.disableReason],
        );
      }
      await client.query("COMMIT");
      transactionOpen = false;
    } catch (error) {
      if (transactionOpen) await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async #assertDatabaseExact(
    manifest: MerginProvisioningManifest,
    accounts: ReadonlyMap<string, UpstreamAccountIdentity>,
    projects: ReadonlyMap<string, UpstreamProjectIdentity>,
  ): Promise<void> {
    await this.#assertDatabaseDeclarationSets(manifest);
    for (const account of manifest.accounts) {
      const row = await this.#readAccountDatabase(account.topomareUserId);
      if (row === null) throw new MerginProvisioningError("Mergin account database projection missing");
      this.#assertAccountDatabaseIdentity(
        manifest,
        account,
        this.#requiredAccount(accounts, account.topomareUserId),
        row,
        false,
      );
    }
    for (const project of manifest.projects) {
      const row = await this.#readProjectDatabase(project.localProjectId);
      if (row === null) throw new MerginProvisioningError("Mergin project registration missing");
      this.#assertProjectDatabaseIdentity(
        manifest,
        project,
        this.#requiredProject(projects, project.localProjectId),
        row,
        false,
      );
      for (const membership of project.memberships) {
        const memberRow = await this.#readMembershipDatabase(
          project.localProjectId,
          membership.topomareUserId,
        );
        if (memberRow === null) throw new MerginProvisioningError("Mergin membership projection missing");
        this.#assertMembershipDatabaseIdentity(
          manifest,
          project,
          membership,
          this.#requiredAccount(accounts, membership.topomareUserId),
          memberRow,
          false,
        );
      }
    }
  }

  async #assertUpstreamExact(
    manifest: MerginProvisioningManifest,
    operator: PreparedMerginOperator,
    accounts: ReadonlyMap<string, UpstreamAccountIdentity>,
    projects: ReadonlyMap<string, UpstreamProjectIdentity>,
  ): Promise<void> {
    for (const account of manifest.accounts) {
      const identity = this.#requiredAccount(accounts, account.topomareUserId);
      const upstream = await this.transport.readAccount(identity.username);
      if (
        upstream === null ||
        upstream.id !== identity.upstreamUserId ||
        upstream.username !== identity.username ||
        upstream.email !== identity.email ||
        upstream.is_admin ||
        upstream.active !== (account.state === "active")
      ) {
        throw new MerginProvisioningError("Mergin upstream account final state is not exact");
      }
    }
    for (const project of manifest.projects) {
      const identity = this.#requiredProject(projects, project.localProjectId);
      const upstream = await this.transport.readProject(manifest.workspaceName, project.projectName);
      if (
        upstream === null ||
        upstream.id !== identity.upstreamProjectId ||
        upstream.namespace !== manifest.workspaceName ||
        upstream.name !== project.projectName ||
        upstream.creator !== operator.upstreamUserId ||
        upstream.access.public
      ) {
        throw new MerginProvisioningError("Mergin upstream project final state is not exact");
      }
      this.#assertExactMembers(
        project,
        operator,
        accounts,
        await this.transport.listProjectMembers(identity.upstreamProjectId),
      );
    }
  }

  async #assertOperatorDatabase(): Promise<void> {
    const result = await this.pool.query<{
      current_user: string;
      current_database: string;
      migration_applied: boolean;
    }>(
      `SELECT current_user,
              current_database() AS current_database,
              EXISTS (
                SELECT 1 FROM platform.schema_migrations
                WHERE version = '025_mergin_provisioning_boundary.sql'
              ) AS migration_applied`,
    );
    const row = result.rows.length === 1 ? result.rows[0] : undefined;
    if (
      row?.current_user !== "topomare_owner" ||
      row.current_database !== "topomare" ||
      !row.migration_applied
    ) {
      throw new MerginProvisioningError(
        "Mergin provisioning requires topomare_owner on the migrated topomare database",
      );
    }
  }

  async #assertOperatorTopomareAuthorization(operatorUserId: string): Promise<void> {
    await this.pool.query(
      "SELECT rockdev.require_mergin_provisioning_admin($1::uuid)",
      [operatorUserId],
    );
  }

  async #assertDatabaseManifestCompatibility(
    manifest: MerginProvisioningManifest,
  ): Promise<void> {
    await this.#assertDatabaseDeclarationSets(manifest);
    const userRows = await this.pool.query<{ id: string; status: string }>(
      `SELECT id::text, status::text
       FROM iam.users
       WHERE id = ANY($1::uuid[])
       ORDER BY id::text`,
      [manifest.accounts.map((account) => account.topomareUserId)],
    );
    const usersById = new Map(userRows.rows.map((row) => [row.id, row.status]));
    if (usersById.size !== manifest.accounts.length) {
      throw new MerginProvisioningError(
        "every declared Mergin account must reference an existing Topomare user",
      );
    }
    for (const account of manifest.accounts) {
      if (account.state === "active" && usersById.get(account.topomareUserId) !== "ACTIVE") {
        throw new MerginProvisioningError(
          "active Mergin accounts require active Topomare users before CE provisioning",
        );
      }
    }
    const accountRows = new Map<string, AccountDatabaseRow>();
    for (const account of manifest.accounts) {
      const row = await this.#readAccountDatabase(account.topomareUserId);
      if (row === null) {
        if (account.state === "disabled") {
          throw new MerginProvisioningError(
            "disabled Mergin account has no immutable database projection",
          );
        }
        continue;
      }
      const upstreamUserId = Number(row.upstream_user_id);
      if (!Number.isSafeInteger(upstreamUserId) || upstreamUserId <= 0) {
        throw new MerginProvisioningError(
          "Mergin account database upstream identity is outside the CE transport range",
        );
      }
      accountRows.set(account.topomareUserId, row);
      this.#assertAccountDatabaseIdentity(
        manifest,
        account,
        {
          upstreamUserId,
          username: merginUsernameForUser(account.topomareUserId),
          email: merginEmailForUser(account.topomareUserId),
          active: row.active,
        },
        row,
        true,
      );
    }
    for (const project of manifest.projects) {
      const row = await this.#readProjectDatabase(project.localProjectId);
      if (row === null) {
        if (project.state === "disabled") {
          throw new MerginProvisioningError(
            "disabled Mergin project has no immutable registration",
          );
        }
      } else {
        this.#assertProjectDatabaseIdentity(
          manifest,
          project,
          {
            upstreamProjectId: row.upstream_project_id,
            projectPath: `${manifest.workspaceName}/${project.projectName}`,
          },
          row,
          true,
        );
      }
      for (const membership of project.memberships) {
        const membershipRow = await this.#readMembershipDatabase(
          project.localProjectId,
          membership.topomareUserId,
        );
        if (membershipRow === null) {
          if (membership.state === "revoked") {
            throw new MerginProvisioningError(
              "revoked membership has no immutable database evidence",
            );
          }
          continue;
        }
        const accountRow = accountRows.get(membership.topomareUserId);
        if (accountRow === undefined) {
          throw new MerginProvisioningError(
            "Mergin membership database projection lacks its account projection",
          );
        }
        this.#assertMembershipDatabaseIdentity(
          manifest,
          project,
          membership,
          {
            upstreamUserId: Number(accountRow.upstream_user_id),
            username: merginUsernameForUser(membership.topomareUserId),
            email: merginEmailForUser(membership.topomareUserId),
            active: accountRow.active,
          },
          membershipRow,
          true,
        );
      }
    }
  }

  async #assertDatabaseDeclarationSets(manifest: MerginProvisioningManifest): Promise<void> {
    const accountRows = await this.pool.query<{ user_id: string }>(
      `SELECT user_id::text
       FROM rockdev.mergin_account_projections
       WHERE provider_namespace = $1
       ORDER BY user_id::text`,
      [manifest.providerNamespace],
    );
    const knownAccounts = new Set(manifest.accounts.map((account) => account.topomareUserId));
    if (accountRows.rows.some((row) => !knownAccounts.has(row.user_id))) {
      throw new MerginProvisioningError("manifest omits a database Mergin account projection");
    }
    const projectRows = await this.pool.query<{ id: string }>(
      `SELECT id FROM rockdev.mergin_projects
       WHERE provider_namespace = $1 ORDER BY id`,
      [manifest.providerNamespace],
    );
    const knownProjects = new Set(manifest.projects.map((project) => project.localProjectId));
    if (projectRows.rows.some((row) => !knownProjects.has(row.id))) {
      throw new MerginProvisioningError("manifest omits a database Mergin project registration");
    }
    for (const project of manifest.projects) {
      const membershipRows = await this.pool.query<{ user_id: string }>(
        `SELECT user_id::text FROM rockdev.mergin_project_memberships
         WHERE project_id = $1 ORDER BY user_id::text`,
        [project.localProjectId],
      );
      const knownMembers = new Set(project.memberships.map((member) => member.topomareUserId));
      if (membershipRows.rows.some((row) => !knownMembers.has(row.user_id))) {
        throw new MerginProvisioningError("manifest omits a database Mergin membership projection");
      }
    }
  }

  #assertAccountDatabaseIdentity(
    manifest: MerginProvisioningManifest,
    account: MerginProvisioningManifest["accounts"][number],
    identity: UpstreamAccountIdentity,
    row: AccountDatabaseRow,
    allowTransition: boolean,
  ): void {
    if (
      row.user_id !== account.topomareUserId ||
      row.provider_namespace !== manifest.providerNamespace ||
      Number(row.upstream_user_id) !== identity.upstreamUserId ||
      row.mergin_username !== identity.username ||
      row.credential_secret_ref !== account.credentialSecretRef ||
      row.provisioned_by_user_id !== manifest.operatorTopomareUserId ||
      (account.state === "active" && (!row.active || row.revocation_reason !== null)) ||
      (account.state === "disabled" && !allowTransition &&
        (row.active || row.revocation_reason !== account.disableReason)) ||
      (account.state === "disabled" && allowTransition && !row.active &&
        row.revocation_reason !== account.disableReason)
    ) {
      throw new MerginProvisioningError("Mergin account database identity or lifecycle conflicts");
    }
  }

  #assertProjectDatabaseIdentity(
    manifest: MerginProvisioningManifest,
    project: MerginProvisioningManifest["projects"][number],
    identity: UpstreamProjectIdentity,
    row: ProjectDatabaseRow,
    allowTransition: boolean,
  ): void {
    if (
      row.id !== project.localProjectId ||
      row.provider_namespace !== manifest.providerNamespace ||
      row.upstream_project_id !== identity.upstreamProjectId ||
      row.project_path !== identity.projectPath ||
      row.field_schema_version !== project.fieldSchemaVersion ||
      row.registrar_user_id !== manifest.operatorTopomareUserId ||
      (project.state === "active" && row.disable_reason !== null) ||
      (project.state === "active" && !allowTransition && !row.enabled) ||
      (project.state === "disabled" && !allowTransition &&
        (row.enabled || row.disable_reason !== project.disableReason)) ||
      (project.state === "disabled" && allowTransition && row.disable_reason !== null &&
        row.disable_reason !== project.disableReason)
    ) {
      throw new MerginProvisioningError("Mergin project database identity or lifecycle conflicts");
    }
  }

  #assertMembershipDatabaseIdentity(
    manifest: MerginProvisioningManifest,
    project: MerginProvisioningManifest["projects"][number],
    membership: MerginProvisioningManifest["projects"][number]["memberships"][number],
    account: UpstreamAccountIdentity,
    row: MembershipDatabaseRow,
    allowTransition: boolean,
  ): void {
    if (
      row.project_id !== project.localProjectId ||
      row.user_id !== membership.topomareUserId ||
      Number(row.upstream_user_id) !== account.upstreamUserId ||
      row.mergin_username !== account.username ||
      row.role !== membership.role ||
      row.granted_by_user_id !== manifest.operatorTopomareUserId ||
      (membership.state === "active" && (!row.active || row.revocation_reason !== null)) ||
      (membership.state === "revoked" && !allowTransition &&
        (row.active || row.revocation_reason !== membership.revokeReason)) ||
      (membership.state === "revoked" && allowTransition && !row.active &&
        row.revocation_reason !== membership.revokeReason)
    ) {
      throw new MerginProvisioningError("Mergin membership database identity or lifecycle conflicts");
    }
  }

  async #readAccountDatabase(userId: string): Promise<AccountDatabaseRow | null> {
    const result = await this.pool.query<AccountDatabaseRow>(
      `SELECT user_id::text, provider_namespace, upstream_user_id::text,
              mergin_username, credential_secret_ref,
              provisioned_by_user_id::text, active, revocation_reason
       FROM rockdev.mergin_account_projections
       WHERE user_id = $1::uuid`,
      [userId],
    );
    if (result.rows.length > 1) throw new MerginProvisioningError("duplicate Mergin account row");
    return result.rows[0] ?? null;
  }

  async #readProjectDatabase(projectId: string): Promise<ProjectDatabaseRow | null> {
    const result = await this.pool.query<ProjectDatabaseRow>(
      `SELECT id, provider_namespace, upstream_project_id::text, project_path,
              field_schema_version, registrar_user_id::text, enabled, disable_reason
       FROM rockdev.mergin_projects WHERE id = $1`,
      [projectId],
    );
    if (result.rows.length > 1) throw new MerginProvisioningError("duplicate Mergin project row");
    return result.rows[0] ?? null;
  }

  async #readMembershipDatabase(
    projectId: string,
    userId: string,
  ): Promise<MembershipDatabaseRow | null> {
    const result = await this.pool.query<MembershipDatabaseRow>(
      `SELECT project_id, user_id::text, upstream_user_id::text, mergin_username,
              role, granted_by_user_id::text, active, revocation_reason
       FROM rockdev.mergin_project_memberships
       WHERE project_id = $1 AND user_id = $2::uuid`,
      [projectId, userId],
    );
    if (result.rows.length > 1) throw new MerginProvisioningError("duplicate Mergin membership row");
    return result.rows[0] ?? null;
  }

  #requiredAccount(
    accounts: ReadonlyMap<string, UpstreamAccountIdentity>,
    userId: string,
  ): UpstreamAccountIdentity {
    const account = accounts.get(userId);
    if (account === undefined) throw new MerginProvisioningError("Mergin account identity missing");
    return account;
  }

  #requiredProject(
    projects: ReadonlyMap<string, UpstreamProjectIdentity>,
    projectId: string,
  ): UpstreamProjectIdentity {
    const project = projects.get(projectId);
    if (project === undefined) throw new MerginProvisioningError("Mergin project identity missing");
    return project;
  }
}

export type MerginProvisioningPoolClient = Pick<
  PoolClient,
  "query" | "release"
>;

export const MERGIN_PROVISIONING_CE_RELEASE = Object.freeze({
  imageTargetTag: MERGIN_CE_IMAGE_TARGET_TAG,
  reportedVersion: MERGIN_CE_REPORTED_VERSION,
  buildHash: MERGIN_CE_REPORTED_BUILD_HASH,
});
