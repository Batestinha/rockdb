import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  CATALOG_PROPOSAL_V3_CONTRACT,
  CATALOG_V3_FAMILY_CONTRACTS,
  CHARACTERISTIC_REGISTRY_CONTRACT,
  CHARACTERISTIC_REGISTRY_DOCUMENT,
  CHARACTERISTIC_REGISTRY_SHA256,
  CHARACTERISTIC_REGISTRY_VERSION,
  CatalogCapabilitiesV3Schema,
  CatalogProposalEnvelopeV3Schema,
  CharacteristicMutationValueSchema,
  approachDistanceCharacteristic,
  canonicalJson,
  matchesCharacteristicFilters,
  requireCatalogCapabilitiesV3,
  type CharacteristicReadValue,
} from "../src/index.js";

const USER_ID = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a";
const BOULDER_ID = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2b";
const PARKING_ID = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2c";
const registry = {
  contract: CHARACTERISTIC_REGISTRY_CONTRACT,
  version: CHARACTERISTIC_REGISTRY_VERSION,
  sha256: CHARACTERISTIC_REGISTRY_SHA256,
};

function envelope(changes: unknown[]) {
  return {
    schemaVersion: 3,
    contract: CATALOG_PROPOSAL_V3_CONTRACT,
    characteristicRegistry: registry,
    sourceSystem: "ROCKDEV",
    sourceRecordId: "rockdev:test",
    sourceVersion: "revision:7",
    idempotencyKey: "rockdev:test:revision:7",
    submittedByUserId: USER_ID,
    changes,
    provenance: [{ kind: "FIELD_OBSERVATION", reference: "observation:test" }],
  };
}

