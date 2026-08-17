import { KeycloakRealmIssuerSchema } from "@topomare/contracts";
import { z } from "zod";
import type { KeycloakEnrollmentEvidenceReadAdapter } from "./keycloak-enrollment-evidence.js";

const USER_STORAGE_PROVIDER_TYPE = "org.keycloak.storage.UserStorageProvider";
const USER_PAGE_SIZE = 100;
const MAXIMUM_SUBJECTS = 100_000;
const MAXIMUM_CREDENTIALS_PER_SUBJECT = 1_000;
const CREDENTIAL_REQUEST_CONCURRENCY = 8;
const MAXIMUM_RESPONSE_BYTES = 8 * 1024 * 1024;
const REQUEST_TIMEOUT_MILLISECONDS = 30_000;
const MAXIMUM_BEARER_TOKEN_LENGTH = 16 * 1024;

const discoverySchema = z
  .object({ issuer: z.string() })
  .strip();
const realmRepresentationSchema = z
  .object({ registrationAllowed: z.boolean() })
  .strip();
const userCountSchema = z.number().int().nonnegative().max(MAXIMUM_SUBJECTS);
const userRepresentationSchema = z
  .object({
    id: z.string().min(1).max(255),
    enabled: z.boolean(),
    emailVerified: z.boolean(),
    federationLink: z.string().min(1).max(255).nullable().optional(),
    origin: z.string().min(1).max(255).nullable().optional(),
    requiredActions: z.array(z.string()).max(1_000),
  })
  .strip();
const userPageSchema = z.array(userRepresentationSchema).max(USER_PAGE_SIZE);
const credentialRepresentationSchema = z
  .object({ type: z.string() })
  .strip();
const credentialPageSchema = z
  .array(credentialRepresentationSchema)
  .max(MAXIMUM_CREDENTIALS_PER_SUBJECT);
const realmRolePageSchema = z
  .array(z.object({ name: z.string().min(1).max(255) }).strip())
  .max(1_000);
const PLATFORM_OPERATOR_BOOTSTRAP_ROLE = "platform-operator-bootstrap";

export interface KeycloakAdminJsonTransport {
  getJson(url: URL, bearerToken: string | null): Promise<unknown>;
}

export interface KeycloakAdminEnrollmentReaderOptions {
  issuer: string;
  adminBaseUrl: string;
  bearerToken: string;
  transport?: KeycloakAdminJsonTransport;
}

export type KeycloakAdminEnrollmentReaderErrorCode =
  | "INVALID_CONFIGURATION"
  | "SOURCE_READ_FAILED"
  | "INVALID_SOURCE_RESPONSE"
  | "SOURCE_CHANGED"
  | "SOURCE_LIMIT_EXCEEDED";

export class KeycloakAdminEnrollmentReaderError extends Error {
  override readonly name = "KeycloakAdminEnrollmentReaderError";

  constructor(
    readonly code: KeycloakAdminEnrollmentReaderErrorCode,
    message: string,
  ) {
    super(message);
  }
}

interface FrozenEnrollmentSubject {
  subject: string;
  enabled: boolean;
  emailVerified: boolean;
  localAccount: boolean;
  platformOperatorBootstrap: boolean;
  requiredActions: string[];
  credentialTypes: string[];
}

export interface FrozenKeycloakEnrollmentEvidence {
  issuer: string;
  providerNamespace: string;
  externalUserFederationPresent: boolean;
  legacyIdentityProviderPresent: boolean;
  registrationAllowed: boolean;
  subjects: FrozenEnrollmentSubject[];
}

interface ValidatedConfiguration {
  issuer: string;
  realm: string;
  adminBaseUrl: URL;
  bearerToken: string;
  transport: KeycloakAdminJsonTransport;
}

export function createKeycloakAdminEnrollmentReader(
  options: KeycloakAdminEnrollmentReaderOptions,
): KeycloakEnrollmentEvidenceReadAdapter {
  const configuration = validateConfiguration(options);
  return {
    readFrozenEnrollmentEvidence: async () => readFrozenEnrollmentEvidence(configuration),
  };
}

