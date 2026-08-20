import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { NonEmptyIdentifierSchema } from "@topomare/contracts";
import { z } from "zod";

const MAX_SECRET_BYTES = 16 * 1024;

const WorkerEnvironmentSchema = z
  .object({
    TOPOMARE_MERGIN_WORKER_DATABASE_URL_FILE: z.string().min(1),
    TOPOMARE_MERGIN_ORIGIN: z.literal("http://mergin-server:5000"),
    TOPOMARE_MERGIN_PROVIDER_NAMESPACE: NonEmptyIdentifierSchema,
    TOPOMARE_MERGIN_READER_CREDENTIAL_FILE: z.string().min(1),
    TOPOMARE_MERGIN_WORKER_INSTANCE_ID: z
      .string()
      .regex(/^[a-z0-9][a-z0-9._-]{0,127}$/u),
    TOPOMARE_MERGIN_POLL_INTERVAL_MS: z.coerce
      .number()
      .int()
      .min(1_000)
      .max(3_600_000)
      .default(30_000),
    TOPOMARE_MERGIN_MAX_PROJECTS_PER_CYCLE: z.coerce
      .number()
      .int()
      .min(1)
      .max(1_000)
      .default(100),
    TOPOMARE_MERGIN_MAX_VERSIONS_PER_PROJECT: z.coerce
      .number()
      .int()
      .min(1)
      .max(1_000)
      .default(25),
    TOPOMARE_MERGIN_FAILURE_BACKOFF_BASE_MS: z.coerce
      .number()
      .int()
      .min(1_000)
      .max(86_400_000)
      .default(30_000),
    TOPOMARE_MERGIN_FAILURE_BACKOFF_MAX_MS: z.coerce
      .number()
      .int()
      .min(1_000)
      .max(86_400_000)
      .default(3_600_000),
    TOPOMARE_MERGIN_REQUEST_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(250)
      .max(60_000)
      .default(10_000),
    TOPOMARE_MERGIN_METADATA_MAX_BYTES: z.coerce
      .number()
      .int()
      .min(256)
      .max(33_554_432)
      .default(8_388_608),
    TOPOMARE_MERGIN_GEOPACKAGE_MAX_BYTES: z.coerce
      .number()
      .int()
      .min(256)
      .max(33_554_432)
      .default(33_554_432),
    TOPOMARE_MERGIN_NATIVE_CHANGESET_MAX_BYTES: z.coerce
      .number()
      .int()
      .min(256)
      .max(33_554_432)
      .default(16_777_216),
    TOPOMARE_MERGIN_MAX_FEATURE_ROWS: z.coerce
      .number()
      .int()
      .min(1)
      .max(10_000)
      .default(10_000),
    TOPOMARE_MERGIN_EXTRACT_TEMPORARY_DIRECTORY: z
      .string()
      .min(1)
      .refine(isAbsolute, "extract temporary directory must be absolute")
      .default("/tmp"),
  })
  .strict();

const ReaderCredentialSchema = z
  .object({
    login: z.string().min(1).max(255),
    password: z.string().min(1).max(4096),
  })
  .strict();

export interface MerginIntakeWorkerConfig {
  databaseUrl: string;
  merginOrigin: string;
  providerNamespace: string;
  readCredential: () => Promise<{ login: string; password: string }>;
  workerInstanceId: string;
  pollIntervalMs: number;
  maxProjectsPerCycle: number;
  maxVersionsPerProject: number;
  failureBackoffBaseMs: number;
  failureBackoffMaxMs: number;
  requestTimeoutMs: number;
  metadataMaxBytes: number;
  geoPackageMaxBytes: number;
  nativeChangesetMaxBytes: number;
  maxFeatureRows: number;
  temporaryDirectory: string;
}

