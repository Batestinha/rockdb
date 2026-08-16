import { OidcIdentityVerifier } from "./auth.js";
import { loadConfig } from "./config.js";
import { createDatabasePool } from "./database.js";
import { createServer } from "./server.js";

const config = loadConfig();
const pool = createDatabasePool(config.databaseUrl);
const identityVerifier = new OidcIdentityVerifier(config.oidcIssuer, config.oidcAudience);
const server = createServer({ pool, identityVerifier });

const shutdown = async (): Promise<void> => {
  await server.close();
  await pool.end();
};

process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

await server.listen({ host: config.httpHost, port: config.httpPort });

