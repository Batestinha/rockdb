import pg from "pg";
import {
  PostgresCatalogReconciliationDatabase,
  applyReconciliationPlan,
  createReconciliationPlan,
  readDatabaseUrl,
  readReconciliationConfig,
  readReconciliationPlan,
  reconciliationPlanSha256,
  writeNewPlan,
} from "./lib/catalog-media-reconciliation.js";

const { Pool } = pg;
const args = process.argv.slice(2);
const planMode = args.includes("--plan");
const applyMode = args.includes("--apply");
if (planMode === applyMode) usage();

const config = await readReconciliationConfig(absoluteOption("--config"));
const pool = new Pool({
  connectionString: await readDatabaseUrl(config),
  max: 2,
  application_name: "rockdb-catalog-media-reconciliation",
});
const database = new PostgresCatalogReconciliationDatabase(pool);

try {
  if (planMode) {
    if (args.length !== 5) usage();
    const plan = await createReconciliationPlan(config, database, uuidOption("--run-id"));
    await writeNewPlan(config.planFile, plan);
    process.stdout.write(
      `${JSON.stringify({
        status: plan.status,
        runId: plan.runId,
        planSha256: reconciliationPlanSha256(plan),
        quarantineCandidateCount: plan.quarantineCandidates.length,
        planFile: config.planFile,
      })}\n`,
    );
  } else {
    if (args.length !== 5) usage();
    const plan = await readReconciliationPlan(config.planFile);
    const result = await applyReconciliationPlan(
      config,
      database,
      plan,
      digestOption("--plan-sha256"),
    );
    process.stdout.write(
      `${JSON.stringify({ status: "APPLIED", runId: plan.runId, ...result })}\n`,
    );
  }
} finally {
  await pool.end();
}

function option(name: string): string {
  const index = args.indexOf(name);
  const value = index < 0 ? undefined : args[index + 1];
  if (!value || value.startsWith("--")) usage();
  return value;
}

function absoluteOption(name: string): string {
  const value = option(name);
  if (!value.startsWith("/")) usage();
  return value;
}

function uuidOption(name: string): string {
  const value = option(name);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(value)) {
    usage();
  }
  return value;
}

function digestOption(name: string): string {
  const value = option(name);
  if (!/^[a-f0-9]{64}$/u.test(value)) usage();
  return value;
}

function usage(): never {
  throw new Error(
    "Usage: catalog-media-reconciliation.ts --plan --config /absolute/config.json --run-id UUID; " +
      "or --apply --config /absolute/config.json --plan-sha256 SHA256",
  );
}
