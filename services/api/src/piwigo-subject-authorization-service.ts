import {
  NonEmptyIdentifierSchema,
  PiwigoSubjectAuthorizationRequestV1Schema,
  PiwigoSubjectAuthorizationResponseV1Schema,
  UuidSchema,
  type AccessDecision,
  type PiwigoServiceRequiredPermission,
  type PiwigoSubjectAuthorizationRequestV1,
  type PiwigoSubjectAuthorizationResponseV1,
} from "@topomare/contracts";
import { z } from "zod";
import type { AccessService } from "./access-service.js";
import type { DatabasePool } from "./database.js";

const GALLERY_APPLICATION_KEY = "gallery";
const PIWIGO_SUBJECT_PATTERN = /^[1-9][0-9]*$/u;

const WabpIdentityRowSchema = z
  .object({
    user_id: UuidSchema,
    status: z.enum(["UNCLAIMED", "PENDING", "ACTIVE", "SUSPENDED"]),
  })
  .strict();

const PiwigoIdentityRowSchema = z
  .object({
    provider_namespace: NonEmptyIdentifierSchema,
    provider_subject: z.string().regex(PIWIGO_SUBJECT_PATTERN),
    status: z.enum(["UNCLAIMED", "PENDING", "ACTIVE", "SUSPENDED"]),
  })
  .strict();

type SubjectAuthorizationDatabase = Pick<DatabasePool, "query">;
type SubjectAccessEvaluator = Pick<AccessService, "check">;

export type PiwigoSubjectAuthorizationErrorCode =
  | "wabp_namespace_mismatch"
  | "wabp_identity_missing"
  | "wabp_identity_mismatch"
  | "wabp_identity_invalid"
  | "account_inactive"
  | "access_denied"
  | "projection_missing"
  | "projection_ambiguous"
  | "projection_invalid";

export class PiwigoSubjectAuthorizationError extends Error {
  constructor(
    readonly code: PiwigoSubjectAuthorizationErrorCode,
    message: string,
    readonly permission?: "app.launch" | PiwigoServiceRequiredPermission,
    readonly accessReason?: AccessDecision["reason"],
  ) {
    super(message);
    this.name = "PiwigoSubjectAuthorizationError";
  }
}

export class PiwigoSubjectAuthorizationService {
  readonly #wabpProviderNamespace: string;
  readonly #piwigoProviderNamespace: string;

