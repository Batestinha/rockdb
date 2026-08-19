import { constants as fsConstants } from "node:fs";
import { createHash } from "node:crypto";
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
const CredentialSecretRefSchema = z
  .string()
  .min(10)
  .max(1000)
  .regex(
    /^secret:\/\/[A-Za-z0-9][A-Za-z0-9._-]{0,62}(?:\/[A-Za-z0-9][A-Za-z0-9._-]{0,127})+$/u,
    "credential secret reference must be a non-secret secret:// locator",
  );
const AccountStateSchema = z.enum(["active", "disabled"]);
const ProjectStateSchema = z.enum(["active", "disabled"]);
const MembershipStateSchema = z.enum(["active", "revoked"]);
export const MerginProjectRoleSchema = z.enum(["writer", "editor", "reader"]);

const AccountManifestSchema = z
  .object({
    topomareUserId: CanonicalTopomareUuidSchema,
    credentialFile: AbsoluteFileSchema,
    credentialSecretRef: CredentialSecretRefSchema,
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
    ceAuditDatabaseCredentialFile: AbsoluteFileSchema,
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
    const credentialSecretRefs = new Set<string>();
    manifest.accounts.forEach((account, index) => {
      if (accountIds.has(account.topomareUserId)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["accounts", index, "topomareUserId"],
          message: "each Topomare user may have only one Mergin account declaration",
        });
      }
      accountIds.add(account.topomareUserId);
      if (credentialSecretRefs.has(account.credentialSecretRef)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["accounts", index, "credentialSecretRef"],
          message: "each Mergin account requires an independent credential secret reference",
        });
      }
      credentialSecretRefs.add(account.credentialSecretRef);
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
const CeAuditDatabaseCredentialSchema = z
  .object({
    databaseUrl: z.string().min(1).max(4096),
    expectedDatabase: z.string().min(1).max(63),
    expectedUser: z.string().min(1).max(63),
    expectedServerAddress: z.string().ip(),
    expectedServerPort: z.number().int().positive().max(65_535),
  })
  .strict();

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

function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "number" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map(
      (key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`,
    ).join(",")}}`;
  }
  throw new MerginProvisioningError("Mergin project file observation is not JSON");
}

function sha256CanonicalJson(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
}

export function merginProvisioningManifestSha256(
  manifestInput: MerginProvisioningManifest,
): string {
  const manifest = MerginProvisioningManifestSchema.parse(manifestInput);
  return sha256CanonicalJson(merginProvisioningManifestIntent(manifest));
}

function merginProvisioningManifestIntent(
  manifest: MerginProvisioningManifest,
): Record<string, unknown> {
  return {
    schemaVersion: manifest.schemaVersion,
    providerNamespace: manifest.providerNamespace,
    merginOrigin: manifest.merginOrigin,
    workspaceName: manifest.workspaceName,
    accounts: [...manifest.accounts]
      .sort((left, right) => left.topomareUserId.localeCompare(right.topomareUserId))
      .map((account) => ({
        topomareUserId: account.topomareUserId,
        credentialSecretRef: account.credentialSecretRef,
        state: account.state,
        disableReason: account.disableReason,
      })),
    projects: [...manifest.projects]
      .sort((left, right) => left.localProjectId.localeCompare(right.localProjectId))
      .map((project) => ({
        localProjectId: project.localProjectId,
        projectName: project.projectName,
        fieldSchemaVersion: project.fieldSchemaVersion,
        state: project.state,
        disableReason: project.disableReason,
        memberships: [...project.memberships]
          .sort((left, right) => left.topomareUserId.localeCompare(right.topomareUserId))
          .map((membership) => ({
            topomareUserId: membership.topomareUserId,
            role: membership.role,
            state: membership.state,
            revokeReason: membership.revokeReason,
          })),
      })),
  };
}

