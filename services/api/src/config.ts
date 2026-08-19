import { constants } from "node:fs";
import { open, readFile } from "node:fs/promises";
import {
  CLIMBING_INGEST_CANONICAL_ORIGIN,
  CLIMBING_INGEST_SESSION_REQUIRED_PERMISSIONS,
  ClimbingIngestOriginSchema,
  DrawpileGroupSchema,
  DrawpileKeyIdSchema,
  MediaGatewayControlOriginSchema,
  MediaGatewayPublicOriginSchema,
  NonEmptyIdentifierSchema,
  OPERATOR_CONSOLE_REQUIRED_PERMISSIONS,
  OperatorConsoleOriginSchema,
  ROCKDEV_DRAWPILE_CANONICAL_ORIGIN,
  UuidSchema,
  WABP_CONSOLE_CANONICAL_ORIGIN,
} from "@topomare/contracts";
import { z } from "zod";

const ServiceTokenSchema = z.string().regex(/^[A-Za-z0-9._~-]{32,512}$/u);

function isLoopbackDevelopmentUrl(url: URL): boolean {
  const hostname = url.hostname.toLowerCase();
  return (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname === "127.0.0.1" ||
    hostname === "[::1]"
  );
}

const HttpOriginSchema = z.string().url().superRefine((value, context) => {
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "origin must use HTTP or HTTPS" });
  }
  if (url.protocol === "http:" && !isLoopbackDevelopmentUrl(url)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "origin must use HTTPS except on loopback development hosts",
    });
  }
  if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "origin must not contain credentials, a path, query, or fragment",
    });
  }
});

const OidcIssuerSchema = z.string().url().superRefine((value, context) => {
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "issuer must use HTTP or HTTPS" });
  }
  if (url.protocol === "http:" && !isLoopbackDevelopmentUrl(url)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "issuer must use HTTPS except on loopback development hosts",
    });
  }
  if (url.username || url.password || url.search || url.hash) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "issuer must not contain credentials, a query, or a fragment",
    });
  }
});

const OperatorConsoleTailscaleOriginSchema = OperatorConsoleOriginSchema.superRefine(
  (value, context) => {
    const hostname = new URL(value).hostname.toLowerCase();
    const labels = hostname.split(".");
    if (
      labels.length < 4 ||
      labels.at(-2) !== "ts" ||
      labels.at(-1) !== "net" ||
      labels.slice(0, -2).some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(label))
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "operator-console alternate origin must use one exact Tailscale HTTPS hostname",
      });
    }
  },
);

const ClimbingIngestTailscaleOriginSchema = ClimbingIngestOriginSchema.superRefine(
  (value, context) => {
    const hostname = new URL(value).hostname.toLowerCase();
    const labels = hostname.split(".");
    if (
      labels.length < 4 ||
      labels.at(-2) !== "ts" ||
      labels.at(-1) !== "net" ||
      labels.slice(0, -2).some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(label))
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "climbing-ingest alternate origin must use one exact Tailscale HTTPS hostname",
      });
    }
  },
);

const PostgresDatabaseUrlSchema = z.string().url().superRefine((value, context) => {
  const url = new URL(value);
  if (
    url.protocol !== "postgresql:" ||
    !url.username ||
    !url.password ||
    !url.hostname ||
    url.pathname === "/" ||
    url.hash
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "database URL must be one complete canonical PostgreSQL credential",
    });
  }
});

