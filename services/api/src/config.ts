import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { z } from "zod";

const PostgresUrlSchema = z.string().url().superRefine((value, context) => {
  const url = new URL(value);
  if (
    url.protocol !== "postgresql:" ||
    !url.username ||
    !url.password ||
    !url.hostname ||
    url.pathname === "/" ||
    url.search ||
    url.hash
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "database URL must be one complete PostgreSQL credential",
    });
  }
});

const ServiceOriginSchema = z.string().url().superRefine((value, context) => {
  const url = new URL(value);
  const loopback = ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
  const dockerServiceName = /^[a-z][a-z0-9-]{0,62}$/u.test(url.hostname);
  if (
    value !== url.origin ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" && (loopback || dockerServiceName))
    )
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "service origin must be exact, credential-free HTTPS or private development/container HTTP",
    });
  }
});

const OidcIssuerSchema = z.string().url().superRefine((value, context) => {
  const url = new URL(value);
  const loopback = ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
  const dockerServiceName = /^[a-z][a-z0-9-]{0,62}$/u.test(url.hostname);
  const canonical = url.href.replace(/\/$/u, "");
  if (
    value !== canonical ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" && (loopback || dockerServiceName))
    )
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "OIDC issuer must be a canonical credential-free HTTPS URL or private development URL",
    });
  }
});

const ConfigSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    ROCKDB_DATABASE_URL: PostgresUrlSchema,
    ROCKDB_PUBLISHER_DATABASE_URL: PostgresUrlSchema,
    ROCKDB_HTTP_HOST: z.string().min(1),
    ROCKDB_HTTP_PORT: z.coerce.number().int().min(1).max(65_535),
    ROCKDB_PLATFORM_PROVIDER_ORIGIN: ServiceOriginSchema,
    ROCKDB_PLATFORM_PRIVATE_PROVIDER_ORIGIN: ServiceOriginSchema.optional(),
    ROCKDB_PLATFORM_OIDC_ISSUER: OidcIssuerSchema,
    ROCKDB_PLATFORM_OIDC_AUDIENCE: z.literal("topomare-api"),
    ROCKDB_PLATFORM_PROVIDER_OIDC_CLIENT_ID: z
      .string()
      .regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,254}$/u),
    ROCKDB_PLATFORM_PROVIDER_OIDC_CLIENT_SECRET_FILE: z.string().min(1),
    ROCKDB_ROCKDEV_EVIDENCE_ORIGIN: ServiceOriginSchema,
    ROCKDB_EXPLORER_PROVIDER_ORIGIN: ServiceOriginSchema.optional(),
    ROCKEXPLORER_PROVIDER_ORIGIN:ServiceOriginSchema.optional(),
    ROCKEXPLORER_PROVIDER_TOKEN_FILE:z.string().min(1).optional(),
    ROCKEXPLORER_CLIMBING_ORIGIN:ServiceOriginSchema.optional(),
    ROCKEXPLORER_CLIMBING_TOKEN_FILE:z.string().min(1).optional(),
    ROCKEXPLORER_CLIMBING_CACHE_TOKEN_FILE:z.string().min(1).optional(),
    ROCKEXPLORER_CLIMBING_ROCKINGEST_TOKEN_FILE:z.string().min(1).optional(),
    ROCKEXPLORER_CLIMBING_ROCKDEV_TOKEN_FILE:z.string().min(1).optional(),
    ROCKDB_GEOGRAPHY_PROFILE_FILE:z.string().min(1).optional(),
    ROCKDB_GEOGRAPHY_MAP_ROOT:z.string().min(1).optional(),
    ROCKDB_GEOAPIFY_KEY_FILE:z.string().min(1).optional(),
    ROCKDB_ROCKDEV_EVIDENCE_TOKEN_FILE: z.string().min(1),
    ROCKDB_ROCKINGEST_EVIDENCE_ORIGIN: ServiceOriginSchema.optional(),
    ROCKDB_ROCKINGEST_EVIDENCE_TOKEN_FILE: z.string().min(1).optional(),
    ROCKDB_ENABLE_ROCKINGEST_TOPO: z.enum(["true", "false"]).default("false"),
    ROCKDB_ENABLE_ACCESS_FEATURE: z.enum(["true", "false"]).default("false"),
    ROCKDB_ENABLE_ACCESS_MAP: z.enum(["true", "false"]).default("false"),
    ROCKDB_ENABLE_PLACE_CONTEXT: z.enum(["true", "false"]).default("false"),
    ROCKDB_MEDIA_ORIGIN: ServiceOriginSchema,
    ROCKDB_MEDIA_COPY_TOKEN_FILE: z.string().min(1),
    ROCKDB_PROVIDER_TIMEOUT_MS: z.coerce.number().int().min(250).max(30_000).default(5_000),
    ROCKDB_MEDIA_COPY_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(300_000).default(60_000),
    ROCKDB_REQUIRE_SOURCE_COPY: z.enum(["true","false"]).default("false"),
    ROCKDB_PROJECTION_TOKEN_FILE:z.string().min(1).optional(),
    ROCKDB_REVIEWED_DELIVERY_TOKEN_FILE:z.string().min(1).optional(),
  ROCKDB_APPROVED_DELIVERY_TOKEN_FILE:z.string().min(1).optional(),
    ROCKDB_CATALOG_MEDIA_PROVIDER_TOKEN_FILE:z.string().min(1).optional(),
  })
  .passthrough();

