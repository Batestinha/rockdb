import {
  NonEmptyIdentifierSchema,
  PiwigoActiveUsersFilterRequestV1Schema,
  PiwigoActiveUsersFilterResponseV1Schema,
  UuidSchema,
  type PiwigoActiveUsersFilterRequestV1,
  type PiwigoActiveUsersFilterResponseV1,
} from "@topomare/contracts";
import { z } from "zod";
import type { AccessService } from "./access-service.js";
import type { DatabasePool } from "./database.js";

const GALLERY_APPLICATION_KEY = "gallery";
const PIWIGO_SUBJECT_PATTERN = /^[1-9][0-9]*$/u;

const PiwigoActiveUserRowSchema = z
  .object({
    provider_namespace: NonEmptyIdentifierSchema,
    provider_subject: z.string().regex(PIWIGO_SUBJECT_PATTERN),
    user_id: UuidSchema,
    status: z.enum(["UNCLAIMED", "PENDING", "ACTIVE", "SUSPENDED"]),
  })
  .strict();

type ActiveUsersFilterDatabase = Pick<DatabasePool, "query">;
type ActiveUsersAccessEvaluator = Pick<AccessService, "check">;

export type PiwigoActiveUsersFilterErrorCode =
  | "piwigo_namespace_mismatch"
  | "stored_projection_ambiguous"
  | "stored_projection_invalid";

export class PiwigoActiveUsersFilterError extends Error {
  constructor(readonly code: PiwigoActiveUsersFilterErrorCode, message: string) {
    super(message);
    this.name = "PiwigoActiveUsersFilterError";
  }
}

export class PiwigoActiveUsersFilterService {
  readonly #piwigoProviderNamespace: string;

  constructor(
    private readonly database: ActiveUsersFilterDatabase,
    private readonly access: ActiveUsersAccessEvaluator,
    piwigoProviderNamespace: string,
  ) {
    this.#piwigoProviderNamespace = NonEmptyIdentifierSchema.parse(
      piwigoProviderNamespace,
    );
  }

  async filter(
    requestInput: PiwigoActiveUsersFilterRequestV1,
  ): Promise<PiwigoActiveUsersFilterResponseV1> {
    const request = PiwigoActiveUsersFilterRequestV1Schema.parse(requestInput);
    if (request.piwigoProviderNamespace !== this.#piwigoProviderNamespace) {
      throw new PiwigoActiveUsersFilterError(
        "piwigo_namespace_mismatch",
        "The supplied Piwigo provider namespace is not authoritative for this service.",
      );
    }
    if (request.piwigoUserIds.length === 0) {
      return this.response([]);
    }

    const result = await this.database.query(
      `
        SELECT
          links.provider_namespace,
          links.provider_subject::text AS provider_subject,
          links.user_id::text AS user_id,
          users.status::text AS status
        FROM iam.piwigo_user_links AS links
        JOIN iam.users AS users ON users.id = links.user_id
        WHERE links.provider_namespace = $1
          AND links.provider_subject = ANY($2::bigint[])
        ORDER BY links.provider_subject
      `,
      [this.#piwigoProviderNamespace, request.piwigoUserIds],
    );

    if (result.rows.length > request.piwigoUserIds.length) {
      throw new PiwigoActiveUsersFilterError(
        "stored_projection_ambiguous",
        "The stored Piwigo projections are not unique.",
      );
    }

    const requestedIds = new Set(request.piwigoUserIds);
    const seenPiwigoIds = new Set<number>();
    const seenUserIds = new Set<string>();
    const activePiwigoUserIds: number[] = [];
    for (const rowInput of result.rows) {
      const row = PiwigoActiveUserRowSchema.safeParse(rowInput);
      if (!row.success || row.data.provider_namespace !== this.#piwigoProviderNamespace) {
        throw new PiwigoActiveUsersFilterError(
          "stored_projection_invalid",
          "A stored Piwigo projection violates the central integration contract.",
        );
      }
      const piwigoUserId = Number(row.data.provider_subject);
      if (
        !Number.isSafeInteger(piwigoUserId) ||
        piwigoUserId <= 0 ||
        !requestedIds.has(piwigoUserId)
      ) {
        throw new PiwigoActiveUsersFilterError(
          "stored_projection_invalid",
          "A stored Piwigo projection violates the central integration contract.",
        );
      }
      if (seenPiwigoIds.has(piwigoUserId) || seenUserIds.has(row.data.user_id)) {
        throw new PiwigoActiveUsersFilterError(
          "stored_projection_ambiguous",
          "The stored Piwigo projections are not unique.",
        );
      }
      seenPiwigoIds.add(piwigoUserId);
      seenUserIds.add(row.data.user_id);

      if (row.data.status !== "ACTIVE") continue;
      const launch = await this.access.check({
        userId: row.data.user_id,
        applicationKey: GALLERY_APPLICATION_KEY,
        permissionKey: "app.launch",
      });
      if (!launch.allowed) continue;
      const view = await this.access.check({
        userId: row.data.user_id,
        applicationKey: GALLERY_APPLICATION_KEY,
        permissionKey: "gallery.view",
      });
      if (view.allowed) activePiwigoUserIds.push(piwigoUserId);
    }

    activePiwigoUserIds.sort((left, right) => left - right);
    return this.response(activePiwigoUserIds);
  }

  private response(activePiwigoUserIds: number[]): PiwigoActiveUsersFilterResponseV1 {
    return PiwigoActiveUsersFilterResponseV1Schema.parse({
      schemaVersion: 1,
      piwigoProviderNamespace: this.#piwigoProviderNamespace,
      activePiwigoUserIds,
    });
  }
}