const ConfigSchema = z
  .object({
    TOPOMARE_DATABASE_URL: PostgresDatabaseUrlSchema,
    TOPOMARE_CATALOG_DATABASE_URL: PostgresDatabaseUrlSchema,
    TOPOMARE_HTTP_HOST: z.string().min(1).default("127.0.0.1"),
    TOPOMARE_HTTP_PORT: z.coerce.number().int().min(1).max(65_535).default(3200),
    TOPOMARE_OIDC_ISSUER: OidcIssuerSchema,
    TOPOMARE_OIDC_AUDIENCE: z.literal("topomare-api"),
    TOPOMARE_HUB_ORIGIN: HttpOriginSchema,
    TOPOMARE_HUB_OIDC_CLIENT_ID: z.string().min(1),
    TOPOMARE_HUB_OIDC_CLIENT_SECRET_FILE: z.string().min(1),
    TOPOMARE_GALLERY_ORIGIN: HttpOriginSchema,
    TOPOMARE_GALLERY_OIDC_CLIENT_ID: z.string().min(1),
    TOPOMARE_GALLERY_OIDC_CLIENT_SECRET_FILE: z.string().min(1),
    TOPOMARE_PIWIGO_PROVIDER_NAMESPACE: NonEmptyIdentifierSchema,
    TOPOMARE_WABP_PROVIDER_NAMESPACE: NonEmptyIdentifierSchema,
    TOPOMARE_WABP_GALLERY_SERVICE_OIDC_CLIENT_ID: NonEmptyIdentifierSchema,
    TOPOMARE_CATALOG_ORIGIN: HttpOriginSchema,
    TOPOMARE_CATALOG_OIDC_CLIENT_ID: z.string().min(1),
    TOPOMARE_CATALOG_OIDC_CLIENT_SECRET_FILE: z.string().min(1),
    TOPOMARE_ROCKDEV_ORIGIN: HttpOriginSchema,
    TOPOMARE_ROCKDEV_DRAWPILE_CLIENT_URL: z.literal(
      ROCKDEV_DRAWPILE_CANONICAL_ORIGIN,
    ),
    TOPOMARE_ROCKDEV_OIDC_CLIENT_ID: z.string().min(1),
    TOPOMARE_ROCKDEV_OIDC_CLIENT_SECRET_FILE: z.string().min(1),
    TOPOMARE_OPERATOR_CONSOLE_ORIGIN: z.literal(WABP_CONSOLE_CANONICAL_ORIGIN),
    TOPOMARE_OPERATOR_CONSOLE_TAILSCALE_ORIGIN: OperatorConsoleTailscaleOriginSchema,
    TOPOMARE_OPERATOR_CONSOLE_OWNER_USER_ID: UuidSchema,
    TOPOMARE_OPERATOR_CONSOLE_OIDC_CLIENT_ID: NonEmptyIdentifierSchema,
    TOPOMARE_OPERATOR_CONSOLE_OIDC_CLIENT_SECRET_FILE: z.string().min(1),
    TOPOMARE_CLIMBING_INGEST_ORIGIN: z.literal(CLIMBING_INGEST_CANONICAL_ORIGIN),
    TOPOMARE_CLIMBING_INGEST_TAILSCALE_ORIGIN: ClimbingIngestTailscaleOriginSchema,
    TOPOMARE_CLIMBING_INGEST_OIDC_CLIENT_ID: NonEmptyIdentifierSchema,
    TOPOMARE_CLIMBING_INGEST_OIDC_CLIENT_SECRET_FILE: z.string().min(1),
    TOPOMARE_DRAWPILE_EXTAUTH_GROUP: DrawpileGroupSchema.optional(),
    TOPOMARE_DRAWPILE_SIGNING_KEY_ID: DrawpileKeyIdSchema.optional(),
    TOPOMARE_DRAWPILE_SIGNING_PRIVATE_KEY_FILE: z.string().min(1).optional(),
    TOPOMARE_ROCKDEV_MEDIA_GATEWAY_CONTROL_ORIGIN: MediaGatewayControlOriginSchema.optional(),
    TOPOMARE_ROCKDEV_MEDIA_GATEWAY_PUBLIC_ORIGIN: MediaGatewayPublicOriginSchema.optional(),
    TOPOMARE_ROCKDEV_MEDIA_GATEWAY_TOKEN_FILE: z.string().min(1).optional(),
    TOPOMARE_ROCKDEV_MEDIA_GATEWAY_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(250)
      .max(30_000)
      .default(10_000),
    TOPOMARE_CATALOG_MEDIA_GATEWAY_CONTROL_ORIGIN: MediaGatewayControlOriginSchema,
    TOPOMARE_CATALOG_MEDIA_GATEWAY_COPY_TOKEN_FILE: z.string().min(1),
    TOPOMARE_CATALOG_MEDIA_GATEWAY_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(250)
      .max(30_000)
      .default(10_000),
    TOPOMARE_CATALOG_MEDIA_IMPORT_ENABLED: z
      .enum(["0", "1"])
      .default("0")
      .transform((value) => value === "1"),
    TOPOMARE_SESSION_IDLE_SECONDS: z.coerce.number().int().min(60).max(86_400).default(1_800),
    TOPOMARE_SESSION_ABSOLUTE_SECONDS: z.coerce
      .number()
      .int()
      .min(300)
      .max(604_800)
      .default(43_200),
  })
  .strict();

