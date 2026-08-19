import { isAbsolute } from "node:path";
import { createDatabasePool } from "../services/api/src/database.js";
import {
  MerginCe2025_7_3ProvisioningTransport,
  MerginCe2025_7_3AuditDatabaseInventory,
  MerginProvisioningService,
  readMerginProvisioningInputs,
  type MerginProvisioningMode,
} from "./lib/mergin-provisioning.js";

const argumentsProvided = process.argv.slice(2);
const modeArguments = argumentsProvided.filter((argument) =>
  ["--dry-run", "--apply", "--check"].includes(argument),
);
const manifestIndex = argumentsProvided.indexOf("--manifest");
const manifestPath = manifestIndex < 0 ? undefined : argumentsProvided[manifestIndex + 1];
if (
  argumentsProvided.length !== 3 ||
  modeArguments.length !== 1 ||
  manifestIndex < 0 ||
  manifestPath === undefined ||
  !isAbsolute(manifestPath)
) {
  throw new Error(
    "Usage: provision-mergin-accounts-and-projects.ts --manifest /absolute/manifest.json --dry-run|--apply|--check",
  );
}

const mode = modeArguments[0]!.slice(2) as MerginProvisioningMode;
const inputs = await readMerginProvisioningInputs(manifestPath);
const pool = createDatabasePool(inputs.databaseUrl);
const ceAuditPool = createDatabasePool(inputs.ceAuditDatabaseCredential.databaseUrl);
try {
  const transport = new MerginCe2025_7_3ProvisioningTransport({
    merginOrigin: inputs.manifest.merginOrigin,
  });
  const auditInventory = new MerginCe2025_7_3AuditDatabaseInventory(
    ceAuditPool,
    inputs.ceAuditDatabaseCredential,
  );
  const report = await new MerginProvisioningService(pool, transport, auditInventory).run({
    manifest: inputs.manifest,
    operatorCredential: inputs.operatorCredential,
    accountCredentials: inputs.accountCredentials,
    mode,
  });
  process.stdout.write(`${JSON.stringify(report)}\n`);
} finally {
  await Promise.all([pool.end(), ceAuditPool.end()]);
}
