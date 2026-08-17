import { createHash } from "node:crypto";
import {
  canonicalJson,
  KeycloakRealmIssuerSchema,
  KeycloakSubjectSchema,
  Sha256Schema,
} from "@topomare/contracts";
import { z } from "zod";

const MAX_FACT_LENGTH = 128;
const FACT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/u;

const sourceSubjectSchema = z
  .object({
    subject: z.string(),
    enabled: z.boolean(),
    emailVerified: z.boolean(),
    localAccount: z.boolean(),
    platformOperatorBootstrap: z.boolean(),
    requiredActions: z.array(z.string()),
    credentialTypes: z.array(z.string()),
  })
  .strict();

const sourceSnapshotSchema = z
  .object({
    issuer: z.string(),
    providerNamespace: z.string(),
    externalUserFederationPresent: z.boolean(),
    legacyIdentityProviderPresent: z.boolean(),
    registrationAllowed: z.boolean(),
    subjects: z.array(sourceSubjectSchema),
  })
  .strict();

export interface KeycloakEnrollmentEvidenceReadAdapter {
  /** Read every field from one frozen, read-only realm view. */
  readFrozenEnrollmentEvidence(): Promise<unknown>;
}

export interface KeycloakEnrollmentEvidenceSnapshotV1 {
  schemaVersion: 1;
  source: "KEYCLOAK";
  captureEpochSha256: string;
  issuer: string;
  providerNamespace: string;
  authorityIsolation: {
    externalUserFederation: "ABSENT";
    legacyIdentityProviders: "ABSENT";
    registrationAllowed: boolean;
  };
  subjects: Array<{
    subject: string;
    enabled: boolean;
    emailVerified: boolean;
    localAccount: true;
    platformOperatorBootstrap: boolean;
    requiredActions: string[];
    credentialTypes: string[];
  }>;
}

export interface KeycloakEnrollmentEvidenceArtifact {
  snapshot: KeycloakEnrollmentEvidenceSnapshotV1;
  canonicalPayload: string;
  sourceDigestSha256: string;
}

export type KeycloakEnrollmentEvidenceErrorCode =
  | "SOURCE_READ_FAILED"
  | "INVALID_SOURCE_SHAPE"
  | "INVALID_ISSUER"
  | "INVALID_PROVIDER_NAMESPACE"
  | "EMPTY_SUBJECT_SET"
  | "INVALID_SUBJECT"
  | "SUBJECT_COLLISION"
  | "INVALID_REQUIRED_ACTION"
  | "REQUIRED_ACTION_COLLISION"
  | "INVALID_CREDENTIAL_TYPE"
  | "CREDENTIAL_TYPE_COLLISION"
  | "NONLOCAL_SUBJECT"
  | "INVALID_OPERATOR_BOOTSTRAP"
  | "INVALID_CAPTURE_EPOCH"
  | "EXTERNAL_FEDERATION_PRESENT"
  | "LEGACY_IDENTITY_PROVIDER_PRESENT";

export class KeycloakEnrollmentEvidenceError extends Error {
  constructor(
    readonly code: KeycloakEnrollmentEvidenceErrorCode,
    message: string,
    readonly stableSubjects: readonly string[] = [],
  ) {
    super(message);
    this.name = "KeycloakEnrollmentEvidenceError";
  }
}

export async function exportKeycloakEnrollmentEvidence(
  reader: KeycloakEnrollmentEvidenceReadAdapter,
  options: { captureEpochSha256: string },
): Promise<KeycloakEnrollmentEvidenceArtifact> {
  const captureEpochSha256 = exactCaptureEpochSha256(options?.captureEpochSha256);
  if (!reader || typeof reader.readFrozenEnrollmentEvidence !== "function") {
    throw new KeycloakEnrollmentEvidenceError(
      "SOURCE_READ_FAILED",
      "The frozen Keycloak enrollment evidence could not be read.",
    );
  }
  let source: unknown;
  try {
    source = await reader.readFrozenEnrollmentEvidence();
  } catch {
    throw new KeycloakEnrollmentEvidenceError(
      "SOURCE_READ_FAILED",
      "The frozen Keycloak enrollment evidence could not be read.",
    );
  }
  const snapshot = buildKeycloakEnrollmentEvidenceSnapshot(source, {
    captureEpochSha256,
  });
  const canonicalPayload = canonicalJson(snapshot);
  return {
    snapshot,
    canonicalPayload,
    sourceDigestSha256: createHash("sha256").update(canonicalPayload, "utf8").digest("hex"),
  };
}

