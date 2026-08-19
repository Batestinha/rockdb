import assert from "node:assert/strict";
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  readRealmTemplate,
  renderRealmConfiguration,
  templateTokens,
  validateRealmConfiguration,
  writeRealmConfiguration
} from "../config.mjs";

const directory = path.dirname(fileURLToPath(import.meta.url));
const templatePath = path.resolve(directory, "../realm.template.json");
const composePath = path.resolve(directory, "../compose.yaml");

async function fixtureEnvironment() {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "topomare-keycloak-test-"));
  const hubSecretFile = path.join(temporary, "hub-secret");
  const gallerySecretFile = path.join(temporary, "gallery-secret");
  const catalogSecretFile = path.join(temporary, "catalog-secret");
  const rockdevSecretFile = path.join(temporary, "rockdev-secret");
  const operatorConsoleSecretFile = path.join(temporary, "operator-console-secret");
  const climbingIngestSecretFile = path.join(temporary, "climbing-ingest-secret");
  const wabpGalleryServiceSecretFile = path.join(temporary, "wabp-gallery-service-secret");
  const piwigoGalleryCallbackSecretFile = path.join(temporary, "piwigo-gallery-callback-secret");
  await writeFile(hubSecretFile, `${"h".repeat(48)}\n`, { mode: 0o600 });
  await writeFile(gallerySecretFile, `${"g".repeat(48)}\n`, { mode: 0o600 });
  await writeFile(catalogSecretFile, `${"c".repeat(48)}\n`, { mode: 0o600 });
  await writeFile(rockdevSecretFile, `${"r".repeat(48)}\n`, { mode: 0o600 });
  await writeFile(operatorConsoleSecretFile, `${"o".repeat(48)}\n`, { mode: 0o600 });
  await writeFile(climbingIngestSecretFile, `${"i".repeat(48)}\n`, { mode: 0o600 });
  await writeFile(wabpGalleryServiceSecretFile, `${"w".repeat(48)}\n`, { mode: 0o600 });
  await writeFile(piwigoGalleryCallbackSecretFile, `${"p".repeat(48)}\n`, { mode: 0o600 });
  return {
    temporary,
    environment: {
      TOPOMARE_OIDC_ISSUER: "http://127.0.0.1:58080/realms/topomare",
      TOPOMARE_OIDC_AUDIENCE: "topomare-api",
      TOPOMARE_HUB_ORIGIN: "http://hub.localhost:5173",
      TOPOMARE_GALLERY_ORIGIN: "http://gallery.localhost:5176",
      TOPOMARE_CATALOG_ORIGIN: "http://catalog.localhost:5174",
      TOPOMARE_ROCKDEV_ORIGIN: "http://rockdev.localhost:5175",
      TOPOMARE_ROCKDEV_DRAWPILE_CLIENT_URL: "https://rockdevdraw.topomare.de",
      TOPOMARE_OPERATOR_CONSOLE_ORIGIN: "https://wabp.topomare.de",
      TOPOMARE_OPERATOR_CONSOLE_TAILSCALE_ORIGIN:
        "https://wa-bot-operator-console.example.ts.net",
      TOPOMARE_CLIMBING_INGEST_ORIGIN: "https://rockingest.topomare.de",
      TOPOMARE_CLIMBING_INGEST_TAILSCALE_ORIGIN:
        "https://climbing-ingest.example.ts.net",
      TOPOMARE_HUB_OIDC_CLIENT_ID: "topomare-hub",
      TOPOMARE_HUB_OIDC_CLIENT_SECRET_FILE: hubSecretFile,
      TOPOMARE_GALLERY_OIDC_CLIENT_ID: "topomare-gallery",
      TOPOMARE_GALLERY_OIDC_CLIENT_SECRET_FILE: gallerySecretFile,
      TOPOMARE_CATALOG_OIDC_CLIENT_ID: "topomare-catalog",
      TOPOMARE_CATALOG_OIDC_CLIENT_SECRET_FILE: catalogSecretFile,
      TOPOMARE_ROCKDEV_OIDC_CLIENT_ID: "topomare-rockdev",
      TOPOMARE_ROCKDEV_OIDC_CLIENT_SECRET_FILE: rockdevSecretFile,
      TOPOMARE_OPERATOR_CONSOLE_OIDC_CLIENT_ID: "topomare-operator-console",
      TOPOMARE_OPERATOR_CONSOLE_OIDC_CLIENT_SECRET_FILE: operatorConsoleSecretFile,
      TOPOMARE_CLIMBING_INGEST_OIDC_CLIENT_ID: "topomare-climbing-ingest",
      TOPOMARE_CLIMBING_INGEST_OIDC_CLIENT_SECRET_FILE: climbingIngestSecretFile,
      TOPOMARE_WABP_GALLERY_SERVICE_OIDC_CLIENT_ID: "topomare-wabp-gallery-service",
      TOPOMARE_WABP_GALLERY_SERVICE_OIDC_CLIENT_SECRET_FILE: wabpGalleryServiceSecretFile,
      TOPOMARE_PIWIGO_GALLERY_CALLBACK_OIDC_CLIENT_ID: "topomare-piwigo-gallery-callback",
      TOPOMARE_PIWIGO_GALLERY_CALLBACK_OIDC_CLIENT_SECRET_FILE: piwigoGalleryCallbackSecretFile,
      TOPOMARE_WABP_GALLERY_CALLBACK_OIDC_AUDIENCE: "wabp-gallery-callback"
    }
  };
}

