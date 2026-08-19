import { chmod, lstat, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

export const templateTokens = Object.freeze({
  hubClientId: "__TOPOMARE_HUB_CLIENT_ID__",
  hubClientSecret: "__TOPOMARE_HUB_CLIENT_SECRET__",
  hubOrigin: "__TOPOMARE_HUB_ORIGIN__",
  hubBaseUrl: "__TOPOMARE_HUB_BASE_URL__",
  hubRedirectUri: "__TOPOMARE_HUB_REDIRECT_URI__",
  galleryClientId: "__TOPOMARE_GALLERY_CLIENT_ID__",
  galleryClientSecret: "__TOPOMARE_GALLERY_CLIENT_SECRET__",
  galleryOrigin: "__TOPOMARE_GALLERY_ORIGIN__",
  galleryBaseUrl: "__TOPOMARE_GALLERY_BASE_URL__",
  galleryRedirectUri: "__TOPOMARE_GALLERY_REDIRECT_URI__",
  catalogClientId: "__TOPOMARE_CATALOG_CLIENT_ID__",
  catalogClientSecret: "__TOPOMARE_CATALOG_CLIENT_SECRET__",
  catalogOrigin: "__TOPOMARE_CATALOG_ORIGIN__",
  catalogBaseUrl: "__TOPOMARE_CATALOG_BASE_URL__",
  catalogRedirectUri: "__TOPOMARE_CATALOG_REDIRECT_URI__",
  rockdevClientId: "__TOPOMARE_ROCKDEV_CLIENT_ID__",
  rockdevClientSecret: "__TOPOMARE_ROCKDEV_CLIENT_SECRET__",
  rockdevOrigin: "__TOPOMARE_ROCKDEV_ORIGIN__",
  rockdevBaseUrl: "__TOPOMARE_ROCKDEV_BASE_URL__",
  rockdevRedirectUri: "__TOPOMARE_ROCKDEV_REDIRECT_URI__",
  rockdevDrawpileOrigin: "__TOPOMARE_ROCKDEV_DRAWPILE_ORIGIN__",
  rockdevDrawpileRedirectUri: "__TOPOMARE_ROCKDEV_DRAWPILE_REDIRECT_URI__",
  operatorConsoleClientId: "__TOPOMARE_OPERATOR_CONSOLE_CLIENT_ID__",
  operatorConsoleClientSecret: "__TOPOMARE_OPERATOR_CONSOLE_CLIENT_SECRET__",
  operatorConsoleOrigin: "__TOPOMARE_OPERATOR_CONSOLE_ORIGIN__",
  operatorConsoleBaseUrl: "__TOPOMARE_OPERATOR_CONSOLE_BASE_URL__",
  operatorConsoleRedirectUri: "__TOPOMARE_OPERATOR_CONSOLE_REDIRECT_URI__",
  operatorConsoleTailscaleOrigin: "__TOPOMARE_OPERATOR_CONSOLE_TAILSCALE_ORIGIN__",
  operatorConsoleTailscaleRedirectUri: "__TOPOMARE_OPERATOR_CONSOLE_TAILSCALE_REDIRECT_URI__",
  climbingIngestClientId: "__TOPOMARE_CLIMBING_INGEST_CLIENT_ID__",
  climbingIngestClientSecret: "__TOPOMARE_CLIMBING_INGEST_CLIENT_SECRET__",
  climbingIngestOrigin: "__TOPOMARE_CLIMBING_INGEST_ORIGIN__",
  climbingIngestBaseUrl: "__TOPOMARE_CLIMBING_INGEST_BASE_URL__",
  climbingIngestRedirectUri: "__TOPOMARE_CLIMBING_INGEST_REDIRECT_URI__",
  climbingIngestTailscaleOrigin: "__TOPOMARE_CLIMBING_INGEST_TAILSCALE_ORIGIN__",
  climbingIngestTailscaleRedirectUri: "__TOPOMARE_CLIMBING_INGEST_TAILSCALE_REDIRECT_URI__",
  wabpGalleryServiceClientId: "__TOPOMARE_WABP_GALLERY_SERVICE_CLIENT_ID__",
  wabpGalleryServiceClientSecret: "__TOPOMARE_WABP_GALLERY_SERVICE_CLIENT_SECRET__",
  piwigoGalleryCallbackClientId: "__TOPOMARE_PIWIGO_GALLERY_CALLBACK_CLIENT_ID__",
  piwigoGalleryCallbackClientSecret: "__TOPOMARE_PIWIGO_GALLERY_CALLBACK_CLIENT_SECRET__",
  wabpGalleryCallbackAudience: "__TOPOMARE_WABP_GALLERY_CALLBACK_AUDIENCE__"
});

const expectedTemplate = Object.freeze({
  hubClientId: templateTokens.hubClientId,
  hubClientSecret: templateTokens.hubClientSecret,
  hubOrigin: templateTokens.hubOrigin,
  hubBaseUrl: templateTokens.hubBaseUrl,
  hubRedirectUri: templateTokens.hubRedirectUri,
  galleryClientId: templateTokens.galleryClientId,
  galleryClientSecret: templateTokens.galleryClientSecret,
  galleryOrigin: templateTokens.galleryOrigin,
  galleryBaseUrl: templateTokens.galleryBaseUrl,
  galleryRedirectUri: templateTokens.galleryRedirectUri,
  catalogClientId: templateTokens.catalogClientId,
  catalogClientSecret: templateTokens.catalogClientSecret,
  catalogOrigin: templateTokens.catalogOrigin,
  catalogBaseUrl: templateTokens.catalogBaseUrl,
  catalogRedirectUri: templateTokens.catalogRedirectUri,
  rockdevClientId: templateTokens.rockdevClientId,
  rockdevClientSecret: templateTokens.rockdevClientSecret,
  rockdevOrigin: templateTokens.rockdevOrigin,
  rockdevBaseUrl: templateTokens.rockdevBaseUrl,
  rockdevRedirectUri: templateTokens.rockdevRedirectUri,
  rockdevDrawpileOrigin: templateTokens.rockdevDrawpileOrigin,
  rockdevDrawpileRedirectUri: templateTokens.rockdevDrawpileRedirectUri,
  operatorConsoleClientId: templateTokens.operatorConsoleClientId,
  operatorConsoleClientSecret: templateTokens.operatorConsoleClientSecret,
  operatorConsoleOrigin: templateTokens.operatorConsoleOrigin,
  operatorConsoleBaseUrl: templateTokens.operatorConsoleBaseUrl,
  operatorConsoleRedirectUri: templateTokens.operatorConsoleRedirectUri,
  operatorConsoleTailscaleOrigin: templateTokens.operatorConsoleTailscaleOrigin,
  operatorConsoleTailscaleRedirectUri: templateTokens.operatorConsoleTailscaleRedirectUri,
  climbingIngestClientId: templateTokens.climbingIngestClientId,
  climbingIngestClientSecret: templateTokens.climbingIngestClientSecret,
  climbingIngestOrigin: templateTokens.climbingIngestOrigin,
  climbingIngestBaseUrl: templateTokens.climbingIngestBaseUrl,
  climbingIngestRedirectUri: templateTokens.climbingIngestRedirectUri,
  climbingIngestTailscaleOrigin: templateTokens.climbingIngestTailscaleOrigin,
  climbingIngestTailscaleRedirectUri: templateTokens.climbingIngestTailscaleRedirectUri,
  wabpGalleryServiceClientId: templateTokens.wabpGalleryServiceClientId,
  wabpGalleryServiceClientSecret: templateTokens.wabpGalleryServiceClientSecret,
  piwigoGalleryCallbackClientId: templateTokens.piwigoGalleryCallbackClientId,
  piwigoGalleryCallbackClientSecret: templateTokens.piwigoGalleryCallbackClientSecret,
  wabpGalleryCallbackAudience: templateTokens.wabpGalleryCallbackAudience
});

function invariant(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function requireString(environment, name) {
  const value = environment[name];
  invariant(typeof value === "string" && value.length > 0, `${name} is required`);
  invariant(value === value.trim(), `${name} must not contain surrounding whitespace`);
  return value;
}

function validateIssuer(value) {
  const issuer = new URL(value);
  invariant(issuer.username === "" && issuer.password === "", "TOPOMARE_OIDC_ISSUER must not contain credentials");
  invariant(issuer.search === "" && issuer.hash === "", "TOPOMARE_OIDC_ISSUER must not contain a query or fragment");
  invariant(issuer.pathname.replace(/\/$/, "") === "/realms/topomare", "TOPOMARE_OIDC_ISSUER must identify the topomare realm");
  invariant(issuer.protocol === "https:" || isLoopbackHttp(issuer), "TOPOMARE_OIDC_ISSUER must use HTTPS except on loopback");
  return issuer;
}

function isLoopbackHttp(url) {
  const hostname = url.hostname.toLowerCase();
  const isLocalhostName = hostname === "localhost" || hostname.endsWith(".localhost");
  return url.protocol === "http:" && (["127.0.0.1", "[::1]"].includes(hostname) || isLocalhostName);
}

function validateOrigin(value, name) {
  const origin = new URL(value);
  invariant(origin.username === "" && origin.password === "", `${name} must not contain credentials`);
  invariant(origin.pathname === "/" && origin.search === "" && origin.hash === "", `${name} must be an origin without a path, query, or fragment`);
  invariant(origin.protocol === "https:" || isLoopbackHttp(origin), `${name} must use HTTPS except on loopback`);
  invariant(origin.origin === value, `${name} must use its canonical origin form`);
  return origin.origin;
}

function validateTailscaleOrigin(value, name) {
  const origin = validateOrigin(value, name);
  const parsed = new URL(origin);
  const labels = parsed.hostname.toLowerCase().split(".");
  invariant(
    parsed.port === "" &&
      labels.length >= 4 &&
      labels.at(-2) === "ts" &&
      labels.at(-1) === "net" &&
      labels.slice(0, -2).every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)),
    `${name} must use one exact Tailscale HTTPS hostname`
  );
  return origin;
}