function observeProject(project: MerginProject): OrphanProjectObservation {
  const canonicalFiles = project.files.map(canonicalJson).sort();
  return {
    version: project.version,
    fileCount: project.files.length,
    filesSha256: createHash("sha256")
      .update(`[${canonicalFiles.join(",")}]`, "utf8")
      .digest("hex"),
  };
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
  ceAuditDatabaseCredential: z.infer<typeof CeAuditDatabaseCredentialSchema>;
}> {
  if (!isAbsolute(manifestPath)) throw new Error("manifest path must be absolute");
  const manifest = MerginProvisioningManifestSchema.parse(
    JSON.parse(await readFile(manifestPath, "utf8")),
  );
  const [operatorCredential, databaseCredential, ceAuditDatabaseCredential, accountEntries] =
    await Promise.all([
    readMode0600Json(manifest.operatorCredentialFile, OperatorCredentialSchema),
    readMode0600Json(manifest.databaseCredentialFile, DatabaseCredentialSchema),
    readMode0600Json(
      manifest.ceAuditDatabaseCredentialFile,
      CeAuditDatabaseCredentialSchema,
    ),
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
    ceAuditDatabaseCredential,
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
const CsrfResponseSchema = z
  .object({
    csrf: z
      .string()
      .min(1)
      .max(4096)
      .regex(/^[^\s\u0000-\u001f\u007f]+$/u),
  })
  .strict();
const CompatibilitySchema = z
  .object({
    server_type: z.literal("ce"),
    version: z.literal(MERGIN_CE_REPORTED_VERSION),
    build_hash: z.literal(MERGIN_CE_REPORTED_BUILD_HASH),
    server_configured: z.literal(true),
    global_admin: z.literal(false),
    global_read: z.literal(false),
    global_write: z.literal(false),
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
const AdminUserPageSchema = z
  .object({
    count: z.number().int().nonnegative().safe().max(100_000),
    items: z.array(AdminUserSchema).max(100),
  })
  .strict();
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
const WorkspaceProjectSchema = z
  .object({
    id: NormalizedUpstreamUuidSchema,
    name: MerginSegmentSchema,
    namespace: MerginSegmentSchema,
    version: z.string().regex(/^v(?:0|[1-9]\d*)$/u),
    creator: z.number().int().positive().safe(),
    access: z.object({ public: z.boolean() }).passthrough(),
  })
  .passthrough();
const WorkspaceProjectPageSchema = z
  .object({
    count: z.number().int().nonnegative().safe().max(100_000),
    projects: z.array(WorkspaceProjectSchema).max(100),
  })
  .strict();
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
export type MerginWorkspaceProject = z.infer<typeof WorkspaceProjectSchema>;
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
  listManagedAccounts(): Promise<MerginAdminUser[]>;
  listWorkspaceProjects(workspaceName: string): Promise<MerginWorkspaceProject[]>;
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
      workspace.role !== "owner"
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
      profile.workspaces.length !== 1 ||
      workspace.length !== 1 ||
      workspace[0]?.role !== "guest"
    ) {
      throw new MerginProvisioningTransportError("account_workspace_identity_mismatch");
    }
  }

  async disableAccount(username: string): Promise<MerginAdminUser> {
    const adminSession = await this.#readAdminMutationSession();
    await this.#request(`app/admin/user/${encodeURIComponent(username)}`, {
      method: "PATCH",
      token: this.#token(),
      body: { active: false },
      adminSession,
      code: "account_disable_failed",
      expectJson: false,
    });
    const account = await this.readAccount(username);
    if (account === null) {
      throw new MerginProvisioningTransportError("disabled_account_not_readable");
    }
    return account;
  }

  async listManagedAccounts(): Promise<MerginAdminUser[]> {
    const users: MerginAdminUser[] = [];
    const ids = new Set<number>();
    const usernames = new Set<string>();
    let expectedCount: number | undefined;
    for (let page = 1; page <= 1_000; page += 1) {
      const query = new URLSearchParams({
        page: String(page),
        per_page: "100",
        order_by: "username",
      });
      const result = AdminUserPageSchema.parse(
        await this.#json(`app/admin/users?${query.toString()}`, {
          token: this.#token(),
          code: "managed_accounts_read_failed",
        }),
      );
      expectedCount ??= result.count;
      if (result.count !== expectedCount) {
        throw new MerginProvisioningTransportError("managed_accounts_count_changed");
      }
      for (const user of result.items) {
        if (ids.has(user.id) || usernames.has(user.username)) {
          throw new MerginProvisioningTransportError("managed_accounts_identity_conflict");
        }
        ids.add(user.id);
        usernames.add(user.username);
        users.push(user);
      }
      if (users.length === expectedCount) {
        return users
          .filter((user) => /^tm-[0-9a-f]{32}$/u.test(user.username))
          .sort((left, right) => left.username.localeCompare(right.username));
      }
      if (users.length > expectedCount || result.items.length === 0) {
        throw new MerginProvisioningTransportError("managed_accounts_pagination_invalid");
      }
    }
    throw new MerginProvisioningTransportError("managed_accounts_pagination_limit");
  }

  async listWorkspaceProjects(workspaceName: string): Promise<MerginWorkspaceProject[]> {
    const projects: MerginWorkspaceProject[] = [];
    const ids = new Set<string>();
    const names = new Set<string>();
    let expectedCount: number | undefined;
    for (let page = 1; page <= 1_000; page += 1) {
      const query = new URLSearchParams({
        page: String(page),
        per_page: "100",
        only_namespace: workspaceName,
        as_admin: "true",
        order_params: "name_asc",
      });
      const result = WorkspaceProjectPageSchema.parse(
        await this.#json(`v1/project/paginated?${query.toString()}`, {
          token: this.#token(),
          code: "workspace_projects_read_failed",
        }),
      );
      expectedCount ??= result.count;
      if (result.count !== expectedCount) {
        throw new MerginProvisioningTransportError("workspace_projects_count_changed");
      }
      for (const project of result.projects) {
        if (
          project.namespace !== workspaceName ||
          ids.has(project.id) ||
          names.has(project.name)
        ) {
          throw new MerginProvisioningTransportError(
            "workspace_projects_identity_conflict",
          );
        }
        ids.add(project.id);
        names.add(project.name);
        projects.push(project);
      }
      if (projects.length === expectedCount) {
        return projects.sort((left, right) => left.name.localeCompare(right.name));
      }
      if (projects.length > expectedCount || result.projects.length === 0) {
        throw new MerginProvisioningTransportError("workspace_projects_pagination_invalid");
      }
    }
    throw new MerginProvisioningTransportError("workspace_projects_pagination_limit");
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

  async #readAdminMutationSession(): Promise<{ cookie: string; csrfToken: string }> {
    // Pinned CE exempts cookie-less /v1 and /v2 mutations from CSRF, but its
    // only account-disable endpoint lives under /app/admin.  Keep bearer
    // authentication for identity and add one bounded, short-lived CSRF
    // session solely for that admin mutation.
    let sessionCookie: string | undefined;
    const payload = await this.#json("app/auth/refresh/csrf", {
      token: this.#token(),
      code: "admin_csrf_session_failed",
      captureHeaders: (headers) => {
        const setCookie = headers.get("set-cookie");
        const cookie = setCookie?.split(";", 1)[0]?.trim();
        if (
          cookie === undefined ||
          cookie.length > 8192 ||
          !/^session=[^\s;,]{1,8184}$/u.test(cookie)
        ) {
          throw new MerginProvisioningTransportError("admin_csrf_session_invalid");
        }
        sessionCookie = cookie;
      },
    });
    let csrf: string;
    try {
      ({ csrf } = CsrfResponseSchema.parse(payload));
    } catch {
      throw new MerginProvisioningTransportError("admin_csrf_session_invalid");
    }
    if (sessionCookie === undefined) {
      throw new MerginProvisioningTransportError("admin_csrf_session_invalid");
    }
    return { cookie: sessionCookie, csrfToken: csrf };
  }

  async #json(
    path: string,
    options: {
      method?: string;
      token?: string;
      body?: unknown;
      expectedStatus?: number;
      captureHeaders?: (headers: Headers) => void;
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
      adminSession?: { cookie: string; csrfToken: string };
      captureHeaders?: (headers: Headers) => void;
      code: string;
    },
  ): Promise<unknown | null> {
    const headers = new Headers({ accept: "application/json" });
    if (options.token !== undefined) headers.set("authorization", `Bearer ${options.token}`);
    if (options.adminSession !== undefined) {
      headers.set("cookie", options.adminSession.cookie);
      headers.set("x-csrf-token", options.adminSession.csrfToken);
    }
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
    let value: unknown;
    try {
      value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch {
      throw new MerginProvisioningTransportError(`${options.code}_invalid_json`);
    }
    options.captureHeaders?.(response.headers);
    return value;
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

const CeAuditManagedAccountSchema = z
  .object({
    upstream_user_id: z.number().int().positive().safe(),
    username: z.string().min(1).max(80),
    email: z.string().email().max(120),
    active: z.boolean(),
    is_admin: z.boolean(),
  })
  .strict();
const CeAuditProjectSchema = z
  .object({
    upstream_project_id: NormalizedUpstreamUuidSchema,
    name: z.string().min(1).max(255),
    workspace_id: z.literal(1),
    creator_id: z.number().int().positive().safe().nullable(),
    creator_username: z.string().min(1).max(80).nullable(),
    latest_version: z.number().int().nonnegative().safe(),
    public: z.boolean(),
    removed: z.boolean(),
    storage_present: z.boolean(),
  })
  .strict();
const CeAuditAclSchema = z
  .object({
    upstream_project_id: NormalizedUpstreamUuidSchema,
    upstream_user_id: z.number().int().positive().safe(),
    username: z.string().min(1).max(80),
    email: z.string().email().max(120),
    user_active: z.boolean(),
    user_is_admin: z.boolean(),
    direct_project_role: UpstreamProjectRoleSchema,
  })
  .strict();

export type MerginCeAuditManagedAccount = z.infer<typeof CeAuditManagedAccountSchema>;
export type MerginCeAuditProject = z.infer<typeof CeAuditProjectSchema>;
export type MerginCeAuditAcl = z.infer<typeof CeAuditAclSchema>;

export interface MerginCeAuditSnapshot {
  allAccounts: MerginCeAuditManagedAccount[];
  managedAccounts: MerginCeAuditManagedAccount[];
  activeAdmins: MerginCeAuditManagedAccount[];
  projects: MerginCeAuditProject[];
  directAcls: MerginCeAuditAcl[];
}

export interface MerginCeAuditInventory {
  readSnapshot(): Promise<MerginCeAuditSnapshot>;
}

export class MerginCe2025_7_3AuditDatabaseInventory implements MerginCeAuditInventory {
  readonly #expected: z.infer<typeof CeAuditDatabaseCredentialSchema>;

  constructor(
    private readonly pool: DatabasePool,
    input: z.infer<typeof CeAuditDatabaseCredentialSchema>,
  ) {
    this.#expected = CeAuditDatabaseCredentialSchema.parse(input);
    let url: URL;
    try {
      url = new URL(this.#expected.databaseUrl);
    } catch {
      throw new MerginProvisioningError("Mergin CE audit database URL is invalid");
    }
    let username: string;
    let database: string;
    try {
      username = decodeURIComponent(url.username);
      database = decodeURIComponent(url.pathname.slice(1));
    } catch {
      throw new MerginProvisioningError("Mergin CE audit database URL identity is invalid");
    }
    if (
      !["postgres:", "postgresql:"].includes(url.protocol) ||
      username !== this.#expected.expectedUser ||
      url.password.length === 0 ||
      url.hostname.length === 0 ||
      database !== this.#expected.expectedDatabase ||
      Number(url.port || "5432") !== this.#expected.expectedServerPort ||
      url.search.length > 0 ||
      url.hash.length > 0
    ) {
      throw new MerginProvisioningError(
        "Mergin CE audit database URL conflicts with its non-secret endpoint identity",
      );
    }
  }

  async readSnapshot(): Promise<MerginCeAuditSnapshot> {
    const client = await this.pool.connect();
    let transactionOpen = false;
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      transactionOpen = true;
      await this.#assertConnectionAndPrivileges(client);
      await this.#assertPinnedSchema(client);
      const allAccounts = CeAuditManagedAccountSchema.array().max(100_000).parse((
        await client.query(
          `SELECT id AS upstream_user_id, username, email, active, is_admin
           FROM public."user"
           ORDER BY lower(username), id`,
        )
      ).rows);
      const managedAccounts = allAccounts.filter(
        (account) => account.username.toLowerCase().startsWith("tm-"),
      );
      const activeAdmins = allAccounts.filter(
        (account) => account.active && account.is_admin,
      );
      const projects = CeAuditProjectSchema.array().max(100_000).parse((
        await client.query(
          `SELECT project.id::text AS upstream_project_id,
                  project.name,
                  project.workspace_id,
                  project.creator_id,
                  creator.username AS creator_username,
                  project.latest_version,
                  project.public,
                  project.removed_at IS NOT NULL AS removed,
                  project.storage_params IS NOT NULL AS storage_present
           FROM public.project AS project
           LEFT JOIN public."user" AS creator ON creator.id = project.creator_id
           WHERE project.workspace_id = 1
           ORDER BY lower(project.name), project.id`,
        )
      ).rows);
      const directAcls = CeAuditAclSchema.array().max(1_000_000).parse((
        await client.query(
          `SELECT member.project_id::text AS upstream_project_id,
                  member.user_id AS upstream_user_id,
                  account.username,
                  account.email,
                  account.active AS user_active,
                  account.is_admin AS user_is_admin,
                  member.role::text AS direct_project_role
           FROM public.project_member AS member
           JOIN public.project AS project ON project.id = member.project_id
           JOIN public."user" AS account ON account.id = member.user_id
           WHERE project.workspace_id = 1
           ORDER BY member.project_id, member.user_id`,
        )
      ).rows);
      await client.query("COMMIT");
      transactionOpen = false;
      return { allAccounts, managedAccounts, activeAdmins, projects, directAcls };
    } catch {
      if (transactionOpen) await client.query("ROLLBACK").catch(() => undefined);
      throw new MerginProvisioningError(
        "Mergin CE read-only audit inventory could not be verified",
      );
    } finally {
      client.release();
    }
  }

  async #assertConnectionAndPrivileges(client: PoolClient): Promise<void> {
    const result = await client.query<{
      current_user: string;
      current_database: string;
      server_address: string;
      server_port: number;
      transaction_read_only: string;
      role_exact: boolean;
      no_memberships: boolean;
      database_exact: boolean;
      schema_exact: boolean;
      no_dml: boolean;
      no_sequences: boolean;
      no_owned_objects: boolean;
      no_security_definer_execute: boolean;
      no_rls: boolean;
    }>(
      `SELECT current_user,
              current_database() AS current_database,
              host(inet_server_addr()) AS server_address,
              inet_server_port() AS server_port,
              current_setting('transaction_read_only') AS transaction_read_only,
              (NOT role.rolsuper AND NOT role.rolcreatedb AND NOT role.rolcreaterole
                AND NOT role.rolinherit AND role.rolcanlogin AND NOT role.rolreplication
                AND NOT role.rolbypassrls
                AND coalesce(role.rolconfig, ARRAY[]::text[])
                  @> ARRAY['default_transaction_read_only=on']) AS role_exact,
              NOT EXISTS (
                SELECT 1 FROM pg_catalog.pg_auth_members
                WHERE member = role.oid OR roleid = role.oid
              ) AS no_memberships,
              (has_database_privilege(current_user, current_database(), 'CONNECT')
                AND NOT has_database_privilege(current_user, current_database(), 'CREATE')
                AND NOT has_database_privilege(current_user, current_database(), 'TEMP'))
                AS database_exact,
              (has_schema_privilege(current_user, 'public', 'USAGE')
                AND NOT has_schema_privilege(current_user, 'public', 'CREATE'))
                AS schema_exact,
              NOT EXISTS (
                SELECT 1 FROM pg_catalog.pg_class AS relation
                JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = relation.relnamespace
                WHERE namespace.nspname = 'public'
                  AND relation.relkind IN ('r', 'p', 'v', 'm', 'f')
                  AND has_table_privilege(
                    current_user, relation.oid,
                    'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'
                  )
              ) AS no_dml,
              NOT EXISTS (
                SELECT 1 FROM pg_catalog.pg_class AS sequence
                JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = sequence.relnamespace
                WHERE namespace.nspname = 'public'
                  AND CASE WHEN sequence.relkind = 'S' THEN
                    has_sequence_privilege(
                      current_user, sequence.oid, 'USAGE,SELECT,UPDATE'
                    )
                  ELSE false END
              ) AS no_sequences,
              NOT EXISTS (
                SELECT 1 FROM pg_catalog.pg_class WHERE relowner = role.oid
                UNION ALL SELECT 1 FROM pg_catalog.pg_proc WHERE proowner = role.oid
                UNION ALL SELECT 1 FROM pg_catalog.pg_namespace WHERE nspowner = role.oid
              ) AS no_owned_objects,
              NOT EXISTS (
                SELECT 1 FROM pg_catalog.pg_proc AS procedure
                JOIN pg_catalog.pg_namespace AS namespace
                  ON namespace.oid = procedure.pronamespace
                WHERE namespace.nspname = 'public' AND procedure.prosecdef
                  AND has_function_privilege(current_user, procedure.oid, 'EXECUTE')
              ) AS no_security_definer_execute,
              NOT EXISTS (
                SELECT 1 FROM pg_catalog.pg_class AS relation
                JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = relation.relnamespace
                WHERE namespace.nspname = 'public'
                  AND relation.relname IN ('user', 'project', 'project_member')
                  AND (relation.relrowsecurity OR relation.relforcerowsecurity)
              ) AS no_rls
       FROM pg_catalog.pg_roles AS role
       WHERE role.rolname = current_user`,
    );
    const row = result.rows.length === 1 ? result.rows[0] : undefined;
    if (
      row?.current_user !== this.#expected.expectedUser ||
      row.current_database !== this.#expected.expectedDatabase ||
      row.server_address !== this.#expected.expectedServerAddress ||
      row.server_port !== this.#expected.expectedServerPort ||
      row.transaction_read_only !== "on" ||
      !row.role_exact ||
      !row.no_memberships ||
      !row.database_exact ||
      !row.schema_exact ||
      !row.no_dml ||
      !row.no_sequences ||
      !row.no_owned_objects ||
      !row.no_security_definer_execute ||
      !row.no_rls
    ) {
      throw new MerginProvisioningError("Mergin CE audit database authority is not exact");
    }
    const columnPrivileges = await client.query<{
      relation_name: string;
      column_name: string;
      can_select: boolean;
      can_insert: boolean;
      can_update: boolean;
      can_references: boolean;
    }>(
      `SELECT relation.relname AS relation_name,
              attribute.attname AS column_name,
              has_column_privilege(current_user, relation.oid, attribute.attnum, 'SELECT')
                AS can_select,
              has_column_privilege(current_user, relation.oid, attribute.attnum, 'INSERT')
                AS can_insert,
              has_column_privilege(current_user, relation.oid, attribute.attnum, 'UPDATE')
                AS can_update,
              has_column_privilege(current_user, relation.oid, attribute.attnum, 'REFERENCES')
                AS can_references
       FROM pg_catalog.pg_class AS relation
       JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = relation.relnamespace
       JOIN pg_catalog.pg_attribute AS attribute ON attribute.attrelid = relation.oid
       WHERE namespace.nspname = 'public'
         AND relation.relkind IN ('r', 'p', 'v', 'm', 'f')
         AND attribute.attnum > 0 AND NOT attribute.attisdropped
       ORDER BY relation.relname, attribute.attnum`,
    );
    const allowed = new Set([
      "user.id", "user.username", "user.email", "user.active", "user.is_admin",
      "user.inactive_since", "user.registration_date",
      "project.id", "project.name", "project.workspace_id", "project.creator_id",
      "project.created", "project.updated", "project.latest_version", "project.public",
      "project.removed_at", "project.removed_by", "project.locked_until",
      "project.storage_params",
      "project_member.project_id", "project_member.user_id", "project_member.role",
    ]);
    const selected = new Set(
      columnPrivileges.rows
        .filter((column) => column.can_select)
        .map((column) => `${column.relation_name}.${column.column_name}`),
    );
    if (
      selected.size !== allowed.size ||
      [...allowed].some((column) => !selected.has(column)) ||
      columnPrivileges.rows.some(
        (column) => column.can_insert || column.can_update || column.can_references,
      )
    ) {
      throw new MerginProvisioningError(
        "Mergin CE audit database column privileges are not exact",
      );
    }
  }

  async #assertPinnedSchema(client: PoolClient): Promise<void> {
    const requiredColumns = new Set([
      "project.creator_id:integer:false",
      "project.id:uuid:true",
      "project.latest_version:integer:false",
      "project.name:character varying:false",
      "project.public:boolean:true",
      "project.removed_at:timestamp without time zone:false",
      "project.storage_params:json:false",
      "project.workspace_id:integer:true",
      "project_member.project_id:uuid:true",
      "project_member.role:project_role:true",
      "project_member.user_id:integer:true",
      "user.active:boolean:false",
      "user.email:character varying(120):false",
      "user.id:integer:true",
      "user.inactive_since:timestamp without time zone:false",
      "user.is_admin:boolean:false",
      "user.registration_date:timestamp without time zone:true",
      "user.username:character varying(80):false",
    ]);
    const columns = await client.query<{ signature: string }>(
      `SELECT relation.relname || '.' || attribute.attname || ':' ||
              format_type(attribute.atttypid, attribute.atttypmod) || ':' ||
              lower(attribute.attnotnull::text) AS signature
       FROM pg_catalog.pg_class AS relation
       JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = relation.relnamespace
       JOIN pg_catalog.pg_attribute AS attribute ON attribute.attrelid = relation.oid
       WHERE namespace.nspname = 'public'
         AND relation.relname IN ('user', 'project', 'project_member')
         AND attribute.attnum > 0 AND NOT attribute.attisdropped
       ORDER BY relation.relname, attribute.attnum`,
    );
    const actualColumns = new Set(columns.rows.map((row) => row.signature));
    const structure = await client.query<{
      project_member_present: boolean;
      legacy_relations_absent: boolean;
      fresh_init_schema: boolean;
      project_member_primary_key_exact: boolean;
      project_member_foreign_keys_exact: boolean;
      workspace_ids_exact: boolean;
    }>(
      `SELECT to_regclass('public.project_member') IS NOT NULL AS project_member_present,
              to_regclass('public.project_access') IS NULL
                AND to_regclass('public.workspace') IS NULL
                AND to_regclass('public.namespace') IS NULL
                AND to_regclass('public.account') IS NULL AS legacy_relations_absent,
              to_regclass('public.alembic_version') IS NULL AS fresh_init_schema,
              EXISTS (
                SELECT 1 FROM pg_catalog.pg_constraint AS constraint_row
                WHERE constraint_row.conrelid = 'public.project_member'::regclass
                  AND constraint_row.contype = 'p'
                  AND ARRAY(
                    SELECT attribute.attname
                    FROM unnest(constraint_row.conkey) WITH ORDINALITY AS key(attnum, ordinality)
                    JOIN pg_catalog.pg_attribute AS attribute
                      ON attribute.attrelid = constraint_row.conrelid
                     AND attribute.attnum = key.attnum
                    ORDER BY key.ordinality
                  ) = ARRAY['project_id', 'user_id']::name[]
              ) AS project_member_primary_key_exact,
              (SELECT count(*) = 2 AND bool_and(constraint_row.confdeltype = 'c')
               FROM pg_catalog.pg_constraint AS constraint_row
               WHERE constraint_row.conrelid = 'public.project_member'::regclass
                 AND constraint_row.contype = 'f') AS project_member_foreign_keys_exact,
              NOT EXISTS (SELECT 1 FROM public.project WHERE workspace_id <> 1)
                AS workspace_ids_exact`,
    );
    const enumLabels = await client.query<{ enumlabel: string }>(
      `SELECT enum.enumlabel
       FROM pg_catalog.pg_enum AS enum
       JOIN pg_catalog.pg_type AS type ON type.oid = enum.enumtypid
       JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = type.typnamespace
       WHERE namespace.nspname = 'public' AND type.typname = 'project_role'
       ORDER BY enum.enumsortorder`,
    );
    const row = structure.rows.length === 1 ? structure.rows[0] : undefined;
    if (
      [...requiredColumns].some((column) => !actualColumns.has(column)) ||
      !row?.project_member_present ||
      !row.legacy_relations_absent ||
      !row.fresh_init_schema ||
      !row.project_member_primary_key_exact ||
      !row.project_member_foreign_keys_exact ||
      !row.workspace_ids_exact ||
      enumLabels.rows.map((entry) => entry.enumlabel).join(",") !==
        "reader,editor,writer,owner"
    ) {
      throw new MerginProvisioningError("Mergin CE audit database schema is not pinned 2025.7.3");
    }
  }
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

interface OrphanProjectObservation {
  version: string;
  fileCount: number;
  filesSha256: string;
}

interface UpstreamProjectIdentity {
  upstreamProjectId: string;
  projectPath: string;
}

type ProvisioningOperationType =
  | "ACCOUNT_CREATE"
  | "ACCOUNT_DISABLE"
  | "PROJECT_CREATE"
  | "MEMBERSHIP_GRANT"
  | "MEMBERSHIP_REVOKE";

interface PlannedProvisioningOperation {
  key: string;
  type: ProvisioningOperationType;
  intent: Record<string, unknown>;
}

interface ProvisioningOperationIdentity extends PlannedProvisioningOperation {
  id: number;
  status: "PLANNED" | "CE_VERIFIED" | "DB_FINALIZED";
  outcome: "APPLIED" | "COMPENSATED" | null;
  ceEvidence: Record<string, unknown> | null;
  compensatedCeEvidence: Record<string, unknown> | null;
}

interface ProvisioningLedgerContext {
  runId: number;
  manifestSha256: string;
  operations: ReadonlyMap<string, ProvisioningOperationIdentity>;
}

interface PendingProvisioningLedger extends ProvisioningLedgerContext {
  retirementOnly: boolean;
  status: "SEALED" | "CE_VERIFIED";
}

export class MerginProvisioningService {
  constructor(
    private readonly pool: DatabasePool,
    private readonly transport: MerginProvisioningTransport,
    private readonly auditInventory: MerginCeAuditInventory,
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
    const pendingLedger = input.mode === "apply"
      ? await this.#readPendingProvisioningLedger(manifest)
      : null;
    if (pendingLedger !== null) {
      if (input.mode !== "apply") {
        throw new MerginProvisioningError(
          "an unresolved Mergin provisioning run requires apply recovery",
        );
      }
      await this.pool.query(
        "SELECT rockdev.require_mergin_current_admin($1::uuid)",
        [manifest.operatorTopomareUserId],
      );
      if (!(await this.#pendingRunMayContinue(manifest, pendingLedger))) {
        const operator = await this.transport.prepareOperator({
          credential: input.operatorCredential,
          workspaceName: manifest.workspaceName,
        });
        await this.#compensatePendingProvisioningRun(
          manifest,
          operator,
          pendingLedger,
          input.accountCredentials,
          actions,
        );
      }
      const pendingOperator = await this.transport.prepareOperator({
        credential: input.operatorCredential,
        workspaceName: manifest.workspaceName,
      });
      if (!(await this.#pendingCeStateMayContinue(manifest, pendingOperator, pendingLedger))) {
        await this.#compensatePendingProvisioningRun(
          manifest,
          pendingOperator,
          pendingLedger,
          input.accountCredentials,
          actions,
        );
      }
    }
    await this.#assertOperatorTopomareAuthorization(manifest);
    await this.#assertDatabaseManifestCompatibility(manifest);
    const operator = await this.transport.prepareOperator({
      credential: input.operatorCredential,
      workspaceName: manifest.workspaceName,
    });
    this.#assertAuditInventoryPreflight(
      manifest,
      operator,
      await this.auditInventory.readSnapshot(),
    );
    let ledger: ProvisioningLedgerContext | null = null;
    if (input.mode === "apply") {
      const discoveryActions: string[] = [];
      const discoveryAccounts = await this.#reconcileAccounts(
        manifest,
        operator,
        input.accountCredentials,
        "dry-run",
        discoveryActions,
        pendingLedger,
      );
      const discoveryProjects = await this.#reconcileProjects(
        manifest,
        operator,
        discoveryAccounts,
        "dry-run",
        discoveryActions,
        pendingLedger,
      );
      await this.#planDatabase(
        manifest,
        discoveryAccounts,
        discoveryProjects,
        discoveryActions,
      );
      if (discoveryActions.length > 0) {
        ledger = await this.#prepareProvisioningLedger(
          manifest,
          operator,
          discoveryActions,
        );
      } else {
        await this.#assertDatabaseExact(manifest, discoveryAccounts, discoveryProjects);
        await this.#assertUpstreamExact(
          manifest,
          operator,
          discoveryAccounts,
          discoveryProjects,
          input.accountCredentials,
        );
        return {
          schemaVersion: 1,
          mode: input.mode,
          providerNamespace: manifest.providerNamespace,
          workspaceName: manifest.workspaceName,
          actions: [],
          accountCount: manifest.accounts.length,
          projectCount: manifest.projects.length,
          membershipCount: manifest.projects.reduce(
            (count, project) => count + project.memberships.length,
            0,
          ),
          verified: true,
        };
      }
    }
    const accounts = await this.#reconcileAccounts(
      manifest,
      operator,
      input.accountCredentials,
      input.mode,
      actions,
      ledger,
    );
    const projects = await this.#reconcileProjects(
      manifest,
      operator,
      accounts,
      input.mode,
      actions,
      ledger,
    );

    await this.#planDatabase(manifest, accounts, projects, actions);
    if (input.mode === "check" && actions.length > 0) {
      throw new MerginProvisioningError(
        `Mergin provisioning check found ${String(actions.length)} unapplied action(s)`,
      );
    }
    if (input.mode === "apply") {
      await this.#assertUpstreamExact(
        manifest,
        operator,
        accounts,
        projects,
        input.accountCredentials,
      );
      if (ledger === null) {
        throw new MerginProvisioningError("Mergin provisioning apply lacks its intent ledger");
      }
      await this.#verifyLedgerRun(manifest, ledger);
      await this.#applyDatabase(manifest, accounts, projects, ledger);
      await this.#assertDatabaseExact(manifest, accounts, projects);
      await this.#assertUpstreamExact(
        manifest,
        operator,
        accounts,
        projects,
        input.accountCredentials,
      );
    }
    if (input.mode === "check") {
      await this.#assertDatabaseExact(manifest, accounts, projects);
      await this.#assertUpstreamExact(
        manifest,
        operator,
        accounts,
        projects,
        input.accountCredentials,
      );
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

  async #readPendingProvisioningLedger(
    manifest: MerginProvisioningManifest,
  ): Promise<PendingProvisioningLedger | null> {
    const runResult = await this.pool.query<{
      id: string | number;
      manifest_sha256: string;
      manifest: Record<string, unknown>;
      operation_count: number;
      retirement_only: boolean;
      status: string;
    }>(
      `SELECT id, manifest_sha256, manifest, operation_count, retirement_only, status
       FROM rockdev.mergin_provisioning_runs
       WHERE provider_namespace = $1 AND status <> 'DB_FINALIZED'
       ORDER BY id`,
      [manifest.providerNamespace],
    );
    if (runResult.rows.length === 0) return null;
    if (runResult.rows.length !== 1) {
      throw new MerginProvisioningError("multiple unresolved Mergin provisioning runs exist");
    }
    const run = runResult.rows[0]!;
    const runId = Number(run.id);
    const expectedManifest = merginProvisioningManifestIntent(manifest);
    const manifestSha256 = merginProvisioningManifestSha256(manifest);
    if (
      !Number.isSafeInteger(runId) ||
      runId <= 0 ||
      run.manifest_sha256 !== manifestSha256 ||
      canonicalJson(run.manifest) !== canonicalJson(expectedManifest)
    ) {
      throw new MerginProvisioningError(
        "a different Mergin provisioning manifest is unresolved for this provider namespace",
      );
    }
    if (run.status === "PLANNED") {
      throw new MerginProvisioningError(
        "an unsealed Mergin provisioning run requires owner-led database repair",
      );
    }
    if (run.status !== "SEALED" && run.status !== "CE_VERIFIED") {
      throw new MerginProvisioningError("unresolved Mergin provisioning run state is invalid");
    }
    const operationRows = await this.pool.query<{
      id: string | number;
      operation_key: string;
      operation_type: ProvisioningOperationType;
      intent: Record<string, unknown>;
      status: ProvisioningOperationIdentity["status"];
      outcome: ProvisioningOperationIdentity["outcome"];
      ce_evidence: Record<string, unknown> | null;
      compensated_ce_evidence: Record<string, unknown> | null;
    }>(
      `SELECT id, operation_key, operation_type, intent, status, outcome,
              ce_evidence, compensated_ce_evidence
       FROM rockdev.mergin_provisioning_operations
       WHERE run_id = $1::bigint
       ORDER BY operation_key`,
      [runId],
    );
    if (operationRows.rows.length !== run.operation_count) {
      throw new MerginProvisioningError("sealed Mergin provisioning operation set is incomplete");
    }
    const operations = new Map<string, ProvisioningOperationIdentity>();
    for (const row of operationRows.rows) {
      const id = Number(row.id);
      if (
        !Number.isSafeInteger(id) ||
        id <= 0 ||
        operations.has(row.operation_key) ||
        !["PLANNED", "CE_VERIFIED", "DB_FINALIZED"].includes(row.status) ||
        !["ACCOUNT_CREATE", "ACCOUNT_DISABLE", "PROJECT_CREATE", "MEMBERSHIP_GRANT", "MEMBERSHIP_REVOKE"].includes(row.operation_type)
      ) {
        throw new MerginProvisioningError("sealed Mergin provisioning operation is invalid");
      }
      operations.set(row.operation_key, {
        id,
        key: row.operation_key,
        type: row.operation_type,
        intent: row.intent,
        status: row.status,
        outcome: row.outcome,
        ceEvidence: row.ce_evidence,
        compensatedCeEvidence: row.compensated_ce_evidence,
      });
    }
    return {
      runId,
      manifestSha256,
      operations,
      retirementOnly: run.retirement_only,
      status: run.status,
    };
  }

  async #pendingRunMayContinue(
    manifest: MerginProvisioningManifest,
    ledger: PendingProvisioningLedger,
  ): Promise<boolean> {
    if (ledger.retirementOnly) return true;
    const application = await this.pool.query<{ enabled: boolean }>(
      "SELECT enabled FROM iam.applications WHERE key = 'rockdev'",
    );
    if (application.rows.length !== 1 || application.rows[0]?.enabled !== true) return false;
    const activeIds = manifest.accounts
      .filter((account) => account.state === "active")
      .map((account) => account.topomareUserId);
    if (activeIds.length === 0) return true;
    const access = await this.pool.query<{
      id: string;
      status: string;
      can_launch: boolean;
      can_view: boolean;
    }>(
      `SELECT id::text, status::text,
              iam.has_effective_global_permission(id, 'rockdev', 'app.launch') AS can_launch,
              iam.has_effective_global_permission(id, 'rockdev', 'rockdev.view') AS can_view
       FROM iam.users
       WHERE id = ANY($1::uuid[])
       ORDER BY id::text`,
      [activeIds],
    );
    return access.rows.length === activeIds.length && access.rows.every(
      (row) => row.status === "ACTIVE" && row.can_launch && row.can_view,
    );
  }

  async #pendingCeStateMayContinue(
    manifest: MerginProvisioningManifest,
    operator: PreparedMerginOperator,
    ledger: PendingProvisioningLedger,
  ): Promise<boolean> {
    for (const operation of ledger.operations.values()) {
      if (operation.status === "DB_FINALIZED") continue;
      if (operation.type === "ACCOUNT_CREATE") {
        const upstream = await this.transport.readAccount(
          this.#operationIntentString(operation, "merginUsername"),
        );
        if (upstream !== null && (!upstream.active || upstream.is_admin)) return false;
      }
      if (operation.type === "PROJECT_CREATE") {
        const localProjectId = this.#operationIntentString(operation, "localProjectId");
        const projectManifest = manifest.projects.find(
          (candidate) => candidate.localProjectId === localProjectId,
        );
        if (projectManifest === undefined) return false;
        const upstream = await this.transport.readProject(
          manifest.workspaceName,
          projectManifest.projectName,
        );
        if (upstream === null) continue;
        if (
          upstream.creator !== operator.upstreamUserId ||
          upstream.access.public ||
          upstream.namespace !== manifest.workspaceName ||
          upstream.name !== projectManifest.projectName
        ) return false;
        const observation = observeProject(upstream);
        const expected = operation.compensatedCeEvidence ?? operation.ceEvidence;
        if (operation.status === "PLANNED") {
          if (observation.version !== "v0" || observation.fileCount !== 0) return false;
        } else if (
          operation.outcome === "APPLIED" &&
          (expected?.version !== observation.version ||
            expected.fileCount !== observation.fileCount ||
            expected.filesSha256 !== observation.filesSha256)
        ) {
          return false;
        }
      }
    }
    return true;
  }

  #operationIntentString(
    operation: ProvisioningOperationIdentity,
    key: string,
  ): string {
    const value = operation.intent[key];
    if (typeof value !== "string" || value.length === 0) {
      throw new MerginProvisioningError(
        `sealed Mergin operation ${operation.key} has invalid ${key} intent`,
      );
    }
    return value;
  }

  async #compensatePendingProvisioningRun(
    manifest: MerginProvisioningManifest,
    operator: PreparedMerginOperator,
    ledger: PendingProvisioningLedger,
    credentials: ReadonlyMap<string, AccountCredential>,
    actions: string[],
  ): Promise<never> {
    const initialAuditSnapshot = await this.auditInventory.readSnapshot();
    this.#assertAuditInventoryPreflight(manifest, operator, initialAuditSnapshot);
    await this.#assertExactInheritedWorkspaceAuthority(operator, initialAuditSnapshot);
    const accountEvidence = new Map<string, MerginAdminUser | null>();
    const grantRetirementOperations = new Map<string, {
      account: MerginAdminUser;
      operations: Array<{
        operation: ProvisioningOperationIdentity;
        upstreamProjectId: string;
        role: MerginProjectRole;
      }>;
    }>();
    const grantRetiredAccounts = new Map<string, MerginAdminUser>();
    const projectEvidence = new Map<string, {
      project: MerginProject;
      observation: OrphanProjectObservation;
    } | null>();

    const membershipOperations = [...ledger.operations.values()]
      .filter((operation) =>
        operation.status !== "DB_FINALIZED" &&
        (operation.type === "MEMBERSHIP_GRANT" || operation.type === "MEMBERSHIP_REVOKE"),
      )
      .sort((left, right) => left.key.localeCompare(right.key));
    const recordGrantRetirement = (
      topomareUserId: string,
      account: MerginAdminUser,
      operation: ProvisioningOperationIdentity,
      upstreamProjectId: string,
      role: MerginProjectRole,
    ): void => {
      if (operation.intent.retireAccountOnCompensation !== true) {
        throw new MerginProvisioningError(
          "sealed membership grant lacks its account-retirement compensation intent",
        );
      }
      const existing = grantRetirementOperations.get(topomareUserId);
      if (existing !== undefined && existing.account.id !== account.id) {
        throw new MerginProvisioningError(
          "sealed membership compensation account identity conflicts",
        );
      }
      const entry = existing ?? { account, operations: [] };
      entry.operations.push({ operation, upstreamProjectId, role });
      grantRetirementOperations.set(topomareUserId, entry);
    };
    for (const operation of membershipOperations) {
      const localProjectId = this.#operationIntentString(operation, "localProjectId");
      const topomareUserId = this.#operationIntentString(operation, "topomareUserId");
      const username = this.#operationIntentString(operation, "merginUsername");
      const role = MerginProjectRoleSchema.parse(this.#operationIntentString(operation, "role"));
      const projectManifest = manifest.projects.find(
        (candidate) => candidate.localProjectId === localProjectId,
      );
      if (projectManifest === undefined) {
        throw new MerginProvisioningError("sealed membership intent lacks its manifest project");
      }
      const upstreamProject = await this.transport.readProject(
        manifest.workspaceName,
        projectManifest.projectName,
      );
      const upstreamAccount = await this.transport.readAccount(username);
      const existingCompensationEvidence = operation.outcome === "COMPENSATED"
        ? operation.compensatedCeEvidence ?? operation.ceEvidence
        : null;
      if (operation.type === "MEMBERSHIP_REVOKE" &&
          (upstreamProject === null || upstreamAccount === null)) {
        throw new MerginProvisioningError(
          "retirement recovery cannot prove its immutable upstream membership identity",
        );
      }
      if (upstreamProject === null || upstreamAccount === null) {
        if (
          operation.type === "MEMBERSHIP_GRANT" &&
          operation.outcome === "COMPENSATED" &&
          existingCompensationEvidence !== null &&
          (existingCompensationEvidence.accountActive === false ||
            existingCompensationEvidence.allWorkspaceProjectAccessAbsent === true)
        ) {
          throw new MerginProvisioningError(
            "compensated Mergin membership retirement lost its immutable upstream identity",
          );
        }
        if (
          operation.type === "MEMBERSHIP_GRANT" &&
          upstreamAccount !== null &&
          operation.outcome === "APPLIED" &&
          operation.ceEvidence?.present === true &&
          typeof operation.ceEvidence.upstreamProjectId === "string"
        ) {
          recordGrantRetirement(
            topomareUserId,
            upstreamAccount,
            operation,
            operation.ceEvidence.upstreamProjectId,
            role,
          );
          continue;
        }
        await this.#verifyLedgerOperation(manifest, operation, "COMPENSATED", {
          present: false,
        });
        actions.push(`compensated.${operation.key}`);
        continue;
      }
      if (
        upstreamProject.creator !== operator.upstreamUserId ||
        upstreamProject.access.public ||
        upstreamAccount.username !== username ||
        upstreamAccount.email !== merginEmailForUser(topomareUserId) ||
        upstreamAccount.is_admin
      ) {
        throw new MerginProvisioningError(
          "pending Mergin membership recovery conflicts with immutable CE identity",
        );
      }
      const members = await this.#listProjectMembersIncludingInactive(upstreamProject.id);
      const matches = members.filter((member) => member.id === upstreamAccount.id);
      if (matches.length > 1) {
        throw new MerginProvisioningError("duplicate pending Mergin collaborator identity");
      }
      const hasRetiredAccountCompensation =
        existingCompensationEvidence?.accountActive === false &&
        existingCompensationEvidence.allWorkspaceProjectAccessAbsent === true;
      if (
        operation.type === "MEMBERSHIP_GRANT" &&
        operation.outcome === "COMPENSATED" &&
        hasRetiredAccountCompensation
      ) {
        if (
          existingCompensationEvidence?.upstreamProjectId !== upstreamProject.id ||
          existingCompensationEvidence.upstreamUserId !== upstreamAccount.id ||
          existingCompensationEvidence.merginUsername !== upstreamAccount.username ||
          existingCompensationEvidence.role !== role ||
          existingCompensationEvidence.present !== false ||
          existingCompensationEvidence.accountActive !== false ||
          existingCompensationEvidence.allWorkspaceProjectAccessAbsent !== true ||
          upstreamAccount.active ||
          matches.length !== 0
        ) {
          throw new MerginProvisioningError(
            "compensated Mergin membership retirement evidence is no longer exact",
          );
        }
        recordGrantRetirement(
          topomareUserId,
          upstreamAccount,
          operation,
          upstreamProject.id,
          role,
        );
        continue;
      }
      if (operation.type === "MEMBERSHIP_GRANT" && operation.outcome === "COMPENSATED") {
        if (
          existingCompensationEvidence === null ||
          Object.keys(existingCompensationEvidence).length !== 1 ||
          existingCompensationEvidence.present !== false ||
          matches.length !== 0
        ) {
          throw new MerginProvisioningError(
            "minimal Mergin membership compensation evidence is no longer exact",
          );
        }
        await this.#verifyLedgerOperation(manifest, operation, "COMPENSATED", { present: false });
        actions.push(`compensated.${operation.key}`);
        continue;
      }
      if (matches[0] !== undefined) {
        this.#assertMemberIdentity(matches[0], {
          upstreamUserId: upstreamAccount.id,
          username: upstreamAccount.username,
          email: upstreamAccount.email,
          active: upstreamAccount.active,
        }, role);
        actions.push(`${operation.type === "MEMBERSHIP_GRANT" ? "compensate" : "resume"}.${operation.key}`);
        await this.transport.removeProjectMember(upstreamProject.id, upstreamAccount.id);
      }
      const remaining = await this.#listProjectMembersIncludingInactive(upstreamProject.id);
      if (remaining.some((member) => member.id === upstreamAccount.id)) {
        throw new MerginProvisioningError("Mergin collaborator remains after recovery removal");
      }
      if (
        operation.type === "MEMBERSHIP_GRANT" &&
        (matches[0] !== undefined ||
          (operation.outcome === "APPLIED" && operation.ceEvidence?.present === true))
      ) {
        recordGrantRetirement(
          topomareUserId,
          upstreamAccount,
          operation,
          upstreamProject.id,
          role,
        );
        continue;
      }
      if (operation.type === "MEMBERSHIP_GRANT") {
        await this.#verifyLedgerOperation(
          manifest,
          operation,
          "COMPENSATED",
          { present: false },
        );
      } else {
        await this.#verifyLedgerOperation(manifest, operation, "APPLIED", {
          upstreamProjectId: upstreamProject.id,
          upstreamUserId: upstreamAccount.id,
          merginUsername: upstreamAccount.username,
          role,
          present: false,
        });
      }
    }

    const projectOperations = [...ledger.operations.values()]
      .filter((operation) => operation.status !== "DB_FINALIZED" && operation.type === "PROJECT_CREATE")
      .sort((left, right) => left.key.localeCompare(right.key));
    for (const operation of projectOperations) {
      const localProjectId = this.#operationIntentString(operation, "localProjectId");
      const projectManifest = manifest.projects.find(
        (candidate) => candidate.localProjectId === localProjectId,
      );
      if (projectManifest === undefined) {
        throw new MerginProvisioningError("sealed project intent lacks its manifest project");
      }
      const upstream = await this.transport.readProject(
        manifest.workspaceName,
        projectManifest.projectName,
      );
      if (upstream === null) {
        projectEvidence.set(localProjectId, null);
        await this.#verifyLedgerOperation(manifest, operation, "COMPENSATED", {
          present: false,
        });
        actions.push(`compensated.${operation.key}`);
        continue;
      }
      if (
        upstream.namespace !== manifest.workspaceName ||
        upstream.name !== projectManifest.projectName ||
        upstream.creator !== operator.upstreamUserId ||
        upstream.access.public
      ) {
        throw new MerginProvisioningError(
          "pending Mergin project recovery conflicts with immutable CE identity",
        );
      }
      const members = await this.#listProjectMembersIncludingInactive(upstream.id);
      try {
        this.#assertExactInheritedOperatorOwner(operator, members);
      } catch {
        throw new MerginProvisioningError(
          "compensated Mergin project must retain only its immutable operator owner",
        );
      }
      if (members.length !== 1) {
        throw new MerginProvisioningError(
          "compensated Mergin project must retain only its immutable operator owner",
        );
      }
      const observation = observeProject(upstream);
      projectEvidence.set(localProjectId, { project: upstream, observation });
      await this.#verifyLedgerOperation(manifest, operation, "COMPENSATED", {
        upstreamProjectId: upstream.id,
        projectPath: `${manifest.workspaceName}/${projectManifest.projectName}`,
        creatorUpstreamUserId: upstream.creator,
        public: upstream.access.public,
        version: observation.version,
        fileCount: observation.fileCount,
        filesSha256: observation.filesSha256,
        ownerOnly: true,
      });
      actions.push(`compensated.${operation.key}`);
    }

    for (const [topomareUserId, retirement] of [...grantRetirementOperations.entries()].sort(
      ([left], [right]) => left.localeCompare(right),
    )) {
      const alreadyVerifiedRetirement = retirement.operations.some(({ operation }) => {
        const evidence = operation.compensatedCeEvidence ?? operation.ceEvidence;
        return operation.outcome === "COMPENSATED" &&
          evidence?.accountActive === false &&
          evidence.allWorkspaceProjectAccessAbsent === true;
      });
      const credential = credentials.get(topomareUserId);
      if (credential === undefined) {
        throw new MerginProvisioningError(
          "sealed membership compensation lacks its declared account credential",
        );
      }
      let upstream = await this.transport.readAccount(retirement.account.username);
      if (
        upstream === null ||
        upstream.id !== retirement.account.id ||
        upstream.username !== retirement.account.username ||
        upstream.email !== retirement.account.email ||
        upstream.is_admin
      ) {
        throw new MerginProvisioningError(
          "membership compensation account identity changed before retirement",
        );
      }
      if (upstream.active) {
        await this.transport.verifyAccountCredential({
          username: upstream.username,
          email: upstream.email,
          password: credential.password,
          upstreamUserId: upstream.id,
          workspaceName: manifest.workspaceName,
        });
      }
      const workspaceProjects = this.#liveAuditProjects(await this.auditInventory.readSnapshot());
      for (const workspaceProject of workspaceProjects) {
        const members = await this.#listProjectMembersIncludingInactive(
          workspaceProject.upstream_project_id,
        );
        const matches = members.filter((member) => member.id === upstream!.id);
        if (matches.length > 1) {
          throw new MerginProvisioningError(
            "duplicate Mergin membership remained during account compensation",
          );
        }
        if (matches[0] !== undefined) {
          if (alreadyVerifiedRetirement) {
            throw new MerginProvisioningError(
              "Mergin membership-compensated account regained project access",
            );
          }
          if (
            matches[0].username !== upstream.username ||
            matches[0].email !== upstream.email ||
            matches[0].workspace_role !== "guest" ||
            matches[0].project_role === null ||
            matches[0].project_role === "owner" ||
            matches[0].role !== matches[0].project_role
          ) {
            throw new MerginProvisioningError(
              "Mergin membership compensation cannot retire a conflicting account identity",
            );
          }
          await this.transport.removeProjectMember(
            workspaceProject.upstream_project_id,
            upstream.id,
          );
          actions.push(
            `compensate.account-access:${topomareUserId}:${workspaceProject.upstream_project_id}`,
          );
        }
      }
      for (const workspaceProject of this.#liveAuditProjects(
        await this.auditInventory.readSnapshot(),
      )) {
        const members = await this.#listProjectMembersIncludingInactive(
          workspaceProject.upstream_project_id,
        );
        if (members.some((member) => member.id === upstream!.id)) {
          throw new MerginProvisioningError(
            "Mergin account retains project access after membership compensation",
          );
        }
      }
      if (upstream.active) upstream = await this.transport.disableAccount(upstream.username);
      if (
        upstream.id !== retirement.account.id ||
        upstream.username !== retirement.account.username ||
        upstream.email !== retirement.account.email ||
        upstream.active ||
        upstream.is_admin
      ) {
        throw new MerginProvisioningError(
          "Mergin account remains usable after membership compensation",
        );
      }
      grantRetiredAccounts.set(topomareUserId, upstream);
      for (const grant of retirement.operations.sort((left, right) =>
        left.operation.key.localeCompare(right.operation.key),
      )) {
        await this.#verifyLedgerOperation(
          manifest,
          grant.operation,
          "COMPENSATED",
          {
            upstreamProjectId: grant.upstreamProjectId,
            upstreamUserId: upstream.id,
            merginUsername: upstream.username,
            role: grant.role,
            present: false,
            accountActive: false,
            allWorkspaceProjectAccessAbsent: true,
          },
        );
        actions.push(`compensated.${grant.operation.key}`);
      }
    }

    const accountCreateOperations = [...ledger.operations.values()]
      .filter((operation) => operation.status !== "DB_FINALIZED" && operation.type === "ACCOUNT_CREATE")
      .sort((left, right) => left.key.localeCompare(right.key));
    for (const operation of accountCreateOperations) {
      const topomareUserId = this.#operationIntentString(operation, "topomareUserId");
      const username = this.#operationIntentString(operation, "merginUsername");
      let upstream = await this.transport.readAccount(username);
      if (upstream === null) {
        accountEvidence.set(topomareUserId, null);
        await this.#verifyLedgerOperation(manifest, operation, "COMPENSATED", {
          present: false,
        });
        actions.push(`compensated.${operation.key}`);
        continue;
      }
      const credential = credentials.get(topomareUserId);
      if (credential === undefined) {
        throw new MerginProvisioningError(
          "sealed account-create recovery lacks its declared credential",
        );
      }
      if (upstream.active) {
        await this.transport.verifyAccountCredential({
          username,
          email: upstream.email,
          password: credential.password,
          upstreamUserId: upstream.id,
          workspaceName: manifest.workspaceName,
        });
      }
      for (const workspaceProject of this.#liveAuditProjects(
        await this.auditInventory.readSnapshot(),
      )) {
        const members = await this.#listProjectMembersIncludingInactive(
          workspaceProject.upstream_project_id,
        );
        if (members.some((member) => member.id === upstream!.id)) {
          throw new MerginProvisioningError(
            "compensated Mergin account still has project access",
          );
        }
      }
      if (upstream.active) upstream = await this.transport.disableAccount(username);
      if (
        upstream.username !== username ||
        upstream.email !== this.#operationIntentString(operation, "email") ||
        upstream.active ||
        upstream.is_admin
      ) {
        throw new MerginProvisioningError("compensated Mergin account is not exactly disabled");
      }
      accountEvidence.set(topomareUserId, upstream);
      await this.#verifyLedgerOperation(manifest, operation, "COMPENSATED", {
        upstreamUserId: upstream.id,
        merginUsername: upstream.username,
        email: upstream.email,
        active: upstream.active,
        isAdmin: upstream.is_admin,
      });
      actions.push(`compensated.${operation.key}`);
    }

    const disableOperations = [...ledger.operations.values()]
      .filter((operation) => operation.status !== "DB_FINALIZED" && operation.type === "ACCOUNT_DISABLE")
      .sort((left, right) => left.key.localeCompare(right.key));
    for (const operation of disableOperations) {
      const username = this.#operationIntentString(operation, "merginUsername");
      let upstream = await this.transport.readAccount(username);
      if (upstream === null) {
        throw new MerginProvisioningError("retirement recovery account is missing upstream");
      }
      if (upstream.active) upstream = await this.transport.disableAccount(username);
      if (upstream.active || upstream.is_admin) {
        throw new MerginProvisioningError("retirement recovery account remains active");
      }
      await this.#verifyLedgerOperation(manifest, operation, "APPLIED", {
        upstreamUserId: upstream.id,
        merginUsername: upstream.username,
        email: upstream.email,
        active: upstream.active,
        isAdmin: upstream.is_admin,
      });
      actions.push(`resumed.${operation.key}`);
    }

    await this.#finalizeCompensatedProvisioningRun(
      manifest,
      operator,
      ledger,
      accountEvidence,
      grantRetiredAccounts,
      projectEvidence,
    );
    throw new MerginProvisioningError(
      "Mergin provisioning authority changed; the sealed run was safely compensated and finalized. Submit the intended terminal manifest before retrying.",
    );
  }

  async #finalizeCompensatedProvisioningRun(
    manifest: MerginProvisioningManifest,
    operator: PreparedMerginOperator,
    ledger: PendingProvisioningLedger,
    accountEvidence: ReadonlyMap<string, MerginAdminUser | null>,
    grantRetiredAccounts: ReadonlyMap<string, MerginAdminUser>,
    projectEvidence: ReadonlyMap<string, {
      project: MerginProject;
      observation: OrphanProjectObservation;
    } | null>,
  ): Promise<void> {
    for (const [topomareUserId, evidence] of accountEvidence) {
      if (evidence === null) continue;
      const reread = await this.transport.readAccount(evidence.username);
      if (
        reread === null ||
        reread.id !== evidence.id ||
        reread.username !== evidence.username ||
        reread.email !== evidence.email ||
        reread.active ||
        reread.is_admin
      ) {
        throw new MerginProvisioningError(
          `compensated Mergin account changed before DB finalization for ${topomareUserId}`,
        );
      }
    }
    for (const [topomareUserId, evidence] of grantRetiredAccounts) {
      const reread = await this.transport.readAccount(evidence.username);
      if (
        reread === null ||
        reread.id !== evidence.id ||
        reread.username !== evidence.username ||
        reread.email !== evidence.email ||
        reread.active ||
        reread.is_admin
      ) {
        throw new MerginProvisioningError(
          `membership-compensated Mergin account changed before DB finalization for ${topomareUserId}`,
        );
      }
      for (const workspaceProject of this.#liveAuditProjects(
        await this.auditInventory.readSnapshot(),
      )) {
        const members = await this.#listProjectMembersIncludingInactive(
          workspaceProject.upstream_project_id,
        );
        if (members.some((member) => member.id === evidence.id)) {
          throw new MerginProvisioningError(
            "membership-compensated Mergin account regained project access before DB finalization",
          );
        }
      }
    }
    for (const [localProjectId, evidence] of projectEvidence) {
      if (evidence === null) continue;
      const projectManifest = manifest.projects.find(
        (candidate) => candidate.localProjectId === localProjectId,
      );
      if (projectManifest === undefined) {
        throw new MerginProvisioningError("compensated Mergin project manifest is missing");
      }
      const reread = await this.transport.readProject(
        manifest.workspaceName,
        projectManifest.projectName,
      );
      if (reread === null || reread.id !== evidence.project.id) {
        throw new MerginProvisioningError("compensated Mergin project disappeared");
      }
      const observation = observeProject(reread);
      const members = await this.#listProjectMembersIncludingInactive(reread.id);
      let exactOperatorOwner = true;
      try {
        this.#assertExactInheritedOperatorOwner(operator, members);
      } catch {
        exactOperatorOwner = false;
      }
      if (
        reread.namespace !== manifest.workspaceName ||
        reread.name !== projectManifest.projectName ||
        reread.creator !== operator.upstreamUserId ||
        reread.access.public ||
        observation.version !== evidence.observation.version ||
        observation.fileCount !== evidence.observation.fileCount ||
        observation.filesSha256 !== evidence.observation.filesSha256 ||
        members.length !== 1 ||
        !exactOperatorOwner
      ) {
        throw new MerginProvisioningError(
          "compensated Mergin project changed before DB finalization",
        );
      }
    }

    const finalAuditSnapshot = await this.auditInventory.readSnapshot();
    this.#assertAuditInventoryPreflight(manifest, operator, finalAuditSnapshot);
    await this.#assertExactInheritedWorkspaceAuthority(operator, finalAuditSnapshot);
    this.#assertCompensatedDirectAclTerminalState(manifest, ledger, finalAuditSnapshot);
    await this.#verifyLedgerRun(manifest, ledger);

    const client = await this.pool.connect();
    let transactionOpen = false;
    try {
      await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
      transactionOpen = true;
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('rockdev.mergin-provisioning.v1:' || $1::text, 0))",
        [manifest.providerNamespace],
      );
      for (const operation of [...ledger.operations.values()].sort((left, right) =>
        left.key.localeCompare(right.key),
      )) {
        if (operation.status === "DB_FINALIZED") continue;
        if (operation.type === "ACCOUNT_CREATE") {
          const topomareUserId = this.#operationIntentString(operation, "topomareUserId");
          const evidence = accountEvidence.get(topomareUserId);
          if (evidence === undefined) {
            throw new MerginProvisioningError("compensated account evidence is incomplete");
          }
          if (evidence === null) {
            await client.query(
              "SELECT rockdev.finalize_compensated_mergin_provisioning_operation($1::bigint, $2::uuid)",
              [operation.id, manifest.operatorTopomareUserId],
            );
          } else {
            await client.query(
              `SELECT rockdev.apply_disabled_mergin_account_projection(
                 $1::uuid, $2::text, $3::bigint, $4::text, $5::uuid, $6::text,
                 $7::bigint
               )`,
              [
                topomareUserId,
                manifest.providerNamespace,
                evidence.id,
                this.#operationIntentString(operation, "credentialSecretRef"),
                manifest.operatorTopomareUserId,
                this.#operationIntentString(operation, "compensationReason"),
                operation.id,
              ],
            );
          }
          continue;
        }
        if (operation.type === "PROJECT_CREATE") {
          const localProjectId = this.#operationIntentString(operation, "localProjectId");
          const evidence = projectEvidence.get(localProjectId);
          if (evidence === undefined) {
            throw new MerginProvisioningError("compensated project evidence is incomplete");
          }
          if (evidence === null) {
            await client.query(
              "SELECT rockdev.finalize_compensated_mergin_provisioning_operation($1::bigint, $2::uuid)",
              [operation.id, manifest.operatorTopomareUserId],
            );
          } else {
            await client.query(
              `SELECT rockdev.register_disabled_mergin_project(
                 $1::text, $2::text, $3::uuid, $4::text, $5::text, $6::uuid,
                 $7::text, $8::text, $9::integer, $10::text, $11::bigint
               )`,
              [
                localProjectId,
                manifest.providerNamespace,
                evidence.project.id,
                this.#operationIntentString(operation, "projectPath"),
                this.#operationIntentString(operation, "fieldSchemaVersion"),
                manifest.operatorTopomareUserId,
                this.#operationIntentString(operation, "compensationReason"),
                evidence.observation.version,
                evidence.observation.fileCount,
                evidence.observation.filesSha256,
                operation.id,
              ],
            );
          }
          continue;
        }
        if (operation.type === "MEMBERSHIP_GRANT") {
          await client.query(
            "SELECT rockdev.finalize_compensated_mergin_provisioning_operation($1::bigint, $2::uuid)",
            [operation.id, manifest.operatorTopomareUserId],
          );
          continue;
        }
        if (operation.type === "MEMBERSHIP_REVOKE") {
          await client.query(
            `SELECT rockdev.revoke_mergin_project_membership(
               $1::text, $2::uuid, $3::uuid, $4::text, $5::bigint
             )`,
            [
              this.#operationIntentString(operation, "localProjectId"),
              this.#operationIntentString(operation, "topomareUserId"),
              manifest.operatorTopomareUserId,
              this.#operationIntentString(operation, "reason"),
              operation.id,
            ],
          );
          continue;
        }
        await client.query(
          `SELECT rockdev.disable_mergin_account_projection(
             $1::uuid, $2::uuid, $3::text, $4::bigint
           )`,
          [
            this.#operationIntentString(operation, "topomareUserId"),
            manifest.operatorTopomareUserId,
            this.#operationIntentString(operation, "reason"),
            operation.id,
          ],
        );
      }
      for (const project of manifest.projects.filter((candidate) => candidate.state === "disabled")) {
        const existing = await client.query<{ exists: boolean }>(
          "SELECT EXISTS (SELECT 1 FROM rockdev.mergin_projects WHERE id = $1::text) AS exists",
          [project.localProjectId],
        );
        if (existing.rows[0]?.exists === true) {
          await client.query(
            "SELECT rockdev.disable_mergin_project($1::text, $2::uuid, $3::text)",
            [project.localProjectId, manifest.operatorTopomareUserId, project.disableReason],
          );
        }
      }
      await client.query(
        "SELECT rockdev.finalize_mergin_provisioning_run($1::bigint, $2::uuid)",
        [ledger.runId, manifest.operatorTopomareUserId],
      );
      await client.query("COMMIT");
      transactionOpen = false;
    } catch (error) {
      if (transactionOpen) await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async #reconcileAccounts(
    manifest: MerginProvisioningManifest,
    operator: PreparedMerginOperator,
    credentials: ReadonlyMap<string, AccountCredential>,
    mode: MerginProvisioningMode,
    actions: string[],
    ledger: ProvisioningLedgerContext | null = null,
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
      const createOperation = ledger?.operations.get(
        `account:create:${account.topomareUserId}`,
      );
      if (
        database === null &&
        (createOperation?.type !== "ACCOUNT_CREATE" ||
          createOperation.status === "DB_FINALIZED")
      ) {
        throw new MerginProvisioningError(
          `untracked Mergin account requires a separately reviewed offline cleanup before provisioning ${account.topomareUserId}`,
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
      if (mode === "apply" && ledger !== null && database === null && account.state === "active") {
        await this.#verifyLedgerOperation(
          manifest,
          this.#requiredLedgerOperation(
            ledger,
            `account:create:${account.topomareUserId}`,
            "ACCOUNT_CREATE",
          ),
          "APPLIED",
          {
            upstreamUserId: upstream.id,
            merginUsername: upstream.username,
            email: upstream.email,
            active: upstream.active,
            isAdmin: upstream.is_admin,
          },
        );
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
    ledger: ProvisioningLedgerContext | null = null,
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
        (database === null && project.state === "active" &&
          (upstream.version !== "v0" || upstream.files.length !== 0)) ||
        (database !== null && database.upstream_project_id !== upstream.id)
      ) {
        throw new MerginProvisioningError(
          `upstream Mergin project identity conflicts for ${project.localProjectId}`,
        );
      }
      const createOperation = ledger?.operations.get(
        `project:create:${project.localProjectId}`,
      );
      if (
        database === null &&
        (createOperation?.type !== "PROJECT_CREATE" ||
          createOperation.status === "DB_FINALIZED")
      ) {
        throw new MerginProvisioningError(
          `untracked Mergin project requires a separately reviewed offline cleanup before provisioning ${project.localProjectId}`,
        );
      }
      identities.set(project.localProjectId, {
        upstreamProjectId: upstream.id,
        projectPath: path,
      });
      if (mode === "apply" && ledger !== null && database === null && project.state === "active") {
        const observation = observeProject(upstream);
        await this.#verifyLedgerOperation(
          manifest,
          this.#requiredLedgerOperation(
            ledger,
            `project:create:${project.localProjectId}`,
            "PROJECT_CREATE",
          ),
          "APPLIED",
          {
            upstreamProjectId: upstream.id,
            projectPath: path,
            creatorUpstreamUserId: upstream.creator,
            public: upstream.access.public,
            version: observation.version,
            fileCount: observation.fileCount,
            filesSha256: observation.filesSha256,
          },
        );
      }
      let members = await this.#listProjectMembersIncludingInactive(upstream.id);
      this.#assertExactInheritedOperatorOwner(operator, members);
      const directMembers = members.filter(
        (member) => member.project_role !== null,
      );
      const declaredIds = new Set<number>();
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
          this.#assertMemberIdentity(member, account, membership.role);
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
      if (mode === "apply") {
        members = await this.#listProjectMembersIncludingInactive(upstream.id);
        this.#assertExactMembers(project, operator, accounts, members);
        if (ledger !== null) {
          for (const membership of project.memberships) {
            const operationKey = `membership:${membership.state === "active" ? "grant" : "revoke"}:${project.localProjectId}:${membership.topomareUserId}`;
            const operation = ledger.operations.get(operationKey);
            if (operation === undefined || operation.status === "DB_FINALIZED") continue;
            const account = this.#requiredAccount(accounts, membership.topomareUserId);
            const upstreamMember = members.find(
              (candidate) => candidate.id === account.upstreamUserId,
            );
            await this.#verifyLedgerOperation(
              manifest,
              this.#requiredLedgerOperation(
                ledger,
                operationKey,
                membership.state === "active" ? "MEMBERSHIP_GRANT" : "MEMBERSHIP_REVOKE",
              ),
              "APPLIED",
              {
                upstreamProjectId: upstream.id,
                upstreamUserId: account.upstreamUserId,
                merginUsername: account.username,
                role: membership.role,
                present: upstreamMember !== undefined,
              },
            );
          }
        }
      }
    }

    if (mode === "apply") {
      for (const account of manifest.accounts.filter((candidate) => candidate.state === "disabled")) {
        const identity = accounts.get(account.topomareUserId);
        if (identity === undefined) throw new MerginProvisioningError("disabled account identity missing");
        if (!identity.active) {
          if (ledger !== null) {
            const operationKey = `account:disable:${account.topomareUserId}`;
            if (ledger.operations.get(operationKey)?.status !== "DB_FINALIZED" &&
                ledger.operations.has(operationKey)) {
              await this.#verifyLedgerOperation(
                manifest,
                this.#requiredLedgerOperation(ledger, operationKey, "ACCOUNT_DISABLE"),
                "APPLIED",
                {
                  upstreamUserId: identity.upstreamUserId,
                  merginUsername: identity.username,
                  email: identity.email,
                  active: identity.active,
                  isAdmin: false,
                },
              );
            }
          }
          continue;
        }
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
        if (ledger !== null) {
          const operationKey = `account:disable:${account.topomareUserId}`;
          if (ledger.operations.get(operationKey)?.status !== "DB_FINALIZED" &&
              ledger.operations.has(operationKey)) {
            await this.#verifyLedgerOperation(
              manifest,
              this.#requiredLedgerOperation(ledger, operationKey, "ACCOUNT_DISABLE"),
              "APPLIED",
              {
                upstreamUserId: disabled.id,
                merginUsername: disabled.username,
                email: disabled.email,
                active: disabled.active,
                isAdmin: disabled.is_admin,
              },
            );
          }
        }
      }
    }
    return identities;
  }

  #assertExactInheritedOperatorOwner(
    operator: PreparedMerginOperator,
    members: MerginProjectMember[],
  ): void {
    const inherited = members.filter((member) => member.project_role === null);
    if (
      inherited.length !== 1 ||
      inherited[0]?.id !== operator.upstreamUserId ||
      inherited[0]?.username !== operator.username ||
      inherited[0]?.workspace_role !== "owner" ||
      inherited[0]?.project_role !== null ||
      inherited[0]?.role !== "owner"
    ) {
      throw new MerginProvisioningError(
        "Mergin project inherited workspace access is not the exact operator owner",
      );
    }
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
    this.#assertExactInheritedOperatorOwner(operator, members);
    const direct = members.filter((member) => member.project_role !== null);
    const expected = new Set<number>();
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
    if (direct.length !== expected.size || direct.some((member) => !expected.has(member.id))) {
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
          throw new MerginProvisioningError(
            "disabled Mergin account has no immutable ledger-backed database projection",
          );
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
          throw new MerginProvisioningError(
            "disabled Mergin project has no immutable ledger-backed database registration",
          );
        } else {
          actions.push(`database.project.register:${project.localProjectId}`);
          actions.push(`database.project.activate:${project.localProjectId}`);
        }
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
    ledger: ProvisioningLedgerContext,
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
        const existing = await client.query<{ exists: boolean }>(
          `SELECT EXISTS (
             SELECT 1 FROM rockdev.mergin_account_projections
             WHERE user_id = $1::uuid
           ) AS exists`,
          [account.topomareUserId],
        );
        if (existing.rows[0]?.exists === true) continue;
        if (existing.rows.length !== 1 || existing.rows[0]?.exists !== false) {
          throw new MerginProvisioningError("Mergin account projection lookup is invalid");
        }
        const identity = this.#requiredAccount(accounts, account.topomareUserId);
        const operation = this.#requiredLedgerOperation(
          ledger,
          `account:create:${account.topomareUserId}`,
          "ACCOUNT_CREATE",
        );
        await client.query(
          `SELECT rockdev.apply_mergin_account_projection(
             $1::uuid, $2::text, $3::bigint, $4::text, $5::uuid, $6::bigint
           ) AS mergin_username`,
          [
            account.topomareUserId,
            manifest.providerNamespace,
            identity.upstreamUserId,
            account.credentialSecretRef,
            manifest.operatorTopomareUserId,
            operation.id,
          ],
        );
      }
      for (const account of manifest.accounts.filter(
        (candidate) => candidate.state === "disabled",
      )) {
        const existing = await client.query<{ exists: boolean }>(
          `SELECT EXISTS (
             SELECT 1 FROM rockdev.mergin_account_projections
             WHERE user_id = $1::uuid
           ) AS exists`,
          [account.topomareUserId],
        );
        if (existing.rows.length !== 1 || typeof existing.rows[0]?.exists !== "boolean") {
          throw new MerginProvisioningError(
            "Mergin account recovery projection lookup returned an invalid result",
          );
        }
        if (!existing.rows[0].exists) {
          throw new MerginProvisioningError(
            "disabled Mergin account lacks a ledger-backed database projection",
          );
        }
      }
      const registrationService = new MerginProjectRegistrationService(
        client as unknown as Pick<DatabasePool, "query">,
      );
      for (const project of manifest.projects.filter((candidate) => candidate.state === "active")) {
        const existing = await client.query<{ exists: boolean }>(
          "SELECT EXISTS (SELECT 1 FROM rockdev.mergin_projects WHERE id = $1::text) AS exists",
          [project.localProjectId],
        );
        if (existing.rows[0]?.exists === true) continue;
        if (existing.rows.length !== 1 || existing.rows[0]?.exists !== false) {
          throw new MerginProvisioningError("Mergin project registration lookup is invalid");
        }
        const identity = this.#requiredProject(projects, project.localProjectId);
        const operation = this.#requiredLedgerOperation(
          ledger,
          `project:create:${project.localProjectId}`,
          "PROJECT_CREATE",
        );
        await registrationService.register({
          projectId: project.localProjectId,
          providerNamespace: manifest.providerNamespace,
          upstreamProjectId: identity.upstreamProjectId,
          projectPath: identity.projectPath,
          fieldSchemaVersion: project.fieldSchemaVersion,
          registrarUserId: manifest.operatorTopomareUserId,
          provisioningOperationId: operation.id,
          enabled: false,
        });
      }
      for (const project of manifest.projects.filter(
        (candidate) => candidate.state === "disabled",
      )) {
        const existing = await client.query<{ exists: boolean }>(
          "SELECT EXISTS (SELECT 1 FROM rockdev.mergin_projects WHERE id = $1::text) AS exists",
          [project.localProjectId],
        );
        if (existing.rows.length !== 1 || typeof existing.rows[0]?.exists !== "boolean") {
          throw new MerginProvisioningError(
            "Mergin project recovery registration lookup returned an invalid result",
          );
        }
        if (!existing.rows[0].exists) {
          throw new MerginProvisioningError(
            "disabled Mergin project lacks a ledger-backed database registration",
          );
        }
      }
      for (const project of manifest.projects) {
        for (const membership of project.memberships.filter(
          (candidate) => candidate.state === "active",
        )) {
          const existing = await client.query<{ exists: boolean }>(
            `SELECT EXISTS (
               SELECT 1 FROM rockdev.mergin_project_memberships
               WHERE project_id = $1::text AND user_id = $2::uuid
             ) AS exists`,
            [project.localProjectId, membership.topomareUserId],
          );
          if (existing.rows[0]?.exists === true) continue;
          if (existing.rows.length !== 1 || existing.rows[0]?.exists !== false) {
            throw new MerginProvisioningError("Mergin membership projection lookup is invalid");
          }
          const identity = this.#requiredAccount(accounts, membership.topomareUserId);
          const operation = this.#requiredLedgerOperation(
            ledger,
            `membership:grant:${project.localProjectId}:${membership.topomareUserId}`,
            "MEMBERSHIP_GRANT",
          );
          await client.query(
            `SELECT rockdev.apply_mergin_project_membership(
               $1::text, $2::uuid, $3::bigint, $4::text, $5::uuid, $6::bigint
             ) AS mergin_username`,
            [
              project.localProjectId,
              membership.topomareUserId,
              identity.upstreamUserId,
              membership.role,
              manifest.operatorTopomareUserId,
              operation.id,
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
          const existing = await client.query<{ active: boolean }>(
            `SELECT active FROM rockdev.mergin_project_memberships
             WHERE project_id = $1::text AND user_id = $2::uuid`,
            [project.localProjectId, membership.topomareUserId],
          );
          if (existing.rows.length === 0) continue;
          if (existing.rows.length !== 1 || existing.rows[0]?.active !== true) {
            if (existing.rows.length === 1 && existing.rows[0]?.active === false) continue;
            throw new MerginProvisioningError("Mergin membership revocation lookup is invalid");
          }
          const operation = this.#requiredLedgerOperation(
            ledger,
            `membership:revoke:${project.localProjectId}:${membership.topomareUserId}`,
            "MEMBERSHIP_REVOKE",
          );
          await client.query(
            "SELECT rockdev.revoke_mergin_project_membership($1::text, $2::uuid, $3::uuid, $4::text, $5::bigint)",
            [
              project.localProjectId,
              membership.topomareUserId,
              manifest.operatorTopomareUserId,
              membership.revokeReason,
              operation.id,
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
        const existing = await client.query<{ active: boolean }>(
          "SELECT active FROM rockdev.mergin_account_projections WHERE user_id = $1::uuid",
          [account.topomareUserId],
        );
        if (existing.rows.length === 0) {
          throw new MerginProvisioningError("disabled Mergin account projection is missing");
        }
        if (existing.rows.length !== 1 || typeof existing.rows[0]?.active !== "boolean") {
          throw new MerginProvisioningError("Mergin account disablement lookup is invalid");
        }
        if (!existing.rows[0].active) continue;
        const operation = this.#requiredLedgerOperation(
          ledger,
          `account:disable:${account.topomareUserId}`,
          "ACCOUNT_DISABLE",
        );
        await client.query(
          "SELECT rockdev.disable_mergin_account_projection($1::uuid, $2::uuid, $3::text, $4::bigint)",
          [
            account.topomareUserId,
            manifest.operatorTopomareUserId,
            account.disableReason,
            operation.id,
          ],
        );
      }
      await client.query(
        "SELECT rockdev.finalize_mergin_provisioning_run($1::bigint, $2::uuid)",
        [ledger.runId, manifest.operatorTopomareUserId],
      );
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
    credentials: ReadonlyMap<string, AccountCredential>,
  ): Promise<void> {
    this.#assertAuditInventoryExact(
      manifest,
      operator,
      accounts,
      projects,
      await this.auditInventory.readSnapshot(),
    );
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
      if (account.state === "active") {
        const credential = credentials.get(account.topomareUserId);
        if (credential === undefined) {
          throw new MerginProvisioningError("active account credential is unavailable");
        }
        await this.transport.verifyAccountCredential({
          username: identity.username,
          email: identity.email,
          password: credential.password,
          upstreamUserId: identity.upstreamUserId,
          workspaceName: manifest.workspaceName,
        });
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
        await this.#listProjectMembersIncludingInactive(identity.upstreamProjectId),
      );
    }
  }

  #liveAuditProjects(snapshot: MerginCeAuditSnapshot): MerginCeAuditProject[] {
    if (snapshot.projects.some((project) => project.removed || !project.storage_present)) {
      throw new MerginProvisioningError(
        "Mergin CE workspace contains a removed or purged project outside the complete manifest",
      );
    }
    return snapshot.projects;
  }

  async #assertExactInheritedWorkspaceAuthority(
    operator: PreparedMerginOperator,
    snapshot: MerginCeAuditSnapshot,
  ): Promise<void> {
    for (const project of this.#liveAuditProjects(snapshot)) {
      this.#assertExactInheritedOperatorOwner(
        operator,
        await this.#listProjectMembersIncludingInactive(project.upstream_project_id),
      );
    }
  }

  #assertCompensatedDirectAclTerminalState(
    manifest: MerginProvisioningManifest,
    ledger: PendingProvisioningLedger,
    snapshot: MerginCeAuditSnapshot,
  ): void {
    const retiredAccounts = new Set(
      manifest.accounts
        .filter((account) => account.state === "disabled")
        .map((account) => account.topomareUserId),
    );
    for (const operation of ledger.operations.values()) {
      const evidence = operation.compensatedCeEvidence ?? operation.ceEvidence;
      if (
        (operation.type === "ACCOUNT_CREATE" && operation.outcome === "COMPENSATED") ||
        (operation.type === "ACCOUNT_DISABLE" && operation.outcome === "APPLIED") ||
        (operation.type === "MEMBERSHIP_GRANT" &&
          operation.outcome === "COMPENSATED" &&
          evidence?.accountActive === false &&
          evidence.allWorkspaceProjectAccessAbsent === true)
      ) {
        retiredAccounts.add(this.#operationIntentString(operation, "topomareUserId"));
      }
    }

    const expected = new Set<string>();
    for (const project of manifest.projects) {
      const projectOperation = ledger.operations.get(
        `project:create:${project.localProjectId}`,
      );
      const projectEvidence = projectOperation?.compensatedCeEvidence ??
        projectOperation?.ceEvidence;
      const projectWasNeverCreated =
        projectOperation?.outcome === "COMPENSATED" &&
        projectEvidence !== null &&
        projectEvidence !== undefined &&
        Object.keys(projectEvidence).length === 1 &&
        projectEvidence.present === false;
      const projectRows = this.#liveAuditProjects(snapshot).filter(
        (candidate) => candidate.name === project.projectName,
      );
      if (projectRows.length === 0 && projectWasNeverCreated) continue;
      if (projectRows.length !== 1) {
        throw new MerginProvisioningError(
          "compensated Mergin project inventory is not exact",
        );
      }
      for (const membership of project.memberships.filter(
        (candidate) => candidate.state === "active",
      )) {
        if (retiredAccounts.has(membership.topomareUserId)) continue;
        const operation = ledger.operations.get(
          `membership:grant:${project.localProjectId}:${membership.topomareUserId}`,
        );
        if (operation?.outcome === "COMPENSATED") continue;
        const username = merginUsernameForUser(membership.topomareUserId);
        const accounts = snapshot.allAccounts.filter(
          (candidate) => candidate.username === username,
        );
        if (accounts.length !== 1) {
          throw new MerginProvisioningError(
            "compensated Mergin account inventory is not exact",
          );
        }
        expected.add(
          `${projectRows[0]!.upstream_project_id}:${String(accounts[0]!.upstream_user_id)}:${membership.role}`,
        );
      }
    }
    const actual = new Set(snapshot.directAcls.map(
      (acl) =>
        `${acl.upstream_project_id}:${String(acl.upstream_user_id)}:${acl.direct_project_role}`,
    ));
    if (
      actual.size !== expected.size ||
      [...expected].some((acl) => !actual.has(acl))
    ) {
      throw new MerginProvisioningError(
        "compensated Mergin direct ACL terminal state is not exact",
      );
    }
  }

  #assertAuditInventoryPreflight(
    manifest: MerginProvisioningManifest,
    operator: PreparedMerginOperator,
    snapshot: MerginCeAuditSnapshot,
  ): void {
    if (
      snapshot.activeAdmins.length !== 1 ||
      snapshot.activeAdmins[0]?.upstream_user_id !== operator.upstreamUserId ||
      snapshot.activeAdmins[0]?.username !== operator.username ||
      !snapshot.activeAdmins[0]?.active ||
      !snapshot.activeAdmins[0]?.is_admin
    ) {
      throw new MerginProvisioningError(
        "Mergin CE active administrator set is not the exact operator authority",
      );
    }
    const accountsByUsername = new Map(
      manifest.accounts.map((account) => [
        merginUsernameForUser(account.topomareUserId),
        account,
      ]),
    );
    const administratorAccounts = snapshot.allAccounts.filter((account) => account.is_admin);
    if (
      administratorAccounts.length !== 1 ||
      administratorAccounts[0]?.upstream_user_id !== operator.upstreamUserId ||
      administratorAccounts[0]?.username !== operator.username ||
      !administratorAccounts[0]?.active
    ) {
      throw new MerginProvisioningError(
        "Mergin CE administrator inventory, including inactive accounts, is not exact",
      );
    }
    for (const account of snapshot.allAccounts) {
      if (account.upstream_user_id === operator.upstreamUserId) {
        if (account.username !== operator.username || !account.active || !account.is_admin) {
          throw new MerginProvisioningError("Mergin CE operator account identity is not exact");
        }
        continue;
      }
      const declaration = accountsByUsername.get(account.username);
      if (
        declaration === undefined ||
        account.email !== merginEmailForUser(declaration.topomareUserId) ||
        account.is_admin
      ) {
        throw new MerginProvisioningError(
          "manifest omits or conflicts with a Mergin CE account",
        );
      }
    }
    for (const account of snapshot.managedAccounts) {
      const declaration = accountsByUsername.get(account.username);
      if (
        declaration === undefined ||
        account.email !== merginEmailForUser(declaration.topomareUserId) ||
        account.is_admin
      ) {
        throw new MerginProvisioningError(
          "manifest omits or conflicts with a managed Mergin CE account",
        );
      }
    }
    const declarationsByName = new Map(
      manifest.projects.map((project) => [project.projectName, project]),
    );
    const liveProjects = this.#liveAuditProjects(snapshot);
    for (const project of liveProjects) {
      const declaration = declarationsByName.get(project.name);
      if (
        declaration === undefined ||
        project.creator_id !== operator.upstreamUserId ||
        project.creator_username !== operator.username ||
        project.public
      ) {
        throw new MerginProvisioningError(
          "manifest omits or conflicts with a Mergin CE workspace project",
        );
      }
    }
    const projectsById = new Map(liveProjects.map((project) => [project.upstream_project_id, project]));
    for (const acl of snapshot.directAcls) {
      const project = projectsById.get(acl.upstream_project_id);
      const declaration = project === undefined
        ? undefined
        : declarationsByName.get(project.name);
      if (project === undefined || declaration === undefined) {
        throw new MerginProvisioningError(
          "Mergin CE contains direct project access outside the complete manifest",
        );
      }
      if (acl.upstream_user_id === operator.upstreamUserId) {
        throw new MerginProvisioningError(
          "Mergin CE operator authority must remain workspace-inherited",
        );
      }
      const membership = declaration.memberships.find(
        (candidate) => merginUsernameForUser(candidate.topomareUserId) === acl.username,
      );
      if (
        membership === undefined ||
        acl.direct_project_role !== membership.role ||
        acl.user_is_admin
      ) {
        throw new MerginProvisioningError(
          "Mergin CE contains an undeclared or conflicting direct project ACL",
        );
      }
    }
  }

  #assertAuditInventoryExact(
    manifest: MerginProvisioningManifest,
    operator: PreparedMerginOperator,
    identities: ReadonlyMap<string, UpstreamAccountIdentity>,
    projects: ReadonlyMap<string, UpstreamProjectIdentity>,
    snapshot: MerginCeAuditSnapshot,
  ): void {
    this.#assertAuditInventoryPreflight(manifest, operator, snapshot);
    if (snapshot.allAccounts.length !== manifest.accounts.length + 1) {
      throw new MerginProvisioningError("complete Mergin CE account set is not exact");
    }
    if (snapshot.managedAccounts.length !== manifest.accounts.length) {
      throw new MerginProvisioningError("managed Mergin CE account set is not exact");
    }
    for (const account of manifest.accounts) {
      const identity = this.#requiredAccount(identities, account.topomareUserId);
      const matches = snapshot.managedAccounts.filter(
        (candidate) => candidate.username === identity.username,
      );
      if (
        matches.length !== 1 ||
        matches[0]?.upstream_user_id !== identity.upstreamUserId ||
        matches[0]?.email !== identity.email ||
        matches[0]?.active !== (account.state === "active") ||
        matches[0]?.is_admin
      ) {
        throw new MerginProvisioningError("managed Mergin CE account identity set is not exact");
      }
    }
    const liveProjects = this.#liveAuditProjects(snapshot);
    if (liveProjects.length !== manifest.projects.length) {
      throw new MerginProvisioningError("Mergin CE workspace project set is not exact");
    }
    const expectedAcls = new Set<string>();
    for (const project of manifest.projects) {
      const identity = this.#requiredProject(projects, project.localProjectId);
      const matches = liveProjects.filter((candidate) => candidate.name === project.projectName);
      if (
        matches.length !== 1 ||
        matches[0]?.upstream_project_id !== identity.upstreamProjectId ||
        matches[0]?.creator_id !== operator.upstreamUserId ||
        matches[0]?.creator_username !== operator.username ||
        matches[0]?.public
      ) {
        throw new MerginProvisioningError("Mergin CE workspace project identity set is not exact");
      }
      for (const membership of project.memberships.filter(
        (candidate) => candidate.state === "active",
      )) {
        const account = this.#requiredAccount(identities, membership.topomareUserId);
        expectedAcls.add(
          `${identity.upstreamProjectId}:${account.upstreamUserId}:${membership.role}`,
        );
      }
    }
    const actualAcls = new Set(
      snapshot.directAcls.map(
        (acl) =>
          `${acl.upstream_project_id}:${acl.upstream_user_id}:${acl.direct_project_role}`,
      ),
    );
    if (
      actualAcls.size !== expectedAcls.size ||
      [...expectedAcls].some((acl) => !actualAcls.has(acl))
    ) {
      throw new MerginProvisioningError(
        "Mergin CE direct ACL set, including inactive accounts, is not exact",
      );
    }
  }

  async #listProjectMembersIncludingInactive(
    upstreamProjectId: string,
  ): Promise<MerginProjectMember[]> {
    const snapshot = await this.auditInventory.readSnapshot();
    const projects = snapshot.projects.filter(
      (project) => project.upstream_project_id === upstreamProjectId,
    );
    if (
      projects.length !== 1 ||
      projects[0]?.removed ||
      !projects[0]?.storage_present
    ) {
      throw new MerginProvisioningError(
        "Mergin CE audit inventory cannot resolve the exact live project",
      );
    }
    const auditAcls = snapshot.directAcls.filter(
      (acl) => acl.upstream_project_id === upstreamProjectId,
    );
    const auditByUserId = new Map(auditAcls.map((acl) => [acl.upstream_user_id, acl]));
    if (auditByUserId.size !== auditAcls.length) {
      throw new MerginProvisioningError("Mergin CE audit inventory contains duplicate ACLs");
    }
    const httpMembers = await this.transport.listProjectMembers(upstreamProjectId);
    for (const member of httpMembers.filter((candidate) => candidate.project_role !== null)) {
      const acl = auditByUserId.get(member.id);
      if (
        acl === undefined ||
        acl.username !== member.username ||
        acl.email !== member.email ||
        acl.direct_project_role !== member.project_role ||
        acl.direct_project_role !== member.role ||
        member.workspace_role !== (acl.user_is_admin ? "owner" : "guest") ||
        !acl.user_active
      ) {
        throw new MerginProvisioningError(
          "Mergin CE HTTP collaborator identity conflicts with read-only ACL evidence",
        );
      }
    }
    for (const acl of auditAcls.filter((candidate) => candidate.user_active)) {
      if (!httpMembers.some((member) => member.id === acl.upstream_user_id)) {
        throw new MerginProvisioningError(
          "Mergin CE active direct ACL is absent from the HTTP identity cross-check",
        );
      }
    }
    const inherited = httpMembers.filter((member) => member.project_role === null);
    return [
      ...auditAcls.map((acl) => ({
        id: acl.upstream_user_id,
        username: acl.username,
        email: acl.email,
        workspace_role: acl.user_is_admin ? "owner" as const : "guest" as const,
        project_role: acl.direct_project_role,
        role: acl.direct_project_role,
      })),
      ...inherited,
    ];
  }

  async #prepareProvisioningLedger(
    manifest: MerginProvisioningManifest,
    operator: PreparedMerginOperator,
    actions: string[],
  ): Promise<ProvisioningLedgerContext> {
    const manifestSha256 = merginProvisioningManifestSha256(manifest);
    const manifestIntent = merginProvisioningManifestIntent(manifest);
    const planned = this.#buildProvisioningOperations(manifest, operator, actions);
    const retirementOnly = this.#isAllRetirementManifest(manifest);
    const client = await this.pool.connect();
    let transactionOpen = false;
    try {
      await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
      transactionOpen = true;
      const begun = await client.query<{ run_id: string | number }>(
        `SELECT rockdev.begin_mergin_provisioning_run(
           $1::text, $2::jsonb, $3::text, $4::text, $5::integer, $6::boolean,
           $7::uuid
         ) AS run_id`,
        [
          manifest.providerNamespace,
          manifestIntent,
          manifest.workspaceName,
          manifest.merginOrigin,
          planned.length,
          retirementOnly,
          manifest.operatorTopomareUserId,
        ],
      );
      const runId = Number(begun.rows[0]?.run_id);
      let runStatus = "PLANNED";
      const expectedOperationCount = planned.length;
      if (begun.rows.length !== 1 || !Number.isSafeInteger(runId) || runId <= 0) {
        throw new MerginProvisioningError("Mergin provisioning run planning failed");
      }

      if (runStatus === "PLANNED") {
        for (const operation of planned) {
          await client.query(
            `SELECT rockdev.plan_mergin_provisioning_operation(
               $1::bigint, $2::text, $3::text, $4::jsonb, $5::uuid
             ) AS operation_id`,
            [
              runId,
              operation.key,
              operation.type,
              operation.intent,
              manifest.operatorTopomareUserId,
            ],
          );
        }
        await client.query(
          "SELECT rockdev.seal_mergin_provisioning_run($1::bigint, $2::uuid)",
          [runId, manifest.operatorTopomareUserId],
        );
        runStatus = "SEALED";
      }
      const operationRows = await client.query<{
        id: string | number;
        operation_key: string;
        operation_type: ProvisioningOperationType;
        intent: Record<string, unknown>;
        status: ProvisioningOperationIdentity["status"];
        outcome: ProvisioningOperationIdentity["outcome"];
        ce_evidence: Record<string, unknown> | null;
        compensated_ce_evidence: Record<string, unknown> | null;
      }>(
        `SELECT id, operation_key, operation_type, intent, status, outcome,
                ce_evidence, compensated_ce_evidence
         FROM rockdev.mergin_provisioning_operations
         WHERE run_id = $1::bigint
         ORDER BY operation_key`,
        [runId],
      );
      if (operationRows.rows.length !== expectedOperationCount) {
        throw new MerginProvisioningError("Mergin provisioning operation set is incomplete");
      }
      const operations = new Map<string, ProvisioningOperationIdentity>();
      for (const row of operationRows.rows) {
        const id = Number(row.id);
        if (
          !Number.isSafeInteger(id) ||
          id <= 0 ||
          operations.has(row.operation_key) ||
          !["PLANNED", "CE_VERIFIED", "DB_FINALIZED"].includes(row.status) ||
          !["ACCOUNT_CREATE", "ACCOUNT_DISABLE", "PROJECT_CREATE", "MEMBERSHIP_GRANT", "MEMBERSHIP_REVOKE"].includes(row.operation_type)
        ) {
          throw new MerginProvisioningError("Mergin provisioning operation identity is invalid");
        }
        operations.set(row.operation_key, {
          id,
          key: row.operation_key,
          type: row.operation_type,
          intent: row.intent,
          status: row.status,
          outcome: row.outcome,
          ceEvidence: row.ce_evidence,
          compensatedCeEvidence: row.compensated_ce_evidence,
        });
      }
      if (runStatus !== "DB_FINALIZED") {
        if (planned.length !== operations.size) {
          throw new MerginProvisioningError("active Mergin provisioning intent set changed");
        }
        for (const operation of planned) {
          const stored = operations.get(operation.key);
          if (
            stored?.type !== operation.type ||
            canonicalJson(stored.intent) !== canonicalJson(operation.intent)
          ) {
            throw new MerginProvisioningError("active Mergin provisioning intent conflicts");
          }
        }
      }
      await client.query("COMMIT");
      transactionOpen = false;
      return { runId, manifestSha256, operations };
    } catch (error) {
      if (transactionOpen) await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  #buildProvisioningOperations(
    manifest: MerginProvisioningManifest,
    operator: PreparedMerginOperator,
    actions: string[],
  ): PlannedProvisioningOperation[] {
    const actionSet = new Set(actions);
    const operations: PlannedProvisioningOperation[] = [];
    for (const account of manifest.accounts) {
      const username = merginUsernameForUser(account.topomareUserId);
      if (
        actionSet.has(`upstream.account.create:${account.topomareUserId}`) ||
        actionSet.has(`database.account.project:${account.topomareUserId}`)
      ) {
        operations.push({
          key: `account:create:${account.topomareUserId}`,
          type: "ACCOUNT_CREATE",
          intent: {
            schemaVersion: 1,
            providerNamespace: manifest.providerNamespace,
            topomareUserId: account.topomareUserId,
            merginUsername: username,
            email: merginEmailForUser(account.topomareUserId),
            credentialSecretRef: account.credentialSecretRef,
            desiredState: "active",
            compensationReason: "Central authorization changed before account projection",
          },
        });
      }
      if (
        actionSet.has(`upstream.account.disable:${account.topomareUserId}`) ||
        actionSet.has(`database.account.disable:${account.topomareUserId}`)
      ) {
        operations.push({
          key: `account:disable:${account.topomareUserId}`,
          type: "ACCOUNT_DISABLE",
          intent: {
            schemaVersion: 1,
            providerNamespace: manifest.providerNamespace,
            topomareUserId: account.topomareUserId,
            merginUsername: username,
            reason: account.disableReason,
          },
        });
      }
    }
    for (const project of manifest.projects) {
      if (
        actionSet.has(`upstream.project.create:${project.localProjectId}`) ||
        actionSet.has(`database.project.register:${project.localProjectId}`)
      ) {
        operations.push({
          key: `project:create:${project.localProjectId}`,
          type: "PROJECT_CREATE",
          intent: {
            schemaVersion: 1,
            providerNamespace: manifest.providerNamespace,
            localProjectId: project.localProjectId,
            projectPath: `${manifest.workspaceName}/${project.projectName}`,
            fieldSchemaVersion: project.fieldSchemaVersion,
            creatorUpstreamUserId: operator.upstreamUserId,
            desiredState: "active",
            compensationReason: "Provisioning authority changed before project registration",
          },
        });
      }
      for (const membership of project.memberships) {
        const grantKey = `membership:grant:${project.localProjectId}:${membership.topomareUserId}`;
        if (
          actionSet.has(`upstream.membership.grant:${project.localProjectId}:${membership.topomareUserId}`) ||
          actionSet.has(`database.membership.grant:${project.localProjectId}:${membership.topomareUserId}`)
        ) {
          operations.push({
            key: grantKey,
            type: "MEMBERSHIP_GRANT",
            intent: {
              schemaVersion: 1,
              providerNamespace: manifest.providerNamespace,
              localProjectId: project.localProjectId,
              topomareUserId: membership.topomareUserId,
              merginUsername: merginUsernameForUser(membership.topomareUserId),
              role: membership.role,
              compensationReason: "Central authorization changed before membership projection",
              retireAccountOnCompensation: true,
            },
          });
        }
        if (
          actionSet.has(`upstream.membership.revoke:${project.localProjectId}:${membership.topomareUserId}`) ||
          actionSet.has(`database.membership.revoke:${project.localProjectId}:${membership.topomareUserId}`)
        ) {
          operations.push({
            key: `membership:revoke:${project.localProjectId}:${membership.topomareUserId}`,
            type: "MEMBERSHIP_REVOKE",
            intent: {
              schemaVersion: 1,
              providerNamespace: manifest.providerNamespace,
              localProjectId: project.localProjectId,
              topomareUserId: membership.topomareUserId,
              merginUsername: merginUsernameForUser(membership.topomareUserId),
              role: membership.role,
              reason: membership.revokeReason,
            },
          });
        }
      }
    }
    return operations.sort((left, right) => left.key.localeCompare(right.key));
  }

  #isAllRetirementManifest(manifest: MerginProvisioningManifest): boolean {
    return manifest.accounts.every((account) => account.state === "disabled") &&
      manifest.projects.every(
        (project) => project.state === "disabled" &&
          project.memberships.every((membership) => membership.state === "revoked"),
      );
  }

  #requiredLedgerOperation(
    ledger: ProvisioningLedgerContext,
    key: string,
    type: ProvisioningOperationType,
  ): ProvisioningOperationIdentity {
    const operation = ledger.operations.get(key);
    if (operation === undefined || operation.type !== type) {
      throw new MerginProvisioningError(`Mergin provisioning intent is missing for ${key}`);
    }
    return operation;
  }

  async #verifyLedgerOperation(
    manifest: MerginProvisioningManifest,
    operation: ProvisioningOperationIdentity,
    outcome: "APPLIED" | "COMPENSATED",
    evidence: Record<string, unknown>,
  ): Promise<void> {
    await this.pool.query(
      `SELECT rockdev.verify_mergin_provisioning_operation(
         $1::bigint, $2::text, $3::jsonb, $4::uuid
       ) AS operation_id`,
      [operation.id, outcome, evidence, manifest.operatorTopomareUserId],
    );
    operation.status = operation.status === "DB_FINALIZED" ? "DB_FINALIZED" : "CE_VERIFIED";
    if (operation.outcome === "APPLIED" && outcome === "COMPENSATED") {
      operation.compensatedCeEvidence = evidence;
    } else if (operation.ceEvidence === null) {
      operation.ceEvidence = evidence;
    }
    operation.outcome = outcome;
  }

  async #verifyLedgerRun(
    manifest: MerginProvisioningManifest,
    ledger: ProvisioningLedgerContext,
  ): Promise<void> {
    const unresolved = [...ledger.operations.values()].filter(
      (operation) => operation.status !== "CE_VERIFIED" && operation.status !== "DB_FINALIZED",
    );
    if (unresolved.length > 0) {
      throw new MerginProvisioningError(
        "Mergin provisioning run cannot be verified with unresolved CE operations",
      );
    }
    await this.pool.query(
      "SELECT rockdev.verify_mergin_provisioning_run($1::bigint, $2::uuid)",
      [ledger.runId, manifest.operatorTopomareUserId],
    );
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

  async #assertOperatorTopomareAuthorization(
    manifest: MerginProvisioningManifest,
  ): Promise<void> {
    const application = await this.pool.query<{ enabled: boolean }>(
      "SELECT enabled FROM iam.applications WHERE key = 'rockdev'",
    );
    const enabled = application.rows.length === 1 ? application.rows[0]?.enabled : undefined;
    if (typeof enabled !== "boolean") {
      throw new MerginProvisioningError("Rockdev application authority is unavailable");
    }
    if (enabled) {
      await this.pool.query(
        "SELECT rockdev.require_mergin_provisioning_admin($1::uuid)",
        [manifest.operatorTopomareUserId],
      );
      return;
    }
    const allRetirement =
      manifest.accounts.every((account) => account.state === "disabled") &&
      manifest.projects.every(
        (project) =>
          project.state === "disabled" &&
          project.memberships.every((membership) => membership.state === "revoked"),
      );
    if (!allRetirement) {
      throw new MerginProvisioningError(
        "a disabled Rockdev application permits only an all-retirement manifest",
      );
    }
    await this.pool.query(
      "SELECT rockdev.require_mergin_retirement_admin($1::uuid)",
      [manifest.operatorTopomareUserId],
    );
  }

  async #assertDatabaseManifestCompatibility(
    manifest: MerginProvisioningManifest,
  ): Promise<void> {
    await this.#assertDatabaseDeclarationSets(manifest);
    const userRows = await this.pool.query<{
      id: string;
      status: string;
      can_launch: boolean;
      can_view: boolean;
    }>(
      `SELECT id::text, status::text,
              iam.has_effective_global_permission(id, 'rockdev', 'app.launch') AS can_launch,
              iam.has_effective_global_permission(id, 'rockdev', 'rockdev.view') AS can_view
       FROM iam.users
       WHERE id = ANY($1::uuid[])
       ORDER BY id::text`,
      [manifest.accounts.map((account) => account.topomareUserId)],
    );
    const usersById = new Map(userRows.rows.map((row) => [row.id, row]));
    if (usersById.size !== manifest.accounts.length) {
      throw new MerginProvisioningError(
        "every declared Mergin account must reference an existing Topomare user",
      );
    }
    for (const account of manifest.accounts) {
      const user = usersById.get(account.topomareUserId);
      if (
        account.state === "active" &&
        (user?.status !== "ACTIVE" || !user.can_launch || !user.can_view)
      ) {
        throw new MerginProvisioningError(
          "active Mergin accounts require active Topomare users with effective Rockdev launch and view access before CE provisioning",
        );
      }
    }
    const accountRows = new Map<string, AccountDatabaseRow>();
    for (const account of manifest.accounts) {
      const row = await this.#readAccountDatabase(account.topomareUserId);
      if (row === null) {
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
      if (row !== null) {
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