export interface ApiConfig {
  databaseUrl: string;
  catalogDatabaseUrl: string;
  httpHost: string;
  httpPort: number;
  oidcIssuer: string;
  oidcAudience: string;
  webApplications: WebApplicationConfig[];
  piwigoProviderNamespace: string;
  wabpGalleryService: {
    providerNamespace: string;
    oidcClientId: string;
  };
  drawpileExternalAuth?: {
    origin: string;
    group: string;
    keyId: string;
    privateKey: string;
  };
  rockdevMediaGateway?: {
    controlOrigin: string;
    publicOrigin: string;
    serviceToken: string;
    timeoutMs: number;
  };
  catalogMediaGateway: {
    controlOrigin: string;
    copyToken: string;
    timeoutMs: number;
  };
  catalogMediaImportEnabled: boolean;
  sessionIdleSeconds: number;
  sessionAbsoluteSeconds: number;
}

export interface WebApplicationConfig {
  applicationKey:
    | "hub"
    | "gallery"
    | "catalog"
    | "rockdev"
    | "operator-console"
    | "climbing-ingest";
  origin: string;
  oidcClientId: string;
  oidcClientSecret: string;
  sessionAuthorization?: {
    exactUserId?: string;
    requiredPermissions: readonly string[];
  };
}

async function readSecret(path: string): Promise<string> {
  const value = (await readFile(path, "utf8")).trim();
  if (!value) {
    throw new Error(`secret file is empty: ${path}`);
  }
  return value;
}