export function createFetchKeycloakAdminJsonTransport(): KeycloakAdminJsonTransport {
  return {
    getJson: async (url, bearerToken) => {
      try {
        const headers: Record<string, string> = { accept: "application/json" };
        if (bearerToken !== null) {
          headers.authorization = `Bearer ${bearerToken}`;
        }
        const response = await fetch(url, {
          method: "GET",
          headers,
          redirect: "error",
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MILLISECONDS),
        });
        if (!response.ok) {
          throw sourceReadFailed();
        }
        const contentType = response.headers.get("content-type");
        if (contentType === null || !contentType.toLowerCase().includes("application/json")) {
          throw invalidSourceResponse();
        }
        const declaredLength = response.headers.get("content-length");
        if (declaredLength !== null) {
          if (!/^\d+$/u.test(declaredLength) || Number(declaredLength) > MAXIMUM_RESPONSE_BYTES) {
            throw invalidSourceResponse();
          }
        }
        const body = await response.text();
        if (Buffer.byteLength(body, "utf8") > MAXIMUM_RESPONSE_BYTES) {
          throw invalidSourceResponse();
        }
        return JSON.parse(body) as unknown;
      } catch (error) {
        if (error instanceof KeycloakAdminEnrollmentReaderError) {
          throw error;
        }
        throw sourceReadFailed();
      }
    },
  };
}

async function readFrozenEnrollmentEvidence(
  configuration: ValidatedConfiguration,
): Promise<FrozenKeycloakEnrollmentEvidence> {
  try {
    await assertDiscoveryIssuer(configuration);
    const registrationAllowed = await readRegistrationAllowed(configuration);
    const externalUserFederationPresent = await readPresence(
      configuration,
      componentsUrl(configuration),
    );
    const legacyIdentityProviderPresent = await readPresence(
      configuration,
      adminUrl(configuration, "identity-provider/instances"),
    );

    if (externalUserFederationPresent || legacyIdentityProviderPresent) {
      const finalRegistrationAllowed = await readRegistrationAllowed(configuration);
      if (finalRegistrationAllowed !== registrationAllowed) throw sourceChanged();
      return {
        issuer: configuration.issuer,
        providerNamespace: configuration.issuer,
        externalUserFederationPresent,
        legacyIdentityProviderPresent,
        registrationAllowed,
        subjects: [],
      };
    }

    const expectedSubjectCount = await readUserCount(configuration);
    const firstSubjects = await readAllSubjects(configuration, expectedSubjectCount);
    const middleSubjectCount = await readUserCount(configuration);
    if (middleSubjectCount !== expectedSubjectCount) {
      throw sourceChanged();
    }
    const subjects = await readAllSubjects(configuration, expectedSubjectCount);
    const finalSubjectCount = await readUserCount(configuration);
    const [
      finalRegistrationAllowed,
      finalExternalFederation,
      finalLegacyIdentityProvider,
    ] = await Promise.all([
      readRegistrationAllowed(configuration),
      readPresence(configuration, componentsUrl(configuration)),
      readPresence(
        configuration,
        adminUrl(configuration, "identity-provider/instances"),
      ),
    ]);
    if (
      finalSubjectCount !== expectedSubjectCount ||
      subjects.length !== expectedSubjectCount ||
      finalRegistrationAllowed !== registrationAllowed ||
      finalExternalFederation ||
      finalLegacyIdentityProvider ||
      JSON.stringify(firstSubjects) !== JSON.stringify(subjects)
    ) throw sourceChanged();

    return {
      issuer: configuration.issuer,
      providerNamespace: configuration.issuer,
      externalUserFederationPresent: false,
      legacyIdentityProviderPresent: false,
      registrationAllowed,
      subjects,
    };
  } catch (error) {
    if (error instanceof KeycloakAdminEnrollmentReaderError) {
      throw error;
    }
    throw sourceReadFailed();
  }
}

async function assertDiscoveryIssuer(configuration: ValidatedConfiguration): Promise<void> {
  const discoveryUrl = endpointUrl(
    configuration.adminBaseUrl,
    `/realms/${encodeURIComponent(configuration.realm)}/.well-known/openid-configuration`,
  );
  const raw = await configuration.transport.getJson(discoveryUrl, null);
  const parsed = discoverySchema.safeParse(raw);
  if (!parsed.success || parsed.data.issuer !== configuration.issuer) {
    throw invalidSourceResponse();
  }
}

