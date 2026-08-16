import { UuidSchema } from "@topomare/contracts";
import { z } from "zod";
import { createDatabasePool } from "../services/api/src/database.js";
import { DrawpileIdentityProvisioningService } from "../services/api/src/drawpile-identity-provisioning-service.js";

const EnvironmentSchema = z
  .object({
    TOPOMARE_DATABASE_URL: z.string().min(1),
    TOPOMARE_DRAWPILE_PROVISIONER_USER_ID: UuidSchema.optional(),
  })
  .passthrough();

const argumentsProvided = process.argv.slice(2);
if (
  argumentsProvided.length !== 1 ||
  !["--dry-run", "--apply", "--check"].includes(argumentsProvided[0] ?? "")
) {
  throw new Error("Usage: provision-drawpile-identities.ts --dry-run|--apply|--check");
}

const mode = argumentsProvided[0] as "--dry-run" | "--apply" | "--check";
const environment = EnvironmentSchema.parse(process.env);
if (mode === "--apply" && !environment.TOPOMARE_DRAWPILE_PROVISIONER_USER_ID) {
  throw new Error("TOPOMARE_DRAWPILE_PROVISIONER_USER_ID is required with --apply");
}

const pool = createDatabasePool(environment.TOPOMARE_DATABASE_URL);
try {
  const service = new DrawpileIdentityProvisioningService(pool);
  const report =
    mode === "--apply"
      ? await service.provisionEligible(environment.TOPOMARE_DRAWPILE_PROVISIONER_USER_ID!)
      : mode === "--check"
        ? await service.assertComplete()
        : await service.inspect();
  process.stdout.write(`${JSON.stringify({ mode, ...report })}\n`);
} finally {
  await pool.end();
}