async function readClientSecret(filename, name, workingDirectory) {
  const resolved = path.resolve(workingDirectory, filename);
  const raw = await readFile(resolved, "utf8");
  const secret = raw.endsWith("\r\n") ? raw.slice(0, -2) : raw.endsWith("\n") ? raw.slice(0, -1) : raw;
  invariant(secret.length >= 32, `${name} must contain at least 32 characters`);
  invariant(!/[\r\n]/u.test(secret), `${name} must contain exactly one line`);
  invariant(secret === secret.trim(), `${name} must not contain surrounding whitespace`);
  return secret;
}

export async function readRealmTemplate(templatePath) {
  return JSON.parse(await readFile(templatePath, "utf8"));
}

function replaceTokens(value, replacements) {
  if (Array.isArray(value)) {
    return value.map((entry) => replaceTokens(entry, replacements));
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, replaceTokens(entry, replacements)]));
  }
  if (typeof value !== "string") {
    return value;
  }
  if (Object.hasOwn(replacements, value)) {
    return replacements[value];
  }
  invariant(!value.includes("__TOPOMARE_"), `unknown or embedded realm template token: ${value}`);
  return value;
}

export async function renderRealmConfiguration({ environment, templatePath, workingDirectory = process.cwd() }) {
  const issuer = validateIssuer(requireString(environment, "TOPOMARE_OIDC_ISSUER"));
  invariant(requireString(environment, "TOPOMARE_OIDC_AUDIENCE") === "topomare-api", "TOPOMARE_OIDC_AUDIENCE must be topomare-api");

  const hubClientId = requireString(environment, "TOPOMARE_HUB_OIDC_CLIENT_ID");
  const galleryClientId = requireString(environment, "TOPOMARE_GALLERY_OIDC_CLIENT_ID");
  const catalogClientId = requireString(environment, "TOPOMARE_CATALOG_OIDC_CLIENT_ID");
  const rockdevClientId = requireString(environment, "TOPOMARE_ROCKDEV_OIDC_CLIENT_ID");
  const operatorConsoleClientId = requireString(
    environment,
    "TOPOMARE_OPERATOR_CONSOLE_OIDC_CLIENT_ID"
  );
  const climbingIngestClientId = requireString(
    environment,
    "TOPOMARE_CLIMBING_INGEST_OIDC_CLIENT_ID"
  );
  const wabpGalleryServiceClientId = requireString(
    environment,
    "TOPOMARE_WABP_GALLERY_SERVICE_OIDC_CLIENT_ID"
  );
  const piwigoGalleryCallbackClientId = requireString(
    environment,
    "TOPOMARE_PIWIGO_GALLERY_CALLBACK_OIDC_CLIENT_ID"
  );
  const wabpGalleryCallbackAudience = requireString(
    environment,
    "TOPOMARE_WABP_GALLERY_CALLBACK_OIDC_AUDIENCE"
  );
  invariant(
    wabpGalleryCallbackAudience === "wabp-gallery-callback",
    "TOPOMARE_WABP_GALLERY_CALLBACK_OIDC_AUDIENCE must be wabp-gallery-callback"
  );
  const interactiveClientIds = [
    hubClientId,
    galleryClientId,
    catalogClientId,
    rockdevClientId,
    operatorConsoleClientId,
    climbingIngestClientId
  ];
  invariant(new Set(interactiveClientIds).size === interactiveClientIds.length, "interactive OIDC client IDs must differ");
  invariant(!interactiveClientIds.includes("topomare-api"), "interactive client IDs must differ from the API audience");
  invariant(
    wabpGalleryServiceClientId !== "topomare-api" &&
      wabpGalleryServiceClientId !== wabpGalleryCallbackAudience &&
      !interactiveClientIds.includes(wabpGalleryServiceClientId),
    "the WABP Gallery service client ID must differ from resource audiences and interactive clients"
  );
  invariant(
    piwigoGalleryCallbackClientId !== "topomare-api" &&
      piwigoGalleryCallbackClientId !== wabpGalleryCallbackAudience &&
      piwigoGalleryCallbackClientId !== wabpGalleryServiceClientId &&
      !interactiveClientIds.includes(piwigoGalleryCallbackClientId),
    "the Piwigo Gallery callback client ID must differ from audiences and all other clients"
  );

  const hubOrigin = validateOrigin(requireString(environment, "TOPOMARE_HUB_ORIGIN"), "TOPOMARE_HUB_ORIGIN");
  const galleryOrigin = validateOrigin(requireString(environment, "TOPOMARE_GALLERY_ORIGIN"), "TOPOMARE_GALLERY_ORIGIN");
  const catalogOrigin = validateOrigin(requireString(environment, "TOPOMARE_CATALOG_ORIGIN"), "TOPOMARE_CATALOG_ORIGIN");
  const rockdevOrigin = validateOrigin(requireString(environment, "TOPOMARE_ROCKDEV_ORIGIN"), "TOPOMARE_ROCKDEV_ORIGIN");
  const rockdevDrawpileOrigin = validateOrigin(
    requireString(environment, "TOPOMARE_ROCKDEV_DRAWPILE_CLIENT_URL"),
    "TOPOMARE_ROCKDEV_DRAWPILE_CLIENT_URL"
  );
  invariant(
    rockdevDrawpileOrigin === "https://rockdevdraw.topomare.de",
    "TOPOMARE_ROCKDEV_DRAWPILE_CLIENT_URL must be https://rockdevdraw.topomare.de"
  );
  const operatorConsoleOrigin = validateOrigin(
    requireString(environment, "TOPOMARE_OPERATOR_CONSOLE_ORIGIN"),
    "TOPOMARE_OPERATOR_CONSOLE_ORIGIN"
  );
  invariant(
    operatorConsoleOrigin === "https://wabp.topomare.de",
    "TOPOMARE_OPERATOR_CONSOLE_ORIGIN must be https://wabp.topomare.de"
  );
  const operatorConsoleTailscaleOrigin = validateTailscaleOrigin(
    requireString(environment, "TOPOMARE_OPERATOR_CONSOLE_TAILSCALE_ORIGIN"),
    "TOPOMARE_OPERATOR_CONSOLE_TAILSCALE_ORIGIN"
  );
  const climbingIngestOrigin = validateOrigin(
    requireString(environment, "TOPOMARE_CLIMBING_INGEST_ORIGIN"),
    "TOPOMARE_CLIMBING_INGEST_ORIGIN"
  );
  invariant(
    climbingIngestOrigin === "https://rockingest.topomare.de",
    "TOPOMARE_CLIMBING_INGEST_ORIGIN must be https://rockingest.topomare.de"
  );
  const climbingIngestTailscaleOrigin = validateTailscaleOrigin(
    requireString(environment, "TOPOMARE_CLIMBING_INGEST_TAILSCALE_ORIGIN"),
    "TOPOMARE_CLIMBING_INGEST_TAILSCALE_ORIGIN"
  );
  const interactiveOrigins = [
    hubOrigin,
    galleryOrigin,
    catalogOrigin,
    rockdevOrigin,
    rockdevDrawpileOrigin,
    operatorConsoleOrigin,
    operatorConsoleTailscaleOrigin,
    climbingIngestOrigin,
    climbingIngestTailscaleOrigin
  ];
  invariant(new Set(interactiveOrigins).size === interactiveOrigins.length, "interactive origins must differ");
  invariant(new Set(interactiveOrigins.map((origin) => new URL(origin).hostname)).size === interactiveOrigins.length, "interactive origins must use distinct hostnames for cookie isolation");

  const hubClientSecret = await readClientSecret(
    requireString(environment, "TOPOMARE_HUB_OIDC_CLIENT_SECRET_FILE"),
    "TOPOMARE_HUB_OIDC_CLIENT_SECRET_FILE",
    workingDirectory
  );
  const galleryClientSecret = await readClientSecret(
    requireString(environment, "TOPOMARE_GALLERY_OIDC_CLIENT_SECRET_FILE"),
    "TOPOMARE_GALLERY_OIDC_CLIENT_SECRET_FILE",
    workingDirectory
  );
  const catalogClientSecret = await readClientSecret(
    requireString(environment, "TOPOMARE_CATALOG_OIDC_CLIENT_SECRET_FILE"),
    "TOPOMARE_CATALOG_OIDC_CLIENT_SECRET_FILE",
    workingDirectory
  );
  const rockdevClientSecret = await readClientSecret(
    requireString(environment, "TOPOMARE_ROCKDEV_OIDC_CLIENT_SECRET_FILE"),
    "TOPOMARE_ROCKDEV_OIDC_CLIENT_SECRET_FILE",
    workingDirectory
  );
  const operatorConsoleClientSecret = await readClientSecret(
    requireString(environment, "TOPOMARE_OPERATOR_CONSOLE_OIDC_CLIENT_SECRET_FILE"),
    "TOPOMARE_OPERATOR_CONSOLE_OIDC_CLIENT_SECRET_FILE",
    workingDirectory
  );
  const climbingIngestClientSecret = await readClientSecret(
    requireString(environment, "TOPOMARE_CLIMBING_INGEST_OIDC_CLIENT_SECRET_FILE"),
    "TOPOMARE_CLIMBING_INGEST_OIDC_CLIENT_SECRET_FILE",
    workingDirectory
  );
  const wabpGalleryServiceClientSecret = await readClientSecret(
    requireString(environment, "TOPOMARE_WABP_GALLERY_SERVICE_OIDC_CLIENT_SECRET_FILE"),
    "TOPOMARE_WABP_GALLERY_SERVICE_OIDC_CLIENT_SECRET_FILE",
    workingDirectory
  );
  const piwigoGalleryCallbackClientSecret = await readClientSecret(
    requireString(environment, "TOPOMARE_PIWIGO_GALLERY_CALLBACK_OIDC_CLIENT_SECRET_FILE"),
    "TOPOMARE_PIWIGO_GALLERY_CALLBACK_OIDC_CLIENT_SECRET_FILE",
    workingDirectory
  );
  const interactiveClientSecrets = [
    hubClientSecret,
    galleryClientSecret,
    catalogClientSecret,
    rockdevClientSecret,
    operatorConsoleClientSecret,
    climbingIngestClientSecret
  ];
  invariant(new Set(interactiveClientSecrets).size === interactiveClientSecrets.length, "interactive OIDC client secrets must differ");
  invariant(
    !interactiveClientSecrets.includes(wabpGalleryServiceClientSecret),
    "the WABP Gallery service client secret must differ from interactive client secrets"
  );
  invariant(
    !interactiveClientSecrets.includes(piwigoGalleryCallbackClientSecret) &&
      piwigoGalleryCallbackClientSecret !== wabpGalleryServiceClientSecret,
    "the Piwigo Gallery callback client secret must differ from every other client secret"
  );

  const replacements = {
    [templateTokens.hubClientId]: hubClientId,
    [templateTokens.hubClientSecret]: hubClientSecret,
    [templateTokens.hubOrigin]: hubOrigin,
    [templateTokens.hubBaseUrl]: `${hubOrigin}/`,
    [templateTokens.hubRedirectUri]: `${hubOrigin}/api/v1/auth/callback`,
    [templateTokens.galleryClientId]: galleryClientId,
    [templateTokens.galleryClientSecret]: galleryClientSecret,
    [templateTokens.galleryOrigin]: galleryOrigin,
    [templateTokens.galleryBaseUrl]: `${galleryOrigin}/`,
    [templateTokens.galleryRedirectUri]: `${galleryOrigin}/api/v1/auth/callback`,
    [templateTokens.catalogClientId]: catalogClientId,
    [templateTokens.catalogClientSecret]: catalogClientSecret,
    [templateTokens.catalogOrigin]: catalogOrigin,
    [templateTokens.catalogBaseUrl]: `${catalogOrigin}/`,
    [templateTokens.catalogRedirectUri]: `${catalogOrigin}/api/v1/auth/callback`,
    [templateTokens.rockdevClientId]: rockdevClientId,
    [templateTokens.rockdevClientSecret]: rockdevClientSecret,
    [templateTokens.rockdevOrigin]: rockdevOrigin,
    [templateTokens.rockdevBaseUrl]: `${rockdevOrigin}/`,
    [templateTokens.rockdevRedirectUri]: `${rockdevOrigin}/api/v1/auth/callback`,
    [templateTokens.rockdevDrawpileOrigin]: rockdevDrawpileOrigin,
    [templateTokens.rockdevDrawpileRedirectUri]:
      `${rockdevDrawpileOrigin}/api/v1/auth/callback`,
    [templateTokens.operatorConsoleClientId]: operatorConsoleClientId,
    [templateTokens.operatorConsoleClientSecret]: operatorConsoleClientSecret,
    [templateTokens.operatorConsoleOrigin]: operatorConsoleOrigin,
    [templateTokens.operatorConsoleBaseUrl]: `${operatorConsoleOrigin}/`,
    [templateTokens.operatorConsoleRedirectUri]: `${operatorConsoleOrigin}/api/v1/auth/callback`,
    [templateTokens.operatorConsoleTailscaleOrigin]: operatorConsoleTailscaleOrigin,
    [templateTokens.operatorConsoleTailscaleRedirectUri]:
      `${operatorConsoleTailscaleOrigin}/api/v1/auth/callback`,
    [templateTokens.climbingIngestClientId]: climbingIngestClientId,
    [templateTokens.climbingIngestClientSecret]: climbingIngestClientSecret,
    [templateTokens.climbingIngestOrigin]: climbingIngestOrigin,
    [templateTokens.climbingIngestBaseUrl]: `${climbingIngestOrigin}/`,
    [templateTokens.climbingIngestRedirectUri]:
      `${climbingIngestOrigin}/api/v1/auth/callback`,
    [templateTokens.climbingIngestTailscaleOrigin]: climbingIngestTailscaleOrigin,
    [templateTokens.climbingIngestTailscaleRedirectUri]:
      `${climbingIngestTailscaleOrigin}/api/v1/auth/callback`,
    [templateTokens.wabpGalleryServiceClientId]: wabpGalleryServiceClientId,
    [templateTokens.wabpGalleryServiceClientSecret]: wabpGalleryServiceClientSecret,
    [templateTokens.piwigoGalleryCallbackClientId]: piwigoGalleryCallbackClientId,
    [templateTokens.piwigoGalleryCallbackClientSecret]: piwigoGalleryCallbackClientSecret,
    [templateTokens.wabpGalleryCallbackAudience]: wabpGalleryCallbackAudience
  };

  const realm = replaceTokens(await readRealmTemplate(templatePath), replacements);
  const expected = {
    hubClientId,
    hubClientSecret,
    hubOrigin,
    hubBaseUrl: `${hubOrigin}/`,
    hubRedirectUri: `${hubOrigin}/api/v1/auth/callback`,
    galleryClientId,
    galleryClientSecret,
    galleryOrigin,
    galleryBaseUrl: `${galleryOrigin}/`,
    galleryRedirectUri: `${galleryOrigin}/api/v1/auth/callback`,
    catalogClientId,
    catalogClientSecret,
    catalogOrigin,
    catalogBaseUrl: `${catalogOrigin}/`,
    catalogRedirectUri: `${catalogOrigin}/api/v1/auth/callback`,
    rockdevClientId,
    rockdevClientSecret,
    rockdevOrigin,
    rockdevBaseUrl: `${rockdevOrigin}/`,
    rockdevRedirectUri: `${rockdevOrigin}/api/v1/auth/callback`,
    rockdevDrawpileOrigin,
    rockdevDrawpileRedirectUri:
      `${rockdevDrawpileOrigin}/api/v1/auth/callback`,
    operatorConsoleClientId,
    operatorConsoleClientSecret,
    operatorConsoleOrigin,
    operatorConsoleBaseUrl: `${operatorConsoleOrigin}/`,
    operatorConsoleRedirectUri: `${operatorConsoleOrigin}/api/v1/auth/callback`,
    operatorConsoleTailscaleOrigin,
    operatorConsoleTailscaleRedirectUri:
      `${operatorConsoleTailscaleOrigin}/api/v1/auth/callback`,
    climbingIngestClientId,
    climbingIngestClientSecret,
    climbingIngestOrigin,
    climbingIngestBaseUrl: `${climbingIngestOrigin}/`,
    climbingIngestRedirectUri: `${climbingIngestOrigin}/api/v1/auth/callback`,
    climbingIngestTailscaleOrigin,
    climbingIngestTailscaleRedirectUri:
      `${climbingIngestTailscaleOrigin}/api/v1/auth/callback`,
    wabpGalleryServiceClientId,
    wabpGalleryServiceClientSecret,
    piwigoGalleryCallbackClientId,
    piwigoGalleryCallbackClientSecret,
    wabpGalleryCallbackAudience
  };
  validateRealmConfiguration(realm, expected);
  return { realm, issuer };
}