async function readRegistrationAllowed(
  configuration: ValidatedConfiguration,
): Promise<boolean> {
  const raw = await configuration.transport.getJson(
    realmAdminUrl(configuration),
    configuration.bearerToken,
  );
  const parsed = realmRepresentationSchema.safeParse(raw);
  if (!parsed.success) throw invalidSourceResponse();
  return parsed.data.registrationAllowed;
}

async function readPresence(
  configuration: ValidatedConfiguration,
  url: URL,
): Promise<boolean> {
  const raw = await configuration.transport.getJson(url, configuration.bearerToken);
  if (!Array.isArray(raw)) {
    throw invalidSourceResponse();
  }
  return raw.length > 0;
}

async function readUserCount(configuration: ValidatedConfiguration): Promise<number> {
  const raw = await configuration.transport.getJson(
    adminUrl(configuration, "users/count"),
    configuration.bearerToken,
  );
  const parsed = userCountSchema.safeParse(raw);
  if (!parsed.success) {
    if (typeof raw === "number" && Number.isInteger(raw) && raw > MAXIMUM_SUBJECTS) {
      throw new KeycloakAdminEnrollmentReaderError(
        "SOURCE_LIMIT_EXCEEDED",
        "The frozen Keycloak realm exceeds the enrollment-evidence subject limit.",
      );
    }
    throw invalidSourceResponse();
  }
  return parsed.data;
}

async function readAllSubjects(
  configuration: ValidatedConfiguration,
  expectedSubjectCount: number,
): Promise<FrozenEnrollmentSubject[]> {
  const subjects: FrozenEnrollmentSubject[] = [];
  const seenSubjects = new Set<string>();

  while (subjects.length < expectedSubjectCount) {
    const url = adminUrl(configuration, "users");
    url.searchParams.set("first", String(subjects.length));
    url.searchParams.set("max", String(USER_PAGE_SIZE));
    url.searchParams.set("briefRepresentation", "false");
    const raw = await configuration.transport.getJson(url, configuration.bearerToken);
    const parsed = userPageSchema.safeParse(raw);
    if (!parsed.success || parsed.data.length === 0) {
      throw invalidSourceResponse();
    }
    if (subjects.length + parsed.data.length > expectedSubjectCount) {
      throw sourceChanged();
    }

    for (const user of parsed.data) {
      if (seenSubjects.has(user.id)) {
        throw sourceChanged();
      }
      seenSubjects.add(user.id);
    }
    const pageSubjects = await readPageSubjects(configuration, parsed.data);
    subjects.push(...pageSubjects);
  }

  return subjects.sort((left, right) => compareText(left.subject, right.subject));
}

async function readPageSubjects(
  configuration: ValidatedConfiguration,
  users: Array<z.infer<typeof userRepresentationSchema>>,
): Promise<FrozenEnrollmentSubject[]> {
  const subjects: FrozenEnrollmentSubject[] = [];
  for (let offset = 0; offset < users.length; offset += CREDENTIAL_REQUEST_CONCURRENCY) {
    const chunk = users.slice(offset, offset + CREDENTIAL_REQUEST_CONCURRENCY);
    subjects.push(
      ...(await Promise.all(
        chunk.map(async (user) => {
          const localAccount = user.federationLink == null && user.origin == null;
          const [credentialTypes, platformOperatorBootstrap] = localAccount
            ? await Promise.all([
                readCredentialTypes(configuration, user.id),
                readPlatformOperatorBootstrap(configuration, user.id),
              ])
            : [[], false];
          return {
            subject: user.id,
            enabled: user.enabled,
            emailVerified: user.emailVerified,
            localAccount,
            platformOperatorBootstrap,
            requiredActions: [...user.requiredActions].sort(compareText),
            credentialTypes,
          };
        }),
      )),
    );
  }
  return subjects;
}

async function readPlatformOperatorBootstrap(
  configuration: ValidatedConfiguration,
  subject: string,
): Promise<boolean> {
  const raw = await configuration.transport.getJson(
    adminUrl(
      configuration,
      `users/${encodeURIComponent(subject)}/role-mappings/realm`,
    ),
    configuration.bearerToken,
  );
  const parsed = realmRolePageSchema.safeParse(raw);
  if (!parsed.success) throw invalidSourceResponse();
  const names = parsed.data.map((role) => role.name).sort(compareText);
  if (new Set(names).size !== names.length) throw invalidSourceResponse();
  return names.includes(PLATFORM_OPERATOR_BOOTSTRAP_ROLE);
}