  constructor(
    private readonly database: SubjectAuthorizationDatabase,
    private readonly access: SubjectAccessEvaluator,
    input: { wabpProviderNamespace: string; piwigoProviderNamespace: string },
  ) {
    this.#wabpProviderNamespace = NonEmptyIdentifierSchema.parse(input.wabpProviderNamespace);
    this.#piwigoProviderNamespace = NonEmptyIdentifierSchema.parse(
      input.piwigoProviderNamespace,
    );
  }

  async authorize(
    requestInput: PiwigoSubjectAuthorizationRequestV1,
  ): Promise<PiwigoSubjectAuthorizationResponseV1> {
    const request = PiwigoSubjectAuthorizationRequestV1Schema.parse(requestInput);
    if (request.wabpProviderNamespace !== this.#wabpProviderNamespace) {
      throw new PiwigoSubjectAuthorizationError(
        "wabp_namespace_mismatch",
        "The supplied WABP provider namespace is not authoritative for this service.",
      );
    }

    const wabpResult = await this.database.query(
      `
        SELECT links.user_id::text AS user_id, users.status::text AS status
        FROM iam.wabp_identity_links AS links
        JOIN iam.users AS users ON users.id = links.user_id
        WHERE links.provider_namespace = $1
          AND links.provider_subject = $2
        LIMIT 2
      `,
      [this.#wabpProviderNamespace, request.wabpIdentityId],
    );
    if (wabpResult.rows.length === 0) {
      throw new PiwigoSubjectAuthorizationError(
        "wabp_identity_missing",
        "The WABP identity has no central Topomare projection.",
      );
    }
    if (wabpResult.rows.length !== 1) {
      throw new PiwigoSubjectAuthorizationError(
        "wabp_identity_invalid",
        "The WABP identity projection is not unique.",
      );
    }
    const wabpIdentity = WabpIdentityRowSchema.safeParse(wabpResult.rows[0]);
    if (!wabpIdentity.success) {
      throw new PiwigoSubjectAuthorizationError(
        "wabp_identity_invalid",
        "The WABP identity projection violates the central integration contract.",
      );
    }
    if (wabpIdentity.data.user_id !== request.topomareUserId) {
      throw new PiwigoSubjectAuthorizationError(
        "wabp_identity_mismatch",
        "The WABP identity is not linked to the supplied Topomare user.",
      );
    }
    if (wabpIdentity.data.status !== "ACTIVE") {
      throw new PiwigoSubjectAuthorizationError(
        "account_inactive",
        "The linked Topomare account is not active.",
      );
    }

    await this.requirePermission(request.topomareUserId, "app.launch");
    await this.requirePermission(request.topomareUserId, request.requiredPermission);

    const piwigoResult = await this.database.query(
      `
        SELECT
          links.provider_namespace,
          links.provider_subject::text AS provider_subject,
          users.status::text AS status
        FROM iam.piwigo_user_links AS links
        JOIN iam.users AS users ON users.id = links.user_id
        WHERE links.provider_namespace = $1
          AND links.user_id = $2::uuid
        ORDER BY links.provider_subject
        LIMIT 2
      `,
      [this.#piwigoProviderNamespace, request.topomareUserId],
    );
    if (piwigoResult.rows.length === 0) {
      throw new PiwigoSubjectAuthorizationError(
        "projection_missing",
        "The Topomare user has no Piwigo projection in the configured namespace.",
      );
    }
    if (piwigoResult.rows.length !== 1) {
      throw new PiwigoSubjectAuthorizationError(
        "projection_ambiguous",
        "The Topomare user has more than one Piwigo projection in the configured namespace.",
      );
    }
    const piwigoIdentity = PiwigoIdentityRowSchema.safeParse(piwigoResult.rows[0]);
    if (!piwigoIdentity.success) {
      throw new PiwigoSubjectAuthorizationError(
        "projection_invalid",
        "The stored Piwigo projection violates the central integration contract.",
      );
    }
    if (piwigoIdentity.data.status !== "ACTIVE") {
      throw new PiwigoSubjectAuthorizationError(
        "account_inactive",
        "The projected Topomare account is not active.",
      );
    }
    const piwigoUserId = Number(piwigoIdentity.data.provider_subject);
    if (!Number.isSafeInteger(piwigoUserId) || piwigoUserId <= 0) {
      throw new PiwigoSubjectAuthorizationError(
        "projection_invalid",
        "The stored Piwigo projection violates the central integration contract.",
      );
    }

    return PiwigoSubjectAuthorizationResponseV1Schema.parse({
      schemaVersion: 1,
      topomareUserId: request.topomareUserId,
      wabpProviderNamespace: request.wabpProviderNamespace,
      wabpIdentityId: request.wabpIdentityId,
      piwigoProviderNamespace: piwigoIdentity.data.provider_namespace,
      piwigoUserId,
      requiredPermission: request.requiredPermission,
      authorized: true,
    });
  }

  private async requirePermission(
    topomareUserId: string,
    permission: "app.launch" | PiwigoServiceRequiredPermission,
  ): Promise<void> {
    const decision = await this.access.check({
      userId: topomareUserId,
      applicationKey: GALLERY_APPLICATION_KEY,
      permissionKey: permission,
    });
    if (!decision.allowed) {
      throw new PiwigoSubjectAuthorizationError(
        decision.reason === "ACCOUNT_INACTIVE" ? "account_inactive" : "access_denied",
        "The Topomare user lacks required Gallery access.",
        permission,
        decision.reason,
      );
    }
  }
}
