import { describe, expect, it } from "vitest";
import {
  CatalogProposalEnvelopeV1Schema,
  IdentityMigrationLedgerV1Schema,
  MerginChangesetEnvelopeV1Schema,
} from "../src/index.js";

const userId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a";
const siteId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2b";

describe("catalog proposal contract", () => {
  it("accepts a versioned Rockdev place proposal", () => {
    const parsed = CatalogProposalEnvelopeV1Schema.parse({
      schemaVersion: 1,
      sourceSystem: "ROCKDEV",
      sourceRecordId: siteId,
      sourceVersion: "mergin:42",
      idempotencyKey: `rockdev:${siteId}:42`,
      submittedByUserId: userId,
      changes: [
        {
          entityKind: "PLACE",
          localRef: siteId,
          placeKind: "AREA",
          name: "Test Area",
          aliases: [],
          location: { type: "Point", coordinates: [-9.14, 38.72] },
          visibility: "MEMBERS",
        },
      ],
      provenance: [
        {
          kind: "FIELD_OBSERVATION",
          reference: `mergin:rockdev-field:42:${siteId}`,
        },
      ],
    });

    expect(parsed.sourceSystem).toBe("ROCKDEV");
  });

  it("requires a base version when targeting an existing catalog entity", () => {
    const result = CatalogProposalEnvelopeV1Schema.safeParse({
      schemaVersion: 1,
      sourceSystem: "ROCKDEV",
      sourceRecordId: siteId,
      sourceVersion: "mergin:43",
      idempotencyKey: `rockdev:${siteId}:43`,
      submittedByUserId: userId,
      changes: [
        {
          entityKind: "PLACE",
          localRef: siteId,
          targetCatalogEntityId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2c",
          placeKind: "AREA",
          name: "Test Area",
          aliases: [],
          visibility: "MEMBERS",
        },
      ],
      provenance: [{ kind: "FIELD_OBSERVATION", reference: "mergin:43" }],
    });

    expect(result.success).toBe(false);
  });
});

describe("Mergin intake contract", () => {
  it("requires potential for a scouted observation", () => {
    const result = MerginChangesetEnvelopeV1Schema.safeParse({
      schemaVersion: 1,
      projectId: "rockdev-field",
      projectVersion: 1,
      changesetSha256: "a".repeat(64),
      merginAuthor: "scout-one",
      topomareUserId: userId,
      changes: [
        {
          operation: "UPSERT",
          entityKind: "SITE",
          payload: {
            id: siteId,
            name: "Scouted site",
            location: { type: "Point", coordinates: [-9.14, 38.72] },
            state: "SCOUTED",
            observedAt: "2026-08-16T10:00:00+00:00",
          },
        },
      ],
    });

    expect(result.success).toBe(false);
  });
});

describe("identity migration ledger", () => {
  const baseLedger = {
    version: 1 as const,
    issuer: "https://accounts.topomare.test/realms/topomare",
    generatedAt: "2026-08-16T10:00:00+00:00",
    sourceDigests: { piwigo: "d".repeat(64), wabp: "e".repeat(64) },
    rows: [
      {
        topomareUserId: userId,
        oidcSubject: "keycloak-subject-one",
        accountState: "ACTIVE" as const,
        piwigoUserId: 2,
        waIdentityIds: [siteId],
        waScopeLinks: [],
        grants: [{ applicationKey: "gallery", roleKey: "viewer", source: "migration" }],
      },
    ],
  };

  it("accepts explicit stable mappings", () => {
    expect(IdentityMigrationLedgerV1Schema.parse(baseLedger).rows).toHaveLength(1);
  });

  it("rejects credentials and inferred identity fields", () => {
    for (const forbidden of ["password", "email", "whatsappJid"]) {
      const result = IdentityMigrationLedgerV1Schema.safeParse({
        ...baseLedger,
        rows: [{ ...baseLedger.rows[0], [forbidden]: "must-not-be-present" }],
      });
      expect(result.success).toBe(false);
    }
  });

  it("rejects a WaIdentity linked to multiple central users", () => {
    const result = IdentityMigrationLedgerV1Schema.safeParse({
      ...baseLedger,
      rows: [
        baseLedger.rows[0],
        {
          ...baseLedger.rows[0],
          topomareUserId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2c",
          oidcSubject: "keycloak-subject-two",
          piwigoUserId: 3,
        },
      ],
    });
    expect(result.success).toBe(false);
  });

  it("rejects scope links that disagree with the explicit row mappings", () => {
    const wrongWaIdentity = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2c";
    const result = IdentityMigrationLedgerV1Schema.safeParse({
      ...baseLedger,
      rows: [
        {
          ...baseLedger.rows[0],
          waScopeLinks: [
            {
              waIdentityId: wrongWaIdentity,
              scopeId: siteId,
              piwigoUserId: 3,
            },
          ],
        },
      ],
    });
    expect(result.success).toBe(false);
  });
});