function findClient(realm, clientId) {
  return realm.clients?.find((client) => client.clientId === clientId);
}

function validateInteractiveClient(client, expected, label) {
  invariant(client !== undefined, `${label} client is missing`);
  invariant(client.enabled === true, `${label} client must be enabled`);
  invariant(client.protocol === "openid-connect", `${label} client must use OpenID Connect`);
  invariant(client.clientAuthenticatorType === "client-secret", `${label} client must use client-secret authentication`);
  invariant(client.secret === expected.clientSecret, `${label} client secret is not the expected secret or template token`);
  invariant(client.bearerOnly === false && client.publicClient === false, `${label} client must be confidential`);
  invariant(client.standardFlowEnabled === true, `${label} client must enable authorization code flow`);
  invariant(client.implicitFlowEnabled === false, `${label} client must disable implicit flow`);
  invariant(client.directAccessGrantsEnabled === false, `${label} client must disable password/direct grants`);
  invariant(client.serviceAccountsEnabled === false, `${label} client must disable service accounts`);
  invariant(client.authorizationServicesEnabled === false, `${label} client must not own application authorization`);
  invariant(client.fullScopeAllowed === false, `${label} client must not receive unconstrained realm scopes`);
  invariant(client.attributes?.["pkce.code.challenge.method"] === "S256", `${label} client must require S256 PKCE`);
  invariant(client.rootUrl === expected.origin, `${label} client root URL must equal its exact origin`);
  invariant(client.baseUrl === expected.baseUrl, `${label} client base URL must equal its exact origin`);
  const redirectUris = expected.redirectUris ?? [expected.redirectUri];
  const webOrigins = expected.webOrigins ?? [expected.origin];
  invariant(JSON.stringify(client.redirectUris) === JSON.stringify(redirectUris), `${label} client must have its exact callback URI set`);
  invariant(JSON.stringify(client.webOrigins) === JSON.stringify(webOrigins), `${label} client must have its exact web-origin set`);
  invariant(!client.redirectUris.some((uri) => uri.includes("*")), `${label} redirect URI must not contain a wildcard`);
  invariant(client.defaultClientScopes?.includes("topomare-api-audience"), `${label} client must include the API audience scope`);
}

