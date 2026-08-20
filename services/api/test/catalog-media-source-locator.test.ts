import { describe, expect, it } from "vitest";
import {
  CatalogMediaImportError,
  deriveCatalogRockdevPhotoSourceLocator,
} from "../src/catalog-media-import-service.js";

const photoId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d36";
const uploadId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d37";

describe("Catalog Rockdev photo source locator", () => {
  it("derives only the exact completed direct upload or Mergin import identity", () => {
    expect(deriveCatalogRockdevPhotoSourceLocator({
      protectedPhotoId: photoId,
      sourceKind: "DIRECT",
      uploadIntentId: uploadId,
      uploadIntentState: "COMPLETED",
      merginImportId: null,
      merginImportState: null,
    })).toEqual({ kind: "DIRECT_PROTECTED_UPLOAD", uploadId });

    expect(deriveCatalogRockdevPhotoSourceLocator({
      protectedPhotoId: photoId,
      sourceKind: "MERGIN",
      uploadIntentId: null,
      uploadIntentState: null,
      merginImportId: photoId,
      merginImportState: "COMPLETED",
    })).toEqual({ kind: "MERGIN_IMPORT", requestId: photoId });
  });

  it.each([
    {
      sourceKind: "DIRECT",
      uploadIntentId: uploadId,
      uploadIntentState: "PENDING",
      merginImportId: null,
      merginImportState: null,
    },
    {
      sourceKind: "DIRECT",
      uploadIntentId: uploadId,
      uploadIntentState: "COMPLETED",
      merginImportId: photoId,
      merginImportState: "COMPLETED",
    },
    {
      sourceKind: "MERGIN",
      uploadIntentId: null,
      uploadIntentState: null,
      merginImportId: uploadId,
      merginImportState: "COMPLETED",
    },
    {
      sourceKind: "MERGIN",
      uploadIntentId: uploadId,
      uploadIntentState: "COMPLETED",
      merginImportId: photoId,
      merginImportState: "COMPLETED",
    },
  ])("rejects incomplete, mixed, or mismatched evidence %#", (input) => {
    expect(() => deriveCatalogRockdevPhotoSourceLocator({
      protectedPhotoId: photoId,
      ...input,
    })).toThrow(CatalogMediaImportError);
  });
});