describe("Catalog proposal v3 characteristics", () => {
  it("keeps Rockdev routes named when V2 admits unnamed source climbs", () => {
    const route={entityKind:"ROUTE",localRef:"route:fixture",routeType:"SPORT",name:"Named route",
      place:{kind:"CATALOG",catalogEntityId:BOULDER_ID,catalogVersion:1},visibility:"MEMBERS"};
    expect(CatalogProposalEnvelopeV3Schema.safeParse(envelope([route])).success).toBe(true);
    expect(CatalogProposalEnvelopeV3Schema.safeParse(envelope([{...route,name:""}])).success).toBe(false);
  });
  it("binds the advertised registry digest to the exact shared definitions", () => {
    expect(createHash("sha256").update(canonicalJson(CHARACTERISTIC_REGISTRY_DOCUMENT)).digest("hex"))
      .toBe(CHARACTERISTIC_REGISTRY_SHA256);
  });
  it("requires a sorted complete problem set and enforces subject applicability", () => {
    const problem = {
      entityKind: "PROBLEM",
      localRef: "problem",
      boulder: { kind: "CATALOG", catalogEntityId: BOULDER_ID, catalogVersion: 4 },
      name: "The Wave",
      visibility: "MEMBERS",
      characteristics: [
        { key: "HIGHBALL", valueSchemaVersion: 1, resolution: "DIRECT", value: { heightMetres: 6 } },
        { key: "LANDING", valueSchemaVersion: 1, resolution: "DIRECT", value: { stars: 2 } },
      ],
    };
    expect(CatalogProposalEnvelopeV3Schema.parse(envelope([problem])).changes[0]).toEqual(problem);
    expect(CatalogProposalEnvelopeV3Schema.safeParse(envelope([{ ...problem,
      characteristics: [...problem.characteristics].reverse(),
    }])).success).toBe(false);
    expect(CatalogProposalEnvelopeV3Schema.safeParse(envelope([{ ...problem,
      characteristics: [{ key: "APPROACH_SAFETY", valueSchemaVersion: 1, resolution: "DIRECT", value: { stars: 3 } }],
    }])).success).toBe(false);
    expect(CatalogProposalEnvelopeV3Schema.safeParse(envelope([{
      entityKind: "PLACE", localRef: "wall", placeKind: "WALL", name: "Wall", aliases: [], visibility: "MEMBERS",
      characteristics: [{ key: "TIDE_DEPENDENT", valueSchemaVersion: 1, resolution: "DIRECT", value: {} }],
    }])).success).toBe(false);
  });

  it("binds an approach to its derived distance rating and keeps derived values immutable", () => {
    const approach = {
      entityKind: "ACCESS_FEATURE",
      featureKind: "APPROACH",
      localRef: "approach",
      name: "North approach",
      visibility: "MEMBERS",
      parking: { kind: "CATALOG", catalogEntityId: PARKING_ID, catalogVersion: 2 },
      destination: { kind: "BOULDER", boulder: { kind: "CATALOG", catalogEntityId: BOULDER_ID, catalogVersion: 4 } },
      geometry: { type: "LineString", coordinates: [[-9.14, 38.72], [-9.13, 38.73]] },
      direction: "BOTH",
      distanceMetres: 750,
      provenance: { source: "MANUAL" },
      characteristics: [
        { key: "APPROACH_DISTANCE", valueSchemaVersion: 1, resolution: "DERIVED", value: approachDistanceCharacteristic(750) },
        { key: "APPROACH_SAFETY", valueSchemaVersion: 1, resolution: "DIRECT", value: { stars: 3 } },
        { key: "APPROACH_STEEPNESS", valueSchemaVersion: 1, resolution: "DIRECT", value: { stars: 2 } },
      ],
    };
    expect(CatalogProposalEnvelopeV3Schema.safeParse(envelope([approach])).success).toBe(true);
    expect(CatalogProposalEnvelopeV3Schema.safeParse(envelope([{ ...approach,
      characteristics: approach.characteristics.map(value => value.key === "APPROACH_DISTANCE"
        ? { ...value, value: { stars: 3, distanceMetres: 750 } } : value),
    }])).success).toBe(false);
    expect(CharacteristicMutationValueSchema.safeParse({
      key: "APPROACH_DISTANCE", valueSchemaVersion: 1, value: approachDistanceCharacteristic(750),
    }).success).toBe(false);
  });

  it("requires an exact registry and every advertised family", () => {
    const proposal = CatalogProposalEnvelopeV3Schema.parse(envelope([{
      entityKind: "PROBLEM", localRef: "problem", boulder: { kind: "CATALOG", catalogEntityId: BOULDER_ID, catalogVersion: 4 },
      name: "The Wave", visibility: "MEMBERS", characteristics: [],
    }]));
    const capabilities = {
      schemaVersion: 3,
      contract: "topomare.rockdb.catalog-capabilities.v3",
      proposalContract: CATALOG_PROPOSAL_V3_CONTRACT,
      characteristicRegistry: registry,
      families: [{ family: "PROBLEM", contract: CATALOG_V3_FAMILY_CONTRACTS.PROBLEM }],
    };
    expect(requireCatalogCapabilitiesV3(proposal, capabilities)).toEqual(CatalogCapabilitiesV3Schema.parse(capabilities));
    expect(() => requireCatalogCapabilitiesV3(proposal, { ...capabilities, characteristicRegistry: {
      ...registry, sha256: "0".repeat(64),
    } })).toThrow();
    expect(() => requireCatalogCapabilitiesV3(proposal, { ...capabilities, families: [] })).toThrow(/PROBLEM/u);
  });
});

describe("shared characteristic filters", () => {
  const sourceSubject = { kind: "PROBLEM" as const, subjectId: BOULDER_ID };
  const values: CharacteristicReadValue[] = [
    { key: "LANDING", valueSchemaVersion: 1, resolution: "DIRECT", sourceSubject, value: { stars: 2 } },
    { key: "HIGHBALL", valueSchemaVersion: 1, resolution: "DIRECT", sourceSubject, value: { heightMetres: 6 } },
    { key: "TIDE_DEPENDENT", valueSchemaVersion: 1, resolution: "DIRECT", sourceSubject,
      value: { maximumUsableHeightMetres: 1.2, referenceStation: "Cascais", datum: "CHART_DATUM" } },
  ];

  it("uses AND semantics and excludes unknown numeric measurements", () => {
    expect(matchesCharacteristicFilters(values, [
      { key: "LANDING", acceptedStars: [2] },
      { key: "HIGHBALL", minimumKnownHeightMetres: 5 },
      { key: "TIDE_DEPENDENT", usableAtHeightMetres: 1 },
    ])).toBe(true);
    expect(matchesCharacteristicFilters(values, [{ key: "HIGHBALL", minimumKnownHeightMetres: 7 }])).toBe(false);
    expect(matchesCharacteristicFilters(values.map(value => value.key === "HIGHBALL"
      ? { ...value, value: {} } : value) as CharacteristicReadValue[],
    [{ key: "HIGHBALL", minimumKnownHeightMetres: 1 }])).toBe(false);
    expect(matchesCharacteristicFilters(values, [{ key: "APPROACH_SAFETY" }])).toBe(false);
  });
});
