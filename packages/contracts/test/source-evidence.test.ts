import proj4 from "proj4";
import { describe, expect, it } from "vitest";
import { CatalogProposalEnvelopeV2Schema, CatalogGeoreferenceV2Schema,
  CatalogAccessFeatureChangeV2Schema, CatalogMediaCopyRequestV1Schema,
  CatalogPlaceObservationV2Schema, CatalogAccessMapChangeV2Schema,
  catalogProposalFamiliesV2, requireCatalogCapabilitiesV2,
  type CatalogGeoreferenceV2 } from "../src/index.js";

const id = (n: number) => `018fd3dd-7f55-7c33-b2c7-${String(n).padStart(12, "0")}`;
const hash = "a".repeat(64);
const accepted = { kind: "CATALOG" as const, catalogEntityId: id(30), catalogVersion: 4 };
const review = { subjectId: id(1), subjectRevision: 2, finalStampId: id(2), reviewerId: id(3),
  dependencySha256: hash, dependencies: [{ subjectId: id(4), revision: 1, stampId: id(5) }],
  sourceDocumentIds: [id(6)], citationIds: [`page:${id(7)}:crop:1`] };
const raster = { assetId: id(4), assetStampId: id(5), sha256: hash, canonicalPixelSha256: hash,
  pixelDecoderSha256: hash, width: 1_000, height: 1_000, byteSize: 100, mimeType: "image/png" as const };
const sourceTopo = { entityKind: "TOPO" as const, origin: "ROCKINGEST" as const,
  localRef: `subject:${id(1)}`, visibility: "MEMBERS" as const, review, raster,
  name: "Pedra do Urso", place: accepted,
  lines: [{ featureId: id(8), label: "1", target: { ...accepted, catalogEntityId: id(31) },
    geometry: { type: "LineString" as const, coordinates: [[0.1, 0.2], [0.3, 0.4]] } }],
};
function envelope(change: unknown = sourceTopo) {
  return { schemaVersion: 2, contract: "topomare.rockdb.catalog-proposal.v2", sourceSystem: "CLIMBING_INGEST",
    sourceRecordId: `subject:${id(1)}`, sourceVersion: `stamp:${id(2)}`, idempotencyKey: `publication:${id(2)}`,
    submittedByUserId: id(3), changes: [change], provenance: [{ kind: "SOURCE_DOCUMENT", reference: id(6) }] };
}
function alignment(): CatalogGeoreferenceV2 {
  // A 100 m square in the local UTM grid. The check point was excluded from fitting.
  const pixels: Array<[number, number]> = [[0, 0], [1_000, 0], [1_000, 1_000], [0, 1_000], [450, 550]];
  const coefficients: CatalogGeoreferenceV2["coefficients"] = [0.1, 0, 480_000, 0, -0.1, 4_300_000];
  const anchors = pixels.map((pixel, index) => {
    const projectedCoordinates: [number, number] = [480_000 + pixel[0] * 0.1, 4_300_000 - pixel[1] * 0.1];
    return { id: id(100 + index), pixel, projectedCoordinates,
      coordinates: proj4("EPSG:32629", "EPSG:4326", projectedCoordinates) as [number, number],
      crs: "EPSG:4326" as const, role: index === 4 ? "check" as const : "fit" as const,
      reference: "Independent held-out survey point", reviewerUserId: id(3), uncertaintyMeters: 1 };
  });
  return { schemaVersion: "rockingest-affine-georeference.v1", state: "georeference_accepted",
    sourceCrs: "IMAGE_PIXELS", targetCrs: "EPSG:4326", fitCrs: "EPSG:32629", axisOrder: "longitude_latitude",
    anchors, coefficients, validityExtent: [[0, 0], [1_000, 0], [1_000, 1_000], [0, 1_000], [0, 0]],
    fitResidualsMeters: anchors.slice(0, 4).map(anchor => ({ anchorId: anchor.id, error: 0 })),
    independentCheckErrorsMeters: [{ anchorId: anchors[4]!.id, error: 0 }],
    sourcePrecisionMeters: 1, uncertaintyMeters: 2.01, toleranceMeters: 10,
    engine: { gdalVersion: "3.10.3", projVersion: "9.6.0", manifestSha256: hash }, issues: [] };
}

