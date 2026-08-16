import { z } from "zod";

const ConfigSchema = z
  .object({
    TOPOMARE_DATABASE_URL: z.string().url(),
    TOPOMARE_HTTP_HOST: z.string().min(1).default("127.0.0.1"),
    TOPOMARE_HTTP_PORT: z.coerce.number().int().min(1).max(65_535).default(3200),
    TOPOMARE_OIDC_ISSUER: z.string().url(),
    TOPOMARE_OIDC_AUDIENCE: z.string().min(1),
  })
  .strict();

export interface ApiConfig {
  databaseUrl: string;
  httpHost: string;
  httpPort: number;
  oidcIssuer: string;
  oidcAudience: string;
}

export function loadConfig(environment: NodeJS.ProcessEnv = process.env): ApiConfig {
  const parsed = ConfigSchema.parse({
    TOPOMARE_DATABASE_URL: environment.TOPOMARE_DATABASE_URL,
    TOPOMARE_HTTP_HOST: environment.TOPOMARE_HTTP_HOST,
    TOPOMARE_HTTP_PORT: environment.TOPOMARE_HTTP_PORT,
    TOPOMARE_OIDC_ISSUER: environment.TOPOMARE_OIDC_ISSUER,
    TOPOMARE_OIDC_AUDIENCE: environment.TOPOMARE_OIDC_AUDIENCE,
  });

  return {
    databaseUrl: parsed.TOPOMARE_DATABASE_URL,
    httpHost: parsed.TOPOMARE_HTTP_HOST,
    httpPort: parsed.TOPOMARE_HTTP_PORT,
    oidcIssuer: parsed.TOPOMARE_OIDC_ISSUER,
    oidcAudience: parsed.TOPOMARE_OIDC_AUDIENCE,
  };
}

