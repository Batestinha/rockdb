#!/usr/bin/env node
import { open, readFile, unlink } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { Pool } from "pg";
import { Sha256Schema } from "@topomare/contracts";
import { runIdentityLedgerImport, verifyIdentityLedgerArtifact } from "./identity-ledger-importer.js";
import { parseLedger, signLedger, verifyLedgerSignature } from "./signature.js";

interface ClosablePool {
  connect: Pool["connect"];
  end: Pool["end"];
}

export interface IdentityLedgerCliDependencies {
  createPool(connectionString: string): ClosablePool;
  environment: NodeJS.ProcessEnv;
  writeStdout(message: string): void;
}

const defaultDependencies: IdentityLedgerCliDependencies = {
  createPool: (connectionString) => new Pool({ connectionString }),
  environment: process.env,
  writeStdout: (message) => process.stdout.write(message),
};

export async function runIdentityLedgerCli(
  argv: string[],
  dependencies: IdentityLedgerCliDependencies = defaultDependencies,
): Promise<void> {
  const parsed = parseArgs({
    args: argv,
    allowPositionals: true,
    strict: true,
    options: {
      ledger: { type: "string" },
      "private-key": { type: "string" },
      "public-key": { type: "string" },
      signature: { type: "string" },
      "key-id": { type: "string" },
      expectations: { type: "string" },
      report: { type: "string" },
      "identity-migration-database-url-file": { type: "string" },
      "expected-plan-sha256": { type: "string" },
      "dry-run": { type: "boolean", default: false },
      apply: { type: "boolean", default: false },
    },
  });
  const positionals = parsed.positionals;
  const values = parsed.values as CliValues;
  const command = positionals[0];
  if (command === "sign") {
    await runSign(values, dependencies);
    return;
  }
  if (command === "verify") {
    await runVerify(values, dependencies);
    return;
  }
  if (command === "import") {
    await runImport(values, dependencies);
    return;
  }
  throw new Error(
    "usage: topomare-ledger sign|verify|import; import requires exactly one of --dry-run or --apply",
  );
}

interface CliValues {
  ledger?: string;
  "private-key"?: string;
  "public-key"?: string;
  signature?: string;
  "key-id"?: string;
  expectations?: string;
  report?: string;
  "identity-migration-database-url-file"?: string;
  "expected-plan-sha256"?: string;
  "dry-run": boolean;
  apply: boolean;
}

async function runSign(
  values: CliValues,
  dependencies: IdentityLedgerCliDependencies,
): Promise<void> {
  const ledgerPath = required(values.ledger, "sign requires --ledger");
  const signaturePath = required(values.signature, "sign requires --signature");
  const privateKeyPath = required(values["private-key"], "sign requires --private-key");
  const keyId = required(values["key-id"], "sign requires --key-id");
  const ledger = parseLedger(JSON.parse(await readFile(ledgerPath, "utf8")));
  const privateKey = await readFile(privateKeyPath);
  const detached = signLedger(ledger, privateKey, keyId);
  const output = await open(signaturePath, "wx", 0o600);
  try {
    await output.writeFile(`${JSON.stringify(detached, null, 2)}\n`, "utf8");
    await output.sync();
  } finally {
    await output.close();
  }
  dependencies.writeStdout("identity ledger signature written securely\n");
}

async function runVerify(
  values: CliValues,
  dependencies: IdentityLedgerCliDependencies,
): Promise<void> {
  const ledgerPath = required(values.ledger, "verify requires --ledger");
  const signaturePath = required(values.signature, "verify requires --signature");
  const publicKeyPath = required(values["public-key"], "verify requires --public-key");
  const ledger = parseLedger(JSON.parse(await readFile(ledgerPath, "utf8")));
  const publicKey = await readFile(publicKeyPath);
  const signature = JSON.parse(await readFile(signaturePath, "utf8"));
  verifyLedgerSignature(ledger, signature, publicKey);
  dependencies.writeStdout("identity ledger signature verified\n");
}

async function runImport(
  values: CliValues,
  dependencies: IdentityLedgerCliDependencies,
): Promise<void> {
  if (values["dry-run"] === values.apply) {
    throw new Error("import requires exactly one of --dry-run or --apply");
  }
  if (values["dry-run"] && values["expected-plan-sha256"] !== undefined) {
    throw new Error("--expected-plan-sha256 is forbidden with --dry-run");
  }
  const expectedPlanSha256 = values.apply
    ? Sha256Schema.parse(required(
        values["expected-plan-sha256"],
        "--expected-plan-sha256 is required with --apply",
      ))
    : undefined;
  const ledgerPath = required(values.ledger, "import requires --ledger");
  const signaturePath = required(values.signature, "import requires --signature");
  const publicKeyPath = required(values["public-key"], "import requires --public-key");
  const expectationsPath = required(values.expectations, "import requires --expectations");
  const reportPath = required(values.report, "import requires --report");

  const [ledgerInput, signatureInput, publicKey, expectationsInput] = await Promise.all([
    readJson(ledgerPath),
    readJson(signaturePath),
    readFile(publicKeyPath),
    readJson(expectationsPath),
  ]);
  verifyIdentityLedgerArtifact({
    ledgerInput,
    signatureInput,
    publicKey,
    expectationsInput,
  });

  const databaseUrl = await readDatabaseUrl(
    values["identity-migration-database-url-file"],
    dependencies.environment,
  );
  const reportFile = await open(reportPath, "wx", 0o600);
  let reportWritten = false;
  try {
    const pool = dependencies.createPool(databaseUrl);
    try {
      const report = values["dry-run"]
        ? await runIdentityLedgerImport({
            pool,
            ledgerInput,
            signatureInput,
            publicKey,
            expectationsInput,
            mode: "dry-run",
          })
        : await runIdentityLedgerImport({
            pool,
            ledgerInput,
            signatureInput,
            publicKey,
            expectationsInput,
            mode: "apply",
            expectedPlanSha256: expectedPlanSha256!,
          });
      await reportFile.writeFile(`${JSON.stringify(report, null, 2)}\n`, "utf8");
      await reportFile.sync();
      reportWritten = true;
    } finally {
      await pool.end();
    }
  } finally {
    await reportFile.close();
    if (!reportWritten) {
      await unlink(reportPath).catch(() => undefined);
    }
  }
  dependencies.writeStdout("identity ledger import completed; report written securely\n");
}

async function readJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, "utf8"));
}

async function readDatabaseUrl(
  secretFile: string | undefined,
  environment: NodeJS.ProcessEnv,
): Promise<string> {
  const environmentValue = environment.TOPOMARE_IDENTITY_MIGRATION_DATABASE_URL;
  if (secretFile && environmentValue) {
    throw new Error(
      "choose either TOPOMARE_IDENTITY_MIGRATION_DATABASE_URL or --identity-migration-database-url-file, not both",
    );
  }
  const value = secretFile ? (await readFile(secretFile, "utf8")).trim() : environmentValue;
  if (!value) {
    throw new Error(
      "TOPOMARE_IDENTITY_MIGRATION_DATABASE_URL or --identity-migration-database-url-file is required",
    );
  }
  const parsed = new URL(value);
  if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
    throw new Error("database URL must use the PostgreSQL protocol");
  }
  return value;
}

function required(value: string | undefined, message: string): string {
  if (!value) {
    throw new Error(message);
  }
  return value;
}

const entryPath = process.argv[1];
if (entryPath && import.meta.url === pathToFileURL(entryPath).href) {
  runIdentityLedgerCli(process.argv.slice(2)).catch(() => {
    process.stderr.write("identity-ledger command failed\n");
    process.exitCode = 1;
  });
}