function validateBearerAudienceClient(client, clientId, label) {
  invariant(client !== undefined, `${label} audience client is missing`);
  invariant(client.clientId === clientId, `${label} audience client ID is invalid`);
  invariant(client.enabled === true, `${label} audience client must be enabled`);
  invariant(client.protocol === "openid-connect", `${label} audience client must use OpenID Connect`);
  invariant(client.bearerOnly === true && client.publicClient === false, `${label} must be bearer-only`);
  invariant(
    client.standardFlowEnabled === false &&
      client.implicitFlowEnabled === false &&
      client.directAccessGrantsEnabled === false &&
      client.serviceAccountsEnabled === false,
    `${label} audience client must expose no login or service-account grant`
  );
  invariant(client.authorizationServicesEnabled === false, `${label} audience client must not own authorization`);
  invariant(client.fullScopeAllowed === false, `${label} audience client must not receive realm scopes`);
  invariant(JSON.stringify(client.redirectUris) === "[]", `${label} audience client must have no redirects`);
  invariant(JSON.stringify(client.webOrigins) === "[]", `${label} audience client must have no web origins`);
  invariant(!Object.hasOwn(client, "secret"), `${label} audience client must have no client secret`);
}

function validateServiceAccountClient(client, expected, label) {
  invariant(client !== undefined, `${label} client is missing`);
  invariant(client.enabled === true, `${label} client must be enabled`);
  invariant(client.protocol === "openid-connect", `${label} client must use OpenID Connect`);
  invariant(client.clientAuthenticatorType === "client-secret", `${label} client must use client-secret authentication`);
  invariant(client.secret === expected.clientSecret, `${label} client secret is not the expected secret or template token`);
  invariant(client.bearerOnly === false && client.publicClient === false, `${label} client must be confidential`);
  invariant(client.standardFlowEnabled === false, `${label} client must disable browser authorization-code flow`);
  invariant(client.implicitFlowEnabled === false, `${label} client must disable implicit flow`);
  invariant(client.directAccessGrantsEnabled === false, `${label} client must disable password/direct grants`);
  invariant(client.serviceAccountsEnabled === true, `${label} client must enable client credentials`);
  invariant(client.authorizationServicesEnabled === false, `${label} client must not own application authorization`);
  invariant(client.fullScopeAllowed === false, `${label} client must not receive unconstrained realm scopes`);
  invariant(client.frontchannelLogout === false, `${label} client must disable browser logout`);
  invariant(JSON.stringify(client.redirectUris) === "[]", `${label} client must have no redirect URIs`);
  invariant(JSON.stringify(client.webOrigins) === "[]", `${label} client must have no web origins`);
  invariant(!Object.hasOwn(client, "rootUrl") && !Object.hasOwn(client, "baseUrl"), `${label} client must have no browser URLs`);
  invariant(
    client.attributes?.["oauth2.device.authorization.grant.enabled"] === "false" &&
      client.attributes?.["oidc.ciba.grant.enabled"] === "false",
    `${label} client must disable device and CIBA grants`
  );
  invariant(
    JSON.stringify(client.defaultClientScopes) === JSON.stringify([expected.audienceScope]),
    `${label} client must receive only its exact audience scope`
  );
  invariant(JSON.stringify(client.optionalClientScopes) === "[]", `${label} client must have no optional scopes`);
  invariant((client.protocolMappers ?? []).length === 0, `${label} client must have no direct protocol mappers`);
}