describe("reviewed source evidence publication", () => {
  it("admits a source topo only through exact subject/stamp, member visibility and family negotiation", () => {
    const parsed = CatalogProposalEnvelopeV2Schema.parse(envelope());
    expect(catalogProposalFamiliesV2(parsed)).toEqual(["ROCKINGEST_TOPO"]);
    expect(() => requireCatalogCapabilitiesV2(parsed, { schemaVersion: 2,
      contract: "topomare.rockdb.catalog-capabilities.v2", proposalContract: parsed.contract,
      families: [{ family: "ROCKDEV_TOPO", contract: "topomare.rockdb.catalog-drawpile-topo.v2" }] })).toThrow(/ROCKINGEST_TOPO/);
    for (const mutation of [
      { ...sourceTopo, visibility: "PUBLIC" }, { ...sourceTopo, localRef: `subject:${id(8)}` },
      { ...sourceTopo, review: { ...review, reviewerId: id(40) } },
      { ...sourceTopo, review: { ...review, dependencies: [] } },
      { ...sourceTopo, raster: { ...raster, byteSize: 67_108_865 } },
      { ...sourceTopo, raster: { ...raster, width: 5_001, height: 5_000 } },
      { ...sourceTopo, lines: [{ ...sourceTopo.lines[0], target: { kind: "CATALOG", catalogEntityId: id(31) } }] },
      { ...sourceTopo, lines: [{ ...sourceTopo.lines[0], geometry: { type: "Point", coordinates: [0.5, 0.5] } }] },
    ]) expect(CatalogProposalEnvelopeV2Schema.safeParse(envelope(mutation)).success).toBe(false);
  });

  it("binds machine copies to source bytes, subject, snapshots and exact human stamps", () => {
    const source = { ...raster, kind: "ROCKINGEST_RASTER", snapshotId: id(9), subjectId: id(1),
      interpretationStampId: id(2), proposalPayloadSha256: hash, sealedEvidenceSha256: hash,
      objectKey: `source-assets/${id(4)}/${hash}` };
    const request = { schemaVersion: 1, requestId: id(10), proposalId: id(11), topoLocalRef: `subject:${id(1)}`, source };
    expect(CatalogMediaCopyRequestV1Schema.parse(request)).toEqual(request);
    expect(CatalogMediaCopyRequestV1Schema.safeParse({ ...request, source: { ...source, objectKey: "/srv/private/source.png" } }).success).toBe(false);
    expect(CatalogMediaCopyRequestV1Schema.safeParse({ ...request, topoLocalRef: `subject:${id(99)}` }).success).toBe(false);
    expect(CatalogMediaCopyRequestV1Schema.safeParse({ ...request, submittedByUserId: id(3) }).success).toBe(false);
  });

  it("supports reviewed image-only maps without implying geographical placement", () => {
    const map = { entityKind: "ACCESS_MAP", localRef: sourceTopo.localRef, visibility: "MEMBERS", name: "Schematic approach",
      review, raster, place: accepted, geography: { state: "image_only" }, connections: [],
      items: [{ featureId: id(8), featureKind: "APPROACH", label: "Trail", meaning: "DEPICTED", safetyAcknowledged: false,
        geometry: { type: "LineString", coordinates: [[0.1, 0.1], [0.8, 0.8]] }, lineStyle: "DASHED" }] };
    expect(CatalogAccessMapChangeV2Schema.parse(map)).toEqual(map);
    expect(CatalogAccessMapChangeV2Schema.safeParse({ ...map, geography: { state: "image_only", alignment: alignment() } }).success).toBe(false);
    expect(CatalogAccessMapChangeV2Schema.safeParse({ ...map, items: [{ ...map.items[0], disposition: "unresolved" }] }).success).toBe(false);
    expect(CatalogAccessMapChangeV2Schema.safeParse({ ...map, connections: [{ fromFeatureId: id(8), toFeatureId: id(9), meaning: "DEPICTED_CONNECTION" }] }).success).toBe(false);
  });
});