test("tracked realm template is strict, secret-free, and IAM-authoritative", async () => {
  const source = await readFile(templatePath, "utf8");
  const realm = JSON.parse(source);

  validateRealmConfiguration(realm);
  assert.equal(realm.users.length, 0);
  assert.equal(realm.roles.realm[0].name, "platform-operator-bootstrap");
  assert.equal(realm.clients.some((client) => client.authorizationServicesEnabled === true), false);
  assert.equal(source.includes(templateTokens.hubClientSecret), true);
  assert.equal(source.includes(templateTokens.galleryClientSecret), true);
  assert.equal(source.includes(templateTokens.catalogClientSecret), true);
  assert.equal(source.includes(templateTokens.rockdevClientSecret), true);
  assert.equal(source.includes(templateTokens.operatorConsoleClientSecret), true);
  assert.equal(source.includes(templateTokens.climbingIngestClientSecret), true);
  assert.equal(source.includes(templateTokens.wabpGalleryServiceClientSecret), true);
  assert.equal(source.includes(templateTokens.piwigoGalleryCallbackClientSecret), true);
  assert.equal(source.includes(templateTokens.wabpGalleryCallbackAudience), true);
  assert.equal(source.includes("local-development-only"), false);
});

test("local Compose configuration receives image, bind, import, and admin values through the environment", async () => {
  const source = await readFile(composePath, "utf8");

  assert.match(source, /\$\{TOPOMARE_KEYCLOAK_IMAGE:\?/);
  assert.match(source, /\$\{KEYCLOAK_BOOTSTRAP_ADMIN_USERNAME:\?/);
  assert.match(source, /\$\{KEYCLOAK_BOOTSTRAP_ADMIN_PASSWORD:\?/);
  assert.match(source, /\$\{TOPOMARE_KEYCLOAK_BIND_ADDRESS:\?/);
  assert.match(source, /\$\{TOPOMARE_KEYCLOAK_PORT:\?/);
  assert.match(source, /\$\{TOPOMARE_KEYCLOAK_IMPORT_FILE:\?/);
  assert.match(source, /--import-realm/);
  assert.match(source, /--features=passkeys/);
  assert.doesNotMatch(source, /local-development-only|client-secret-secret|topomare-hub-secret/);
});

test("renderer uses the existing environment contract and exact callbacks", async () => {
  const { temporary, environment } = await fixtureEnvironment();
  const { realm } = await renderRealmConfiguration({ environment, templatePath });
  const hub = realm.clients.find((client) => client.clientId === "topomare-hub");
  const gallery = realm.clients.find((client) => client.clientId === "topomare-gallery");
  const catalog = realm.clients.find((client) => client.clientId === "topomare-catalog");
  const rockdev = realm.clients.find((client) => client.clientId === "topomare-rockdev");
  const operatorConsole = realm.clients.find(
    (client) => client.clientId === "topomare-operator-console"
  );
  const climbingIngest = realm.clients.find(
    (client) => client.clientId === "topomare-climbing-ingest"
  );
  const wabpGalleryService = realm.clients.find(
    (client) => client.clientId === "topomare-wabp-gallery-service"
  );
  const piwigoGalleryCallback = realm.clients.find(
    (client) => client.clientId === "topomare-piwigo-gallery-callback"
  );
  const wabpGalleryCallbackResource = realm.clients.find(
    (client) => client.clientId === "wabp-gallery-callback"
  );

  assert.deepEqual(hub.redirectUris, ["http://hub.localhost:5173/api/v1/auth/callback"]);
  assert.deepEqual(hub.webOrigins, ["http://hub.localhost:5173"]);
  assert.deepEqual(gallery.redirectUris, ["http://gallery.localhost:5176/api/v1/auth/callback"]);
  assert.deepEqual(gallery.webOrigins, ["http://gallery.localhost:5176"]);
  assert.deepEqual(catalog.redirectUris, ["http://catalog.localhost:5174/api/v1/auth/callback"]);
  assert.deepEqual(catalog.webOrigins, ["http://catalog.localhost:5174"]);
  assert.deepEqual(rockdev.redirectUris, [
    "http://rockdev.localhost:5175/api/v1/auth/callback",
    "https://rockdevdraw.topomare.de/api/v1/auth/callback"
  ]);
  assert.deepEqual(rockdev.webOrigins, [
    "http://rockdev.localhost:5175",
    "https://rockdevdraw.topomare.de"
  ]);
  assert.deepEqual(operatorConsole.redirectUris, [
    "https://wabp.topomare.de/api/v1/auth/callback",
    "https://wa-bot-operator-console.example.ts.net/api/v1/auth/callback"
  ]);
  assert.deepEqual(operatorConsole.webOrigins, [
    "https://wabp.topomare.de",
    "https://wa-bot-operator-console.example.ts.net"
  ]);
  assert.deepEqual(climbingIngest.redirectUris, [
    "https://rockingest.topomare.de/api/v1/auth/callback",
    "https://climbing-ingest.example.ts.net/api/v1/auth/callback"
  ]);
  assert.deepEqual(climbingIngest.webOrigins, [
    "https://rockingest.topomare.de",
    "https://climbing-ingest.example.ts.net"
  ]);
  assert.equal(hub.secret, "h".repeat(48));
  assert.equal(gallery.secret, "g".repeat(48));
  assert.equal(catalog.secret, "c".repeat(48));
  assert.equal(rockdev.secret, "r".repeat(48));
  assert.equal(operatorConsole.secret, "o".repeat(48));
  assert.equal(climbingIngest.secret, "i".repeat(48));
  assert.equal(climbingIngest.publicClient, false);
  assert.equal(climbingIngest.serviceAccountsEnabled, false);
  assert.equal(climbingIngest.defaultClientScopes.includes("topomare-api-audience"), true);
  assert.equal(wabpGalleryService.secret, "w".repeat(48));
  assert.equal(wabpGalleryService.serviceAccountsEnabled, true);
  assert.equal(wabpGalleryService.standardFlowEnabled, false);
  assert.deepEqual(wabpGalleryService.redirectUris, []);
  assert.deepEqual(wabpGalleryService.webOrigins, []);
  assert.deepEqual(wabpGalleryService.defaultClientScopes, ["topomare-api-audience"]);
  assert.equal(piwigoGalleryCallback.secret, "p".repeat(48));
  assert.equal(piwigoGalleryCallback.serviceAccountsEnabled, true);
  assert.equal(piwigoGalleryCallback.standardFlowEnabled, false);
  assert.deepEqual(piwigoGalleryCallback.redirectUris, []);
  assert.deepEqual(piwigoGalleryCallback.webOrigins, []);
  assert.deepEqual(piwigoGalleryCallback.defaultClientScopes, [
    "wabp-gallery-callback-audience"
  ]);
  assert.equal(wabpGalleryCallbackResource.bearerOnly, true);
  assert.equal(wabpGalleryCallbackResource.serviceAccountsEnabled, false);
  assert.equal(Object.hasOwn(wabpGalleryCallbackResource, "secret"), false);
  assert.deepEqual(wabpGalleryCallbackResource.redirectUris, []);
  assert.deepEqual(wabpGalleryCallbackResource.webOrigins, []);
  const callbackAudience = realm.clientScopes.find(
    (scope) => scope.name === "wabp-gallery-callback-audience"
  );
  assert.equal(
    callbackAudience.protocolMappers[0].config["included.client.audience"],
    "wabp-gallery-callback"
  );

  const output = path.join(temporary, "generated", "realm.json");
  await writeRealmConfiguration(output, realm);
  assert.equal((await stat(output)).mode & 0o777, 0o600);
  assert.equal((await readFile(output, "utf8")).includes(templateTokens.hubClientSecret), false);
  assert.equal((await readFile(output, "utf8")).includes(templateTokens.operatorConsoleClientSecret), false);
  assert.equal((await readFile(output, "utf8")).includes(templateTokens.climbingIngestClientSecret), false);
  assert.equal((await readFile(output, "utf8")).includes(templateTokens.piwigoGalleryCallbackClientSecret), false);
});

test("unsafe origins, shared secrets, and weakened clients fail closed", async () => {
  const { environment } = await fixtureEnvironment();
  await assert.rejects(
    renderRealmConfiguration({
      environment: { ...environment, TOPOMARE_HUB_ORIGIN: "https://topomare.test/path" },
      templatePath
    }),
    /must be an origin/
  );

  await assert.rejects(
    renderRealmConfiguration({
      environment: {
        ...environment,
        TOPOMARE_HUB_ORIGIN: "http://shared.localhost:5173",
        TOPOMARE_CATALOG_ORIGIN: "http://shared.localhost:5174"
      },
      templatePath
    }),
    /distinct hostnames for cookie isolation/
  );

  await assert.rejects(
    renderRealmConfiguration({
      environment: {
        ...environment,
        TOPOMARE_OPERATOR_CONSOLE_ORIGIN: "https://console.topomare.de"
      },
      templatePath
    }),
    /must be https:\/\/wabp\.topomare\.de/
  );

  await assert.rejects(
    renderRealmConfiguration({
      environment: {
        ...environment,
        TOPOMARE_OPERATOR_CONSOLE_TAILSCALE_ORIGIN: "https://console.example.invalid"
      },
      templatePath
    }),
    /Tailscale HTTPS hostname/
  );

  await assert.rejects(
    renderRealmConfiguration({
      environment: {
        ...environment,
        TOPOMARE_CLIMBING_INGEST_ORIGIN: "https://climbing-ingest.topomare.de"
      },
      templatePath
    }),
    /must be https:\/\/rockingest\.topomare\.de/
  );

  await assert.rejects(
    renderRealmConfiguration({
      environment: {
        ...environment,
        TOPOMARE_ROCKDEV_DRAWPILE_CLIENT_URL: "https://drawpile.topomare.de"
      },
      templatePath
    }),
    /must be https:\/\/rockdevdraw\.topomare\.de/
  );

  await assert.rejects(
    renderRealmConfiguration({
      environment: {
        ...environment,
        TOPOMARE_CLIMBING_INGEST_TAILSCALE_ORIGIN:
          "https://climbing-ingest.example.ts.net:444"
      },
      templatePath
    }),
    /Tailscale HTTPS hostname/
  );

  await assert.rejects(
    renderRealmConfiguration({
      environment: {
        ...environment,
        TOPOMARE_OPERATOR_CONSOLE_TAILSCALE_ORIGIN:
          "https://wa-bot-operator-console.example.ts.net:444"
      },
      templatePath
    }),
    /Tailscale HTTPS hostname/
  );

  await assert.rejects(
    renderRealmConfiguration({
      environment: {
        ...environment,
        TOPOMARE_CATALOG_OIDC_CLIENT_SECRET_FILE: environment.TOPOMARE_HUB_OIDC_CLIENT_SECRET_FILE
      },
      templatePath
    }),
    /secrets must differ/
  );

  await assert.rejects(
    renderRealmConfiguration({
      environment: {
        ...environment,
        TOPOMARE_CLIMBING_INGEST_OIDC_CLIENT_ID: "topomare-operator-console"
      },
      templatePath
    }),
    /client IDs must differ/
  );

  await assert.rejects(
    renderRealmConfiguration({
      environment: {
        ...environment,
        TOPOMARE_CLIMBING_INGEST_OIDC_CLIENT_SECRET_FILE:
          environment.TOPOMARE_OPERATOR_CONSOLE_OIDC_CLIENT_SECRET_FILE
      },
      templatePath
    }),
    /secrets must differ/
  );

  await assert.rejects(
    renderRealmConfiguration({
      environment: {
        ...environment,
        TOPOMARE_OPERATOR_CONSOLE_OIDC_CLIENT_SECRET_FILE:
          environment.TOPOMARE_ROCKDEV_OIDC_CLIENT_SECRET_FILE
      },
      templatePath
    }),
    /secrets must differ/
  );

  await assert.rejects(
    renderRealmConfiguration({
      environment: {
        ...environment,
        TOPOMARE_WABP_GALLERY_SERVICE_OIDC_CLIENT_ID: "topomare-gallery"
      },
      templatePath
    }),
    /service client ID must differ/
  );

  await assert.rejects(
    renderRealmConfiguration({
      environment: {
        ...environment,
        TOPOMARE_WABP_GALLERY_SERVICE_OIDC_CLIENT_SECRET_FILE:
          environment.TOPOMARE_GALLERY_OIDC_CLIENT_SECRET_FILE
      },
      templatePath
    }),
    /service client secret must differ/
  );

  await assert.rejects(
    renderRealmConfiguration({
      environment: {
        ...environment,
        TOPOMARE_PIWIGO_GALLERY_CALLBACK_OIDC_CLIENT_ID: "topomare-wabp-gallery-service"
      },
      templatePath
    }),
    /callback client ID must differ/
  );

  await assert.rejects(
    renderRealmConfiguration({
      environment: {
        ...environment,
        TOPOMARE_PIWIGO_GALLERY_CALLBACK_OIDC_CLIENT_SECRET_FILE:
          environment.TOPOMARE_WABP_GALLERY_SERVICE_OIDC_CLIENT_SECRET_FILE
      },
      templatePath
    }),
    /callback client secret must differ/
  );

  await assert.rejects(
    renderRealmConfiguration({
      environment: {
        ...environment,
        TOPOMARE_WABP_GALLERY_CALLBACK_OIDC_AUDIENCE: "topomare-api"
      },
      templatePath
    }),
    /must be wabp-gallery-callback/
  );

  const realm = structuredClone(await readRealmTemplate(templatePath));
  realm.clients.find((client) => client.clientId === templateTokens.hubClientId).directAccessGrantsEnabled = true;
  assert.throws(() => validateRealmConfiguration(realm), /disable password\/direct grants/);

  const weakenedServiceRealm = structuredClone(await readRealmTemplate(templatePath));
  weakenedServiceRealm.clients.find(
    (client) => client.clientId === templateTokens.wabpGalleryServiceClientId
  ).standardFlowEnabled = true;
  assert.throws(
    () => validateRealmConfiguration(weakenedServiceRealm),
    /disable browser authorization-code flow/
  );

  const leakedAudienceRealm = structuredClone(await readRealmTemplate(templatePath));
  leakedAudienceRealm.clients.find(
    (client) => client.clientId === templateTokens.piwigoGalleryCallbackClientId
  ).defaultClientScopes = ["topomare-api-audience"];
  assert.throws(
    () => validateRealmConfiguration(leakedAudienceRealm),
    /receive only its exact audience scope/
  );

  const callbackResourceLoginRealm = structuredClone(await readRealmTemplate(templatePath));
  callbackResourceLoginRealm.clients.find(
    (client) => client.clientId === templateTokens.wabpGalleryCallbackAudience
  ).standardFlowEnabled = true;
  assert.throws(
    () => validateRealmConfiguration(callbackResourceLoginRealm),
    /must expose no login or service-account grant/
  );

  const wildcardConsoleRealm = structuredClone(await readRealmTemplate(templatePath));
  wildcardConsoleRealm.clients.find(
    (client) => client.clientId === templateTokens.operatorConsoleClientId
  ).redirectUris = ["https://*.topomare.de/api/v1/auth/callback"];
  assert.throws(
    () => validateRealmConfiguration(wildcardConsoleRealm),
    /exact callback URI set/
  );

  const wildcardRockdevRealm = structuredClone(await readRealmTemplate(templatePath));
  wildcardRockdevRealm.clients.find(
    (client) => client.clientId === templateTokens.rockdevClientId
  ).redirectUris = ["https://*.topomare.de/api/v1/auth/callback"];
  assert.throws(
    () => validateRealmConfiguration(wildcardRockdevRealm),
    /exact callback URI set/
  );

  const wildcardClimbingIngestRealm = structuredClone(await readRealmTemplate(templatePath));
  wildcardClimbingIngestRealm.clients.find(
    (client) => client.clientId === templateTokens.climbingIngestClientId
  ).webOrigins = ["https://*.ts.net"];
  assert.throws(
    () => validateRealmConfiguration(wildcardClimbingIngestRealm),
    /exact web-origin set/
  );

  const wrongAlgorithmRealm = structuredClone(await readRealmTemplate(templatePath));
  wrongAlgorithmRealm.defaultSignatureAlgorithm = "ES256";
  assert.throws(() => validateRealmConfiguration(wrongAlgorithmRealm), /must use RS256/);
});
