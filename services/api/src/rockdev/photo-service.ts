import { UuidSchema } from "@topomare/contracts";
import type { PoolClient } from "pg";
import { z } from "zod";
import type { DatabasePool } from "../database.js";

const DeletePhotoInputSchema = z
  .object({
    photoId: UuidSchema,
    actorUserId: UuidSchema,
    reason: z.string().trim().min(1).max(2_000),
  })
  .strict();

export interface DeletedPhotoResult {
  photoId: string;
  blobId: string;
  created: boolean;
}

export class RockdevPhotoPolicyError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

interface PhotoRow {
  id: string;
  blob_id: string;
  uploader_user_id: string;
  freeze_state: "AVAILABLE" | "FROZEN";
  deleted_at: Date | null;
}

export class RockdevPhotoService {
  constructor(private readonly pool: DatabasePool) {}

  async deletePhoto(inputValue: {
    photoId: string;
    actorUserId: string;
    reason: string;
  }): Promise<DeletedPhotoResult> {
    const input = DeletePhotoInputSchema.parse(inputValue);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const photoResult = await client.query<PhotoRow>(
        `
          SELECT id, blob_id, uploader_user_id, freeze_state, deleted_at
          FROM rockdev.protected_photos
          WHERE id = $1
          FOR UPDATE
        `,
        [input.photoId],
      );
      const photo = photoResult.rows[0];
      if (!photo) {
        throw new RockdevPhotoPolicyError("photo_not_found", "protected photo was not found");
      }

      const isAdmin = await this.hasPermission(client, input.actorUserId, "rockdev.admin");
      if (!isAdmin) {
        const mayDeleteOwn = await this.hasPermission(
          client,
          input.actorUserId,
          "rockdev.photo.delete-own-unfrozen",
        );
        if (!mayDeleteOwn) {
          throw new RockdevPhotoPolicyError(
            "permission_denied",
            "photo deletion permission is required",
          );
        }
        if (photo.uploader_user_id !== input.actorUserId) {
          throw new RockdevPhotoPolicyError(
            "not_photo_uploader",
            "only the uploader or a Rockdev administrator may delete this photo",
          );
        }
        if (photo.freeze_state === "FROZEN") {
          throw new RockdevPhotoPolicyError(
            "photo_frozen",
            "only a Rockdev administrator may delete a photo after topo work begins",
          );
        }
      }

      if (photo.deleted_at) {
        await client.query("COMMIT");
        return { photoId: photo.id, blobId: photo.blob_id, created: false };
      }

      await client.query(
        `
          UPDATE rockdev.protected_photos
          SET deleted_at = clock_timestamp(), deleted_by = $2, deletion_reason = $3
          WHERE id = $1
        `,
        [photo.id, input.actorUserId, input.reason],
      );
      await client.query(
        `
          INSERT INTO audit.events (actor_user_id, action, target_type, target_id, detail)
          VALUES ($1, 'rockdev.photo.deleted', 'rockdev.protected_photo', $2, $3::jsonb)
        `,
        [
          input.actorUserId,
          photo.id,
          JSON.stringify({ blobId: photo.blob_id, reason: input.reason, adminOverride: isAdmin }),
        ],
      );
      await client.query(
        `
          INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
          VALUES ('rockdev.photo.deleted', $1, $2::jsonb)
        `,
        [photo.id, JSON.stringify({ photoId: photo.id, blobId: photo.blob_id })],
      );
      await client.query("COMMIT");
      return { photoId: photo.id, blobId: photo.blob_id, created: true };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  private async hasPermission(
    client: PoolClient,
    userId: string,
    permissionKey: string,
  ): Promise<boolean> {
    const result = await client.query<{ effect: "ALLOW" | "DENY" }>(
      `
        WITH effective_principals AS (
          SELECT users.id
          FROM iam.users AS users
          JOIN iam.applications AS applications ON applications.key = 'rockdev'
          WHERE users.id = $1 AND users.status = 'ACTIVE' AND applications.enabled = true
          UNION
          SELECT memberships.group_id
          FROM iam.group_memberships AS memberships
          JOIN iam.users AS users ON users.id = memberships.user_id
          JOIN iam.applications AS applications ON applications.key = 'rockdev'
          WHERE memberships.user_id = $1
            AND users.status = 'ACTIVE'
            AND applications.enabled = true
        ), effects AS (
          SELECT grants.effect
          FROM iam.role_grants AS grants
          JOIN effective_principals AS principals ON principals.id = grants.principal_id
          JOIN iam.roles AS roles ON roles.id = grants.role_id
          JOIN iam.role_permissions AS permissions ON permissions.role_id = roles.id
          WHERE roles.application_key = 'rockdev'
            AND permissions.permission_key = $2
            AND grants.resource_type IS NULL
            AND (grants.expires_at IS NULL OR grants.expires_at > clock_timestamp())
          UNION ALL
          SELECT overrides.effect
          FROM iam.permission_overrides AS overrides
          JOIN effective_principals AS principals ON principals.id = overrides.principal_id
          WHERE overrides.application_key = 'rockdev'
            AND overrides.permission_key = $2
            AND overrides.resource_type IS NULL
            AND (overrides.expires_at IS NULL OR overrides.expires_at > clock_timestamp())
        )
        SELECT effect FROM effects
      `,
      [userId, permissionKey],
    );
    if (result.rows.some((row) => row.effect === "DENY")) return false;
    return result.rows.some((row) => row.effect === "ALLOW");
  }
}
