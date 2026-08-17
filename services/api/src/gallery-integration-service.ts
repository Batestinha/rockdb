import {
  AccessDecisionSchema,
  NonEmptyIdentifierSchema,
  PiwigoSessionProjectionV1Schema,
  UuidSchema,
  type AccessDecision,
  type GalleryPermission,
  type PiwigoSessionProjectionV1,
} from "@topomare/contracts";
import { z } from "zod";
import type { AccessService } from "./access-service.js";
import type { DatabasePool } from "./database.js";

const GALLERY_APPLICATION_KEY = "gallery";
const PIWIGO_SUBJECT_PATTERN = /^[1-9][0-9]*$/u;

const PiwigoProjectionRowSchema = z
  .object({
    provider_namespace: NonEmptyIdentifierSchema,
    provider_subject: z.string().regex(PIWIGO_SUBJECT_PATTERN),
    display_name: z
      .string()
      .min(1)
      .max(240)
      .refine((value) => value === value.trim()),
    status: z.enum(["UNCLAIMED", "PENDING", "ACTIVE", "SUSPENDED"]),
  })
  .strict();

type GalleryAccessEvaluator = Pick<AccessService, "check">;
type GalleryProjectionDatabase = Pick<DatabasePool, "query">;

export type GalleryIntegrationErrorCode =
  | "account_inactive"
  | "access_denied"
  | "projection_missing"
  | "projection_ambiguous"
  | "projection_invalid";

export class GalleryIntegrationError extends Error {
  constructor(
    readonly code: GalleryIntegrationErrorCode,
    message: string,
    readonly permission?: "app.launch" | GalleryPermission,
    readonly accessReason?: AccessDecision["reason"],
  ) {
    super(message);
    this.name = "GalleryIntegrationError";
  }
}

export class GalleryIntegrationService {
  readonly #providerNamespace: string;

  constructor(
    private readonly database: GalleryProjectionDatabase,
    private readonly access: GalleryAccessEvaluator,
    providerNamespace: string,
  ) {
    this.#providerNamespace = NonEmptyIdentifierSchema.parse(providerNamespace);
  }

  async projectBrowserSession(topomareUserIdInput: string): Promise<PiwigoSessionProjectionV1> {
    const topomareUserId = UuidSchema.parse(topomareUserIdInput);
    await this.requirePermission(topomareUserId, "app.launch");
    await this.requirePermission(topomareUserId, "gallery.view");

    const result = await this.database.query(
      `
        SELECT
          links.provider_namespace,
          links.provider_subject::text AS provider_subject,
          users.display_name,
          users.status::text AS status
        FROM iam.piwigo_user_links AS links
        JOIN iam.users AS users ON users.id = links.user_id
        WHERE links.provider_namespace = $1
          AND links.user_id = $2::uuid
        ORDER BY links.provider_subject
        LIMIT 2
      `,
      [this.#providerNamespace, topomareUserId],
    );
    if (result.rows.length === 0) {
      throw new GalleryIntegrationError(
        "projection_missing",
        "The Topomare user has no Piwigo projection in the configured namespace.",
      );
    }
    if (result.rows.length !== 1) {
      throw new GalleryIntegrationError(
        "projection_ambiguous",
        "The Topomare user has more than one Piwigo projection in the configured namespace.",
      );
    }
    const row = PiwigoProjectionRowSchema.safeParse(result.rows[0]);
    if (!row.success) {
      throw new GalleryIntegrationError(
        "projection_invalid",
        "The stored Piwigo projection violates the central integration contract.",
      );
    }
    if (row.data.status !== "ACTIVE") {
      throw new GalleryIntegrationError(
        "account_inactive",
        "The projected Topomare account is not active.",
      );
    }

    const piwigoUserId = Number(row.data.provider_subject);
    if (!Number.isSafeInteger(piwigoUserId) || piwigoUserId <= 0) {
      throw new GalleryIntegrationError(
        "projection_invalid",
        "The stored Piwigo projection violates the central integration contract.",
      );
    }
    const [upload, admin] = await Promise.all([
      this.permissionAllowed(topomareUserId, "gallery.upload"),
      this.permissionAllowed(topomareUserId, "gallery.admin"),
    ]);

    return PiwigoSessionProjectionV1Schema.parse({
      schemaVersion: 1,
      topomareUserId,
      displayName: row.data.display_name,
      piwigoProviderNamespace: row.data.provider_namespace,
      piwigoUserId,
      accountStatus: "ACTIVE",
      permissions: {
        launch: true,
        view: true,
        upload,
        admin,
      },
    });
  }

  private async requirePermission(
    topomareUserId: string,
    permission: "app.launch" | GalleryPermission,
  ): Promise<void> {
    const decision = await this.access.check({
      userId: topomareUserId,
      applicationKey: GALLERY_APPLICATION_KEY,
      permissionKey: permission,
    });
    if (!decision.allowed) {
      throw new GalleryIntegrationError(
        decision.reason === "ACCOUNT_INACTIVE" ? "account_inactive" : "access_denied",
        "The Topomare user lacks required Gallery access.",
        permission,
        decision.reason,
      );
    }
  }

  private async permissionAllowed(
    topomareUserId: string,
    permission: GalleryPermission,
  ): Promise<boolean> {
    const decision = AccessDecisionSchema.parse(await this.access.check({
      userId: topomareUserId,
      applicationKey: GALLERY_APPLICATION_KEY,
      permissionKey: permission,
    }));
    return decision.allowed;
  }
}