export async function loadMerginIntakeWorkerConfig(
  environment: NodeJS.ProcessEnv = process.env,
): Promise<MerginIntakeWorkerConfig> {
  const parsed = WorkerEnvironmentSchema.parse({
    TOPOMARE_MERGIN_WORKER_DATABASE_URL_FILE:
      environment.TOPOMARE_MERGIN_WORKER_DATABASE_URL_FILE,
    TOPOMARE_MERGIN_ORIGIN: environment.TOPOMARE_MERGIN_ORIGIN,
    TOPOMARE_MERGIN_PROVIDER_NAMESPACE: environment.TOPOMARE_MERGIN_PROVIDER_NAMESPACE,
    TOPOMARE_MERGIN_READER_CREDENTIAL_FILE:
      environment.TOPOMARE_MERGIN_READER_CREDENTIAL_FILE,
    TOPOMARE_MERGIN_WORKER_INSTANCE_ID: environment.TOPOMARE_MERGIN_WORKER_INSTANCE_ID,
    TOPOMARE_MERGIN_POLL_INTERVAL_MS: environment.TOPOMARE_MERGIN_POLL_INTERVAL_MS,
    TOPOMARE_MERGIN_MAX_PROJECTS_PER_CYCLE:
      environment.TOPOMARE_MERGIN_MAX_PROJECTS_PER_CYCLE,
    TOPOMARE_MERGIN_MAX_VERSIONS_PER_PROJECT:
      environment.TOPOMARE_MERGIN_MAX_VERSIONS_PER_PROJECT,
    TOPOMARE_MERGIN_FAILURE_BACKOFF_BASE_MS:
      environment.TOPOMARE_MERGIN_FAILURE_BACKOFF_BASE_MS,
    TOPOMARE_MERGIN_FAILURE_BACKOFF_MAX_MS:
      environment.TOPOMARE_MERGIN_FAILURE_BACKOFF_MAX_MS,
    TOPOMARE_MERGIN_REQUEST_TIMEOUT_MS: environment.TOPOMARE_MERGIN_REQUEST_TIMEOUT_MS,
    TOPOMARE_MERGIN_METADATA_MAX_BYTES: environment.TOPOMARE_MERGIN_METADATA_MAX_BYTES,
    TOPOMARE_MERGIN_GEOPACKAGE_MAX_BYTES:
      environment.TOPOMARE_MERGIN_GEOPACKAGE_MAX_BYTES,
    TOPOMARE_MERGIN_NATIVE_CHANGESET_MAX_BYTES:
      environment.TOPOMARE_MERGIN_NATIVE_CHANGESET_MAX_BYTES,
    TOPOMARE_MERGIN_MAX_FEATURE_ROWS: environment.TOPOMARE_MERGIN_MAX_FEATURE_ROWS,
    TOPOMARE_MERGIN_EXTRACT_TEMPORARY_DIRECTORY:
      environment.TOPOMARE_MERGIN_EXTRACT_TEMPORARY_DIRECTORY,
  });
  if (
    parsed.TOPOMARE_MERGIN_FAILURE_BACKOFF_BASE_MS >
    parsed.TOPOMARE_MERGIN_FAILURE_BACKOFF_MAX_MS
  ) {
    throw new Error("Mergin failure backoff base cannot exceed the maximum");
  }

  const databaseUrl = await readBoundedSecret(
    parsed.TOPOMARE_MERGIN_WORKER_DATABASE_URL_FILE,
  );
  const database = new URL(databaseUrl);
  if (
    database.protocol !== "postgresql:" ||
    database.username !== "topomare_mergin_worker" ||
    !database.password ||
    database.hostname !== "database" ||
    database.port !== "5432" ||
    database.pathname !== "/topomare" ||
    database.search ||
    database.hash
  ) {
    throw new Error(
      "Mergin worker database URL must use only the dedicated topomare_mergin_worker login",
    );
  }

  return {
    databaseUrl,
    merginOrigin: parsed.TOPOMARE_MERGIN_ORIGIN,
    providerNamespace: parsed.TOPOMARE_MERGIN_PROVIDER_NAMESPACE,
    readCredential: async () => {
      const document = await readBoundedSecret(parsed.TOPOMARE_MERGIN_READER_CREDENTIAL_FILE);
      try {
        return ReaderCredentialSchema.parse(JSON.parse(document));
      } catch {
        throw new Error("Mergin reader credential file is invalid");
      }
    },
    workerInstanceId: parsed.TOPOMARE_MERGIN_WORKER_INSTANCE_ID,
    pollIntervalMs: parsed.TOPOMARE_MERGIN_POLL_INTERVAL_MS,
    maxProjectsPerCycle: parsed.TOPOMARE_MERGIN_MAX_PROJECTS_PER_CYCLE,
    maxVersionsPerProject: parsed.TOPOMARE_MERGIN_MAX_VERSIONS_PER_PROJECT,
    failureBackoffBaseMs: parsed.TOPOMARE_MERGIN_FAILURE_BACKOFF_BASE_MS,
    failureBackoffMaxMs: parsed.TOPOMARE_MERGIN_FAILURE_BACKOFF_MAX_MS,
    requestTimeoutMs: parsed.TOPOMARE_MERGIN_REQUEST_TIMEOUT_MS,
    metadataMaxBytes: parsed.TOPOMARE_MERGIN_METADATA_MAX_BYTES,
    geoPackageMaxBytes: parsed.TOPOMARE_MERGIN_GEOPACKAGE_MAX_BYTES,
    nativeChangesetMaxBytes: parsed.TOPOMARE_MERGIN_NATIVE_CHANGESET_MAX_BYTES,
    maxFeatureRows: parsed.TOPOMARE_MERGIN_MAX_FEATURE_ROWS,
    temporaryDirectory: parsed.TOPOMARE_MERGIN_EXTRACT_TEMPORARY_DIRECTORY,
  };
}

async function readBoundedSecret(path: string): Promise<string> {
  const bytes = await readFile(path);
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_SECRET_BYTES) {
    throw new Error("Mergin worker secret file is empty or oversized");
  }
  const value = bytes.toString("utf8").trim();
  if (!value || value.includes("\u0000")) {
    throw new Error("Mergin worker secret file is invalid");
  }
  return value;
}