async function readCredentialTypes(
  configuration: ValidatedConfiguration,
  subject: string,
): Promise<string[]> {
  const raw = await configuration.transport.getJson(
    adminUrl(configuration, `users/${encodeURIComponent(subject)}/credentials`),
    configuration.bearerToken,
  );
  const parsed = credentialPageSchema.safeParse(raw);
  if (!parsed.success) {
    throw invalidSourceResponse();
  }
  return [...new Set(parsed.data.map((credential) => credential.type))].sort(compareText);
}

function validateConfiguration(
  options: KeycloakAdminEnrollmentReaderOptions,
): ValidatedConfiguration {
  if (typeof options !== "object" || options === null) {
    throw invalidConfiguration();
  }
  if (!KeycloakRealmIssuerSchema.safeParse(options.issuer).success) {
    throw invalidConfiguration();
  }
  const issuerUrl = new URL(options.issuer);
  const realm = issuerUrl.pathname.slice("/realms/".length);
  const adminBaseUrl = parseAdminBaseUrl(options.adminBaseUrl);
  if (
    typeof options.bearerToken !== "string" ||
    options.bearerToken.length === 0 ||
    options.bearerToken.length > MAXIMUM_BEARER_TOKEN_LENGTH ||
    options.bearerToken !== options.bearerToken.trim() ||
    /\s|[\u0000-\u001f\u007f]/u.test(options.bearerToken)
  ) {
    throw invalidConfiguration();
  }
  const transport = options.transport ?? createFetchKeycloakAdminJsonTransport();
  if (
    typeof transport !== "object" ||
    transport === null ||
    typeof transport.getJson !== "function"
  ) {
    throw invalidConfiguration();
  }
  return {
    issuer: options.issuer,
    realm,
    adminBaseUrl,
    bearerToken: options.bearerToken,
    transport,
  };
}

function parseAdminBaseUrl(value: unknown): URL {
  if (typeof value !== "string" || value.length === 0 || value !== value.trim()) {
    throw invalidConfiguration();
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw invalidConfiguration();
  }
  const loopback =
    url.hostname === "localhost" ||
    url.hostname === "127.0.0.1" ||
    url.hostname === "[::1]";
  if (
    (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) ||
    url.username !== "" ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== "" ||
    (url.pathname !== "" && url.pathname !== "/")
  ) {
    throw invalidConfiguration();
  }
  url.pathname = "/";
  return url;
}

function componentsUrl(configuration: ValidatedConfiguration): URL {
  const url = adminUrl(configuration, "components");
  url.searchParams.set("type", USER_STORAGE_PROVIDER_TYPE);
  return url;
}

function realmAdminUrl(configuration: ValidatedConfiguration): URL {
  return endpointUrl(
    configuration.adminBaseUrl,
    `/admin/realms/${encodeURIComponent(configuration.realm)}`,
  );
}

function adminUrl(configuration: ValidatedConfiguration, suffix: string): URL {
  return endpointUrl(
    configuration.adminBaseUrl,
    `/admin/realms/${encodeURIComponent(configuration.realm)}/${suffix}`,
  );
}

function endpointUrl(baseUrl: URL, pathname: string): URL {
  const url = new URL(baseUrl);
  url.pathname = pathname;
  url.search = "";
  url.hash = "";
  return url;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function invalidConfiguration(): KeycloakAdminEnrollmentReaderError {
  return new KeycloakAdminEnrollmentReaderError(
    "INVALID_CONFIGURATION",
    "The frozen Keycloak enrollment reader configuration is invalid.",
  );
}

function sourceReadFailed(): KeycloakAdminEnrollmentReaderError {
  return new KeycloakAdminEnrollmentReaderError(
    "SOURCE_READ_FAILED",
    "The frozen Keycloak enrollment source could not be read.",
  );
}

function invalidSourceResponse(): KeycloakAdminEnrollmentReaderError {
  return new KeycloakAdminEnrollmentReaderError(
    "INVALID_SOURCE_RESPONSE",
    "The frozen Keycloak enrollment source returned an invalid response.",
  );
}

function sourceChanged(): KeycloakAdminEnrollmentReaderError {
  return new KeycloakAdminEnrollmentReaderError(
    "SOURCE_CHANGED",
    "The Keycloak enrollment source changed during the frozen read.",
  );
}