async function readSecret(
  path: string,
  production: boolean,
  allowedValue = /^[A-Za-z0-9._~-]{32,512}$/u,
): Promise<string> {
  if (production && !isAbsolute(path)) {
    throw new Error("production secret files must use absolute paths");
  }
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size < 32 || stat.size > 4_096) {
      throw new Error("secret file must be a bounded regular file");
    }
    if (production && (stat.mode & 0o077) !== 0) {
      throw new Error("production secret file must not be group/world accessible");
    }
    const value = (await handle.readFile("utf8")).trim();
    if (!allowedValue.test(value)) {
      throw new Error("secret file contains an invalid token");
    }
    return value;
  } finally {
    await handle.close();
  }
}

function databaseIdentity(value: string): {
  endpoint: string;
  username: string;
} {
  const url = new URL(value);
  return {
    endpoint: `${url.hostname.toLowerCase()}:${url.port || "5432"}/${decodeURIComponent(url.pathname.slice(1))}`,
    username: decodeURIComponent(url.username),
  };
}

export interface RockdbConfig {
  nodeEnv: "development" | "test" | "production";
  databaseUrl: string;
  publisherDatabaseUrl: string;
  httpHost: string;
  httpPort: number;
  providerTimeoutMs: number;
  requireSourceCopy: boolean;
  approvedDeliveryToken?:string;
  reviewedDeliveryToken?:string;
  /** The climbing owner's credential for RockDB as its CATALOG media provider. */
  catalogMediaProviderToken?:string;
  projectionToken?:string;
  platformProvider: {
    ascentOrigin: string;
    origin: string;
    oidcIssuer: string;
    oidcAudience: "topomare-api";
    oidcClientId: string;
    oidcClientSecret: string;
  };
  rockdevEvidenceProvider: { origin: string; token: string };
  explorerProviderOrigin?:string;
  sharedGeography?:{origin:string;token:string};
  sharedClimbing?:{origin:string;token:string;cacheToken:string};
  climbingSourceTokens?:{rockingest:string;rockdev:string};
  geographyProfileFile?:string;geographyMapRoot?:string;geoapifyKey?:string;
  rockingestEvidenceProvider?: { origin: string; token: string };
  enabledSourceFamilies: Array<"ROCKINGEST_TOPO" | "ACCESS_FEATURE" | "ACCESS_MAP" | "PLACE_CONTEXT">;
  media: { origin: string; token: string; timeoutMs: number };
}