export function buildKeycloakEnrollmentEvidenceSnapshot(
  sourceInput: unknown,
  options: { captureEpochSha256: string },
): KeycloakEnrollmentEvidenceSnapshotV1 {
  const captureEpochSha256 = exactCaptureEpochSha256(options?.captureEpochSha256);
  const parsed = sourceSnapshotSchema.safeParse(sourceInput);
  if (!parsed.success) {
    throw new KeycloakEnrollmentEvidenceError(
      "INVALID_SOURCE_SHAPE",
      "The Keycloak read adapter returned fields outside the enrollment-evidence contract.",
    );
  }
  const source = parsed.data;
  const issuer = exactIssuer(source.issuer);
  const providerNamespace = exactProviderNamespace(source.providerNamespace, issuer);

  if (source.externalUserFederationPresent) {
    throw new KeycloakEnrollmentEvidenceError(
      "EXTERNAL_FEDERATION_PRESENT",
      "Enrollment evidence cannot be exported while external user federation is present.",
    );
  }
  if (source.legacyIdentityProviderPresent) {
    throw new KeycloakEnrollmentEvidenceError(
      "LEGACY_IDENTITY_PROVIDER_PRESENT",
      "Enrollment evidence cannot be exported while a legacy identity provider is present.",
    );
  }
  if (source.subjects.length === 0) {
    throw new KeycloakEnrollmentEvidenceError(
      "EMPTY_SUBJECT_SET",
      "Enrollment evidence must contain at least one stable OIDC subject.",
    );
  }

  const subjects = source.subjects.map((row) => {
    const subject = exactSubject(row.subject);
    if (!row.localAccount) {
      throw new KeycloakEnrollmentEvidenceError(
        "NONLOCAL_SUBJECT",
        "A stable OIDC subject is not backed by local Keycloak storage.",
        [subject],
      );
    }
    return {
      subject,
      enabled: row.enabled,
      emailVerified: row.emailVerified,
      localAccount: true as const,
      platformOperatorBootstrap: row.platformOperatorBootstrap,
      requiredActions: sortedUniqueFacts(
        row.requiredActions,
        "required action",
        "INVALID_REQUIRED_ACTION",
        "REQUIRED_ACTION_COLLISION",
        subject,
      ),
      credentialTypes: sortedUniqueFacts(
        row.credentialTypes,
        "credential type",
        "INVALID_CREDENTIAL_TYPE",
        "CREDENTIAL_TYPE_COLLISION",
        subject,
      ),
    };
  });

  subjects.sort((left, right) => compareCodePoints(left.subject, right.subject));
  for (let index = 1; index < subjects.length; index += 1) {
    const previous = subjects[index - 1];
    const current = subjects[index];
    if (previous?.subject === current?.subject) {
      throw new KeycloakEnrollmentEvidenceError(
        "SUBJECT_COLLISION",
        "The frozen Keycloak view contains a duplicate stable OIDC subject.",
        current ? [current.subject] : [],
      );
    }
  }
  if (subjects.filter((subject) => subject.platformOperatorBootstrap).length !== 1) {
    throw new KeycloakEnrollmentEvidenceError(
      "INVALID_OPERATOR_BOOTSTRAP",
      "Exactly one stable OIDC subject must carry the platform-operator bootstrap marker.",
    );
  }

  return {
    schemaVersion: 1,
    source: "KEYCLOAK",
    captureEpochSha256,
    issuer,
    providerNamespace,
    authorityIsolation: {
      externalUserFederation: "ABSENT",
      legacyIdentityProviders: "ABSENT",
      registrationAllowed: source.registrationAllowed,
    },
    subjects,
  };
}

function exactCaptureEpochSha256(value: unknown): string {
  const parsed = Sha256Schema.safeParse(value);
  if (!parsed.success) {
    throw new KeycloakEnrollmentEvidenceError(
      "INVALID_CAPTURE_EPOCH",
      "An exact coordinated-freeze manifest SHA-256 digest is required.",
    );
  }
  return parsed.data;
}

function exactIssuer(value: string): string {
  if (!KeycloakRealmIssuerSchema.safeParse(value).success) {
    throw new KeycloakEnrollmentEvidenceError(
      "INVALID_ISSUER",
      "The Keycloak issuer must be the exact canonical HTTPS realm issuer.",
    );
  }
  return value;
}

function exactProviderNamespace(value: string, issuer: string): string {
  if (!KeycloakRealmIssuerSchema.safeParse(value).success || value !== issuer) {
    throw new KeycloakEnrollmentEvidenceError(
      "INVALID_PROVIDER_NAMESPACE",
      "The Keycloak provider namespace must exactly equal the canonical OIDC issuer.",
    );
  }
  return value;
}

function exactSubject(value: string): string {
  if (!KeycloakSubjectSchema.safeParse(value).success) {
    throw new KeycloakEnrollmentEvidenceError(
      "INVALID_SUBJECT",
      "A Keycloak subject is not a valid stable opaque OIDC identifier.",
    );
  }
  return value;
}

function sortedUniqueFacts(
  values: readonly string[],
  label: string,
  invalidCode: "INVALID_REQUIRED_ACTION" | "INVALID_CREDENTIAL_TYPE",
  collisionCode: "REQUIRED_ACTION_COLLISION" | "CREDENTIAL_TYPE_COLLISION",
  subject: string,
): string[] {
  const result = values.map((value) => {
    if (
      value.length === 0 ||
      value.length > MAX_FACT_LENGTH ||
      value !== value.trim() ||
      !FACT_PATTERN.test(value)
    ) {
      throw new KeycloakEnrollmentEvidenceError(
        invalidCode,
        `A Keycloak ${label} is malformed.`,
        [subject],
      );
    }
    return value;
  });
  result.sort(compareCodePoints);
  for (let index = 1; index < result.length; index += 1) {
    if (result[index - 1] === result[index]) {
      throw new KeycloakEnrollmentEvidenceError(
        collisionCode,
        `A stable OIDC subject contains a duplicate ${label}.`,
        [subject],
      );
    }
  }
  return result;
}

function compareCodePoints(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
