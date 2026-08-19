import {
  NonEmptyIdentifierSchema,
  UuidSchema,
} from "@topomare/contracts";
import { z } from "zod";
import type { DatabasePool } from "../database.js";

const MerginProjectPathSchema = z
  .string()
  .min(3)
  .max(500)
  .refine(
    (path) => {
      const segments = path.split("/");
      return (
        segments.length === 2 &&
        segments.every(
          (segment) =>
            segment.length >= 1 &&
            segment.length <= 255 &&
            segment === segment.trim() &&
            segment !== "." &&
            segment !== ".." &&
            !segment.includes("\\") &&
            !/[\u0000-\u001f\u007f]/u.test(segment),
        )
      );
    },
    "expected an exact namespace/project_name Mergin path",
  );

export const MerginProjectRegistrationRequestSchema = z
  .object({
    projectId: NonEmptyIdentifierSchema,
    providerNamespace: NonEmptyIdentifierSchema,
    upstreamProjectId: UuidSchema,
    projectPath: MerginProjectPathSchema,
    fieldSchemaVersion: NonEmptyIdentifierSchema,
    registrarUserId: UuidSchema,
    provisioningOperationId: z.number().int().positive().safe(),
    // A project is registered disabled. Provisioning activates it only after
    // the exact account and membership projections have been committed.
    enabled: z.literal(false),
  })
  .strict();
export type MerginProjectRegistrationRequest = z.infer<
  typeof MerginProjectRegistrationRequestSchema
>;

export const MerginProjectRegistrationResultSchema = z
  .object({ projectId: NonEmptyIdentifierSchema })
  .strict();
export type MerginProjectRegistrationResult = z.infer<
  typeof MerginProjectRegistrationResultSchema
>;

const RegistrationRowSchema = z
  .object({ project_id: NonEmptyIdentifierSchema })
  .strict();
const RegistrationRowsSchema = z.tuple([RegistrationRowSchema]);

export class MerginProjectRegistrationService {
  constructor(private readonly pool: Pick<DatabasePool, "query">) {}

  async register(input: unknown): Promise<MerginProjectRegistrationResult> {
    const request = MerginProjectRegistrationRequestSchema.parse(input);
    const result = await this.pool.query<{ project_id: string }>(
      `
        SELECT rockdev.register_mergin_project(
          $1::text,
          $2::text,
          $3::uuid,
          $4::text,
          $5::text,
          $6::uuid,
          $7::bigint,
          $8::boolean
        ) AS project_id
      `,
      [
        request.projectId,
        request.providerNamespace,
        request.upstreamProjectId,
        request.projectPath,
        request.fieldSchemaVersion,
        request.registrarUserId,
        request.provisioningOperationId,
        request.enabled,
      ],
    );
    const [row] = RegistrationRowsSchema.parse(result.rows);
    return MerginProjectRegistrationResultSchema.parse({ projectId: row.project_id });
  }
}
