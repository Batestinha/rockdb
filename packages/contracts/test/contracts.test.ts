import { describe, expect, it } from "vitest";
import {
  CatalogProposalEnvelopeV1Schema,
  CatalogSearchPageSchema,
  CatalogTreeNodeSchema,
  DrawpileAuthenticateMessageSchema,
  DrawpileExternalAuthContractSchema,
  DrawpileExternalAuthRequestSchema,
  DrawpileIdentityResponseSchema,
  DrawpileHistoryIndexSchema,
  DrawpileProvisioningContractV1Schema,
  IdentityMigrationLedgerV1Schema,
  MerginChangesetEnvelopeV1Schema,
  RockdevLineCreateRequestSchema,
  RockdevDrawingExportRequestSchema,
  RockdevPhotoDeleteRequestSchema,
  RockdevPhotoUploadIntentRequestSchema,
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

describe("catalog read contract", () => {
  it("models paged search ancestry and problem grades", () => {
    const parsed = CatalogSearchPageSchema.parse({
      results: [{
        id: siteId,
        entityKind: "PROBLEM",
        name: "North Ridge",
        parentId: userId,
        ancestors: [{ id: userId, placeKind: "BOULDER", name: "North Block" }],
        gradeSystem: "Font",
        gradeValue: "6A",
        summary: "A technical ridge.",
        visibility: "MEMBERS",
        version: 2,
        updatedAt: "2026-08-16T10:00:00.000Z",
        rank: 0.91,
      }],
      total: 1,
      limit: 25,
      offset: 0,
    });

    expect(parsed.results[0]).toMatchObject({
      entityKind: "PROBLEM",
      ancestors: [{ placeKind: "BOULDER" }],
      gradeValue: "6A",
    });
  });

  it("requires explicit entity type and child counts in hierarchy nodes", () => {
    expect(
      CatalogTreeNodeSchema.parse({
        id: siteId,
        entityKind: "PLACE",
        placeKind: "AREA",
        name: "Test Area",
        visibility: "PUBLIC",
        version: 1,
        updatedAt: "2026-08-16T10:00:00.000Z",
        childCount: 3,
      }),
    ).toMatchObject({ entityKind: "PLACE", placeKind: "AREA", childCount: 3 });
  });
});

describe("Mergin intake contract", () => {
  const siteChange = {
    operation: "UPSERT" as const,
    entityKind: "SITE" as const,
    featureId: siteId,
    payload: {
      name: "Scouted site",
      location: { type: "Point" as const, coordinates: [-9.14, 38.72] as [number, number] },
      state: "SCOUTED" as const,
      potential: 2,
      observedAt: "2026-08-16T10:00:00+00:00",
    },
  };
  const envelope = {
    schemaVersion: 1 as const,
    projectId: "rockdev-field",
    projectVersion: 1,
    fieldSchemaVersion: "rockdev-qgis-v1",
    changesetSha256: "a".repeat(64),
    merginAuthor: "scout-one",
    changes: [siteChange],
  };

  it("accepts an empty sequential project version", () => {
    expect(MerginChangesetEnvelopeV1Schema.parse({ ...envelope, changes: [] }).changes).toEqual([]);
  });

  it("rejects an asserted Topomare actor", () => {
    expect(
      MerginChangesetEnvelopeV1Schema.safeParse({ ...envelope, topomareUserId: userId }).success,
    ).toBe(false);
  });

  it("requires potential for a scouted observation and rejects it for every other state", () => {
    expect(
      MerginChangesetEnvelopeV1Schema.safeParse({
        ...envelope,
        changes: [{ ...siteChange, payload: { ...siteChange.payload, potential: undefined } }],
      }).success,
    ).toBe(false);

    for (const state of [
      "POTENTIAL_UNVISITED",
      "BUSTED",
      "DEVELOPMENT_STARTED",
      "DEVELOPMENT_ADVANCED",
    ] as const) {
      expect(
        MerginChangesetEnvelopeV1Schema.safeParse({
          ...envelope,
          changes: [{ ...siteChange, payload: { ...siteChange.payload, state } }],
        }).success,
      ).toBe(false);
    }
  });

  it("rejects duplicate operations for one project-scoped feature", () => {
    expect(
      MerginChangesetEnvelopeV1Schema.safeParse({
        ...envelope,
        changes: [
          siteChange,
          { operation: "DELETE", entityKind: "SITE", featureId: siteId },
        ],
      }).success,
    ).toBe(false);
  });

  it("accepts a reference-only DELETE and rejects a fabricated payload", () => {
    const deletion = { operation: "DELETE", entityKind: "SITE", featureId: siteId };
    expect(MerginChangesetEnvelopeV1Schema.safeParse({ ...envelope, changes: [deletion] }).success).toBe(
      true,
    );
    expect(
      MerginChangesetEnvelopeV1Schema.safeParse({
        ...envelope,
        changes: [{ ...deletion, payload: siteChange.payload }],
      }).success,
    ).toBe(false);
  });

  it("accepts AREA hierarchy input and rejects caller-minted internal IDs", () => {
    const areaFeatureId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2d";
    const areaEnvelope = {
      ...envelope,
      changes: [
        {
          operation: "UPSERT" as const,
          entityKind: "AREA" as const,
          featureId: areaFeatureId,
          payload: {
            name: "Sintra",
            observedAt: "2026-08-16T10:00:00+00:00",
          },
        },
      ],
    };

    expect(MerginChangesetEnvelopeV1Schema.safeParse(areaEnvelope).success).toBe(true);
    expect(
      MerginChangesetEnvelopeV1Schema.safeParse({
        ...areaEnvelope,
        changes: [
          {
            ...areaEnvelope.changes[0],
            payload: { ...areaEnvelope.changes[0]?.payload, id: areaFeatureId },
          },
        ],
      }).success,
    ).toBe(false);
  });
});

describe("Rockdev mutation contracts", () => {
  it("never accepts an actor or an admin assertion from request JSON", () => {
    expect(
      RockdevPhotoDeleteRequestSchema.safeParse({
        reason: "duplicate photo",
        actorIsAdmin: true,
      }).success,
    ).toBe(false);
    expect(
      RockdevPhotoUploadIntentRequestSchema.safeParse({
        fileName: "boulder.jpg",
        byteSize: 100,
        mimeType: "image/jpeg",
        sha256: "f".repeat(64),
        width: 10,
        height: 10,
        capturedAt: "2026-08-16T10:00:00+00:00",
        uploaderUserId: userId,
      }).success,
    ).toBe(false);
  });

  it("requires catalog target and observed base version as a pair for a line", () => {
    expect(
      RockdevLineCreateRequestSchema.safeParse({
        label: "1",
        problemName: "Slab",
        targetCatalogEntityId: siteId,
      }).success,
    ).toBe(false);
  });

  it("does not let a user choose a Drawpile export cutoff", () => {
    expect(RockdevDrawingExportRequestSchema.safeParse({ cutIndex: 42 }).success).toBe(false);
    expect(
      DrawpileHistoryIndexSchema.parse({
        sessionUlid: "01j5a7b8c9d0e1f2g3h4jkmnpq",
        resetStartId: 100,
        historyPosition: 0,
      }),
    ).toMatchObject({ resetStartId: 100, historyPosition: 0 });
  });

  it("uses revocable authenticated route layers instead of sticky TRUSTED grants", () => {
    const contract = {
      schemaVersion: 1,
      drawingDocumentId: userId,
      photoId: siteId,
      backgroundBlobId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2c",
      backgroundBlobSha256: "a".repeat(64),
      backgroundPixelSha256: "b".repeat(64),
      sessionAlias: "topo-0000000000000000001",
      adminDescription: "topomare-topo-v1",
      adminDescriptionSha256: "c".repeat(64),
      resetThreshold: 0,
      photoLayer: { role: "PHOTO", position: "BOTTOM", writePolicy: "OPERATOR_ONLY" },
      routeLayerPolicy: "AUTHENTICATED_ROUTE_BRUSH_ONLY",
      annotationPolicy: "REJECT_AT_EXPORT",
      putImagePolicy: "OPERATOR_ONLY",
    };
    expect(DrawpileProvisioningContractV1Schema.safeParse(contract).success).toBe(true);
    expect(
      DrawpileProvisioningContractV1Schema.safeParse({
        ...contract,
        routeLayerPolicy: "TRUSTED_ROUTE_BRUSH_ONLY",
      }).success,
    ).toBe(false);
  });
});

describe("Drawpile browser handoff contract", () => {
  const drawpileAlias = "tm_alias_test_00000001";

  it("keeps the Drawpile session ID client-side and rejects password/avatar fields", () => {
    expect(
      DrawpileAuthenticateMessageSchema.parse({
        type: "auth-authenticate",
        args: { nonce: "123456789abcdef", s: "42", group: "topomare-rockdev" },
      }).args.s,
    ).toBe("42");
    expect(
      DrawpileExternalAuthRequestSchema.safeParse({
        username: drawpileAlias,
        nonce: "123456789abcdef",
        group: "topomare-rockdev",
        s: "42",
      }).success,
    ).toBe(false);
    expect(
      DrawpileExternalAuthRequestSchema.safeParse({
        username: drawpileAlias,
        password: "must-not-cross-this-boundary",
        nonce: "123456789abcdef",
        group: "topomare-rockdev",
      }).success,
    ).toBe(false);
  });

  it("accepts only a stored lower-case, case-fold-unique provider alias", () => {
    expect(DrawpileIdentityResponseSchema.parse({ username: drawpileAlias })).toEqual({
      username: drawpileAlias,
    });
    expect(
      DrawpileIdentityResponseSchema.safeParse({ username: drawpileAlias.toUpperCase() }).success,
    ).toBe(false);
    expect(
      DrawpileExternalAuthRequestSchema.safeParse({
        username: drawpileAlias,
        nonce: "f",
        group: "topomare-rockdev",
      }).success,
    ).toBe(true);
    expect(
      DrawpileExternalAuthRequestSchema.safeParse({
        username: drawpileAlias,
        nonce: "0000000000000000",
        group: "topomare-rockdev",
      }).success,
    ).toBe(false);
  });

  it("pins the public signer contract without exposing signing material", () => {
    expect(
      DrawpileExternalAuthContractSchema.parse({
        schemaVersion: 1,
        service: "topomare-drawpile-extauth",
        route: "/v1/drawpile/auth",
        origin: "https://rockdev.topomare.de",
        group: "topomare-rockdev",
        keyId: "drawpile-2026-01",
        publicKeySha256: "a".repeat(64),
        credentialMode: "same-origin-session",
        csrfProtected: true,
        tokenVersion: 1,
        tokenFlags: ["WEB"],
        requestFields: ["username", "nonce", "group"],
      }),
    ).not.toHaveProperty("privateKey");
  });
});

describe("identity migration ledger", () => {
  const waIdentityId = "cm4waidentity0001abcdefghij";
  const waScopeId = "cm4scope0001abcdefghijklmno";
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
        waIdentityIds: [waIdentityId],
        waScopeLinks: [{ waIdentityId, scopeId: waScopeId, piwigoUserId: 2 }],
        grants: [{ applicationKey: "gallery", roleKey: "viewer", source: "migration" }],
      },
    ],
  };

  it("accepts explicit stable mappings", () => {
    expect(IdentityMigrationLedgerV1Schema.parse(baseLedger).rows[0]).toMatchObject({
      waIdentityIds: [waIdentityId],
      waScopeLinks: [{ waIdentityId, scopeId: waScopeId }],
    });
  });

  it("accepts WABP CUID anchors but rejects malformed inferred identifiers", () => {
    expect(IdentityMigrationLedgerV1Schema.safeParse(baseLedger).success).toBe(true);
    expect(
      IdentityMigrationLedgerV1Schema.safeParse({
        ...baseLedger,
        rows: [{ ...baseLedger.rows[0], waIdentityIds: ["invalid identity with spaces"] }],
      }).success,
    ).toBe(false);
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
    const wrongWaIdentity = "cm4waidentity9999zyxwvutsrq";
    const result = IdentityMigrationLedgerV1Schema.safeParse({
      ...baseLedger,
      rows: [
        {
          ...baseLedger.rows[0],
          waScopeLinks: [
            {
              waIdentityId: wrongWaIdentity,
              scopeId: waScopeId,
              piwigoUserId: 3,
            },
          ],
        },
      ],
    });
    expect(result.success).toBe(false);
  });
});
