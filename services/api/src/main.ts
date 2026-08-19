import { OidcIdentityVerifier, OidcServiceIdentityVerifier } from "./auth.js";
import { loadConfig } from "./config.js";
import { HttpCatalogMediaObjectImporter } from "./catalog-media-object-importer.js";
import { createDatabasePool } from "./database.js";
import {
  DrawpileExternalAuthService,
  DrawpileTokenSigner,
} from "./drawpile-auth-service.js";
import { createServer } from "./server.js";
import { HttpRockdevMediaGateway } from "./rockdev/media-gateway.js";

const config = await loadConfig();
const pool = createDatabasePool(config.databaseUrl);
const catalogPool = createDatabasePool(config.catalogDatabaseUrl);
const identityVerifier = new OidcIdentityVerifier(config.oidcIssuer, config.oidcAudience);
const galleryServiceIdentityVerifier = new OidcServiceIdentityVerifier(
  config.oidcIssuer,
  config.wabpGalleryService.oidcClientId,
);
const rockdevApplication = config.webApplications.find(
  (application) => application.applicationKey === "rockdev",
);
if (!rockdevApplication) throw new Error("Rockdev web application configuration is missing");
const drawpileExternalAuth = config.drawpileExternalAuth
  ? new DrawpileExternalAuthService(
      pool,
      new DrawpileTokenSigner(
        config.drawpileExternalAuth.privateKey,
        config.drawpileExternalAuth.keyId,
      ),
      {
        group: config.drawpileExternalAuth.group,
        origin: rockdevApplication.origin,
      },
    )
  : undefined;
const rockdevMediaGateway = config.rockdevMediaGateway
  ? new HttpRockdevMediaGateway(
      config.rockdevMediaGateway.origin,
      config.rockdevMediaGateway.serviceToken,
      config.rockdevMediaGateway.timeoutMs,
    )
  : undefined;
const catalogMediaObjectImporter = config.catalogMediaImportEnabled
  ? new HttpCatalogMediaObjectImporter(
      config.catalogMediaGateway.origin,
      config.catalogMediaGateway.copyToken,
      config.catalogMediaGateway.timeoutMs,
    )
  : undefined;
const server = createServer({
  pool,
  catalogPool,
  identityVerifier,
  oidcIssuer: config.oidcIssuer,
  webApplications: config.webApplications,
  sessionIdleSeconds: config.sessionIdleSeconds,
  sessionAbsoluteSeconds: config.sessionAbsoluteSeconds,
  piwigoProviderNamespace: config.piwigoProviderNamespace,
  wabpProviderNamespace: config.wabpGalleryService.providerNamespace,
  galleryServiceIdentityVerifier,
  ...(drawpileExternalAuth ? { drawpileExternalAuth } : {}),
  ...(rockdevMediaGateway ? { rockdevMediaGateway } : {}),
  ...(catalogMediaObjectImporter ? { catalogMediaObjectImporter } : {}),
});

const shutdown = async (): Promise<void> => {
  await server.close();
  await Promise.all([pool.end(), catalogPool.end()]);
};

process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

await server.listen({ host: config.httpHost, port: config.httpPort });