export async function loadConfig(
  environment: NodeJS.ProcessEnv = process.env,
): Promise<RockdbConfig> {
  const parsed = ConfigSchema.parse(environment);
  const production = parsed.NODE_ENV === "production";
  if(Boolean(parsed.ROCKEXPLORER_CLIMBING_ORIGIN)!==Boolean(parsed.ROCKEXPLORER_CLIMBING_TOKEN_FILE))throw Error('Shared climbing requires its own origin and credential');
  if(Boolean(parsed.ROCKEXPLORER_CLIMBING_ORIGIN)!==Boolean(parsed.ROCKEXPLORER_CLIMBING_CACHE_TOKEN_FILE))throw Error('Shared climbing requires its separate read-only cache credential');
  if(parsed.ROCKEXPLORER_CLIMBING_ORIGIN&&new URL(parsed.ROCKEXPLORER_CLIMBING_ORIGIN).protocol!=='https:')throw Error('Shared climbing requires HTTPS');
  if(Boolean(parsed.ROCKEXPLORER_PROVIDER_ORIGIN)!==Boolean(parsed.ROCKEXPLORER_PROVIDER_TOKEN_FILE))throw Error("Shared geography requires its own origin and private credential");
  if(parsed.ROCKEXPLORER_PROVIDER_ORIGIN&&new URL(parsed.ROCKEXPLORER_PROVIDER_ORIGIN).protocol!=="https:")throw Error("Shared geography requires HTTPS");
  const enabledSourceFamilies: RockdbConfig["enabledSourceFamilies"] =
    (["ROCKINGEST_TOPO", "ACCESS_FEATURE", "ACCESS_MAP", "PLACE_CONTEXT"] as const)
      .filter(family => parsed[`ROCKDB_ENABLE_${family}`] === "true");
  if ((parsed.ROCKDB_ROCKINGEST_EVIDENCE_ORIGIN === undefined) !== (parsed.ROCKDB_ROCKINGEST_EVIDENCE_TOKEN_FILE === undefined) ||
      (enabledSourceFamilies.length > 0 && !parsed.ROCKDB_ROCKINGEST_EVIDENCE_ORIGIN)) {
    throw new Error("Rockingest capabilities require a commissioned evidence origin and private provider token");
  }
  if (production && parsed.ROCKDB_ROCKINGEST_EVIDENCE_ORIGIN && new URL(parsed.ROCKDB_ROCKINGEST_EVIDENCE_ORIGIN).protocol !== "https:") {
    throw new Error("production Rockingest evidence requires an HTTPS origin");
  }
  if (production && parsed.ROCKDB_HTTP_HOST === "127.0.0.1") {
    throw new Error("production API must bind to the container network, not host loopback");
  }
  if (
    production &&
    [
      parsed.ROCKDB_PLATFORM_PROVIDER_ORIGIN,
      ...(parsed.ROCKDB_PLATFORM_PRIVATE_PROVIDER_ORIGIN?[parsed.ROCKDB_PLATFORM_PRIVATE_PROVIDER_ORIGIN]:[]),
      parsed.ROCKDB_ROCKDEV_EVIDENCE_ORIGIN,
      parsed.ROCKDB_PLATFORM_OIDC_ISSUER,
      ...(parsed.ROCKDB_EXPLORER_PROVIDER_ORIGIN?[parsed.ROCKDB_EXPLORER_PROVIDER_ORIGIN]:[]),
    ]
      .some((origin) => new URL(origin).protocol !== "https:")
  ) {
    throw new Error("production Platform, OIDC, and Rockdev providers require HTTPS origins");
  }
  if (
    production &&
    new URL(parsed.ROCKDB_PLATFORM_OIDC_ISSUER).pathname !== "/realms/topomare"
  ) {
    throw new Error("production OIDC issuer must be the Topomare realm");
  }
  if (
    parsed.ROCKDB_PLATFORM_PROVIDER_OIDC_CLIENT_ID ===
    parsed.ROCKDB_PLATFORM_OIDC_AUDIENCE
  ) {
    throw new Error("Platform service client must differ from its resource audience");
  }
  if (production) {
    const readDatabase = databaseIdentity(parsed.ROCKDB_DATABASE_URL);
    const publisherDatabase = databaseIdentity(parsed.ROCKDB_PUBLISHER_DATABASE_URL);
    if (readDatabase.endpoint !== publisherDatabase.endpoint) {
      throw new Error("production read and publisher pools must target one exact database endpoint");
    }
    if (readDatabase.username === publisherDatabase.username) {
      throw new Error("production read and publisher database roles must be distinct");
    }
  }
  const [platformClientSecret, rockdevToken, mediaToken] = await Promise.all([
    readSecret(
      parsed.ROCKDB_PLATFORM_PROVIDER_OIDC_CLIENT_SECRET_FILE,
      production,
      /^[A-Za-z0-9+/=._~-]{32,512}$/u,
    ),
    readSecret(parsed.ROCKDB_ROCKDEV_EVIDENCE_TOKEN_FILE, production),
    readSecret(parsed.ROCKDB_MEDIA_COPY_TOKEN_FILE, production),
  ]);
  const rockingestToken = parsed.ROCKDB_ROCKINGEST_EVIDENCE_TOKEN_FILE
    ? await readSecret(parsed.ROCKDB_ROCKINGEST_EVIDENCE_TOKEN_FILE, production) : undefined;
  const reviewedDeliveryToken=parsed.ROCKDB_REVIEWED_DELIVERY_TOKEN_FILE?await readSecret(parsed.ROCKDB_REVIEWED_DELIVERY_TOKEN_FILE,production):undefined;
  const projectionToken=parsed.ROCKDB_PROJECTION_TOKEN_FILE?await readSecret(parsed.ROCKDB_PROJECTION_TOKEN_FILE,production):undefined;
  const approvedDeliveryToken=parsed.ROCKDB_APPROVED_DELIVERY_TOKEN_FILE?await readSecret(parsed.ROCKDB_APPROVED_DELIVERY_TOKEN_FILE,production):undefined;
  const climbingToken=parsed.ROCKEXPLORER_CLIMBING_TOKEN_FILE?await readSecret(parsed.ROCKEXPLORER_CLIMBING_TOKEN_FILE,production,/^[A-Za-z0-9_-]{43}$/u):undefined;
  const climbingCacheToken=parsed.ROCKEXPLORER_CLIMBING_CACHE_TOKEN_FILE?await readSecret(parsed.ROCKEXPLORER_CLIMBING_CACHE_TOKEN_FILE,production,/^[A-Za-z0-9_-]{43}$/u):undefined;
  if(Boolean(parsed.ROCKEXPLORER_CLIMBING_ROCKINGEST_TOKEN_FILE)!==Boolean(parsed.ROCKEXPLORER_CLIMBING_ROCKDEV_TOKEN_FILE))throw Error('Climbing delivery transport requires both producer capabilities');
  const climbingSourceTokens=parsed.ROCKEXPLORER_CLIMBING_ROCKINGEST_TOKEN_FILE?{
    rockingest:await readSecret(parsed.ROCKEXPLORER_CLIMBING_ROCKINGEST_TOKEN_FILE,production,/^[A-Za-z0-9_-]{43}$/u),
    rockdev:await readSecret(parsed.ROCKEXPLORER_CLIMBING_ROCKDEV_TOKEN_FILE!,production,/^[A-Za-z0-9_-]{43}$/u)}:undefined;
  const geographyToken=parsed.ROCKEXPLORER_PROVIDER_TOKEN_FILE?await readSecret(parsed.ROCKEXPLORER_PROVIDER_TOKEN_FILE,production):undefined;
  const catalogMediaProviderToken=parsed.ROCKDB_CATALOG_MEDIA_PROVIDER_TOKEN_FILE?await readSecret(parsed.ROCKDB_CATALOG_MEDIA_PROVIDER_TOKEN_FILE,production):undefined;
  const serviceTokens=[platformClientSecret,rockdevToken,mediaToken,rockingestToken,projectionToken,reviewedDeliveryToken,approvedDeliveryToken,
    climbingToken,climbingCacheToken,geographyToken,catalogMediaProviderToken].filter((token):token is string=>token!==undefined);
  if(new Set(serviceTokens).size!==serviceTokens.length)throw Error('RockDB service credentials must be distinct');
  if(projectionToken&&[platformClientSecret,rockdevToken,mediaToken,rockingestToken,reviewedDeliveryToken,approvedDeliveryToken].includes(projectionToken))throw new Error('Automatic projection requires its own credential');
  if(reviewedDeliveryToken&&[platformClientSecret,rockdevToken,mediaToken,rockingestToken,approvedDeliveryToken].includes(reviewedDeliveryToken))
    throw new Error('Reviewed Rockdev delivery requires its own machine credential');
  if(approvedDeliveryToken&&(!rockingestToken||!parsed.ROCKDB_ROCKINGEST_EVIDENCE_ORIGIN))
    throw new Error('Approved delivery requires the private Rockingest source evidence provider');
  if(approvedDeliveryToken&&[platformClientSecret,rockdevToken,mediaToken,rockingestToken].includes(approvedDeliveryToken))
    throw new Error('Approved delivery requires its own machine credential');
  if (
    production &&
    new Set([platformClientSecret, rockdevToken, mediaToken, ...(rockingestToken ? [rockingestToken] : [])]).size !== (rockingestToken ? 4 : 3)
  ) {
    throw new Error("production provider and media credentials must be pairwise distinct");
  }
  return {
    ...(parsed.ROCKEXPLORER_PROVIDER_ORIGIN?{sharedGeography:{origin:parsed.ROCKEXPLORER_PROVIDER_ORIGIN,token:geographyToken!}}:{}),
    ...(parsed.ROCKEXPLORER_CLIMBING_ORIGIN?{sharedClimbing:{origin:parsed.ROCKEXPLORER_CLIMBING_ORIGIN,token:climbingToken!,cacheToken:climbingCacheToken!}}:{}),
    ...(climbingSourceTokens?{climbingSourceTokens}:{}),
    ...(parsed.ROCKDB_GEOGRAPHY_PROFILE_FILE?{geographyProfileFile:parsed.ROCKDB_GEOGRAPHY_PROFILE_FILE}:{}),
    ...(parsed.ROCKDB_GEOGRAPHY_MAP_ROOT?{geographyMapRoot:parsed.ROCKDB_GEOGRAPHY_MAP_ROOT}:{}),
    ...(parsed.ROCKDB_GEOAPIFY_KEY_FILE?{geoapifyKey:await readSecret(parsed.ROCKDB_GEOAPIFY_KEY_FILE,production)}:{}),
    nodeEnv: parsed.NODE_ENV,
    databaseUrl: parsed.ROCKDB_DATABASE_URL,
    publisherDatabaseUrl: parsed.ROCKDB_PUBLISHER_DATABASE_URL,
    httpHost: parsed.ROCKDB_HTTP_HOST,
    httpPort: parsed.ROCKDB_HTTP_PORT,
    providerTimeoutMs: parsed.ROCKDB_PROVIDER_TIMEOUT_MS,
    requireSourceCopy: parsed.ROCKDB_REQUIRE_SOURCE_COPY === "true",
    ...(projectionToken?{projectionToken}:{}),
    ...(reviewedDeliveryToken?{reviewedDeliveryToken}:{}),
    ...(approvedDeliveryToken?{approvedDeliveryToken}:{}),
    ...(catalogMediaProviderToken?{catalogMediaProviderToken}:{}),
    platformProvider: {
      origin: parsed.ROCKDB_PLATFORM_PRIVATE_PROVIDER_ORIGIN??parsed.ROCKDB_PLATFORM_PROVIDER_ORIGIN,
      ascentOrigin: parsed.ROCKDB_PLATFORM_PROVIDER_ORIGIN,
      oidcIssuer: parsed.ROCKDB_PLATFORM_OIDC_ISSUER,
      oidcAudience: parsed.ROCKDB_PLATFORM_OIDC_AUDIENCE,
      oidcClientId: parsed.ROCKDB_PLATFORM_PROVIDER_OIDC_CLIENT_ID,
      oidcClientSecret: platformClientSecret,
    },
    rockdevEvidenceProvider: {
      origin: parsed.ROCKDB_ROCKDEV_EVIDENCE_ORIGIN,
      token: rockdevToken,
    },
    ...(parsed.ROCKDB_EXPLORER_PROVIDER_ORIGIN?{explorerProviderOrigin:parsed.ROCKDB_EXPLORER_PROVIDER_ORIGIN}:{}),
    ...(rockingestToken && parsed.ROCKDB_ROCKINGEST_EVIDENCE_ORIGIN ? {
      rockingestEvidenceProvider: { origin: parsed.ROCKDB_ROCKINGEST_EVIDENCE_ORIGIN, token: rockingestToken },
    } : {}),
    enabledSourceFamilies,
    media: {
      origin: parsed.ROCKDB_MEDIA_ORIGIN,
      token: mediaToken,
      timeoutMs: parsed.ROCKDB_MEDIA_COPY_TIMEOUT_MS,
    },
  };
}
