/**
 * Normative identity-migration canonicalization contract for private-user WABP JIDs.
 *
 * Changing any accepted input or output requires a new contract version. This
 * function intentionally performs no trimming, case folding, Unicode
 * normalization, phone-number parsing, or alias discovery.
 */
export const WABP_PRIVATE_USER_JID_CANONICALIZATION_CONTRACT =
  "topomare.identity-migration.wabp-private-user-jid-canonicalization.v1" as const;

export const WABP_PRIVATE_USER_JID_CANONICALIZATION_VERSION = 1 as const;

const PHONE_JID_PATTERN = /^([0-9]{7,15})@(c\.us|s\.whatsapp\.net)$/u;
const LID_JID_PATTERN = /^[0-9]{1,30}@lid$/u;

export class WabpJidCanonicalizationError extends Error {
  override readonly name = "WabpJidCanonicalizationError";
  readonly code = "INVALID_WABP_PRIVATE_USER_JID" as const;

  constructor() {
    super(
      "The WABP private-user JID does not satisfy canonicalization contract v1.",
    );
  }
}

/**
 * Canonicalize an exact private-user WABP JID for the v1 migration join-token
 * preimage. Numeric `@s.whatsapp.net` aliases become `@c.us`; already-canonical
 * numeric `@c.us` and `@lid` identities are preserved byte-for-byte.
 */
export function canonicalizeWabpPrivateUserJidV1(value: unknown): string {
  if (typeof value !== "string") throw new WabpJidCanonicalizationError();

  const phoneJid = PHONE_JID_PATTERN.exec(value);
  if (phoneJid !== null) return `${phoneJid[1]}@c.us`;
  if (LID_JID_PATTERN.test(value)) return value;

  throw new WabpJidCanonicalizationError();
}
