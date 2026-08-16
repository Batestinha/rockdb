import { describe, expect, it } from "vitest";
import {
  CatalogProposalEnvelopeV1Schema,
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