export function validateRealmConfiguration(realm, expected = expectedTemplate) {
  invariant(realm !== null && typeof realm === "object" && !Array.isArray(realm), "realm must be a JSON object");
  invariant(realm.realm === "topomare", "realm name must be topomare");
  invariant(realm.enabled === true, "realm must be enabled");
  invariant(realm.sslRequired === "external", "realm must require TLS outside local development");
  invariant(realm.registrationAllowed === false, "unmediated Keycloak self-registration must remain disabled");
  invariant(realm.loginWithEmailAllowed === false, "email must not act as the cross-service login identifier");
  invariant(realm.bruteForceProtected === true, "brute-force protection must be enabled");
  invariant(realm.defaultSignatureAlgorithm === "RS256", "realm access tokens must use RS256");

  invariant(realm.webAuthnPolicyUserVerificationRequirement === "preferred", "second-factor WebAuthn must prefer user verification");
  invariant(realm.webAuthnPolicyResidentKey === "preferred", "WebAuthn discoverable credentials must be preferred");
  invariant(realm.webAuthnPolicyAvoidSameAuthenticatorRegister === true, "duplicate WebAuthn authenticators must be rejected");
  invariant(!Object.hasOwn(realm, "webAuthnPolicyRequireResidentKey"), "deprecated WebAuthn resident-key policy must not be used");
  invariant(realm.webAuthnPolicyPasswordlessResidentKey === "required", "passkeys must require discoverable credentials");
  invariant(realm.webAuthnPolicyPasswordlessUserVerificationRequirement === "required", "passkeys must require user verification");
  invariant(realm.webAuthnPolicyPasswordlessAvoidSameAuthenticatorRegister === true, "duplicate passkeys must be rejected");
  invariant(!Object.hasOwn(realm, "webAuthnPolicyPasswordlessRequireResidentKey"), "deprecated passkey resident-key policy must not be used");
  invariant(realm.webAuthnPolicyPasswordlessPasskeysEnabled === true, "passkey login support must be enabled");
  invariant(realm.webAuthnPolicyPasswordlessMediation === "conditional", "passkeys must use conditional mediation");
  invariant(realm.requiredActions?.some((action) => action.alias === "webauthn-register" && action.enabled === true), "WebAuthn registration action must be enabled");
  invariant(realm.requiredActions?.some((action) => action.alias === "webauthn-register-passwordless" && action.enabled === true), "passkey registration action must be enabled");

  const realmRoles = realm.roles?.realm ?? [];
  invariant(realmRoles.length === 1, "the realm may contain only the owner bootstrap role");
  invariant(realmRoles[0].name === "platform-operator-bootstrap", "the sole realm role must be platform-operator-bootstrap");
  invariant(realmRoles[0].composite === false && realmRoles[0].clientRole === false, "the bootstrap marker must be a simple realm role");
  invariant(realmRoles[0].description?.includes("grants no Topomare application access"), "the bootstrap role must state its non-authoritative boundary");
  invariant(Array.isArray(realm.users) && realm.users.length === 0, "realm import must not contain users or credentials");

  const clients = realm.clients ?? [];
  invariant(clients.length === 10, "realm must contain exactly two resource audiences, six interactive clients, and two isolated Gallery service clients");
  invariant(new Set(clients.map((client) => client.clientId)).size === clients.length, "OIDC client IDs must be unique");
  invariant(
    clients.filter((client) => client.serviceAccountsEnabled === true).length === 2,
    "realm must contain exactly two isolated service-account clients"
  );

  validateBearerAudienceClient(findClient(realm, "topomare-api"), "topomare-api", "Topomare API");
  validateBearerAudienceClient(
    findClient(realm, expected.wabpGalleryCallbackAudience),
    expected.wabpGalleryCallbackAudience,
    "WABP Gallery callback"
  );

  validateInteractiveClient(findClient(realm, expected.hubClientId), {
    clientSecret: expected.hubClientSecret,
    origin: expected.hubOrigin,
    baseUrl: expected.hubBaseUrl,
    redirectUri: expected.hubRedirectUri
  }, "hub");
  validateInteractiveClient(findClient(realm, expected.galleryClientId), {
    clientSecret: expected.galleryClientSecret,
    origin: expected.galleryOrigin,
    baseUrl: expected.galleryBaseUrl,
    redirectUri: expected.galleryRedirectUri
  }, "gallery");
  validateInteractiveClient(findClient(realm, expected.catalogClientId), {
    clientSecret: expected.catalogClientSecret,
    origin: expected.catalogOrigin,
    baseUrl: expected.catalogBaseUrl,
    redirectUri: expected.catalogRedirectUri
  }, "catalog");
  validateInteractiveClient(findClient(realm, expected.rockdevClientId), {
    clientSecret: expected.rockdevClientSecret,
    origin: expected.rockdevOrigin,
    baseUrl: expected.rockdevBaseUrl,
    redirectUris: [
      expected.rockdevRedirectUri,
      expected.rockdevDrawpileRedirectUri
    ],
    webOrigins: [
      expected.rockdevOrigin,
      expected.rockdevDrawpileOrigin
    ]
  }, "Rockdev");
  validateInteractiveClient(findClient(realm, expected.operatorConsoleClientId), {
    clientSecret: expected.operatorConsoleClientSecret,
    origin: expected.operatorConsoleOrigin,
    baseUrl: expected.operatorConsoleBaseUrl,
    redirectUris: [
      expected.operatorConsoleRedirectUri,
      expected.operatorConsoleTailscaleRedirectUri
    ],
    webOrigins: [
      expected.operatorConsoleOrigin,
      expected.operatorConsoleTailscaleOrigin
    ]
  }, "operator console");
  validateInteractiveClient(findClient(realm, expected.climbingIngestClientId), {
    clientSecret: expected.climbingIngestClientSecret,
    origin: expected.climbingIngestOrigin,
    baseUrl: expected.climbingIngestBaseUrl,
    redirectUris: [
      expected.climbingIngestRedirectUri,
      expected.climbingIngestTailscaleRedirectUri
    ],
    webOrigins: [
      expected.climbingIngestOrigin,
      expected.climbingIngestTailscaleOrigin
    ]
  }, "climbing-ingest");
  validateServiceAccountClient(findClient(realm, expected.wabpGalleryServiceClientId), {
    clientSecret: expected.wabpGalleryServiceClientSecret,
    audienceScope: "topomare-api-audience"
  }, "WABP Gallery service");
  validateServiceAccountClient(findClient(realm, expected.piwigoGalleryCallbackClientId), {
    clientSecret: expected.piwigoGalleryCallbackClientSecret,
    audienceScope: "wabp-gallery-callback-audience"
  }, "Piwigo Gallery callback service");

  const audienceScope = realm.clientScopes?.find((scope) => scope.name === "topomare-api-audience");
  invariant(realm.clientScopes?.length === 2, "realm must contain exactly the two resource audience scopes");
  invariant(audienceScope !== undefined, "topomare-api-audience client scope is missing");
  const audienceMapper = audienceScope.protocolMappers?.find((mapper) => mapper.protocolMapper === "oidc-audience-mapper");
  invariant(audienceMapper?.config?.["included.client.audience"] === "topomare-api", "audience mapper must target topomare-api");
  invariant(audienceMapper?.config?.["access.token.claim"] === "true", "API audience must be emitted in access tokens");
  invariant(audienceMapper?.config?.["id.token.claim"] === "false", "API audience must not be added to ID tokens");
  invariant(
    audienceMapper?.config?.["introspection.token.claim"] === "true",
    "API audience must be emitted in token introspection",
  );

  const callbackAudienceScope = realm.clientScopes?.find(
    (scope) => scope.name === "wabp-gallery-callback-audience"
  );
  invariant(callbackAudienceScope !== undefined, "wabp-gallery-callback-audience client scope is missing");
  const callbackAudienceMapper = callbackAudienceScope.protocolMappers?.find(
    (mapper) => mapper.protocolMapper === "oidc-audience-mapper"
  );
  invariant(
    callbackAudienceMapper?.config?.["included.client.audience"] === expected.wabpGalleryCallbackAudience,
    "callback audience mapper must target the exact WABP callback audience"
  );
  invariant(
    callbackAudienceMapper?.config?.["access.token.claim"] === "true",
    "WABP callback audience must be emitted in access tokens"
  );
  invariant(
    callbackAudienceMapper?.config?.["id.token.claim"] === "false",
    "WABP callback audience must not be added to ID tokens"
  );
  invariant(
    callbackAudienceMapper?.config?.["introspection.token.claim"] === "true",
    "WABP callback audience must be emitted in token introspection"
  );

  return realm;
}

export async function writeRealmConfiguration(outputPath, realm) {
  const resolved = path.resolve(outputPath);
  const parent = path.dirname(resolved);
  await mkdir(parent, { recursive: true, mode: 0o700 });

  try {
    const existing = await lstat(resolved);
    invariant(!existing.isSymbolicLink(), "realm output path must not be a symbolic link");
  } catch (error) {
    if (error?.code !== "ENOENT") {
      throw error;
    }
  }

  const temporary = `${resolved}.${process.pid}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(realm, null, 2)}\n`, { encoding: "utf8", flag: "wx", mode: 0o600 });
    await rename(temporary, resolved);
    await chmod(resolved, 0o600);
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
  return resolved;
}
