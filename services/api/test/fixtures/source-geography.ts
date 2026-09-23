import { randomUUID } from "node:crypto";
import proj4 from "proj4";
import type { CatalogGeoreferenceV2 } from "@topomare/rockdb-contracts";

export function surveyedAlignment(reviewerUserId: string): CatalogGeoreferenceV2 {
  const pixels: Array<[number, number]> = [[0, 0], [1000, 0], [1000, 1000], [0, 1000], [450, 550]];
  const anchors = pixels.map((pixel, index) => {
    const projectedCoordinates: [number, number] = [480000 + pixel[0] * 0.1, 4300000 - pixel[1] * 0.1];
    return { id: randomUUID(), pixel, projectedCoordinates, coordinates: proj4("EPSG:32629", "EPSG:4326", projectedCoordinates) as [number, number],
      crs: "EPSG:4326" as const, role: index === 4 ? "check" as const : "fit" as const,
      reference: "Independent isolated survey reference", reviewerUserId, uncertaintyMeters: 1 };
  });
  return { schemaVersion: "rockingest-affine-georeference.v1", state: "georeference_accepted", sourceCrs: "IMAGE_PIXELS",
    targetCrs: "EPSG:4326", fitCrs: "EPSG:32629", axisOrder: "longitude_latitude", anchors,
    coefficients: [0.1, 0, 480000, 0, -0.1, 4300000], validityExtent: [[0, 0], [1000, 0], [1000, 1000], [0, 1000], [0, 0]],
    fitResidualsMeters: anchors.slice(0, 4).map(anchor => ({ anchorId: anchor.id, error: 0 })),
    independentCheckErrorsMeters: [{ anchorId: anchors[4]!.id, error: 0 }], sourcePrecisionMeters: 1,
    uncertaintyMeters: 2.01, toleranceMeters: 10, engine: { gdalVersion: "3.10.3", projVersion: "9.6.0", manifestSha256: "a".repeat(64) }, issues: [] };
}