async function readPrivateServiceToken(path: string): Promise<string> {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = await handle.stat();
    const currentUid = process.getuid?.();
    if (
      !stat.isFile() ||
      stat.size <= 0 ||
      stat.size > 1_024 ||
      (stat.mode & 0o077) !== 0 ||
      (currentUid !== undefined && stat.uid !== currentUid)
    ) {
      throw new Error("invalid private token file");
    }
    const bytes = await handle.readFile({ encoding: "utf8" });
    if (/\0|\r(?!\n$)|\n.+/su.test(bytes)) throw new Error("invalid private token file");
    const value = bytes.endsWith("\r\n")
      ? bytes.slice(0, -2)
      : bytes.endsWith("\n")
        ? bytes.slice(0, -1)
        : bytes;
    return ServiceTokenSchema.parse(value);
  } catch {
    throw new Error("Catalog media gateway copy-token file could not be read");
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

export async function loadConfig(environment: NodeJS.ProcessEnv = process.env): Promise<ApiConfig> {
  const parsed = ConfigSchema.parse({
    TOPOMARE_DATABASE_URL: environment.TOPOMARE_DATABASE_URL,
    TOPOMARE_CATALOG_DATABASE_URL: environment.TOPOMARE_CATALOG_DATABASE_URL,
    TOPOMARE_HTTP_HOST: environment.TOPOMARE_HTTP_HOST,
    TOPOMARE_HTTP_PORT: environment.TOPOMARE_HTTP_PORT,
    TOPOMARE_OIDC_ISSUER: environment.TOPOMARE_OIDC_ISSUER,
    TOPOMARE_OIDC_AUDIENCE: environment.TOPOMARE_OIDC_AUDIENCE,
    TOPOMARE_HUB_ORIGIN: environment.TOPOMARE_HUB_ORIGIN,
    TOPOMARE_HUB_OIDC_CLIENT_ID: environment.TOPOMARE_HUB_OIDC_CLIENT_ID,
    TOPOMARE_HUB_OIDC_CLIENT_SECRET_FILE: environment.TOPOMARE_HUB_OIDC_CLIENT_SECRET_FILE,
    TOPOMARE_GALLERY_ORIGIN: environment.TOPOMARE_GALLERY_ORIGIN,
    TOPOMARE_GALLERY_OIDC_CLIENT_ID: environment.TOPOMARE_GALLERY_OIDC_CLIENT_ID,
    TOPOMARE_GALLERY_OIDC_CLIENT_SECRET_FILE:
      environment.TOPOMARE_GALLERY_OIDC_CLIENT_SECRET_FILE,
    TOPOMARE_PIWIGO_PROVIDER_NAMESPACE: environment.TOPOMARE_PIWIGO_PROVIDER_NAMESPACE,
    TOPOMARE_WABP_PROVIDER_NAMESPACE: environment.TOPOMARE_WABP_PROVIDER_NAMESPACE,
    TOPOMARE_WABP_GALLERY_SERVICE_OIDC_CLIENT_ID:
      environment.TOPOMARE_WABP_GALLERY_SERVICE_OIDC_CLIENT_ID,
    TOPOMARE_CATALOG_ORIGIN: environment.TOPOMARE_CATALOG_ORIGIN,
    TOPOMARE_CATALOG_OIDC_CLIENT_ID: environment.TOPOMARE_CATALOG_OIDC_CLIENT_ID,
    TOPOMARE_CATALOG_OIDC_CLIENT_SECRET_FILE: environment.TOPOMARE_CATALOG_OIDC_CLIENT_SECRET_FILE,
    TOPOMARE_ROCKDEV_ORIGIN: environment.TOPOMARE_ROCKDEV_ORIGIN,
    TOPOMARE_ROCKDEV_DRAWPILE_CLIENT_URL:
      environment.TOPOMARE_ROCKDEV_DRAWPILE_CLIENT_URL,
    TOPOMARE_ROCKDEV_OIDC_CLIENT_ID: environment.TOPOMARE_ROCKDEV_OIDC_CLIENT_ID,
    TOPOMARE_ROCKDEV_OIDC_CLIENT_SECRET_FILE: environment.TOPOMARE_ROCKDEV_OIDC_CLIENT_SECRET_FILE,
    TOPOMARE_OPERATOR_CONSOLE_ORIGIN: environment.TOPOMARE_OPERATOR_CONSOLE_ORIGIN,
    TOPOMARE_OPERATOR_CONSOLE_TAILSCALE_ORIGIN:
      environment.TOPOMARE_OPERATOR_CONSOLE_TAILSCALE_ORIGIN,
    TOPOMARE_OPERATOR_CONSOLE_OWNER_USER_ID:
      environment.TOPOMARE_OPERATOR_CONSOLE_OWNER_USER_ID,
    TOPOMARE_OPERATOR_CONSOLE_OIDC_CLIENT_ID:
      environment.TOPOMARE_OPERATOR_CONSOLE_OIDC_CLIENT_ID,
    TOPOMARE_OPERATOR_CONSOLE_OIDC_CLIENT_SECRET_FILE:
      environment.TOPOMARE_OPERATOR_CONSOLE_OIDC_CLIENT_SECRET_FILE,
    TOPOMARE_CLIMBING_INGEST_ORIGIN: environment.TOPOMARE_CLIMBING_INGEST_ORIGIN,
    TOPOMARE_CLIMBING_INGEST_TAILSCALE_ORIGIN:
      environment.TOPOMARE_CLIMBING_INGEST_TAILSCALE_ORIGIN,
    TOPOMARE_CLIMBING_INGEST_OIDC_CLIENT_ID:
      environment.TOPOMARE_CLIMBING_INGEST_OIDC_CLIENT_ID,
    TOPOMARE_CLIMBING_INGEST_OIDC_CLIENT_SECRET_FILE:
      environment.TOPOMARE_CLIMBING_INGEST_OIDC_CLIENT_SECRET_FILE,
    TOPOMARE_DRAWPILE_EXTAUTH_GROUP: environment.TOPOMARE_DRAWPILE_EXTAUTH_GROUP,
    TOPOMARE_DRAWPILE_SIGNING_KEY_ID: environment.TOPOMARE_DRAWPILE_SIGNING_KEY_ID,
    TOPOMARE_DRAWPILE_SIGNING_PRIVATE_KEY_FILE:
      environment.TOPOMARE_DRAWPILE_SIGNING_PRIVATE_KEY_FILE,
    TOPOMARE_ROCKDEV_MEDIA_GATEWAY_CONTROL_ORIGIN:
      environment.TOPOMARE_ROCKDEV_MEDIA_GATEWAY_CONTROL_ORIGIN,
    TOPOMARE_ROCKDEV_MEDIA_GATEWAY_PUBLIC_ORIGIN:
      environment.TOPOMARE_ROCKDEV_MEDIA_GATEWAY_PUBLIC_ORIGIN,
    TOPOMARE_ROCKDEV_MEDIA_GATEWAY_TOKEN_FILE:
      environment.TOPOMARE_ROCKDEV_MEDIA_GATEWAY_TOKEN_FILE,
    TOPOMARE_ROCKDEV_MEDIA_GATEWAY_TIMEOUT_MS:
      environment.TOPOMARE_ROCKDEV_MEDIA_GATEWAY_TIMEOUT_MS,
    TOPOMARE_CATALOG_MEDIA_GATEWAY_CONTROL_ORIGIN:
      environment.TOPOMARE_CATALOG_MEDIA_GATEWAY_CONTROL_ORIGIN,
    TOPOMARE_CATALOG_MEDIA_GATEWAY_COPY_TOKEN_FILE:
      environment.TOPOMARE_CATALOG_MEDIA_GATEWAY_COPY_TOKEN_FILE,
    TOPOMARE_CATALOG_MEDIA_GATEWAY_TIMEOUT_MS:
      environment.TOPOMARE_CATALOG_MEDIA_GATEWAY_TIMEOUT_MS,
    TOPOMARE_CATALOG_MEDIA_IMPORT_ENABLED:
      environment.TOPOMARE_CATALOG_MEDIA_IMPORT_ENABLED,
    TOPOMARE_SESSION_IDLE_SECONDS: environment.TOPOMARE_SESSION_IDLE_SECONDS,
    TOPOMARE_SESSION_ABSOLUTE_SECONDS: environment.TOPOMARE_SESSION_ABSOLUTE_SECONDS,
  });
  const runtimeDatabaseUrl = new URL(parsed.TOPOMARE_DATABASE_URL);
  const catalogDatabaseUrl = new URL(parsed.TOPOMARE_CATALOG_DATABASE_URL);
  if (
    runtimeDatabaseUrl.username !== "topomare_runtime" ||
    catalogDatabaseUrl.username !== "topomare_catalog_publisher"
  ) {
    throw new Error(
      "API database URLs must use the exact runtime and Catalog publisher roles",
    );
  }
  if (
    decodeURIComponent(runtimeDatabaseUrl.password) ===
      decodeURIComponent(catalogDatabaseUrl.password) ||
    runtimeDatabaseUrl.hostname !== catalogDatabaseUrl.hostname ||
    runtimeDatabaseUrl.port !== catalogDatabaseUrl.port ||
    runtimeDatabaseUrl.pathname !== catalogDatabaseUrl.pathname ||
    runtimeDatabaseUrl.search !== catalogDatabaseUrl.search
  ) {
    throw new Error(
      "API runtime and Catalog publisher URLs must use distinct credentials on one exact database endpoint",
    );
  }

  if (parsed.TOPOMARE_SESSION_IDLE_SECONDS > parsed.TOPOMARE_SESSION_ABSOLUTE_SECONDS) {
    throw new Error("TOPOMARE_SESSION_IDLE_SECONDS cannot exceed the absolute session lifetime");
  }
  const hubOrigin = new URL(parsed.TOPOMARE_HUB_ORIGIN).origin;
  const galleryOrigin = new URL(parsed.TOPOMARE_GALLERY_ORIGIN).origin;
  const catalogOrigin = new URL(parsed.TOPOMARE_CATALOG_ORIGIN).origin;
  const rockdevOrigin = new URL(parsed.TOPOMARE_ROCKDEV_ORIGIN).origin;
  const rockdevDrawpileOrigin = parsed.TOPOMARE_ROCKDEV_DRAWPILE_CLIENT_URL;
  const operatorConsoleOrigin = parsed.TOPOMARE_OPERATOR_CONSOLE_ORIGIN;
  const operatorConsoleTailscaleOrigin = parsed.TOPOMARE_OPERATOR_CONSOLE_TAILSCALE_ORIGIN;
  const climbingIngestOrigin = parsed.TOPOMARE_CLIMBING_INGEST_ORIGIN;
  const climbingIngestTailscaleOrigin = parsed.TOPOMARE_CLIMBING_INGEST_TAILSCALE_ORIGIN;
  const applicationOrigins = [
    hubOrigin,
    galleryOrigin,
    catalogOrigin,
    rockdevOrigin,
    rockdevDrawpileOrigin,
    operatorConsoleOrigin,
    operatorConsoleTailscaleOrigin,
    climbingIngestOrigin,
    climbingIngestTailscaleOrigin,
  ];
  if (
    new Set(applicationOrigins.map((origin) => new URL(origin).hostname)).size !==
    applicationOrigins.length
  ) {
    throw new Error("Topomare web applications must use distinct cookie hostnames");
  }
  const applicationClientIds = [
    parsed.TOPOMARE_HUB_OIDC_CLIENT_ID,
    parsed.TOPOMARE_GALLERY_OIDC_CLIENT_ID,
    parsed.TOPOMARE_CATALOG_OIDC_CLIENT_ID,
    parsed.TOPOMARE_ROCKDEV_OIDC_CLIENT_ID,
    parsed.TOPOMARE_OPERATOR_CONSOLE_OIDC_CLIENT_ID,
    parsed.TOPOMARE_CLIMBING_INGEST_OIDC_CLIENT_ID,
  ];
  if (new Set(applicationClientIds).size !== applicationClientIds.length) {
    throw new Error("Topomare web applications must use distinct OIDC client IDs");
  }
  if (
    parsed.TOPOMARE_WABP_GALLERY_SERVICE_OIDC_CLIENT_ID === parsed.TOPOMARE_OIDC_AUDIENCE ||
    applicationClientIds.includes(parsed.TOPOMARE_WABP_GALLERY_SERVICE_OIDC_CLIENT_ID)
  ) {
    throw new Error(
      "The WABP Gallery service must use an OIDC client ID distinct from browser clients and the API audience",
    );
  }
  const drawpileConfiguration = [
    parsed.TOPOMARE_DRAWPILE_EXTAUTH_GROUP,
    parsed.TOPOMARE_DRAWPILE_SIGNING_KEY_ID,
    parsed.TOPOMARE_DRAWPILE_SIGNING_PRIVATE_KEY_FILE,
  ];
  const configuredDrawpileValues = drawpileConfiguration.filter((value) => value !== undefined);
  if (
    configuredDrawpileValues.length !== 0 &&
    configuredDrawpileValues.length !== drawpileConfiguration.length
  ) {
    throw new Error("Drawpile external authentication configuration must be provided as a complete set");
  }
  const rockdevMediaConfiguration = [
    parsed.TOPOMARE_ROCKDEV_MEDIA_GATEWAY_CONTROL_ORIGIN,
    parsed.TOPOMARE_ROCKDEV_MEDIA_GATEWAY_PUBLIC_ORIGIN,
    parsed.TOPOMARE_ROCKDEV_MEDIA_GATEWAY_TOKEN_FILE,
  ];
  const configuredRockdevMediaValues = rockdevMediaConfiguration.filter(
    (value) => value !== undefined,
  );
  if (
    configuredRockdevMediaValues.length !== 0 &&
    configuredRockdevMediaValues.length !== rockdevMediaConfiguration.length
  ) {
    throw new Error(
      "Rockdev protected-media control origin, public origin, and token file must be provided together",
    );
  }
  if (
    parsed.TOPOMARE_ROCKDEV_MEDIA_GATEWAY_CONTROL_ORIGIN !== undefined &&
    parsed.TOPOMARE_ROCKDEV_MEDIA_GATEWAY_CONTROL_ORIGIN !==
      parsed.TOPOMARE_CATALOG_MEDIA_GATEWAY_CONTROL_ORIGIN
  ) {
    throw new Error(
      "protected-media and Catalog-copy clients must use one exact media gateway control origin",
    );
  }
  if (
    parsed.TOPOMARE_ROCKDEV_MEDIA_GATEWAY_TOKEN_FILE ===
      parsed.TOPOMARE_CATALOG_MEDIA_GATEWAY_COPY_TOKEN_FILE
  ) {
    throw new Error("protected-media and Catalog-copy clients require distinct token files");
  }
  const catalogCopyToken = await readPrivateServiceToken(
    parsed.TOPOMARE_CATALOG_MEDIA_GATEWAY_COPY_TOKEN_FILE,
  );
  const operatorConsoleClientSecret = await readSecret(
    parsed.TOPOMARE_OPERATOR_CONSOLE_OIDC_CLIENT_SECRET_FILE,
  );
  const operatorConsoleSessionAuthorization = {
    exactUserId: parsed.TOPOMARE_OPERATOR_CONSOLE_OWNER_USER_ID,
    requiredPermissions: OPERATOR_CONSOLE_REQUIRED_PERMISSIONS,
  } as const;
  const climbingIngestClientSecret = await readSecret(
    parsed.TOPOMARE_CLIMBING_INGEST_OIDC_CLIENT_SECRET_FILE,
  );
  const climbingIngestSessionAuthorization = {
    requiredPermissions: CLIMBING_INGEST_SESSION_REQUIRED_PERMISSIONS,
  } as const;

  return {
    databaseUrl: runtimeDatabaseUrl.href,
    catalogDatabaseUrl: catalogDatabaseUrl.href,
    httpHost: parsed.TOPOMARE_HTTP_HOST,
    httpPort: parsed.TOPOMARE_HTTP_PORT,
    oidcIssuer: new URL(parsed.TOPOMARE_OIDC_ISSUER).href.replace(/\/$/u, ""),
    oidcAudience: parsed.TOPOMARE_OIDC_AUDIENCE,
    piwigoProviderNamespace: parsed.TOPOMARE_PIWIGO_PROVIDER_NAMESPACE,
    wabpGalleryService: {
      providerNamespace: parsed.TOPOMARE_WABP_PROVIDER_NAMESPACE,
      oidcClientId: parsed.TOPOMARE_WABP_GALLERY_SERVICE_OIDC_CLIENT_ID,
    },
    webApplications: [
      {
        applicationKey: "hub",
        origin: hubOrigin,
        oidcClientId: parsed.TOPOMARE_HUB_OIDC_CLIENT_ID,
        oidcClientSecret: await readSecret(parsed.TOPOMARE_HUB_OIDC_CLIENT_SECRET_FILE),
      },
      {
        applicationKey: "gallery",
        origin: galleryOrigin,
        oidcClientId: parsed.TOPOMARE_GALLERY_OIDC_CLIENT_ID,
        oidcClientSecret: await readSecret(
          parsed.TOPOMARE_GALLERY_OIDC_CLIENT_SECRET_FILE,
        ),
      },
      {
        applicationKey: "catalog",
        origin: catalogOrigin,
        oidcClientId: parsed.TOPOMARE_CATALOG_OIDC_CLIENT_ID,
        oidcClientSecret: await readSecret(parsed.TOPOMARE_CATALOG_OIDC_CLIENT_SECRET_FILE),
      },
      {
        applicationKey: "rockdev",
        origin: rockdevOrigin,
        oidcClientId: parsed.TOPOMARE_ROCKDEV_OIDC_CLIENT_ID,
        oidcClientSecret: await readSecret(parsed.TOPOMARE_ROCKDEV_OIDC_CLIENT_SECRET_FILE),
      },
      {
        applicationKey: "rockdev",
        origin: rockdevDrawpileOrigin,
        oidcClientId: parsed.TOPOMARE_ROCKDEV_OIDC_CLIENT_ID,
        oidcClientSecret: await readSecret(parsed.TOPOMARE_ROCKDEV_OIDC_CLIENT_SECRET_FILE),
      },
      {
        applicationKey: "operator-console",
        origin: operatorConsoleOrigin,
        oidcClientId: parsed.TOPOMARE_OPERATOR_CONSOLE_OIDC_CLIENT_ID,
        oidcClientSecret: operatorConsoleClientSecret,
        sessionAuthorization: operatorConsoleSessionAuthorization,
      },
      {
        applicationKey: "operator-console",
        origin: operatorConsoleTailscaleOrigin,
        oidcClientId: parsed.TOPOMARE_OPERATOR_CONSOLE_OIDC_CLIENT_ID,
        oidcClientSecret: operatorConsoleClientSecret,
        sessionAuthorization: operatorConsoleSessionAuthorization,
      },
      {
        applicationKey: "climbing-ingest",
        origin: climbingIngestOrigin,
        oidcClientId: parsed.TOPOMARE_CLIMBING_INGEST_OIDC_CLIENT_ID,
        oidcClientSecret: climbingIngestClientSecret,
        sessionAuthorization: climbingIngestSessionAuthorization,
      },
      {
        applicationKey: "climbing-ingest",
        origin: climbingIngestTailscaleOrigin,
        oidcClientId: parsed.TOPOMARE_CLIMBING_INGEST_OIDC_CLIENT_ID,
        oidcClientSecret: climbingIngestClientSecret,
        sessionAuthorization: climbingIngestSessionAuthorization,
      },
    ],
    ...(parsed.TOPOMARE_DRAWPILE_EXTAUTH_GROUP &&
    parsed.TOPOMARE_DRAWPILE_SIGNING_KEY_ID &&
    parsed.TOPOMARE_DRAWPILE_SIGNING_PRIVATE_KEY_FILE
      ? {
          drawpileExternalAuth: {
            origin: rockdevDrawpileOrigin,
            group: parsed.TOPOMARE_DRAWPILE_EXTAUTH_GROUP,
            keyId: parsed.TOPOMARE_DRAWPILE_SIGNING_KEY_ID,
            privateKey: await readSecret(parsed.TOPOMARE_DRAWPILE_SIGNING_PRIVATE_KEY_FILE),
          },
        }
      : {}),
    ...(parsed.TOPOMARE_ROCKDEV_MEDIA_GATEWAY_CONTROL_ORIGIN &&
    parsed.TOPOMARE_ROCKDEV_MEDIA_GATEWAY_PUBLIC_ORIGIN &&
    parsed.TOPOMARE_ROCKDEV_MEDIA_GATEWAY_TOKEN_FILE
      ? {
          rockdevMediaGateway: {
            controlOrigin: parsed.TOPOMARE_ROCKDEV_MEDIA_GATEWAY_CONTROL_ORIGIN,
            publicOrigin: parsed.TOPOMARE_ROCKDEV_MEDIA_GATEWAY_PUBLIC_ORIGIN,
            serviceToken: await readSecret(
              parsed.TOPOMARE_ROCKDEV_MEDIA_GATEWAY_TOKEN_FILE,
            ),
            timeoutMs: parsed.TOPOMARE_ROCKDEV_MEDIA_GATEWAY_TIMEOUT_MS,
          },
        }
      : {}),
    catalogMediaGateway: {
      controlOrigin: parsed.TOPOMARE_CATALOG_MEDIA_GATEWAY_CONTROL_ORIGIN,
      copyToken: catalogCopyToken,
      timeoutMs: parsed.TOPOMARE_CATALOG_MEDIA_GATEWAY_TIMEOUT_MS,
    },
    catalogMediaImportEnabled: parsed.TOPOMARE_CATALOG_MEDIA_IMPORT_ENABLED,
    sessionIdleSeconds: parsed.TOPOMARE_SESSION_IDLE_SECONDS,
    sessionAbsoluteSeconds: parsed.TOPOMARE_SESSION_ABSOLUTE_SECONDS,
  };
}