describe("independent geographic acceptance", () => {
  it("recomputes fitting/check errors and rejects misleading residual/CRS/uncertainty claims", () => {
    expect(CatalogGeoreferenceV2Schema.safeParse(alignment()).success).toBe(true);
    const shifted = alignment();
    shifted.coefficients[2] += 11;
    expect(CatalogGeoreferenceV2Schema.safeParse(shifted).success).toBe(false);
    const wrongProjection = alignment();
    wrongProjection.anchors[4]!.projectedCoordinates[0] += 20;
    expect(CatalogGeoreferenceV2Schema.safeParse(wrongProjection).success).toBe(false);
    const unsafe = alignment(); unsafe.sourcePrecisionMeters = 10;
    expect(CatalogGeoreferenceV2Schema.safeParse(unsafe).success).toBe(false);
    expect(CatalogGeoreferenceV2Schema.safeParse({ ...alignment(), uncertaintyMeters: 1 }).success).toBe(false);
    expect(CatalogGeoreferenceV2Schema.safeParse({ ...alignment(), fitCrs: "EPSG:32630" }).success).toBe(false);
    expect(CatalogGeoreferenceV2Schema.safeParse({ ...alignment(), independentCheckErrorsMeters: [] }).success).toBe(false);
  });

  it("rejects degenerate, reused and extrapolated anchors", () => {
    const value = alignment(); value.anchors[4]!.pixel = [1_001, 500];
    expect(CatalogGeoreferenceV2Schema.safeParse(value).success).toBe(false);
    const duplicate = alignment(); duplicate.anchors[4]!.id = duplicate.anchors[0]!.id;
    expect(CatalogGeoreferenceV2Schema.safeParse(duplicate).success).toBe(false);
    const flat = alignment(); flat.anchors.forEach(anchor => { anchor.pixel[1] = 0; });
    expect(CatalogGeoreferenceV2Schema.safeParse(flat).success).toBe(false);
    expect(CatalogGeoreferenceV2Schema.safeParse({ ...alignment(), coefficients: [0, 0, 0, 0, 0, 0] }).success).toBe(false);
  });

  it("accepts independently verified explicit source points and rejects camera centres and invented paths", () => {
    const point = { entityKind: "ACCESS_FEATURE", localRef: sourceTopo.localRef, review, visibility: "MEMBERS", place: accepted,
      featureKind: "PARKING", name: "Parking", geometry: { type: "Point", coordinates: [-9.2, 38.8] },
      crs: "EPSG:4326", axisOrder: "longitude_latitude", uncertaintyMeters: 3, safetyAcknowledged: false,
      origin: { kind: "EXPLICIT_COORDINATES", datum: "WGS84", sourceCoordinates: [-9.2, 38.8],
        citationIds: ["page:2:qr:1"], sourcePrecisionMeters: 1,
        independentCheck: { coordinates: [-9.2, 38.8], uncertaintyMeters: 1, reference: "Survey" } } };
    expect(CatalogAccessFeatureChangeV2Schema.safeParse(point).success).toBe(true);
    expect(CatalogAccessFeatureChangeV2Schema.safeParse({ ...point, origin: { ...point.origin, kind: "CAMERA_CENTRE" } }).success).toBe(false);
    expect(CatalogAccessFeatureChangeV2Schema.safeParse({ ...point, geometry: { type: "Point", coordinates: [-9.21, 38.8] } }).success).toBe(false);
    expect(CatalogAccessFeatureChangeV2Schema.safeParse({ ...point, featureKind: "APPROACH" }).success).toBe(false);
  });
});

describe("source-attributed place interpretations", () => {
  const common = { sourceWording: "Equipment ★★★", sourceWorkId: id(6), citationIds: ["edition:1:legend:1"],
    safetyTopic: "NONE", safetyAcknowledged: false };
  it("retains declared subjective rating scales and rejects out-of-range values", () => {
    const rating = { ...common, kind: "RATING", criterion: "Equipment", declaredScale: "0 to 5 stars", value: 3,
      scaleMinimum: 0, scaleMaximum: 5, direction: "HIGHER_MORE", subjective: true };
    expect(CatalogPlaceObservationV2Schema.parse(rating)).toEqual(rating);
    const fullWording = { ...rating, sourceWording: "x".repeat(16_000) };
    expect(CatalogPlaceObservationV2Schema.parse(fullWording).sourceWording).toHaveLength(16_000);
    expect(CatalogPlaceObservationV2Schema.safeParse({ ...rating, sourceWording: "x".repeat(16_001) }).success).toBe(false);
    expect(CatalogPlaceObservationV2Schema.safeParse({ ...rating, subjective: false }).success).toBe(false);
    expect(CatalogPlaceObservationV2Schema.safeParse({ ...rating, value: 6 }).success).toBe(false);
  });
  it("does not infer pictogram truth without a stamped legend or publish unacknowledged safety interpretation", () => {
    const attribute = { ...common, kind: "ATTRIBUTE", attribute: "FACILITY", label: "Water", value: false };
    expect(CatalogPlaceObservationV2Schema.safeParse(attribute).success).toBe(false);
    expect(CatalogPlaceObservationV2Schema.safeParse({ ...attribute, legend: review.dependencies[0] }).success).toBe(true);
    expect(CatalogPlaceObservationV2Schema.safeParse({ ...attribute, value: "Restricted", attribute: "ACCESS" }).success).toBe(false);
  });
  it("keeps chart estimates and source totals consistent", () => {
    const chart = { ...common, kind: "CHART", title: "Grade inventory", scope: "2020 edition", categoryAxis: "Grade",
      valueAxis: "Count", unit: "routes", gradeSystem: "V", values: [
        { category: "V7", value: 12, basis: "EXPLICIT", uncertainty: 0 },
        { category: "V8", value: 5, basis: "ESTIMATED", uncertainty: 1 }], reportedTotal: 17 };
    expect(CatalogPlaceObservationV2Schema.parse(chart)).toEqual(chart);
    expect(CatalogPlaceObservationV2Schema.safeParse({ ...chart, reportedTotal: 20 }).success).toBe(false);
    expect(CatalogPlaceObservationV2Schema.safeParse({ ...chart, routeNames: ["Invented"] }).success).toBe(false);
  });
});
