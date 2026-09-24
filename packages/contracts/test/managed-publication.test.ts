import { describe, expect, it } from "vitest";
import {
  CATALOG_MANAGED_REVISION_V1_CONTRACT,
  CatalogManagedRevisionRequestSchema,
} from "../src/index.js";

const LINK_ID = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d20";
const PROBLEM_ID = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d21";
const renderSource={kind:"DRAWPILE_REVISION_PNG" as const,drawingDocumentId:"018fd3dd-7f55-7c33-b2c7-66c6f7f14d24",
  drawingRevisionId:"018fd3dd-7f55-7c33-b2c7-66c6f7f14d23",revisionNumber:1,
  objectKey:`sha256/${"a".repeat(2)}/${"a".repeat(64)}`,sha256:"a".repeat(64),byteSize:123,mimeType:"image/png" as const,
  recordingPrefixSha256:"b".repeat(64),snapshotSha256:"c".repeat(64),lineMappingSha256:"d".repeat(64)};

function revision(operation: Record<string, unknown>) {
  const value={
    schemaVersion: 1,
    contract: CATALOG_MANAGED_REVISION_V1_CONTRACT,
    linkId: LINK_ID,
    idempotencyKey: "managed-revision:test:1",
    sourceRevision: "drawing:8:metadata:12",
    operations: [operation] as Record<string,unknown>[],
  };
  if(operation.operation==="PROBLEM_CREATE")value.operations.push({operation:"TOPO_UPDATE",expectedCatalogVersion:1,
    render:{drawingRevisionId:"018fd3dd-7f55-7c33-b2c7-66c6f7f14d23",revisionNumber:1,source:renderSource}});
  return value;
}

describe("managed Rockdev publication", () => {
  it("accepts an unnamed problem while requiring its stable code and description", () => {
    expect(CatalogManagedRevisionRequestSchema.parse(revision({
      operation: "PROBLEM_CREATE",
      rockdevProblemId: PROBLEM_ID,
      boulderEntityId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d22",
      layerId:"17",
      visibility: "MEMBERS",
      problemName: null,
      stableCode: "R000001",
      grade: null,
      description: "Start on the rail and finish at the highest hold.",
      characteristics: [],
    })).operations[0]).toMatchObject({ problemName: null, stableCode: "R000001" });

    expect(CatalogManagedRevisionRequestSchema.safeParse(revision({
      operation: "PROBLEM_CREATE",
      rockdevProblemId: PROBLEM_ID,
      boulderEntityId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d22",
      layerId:"17",
      visibility: "MEMBERS",
      problemName: null,
      stableCode: "R000001",
      grade: null,
      description: "  ",
      characteristics: [],
    })).success).toBe(false);
  });

  it("allows only one operation per managed entity in a source revision", () => {
    const input = revision({
      operation: "PROBLEM_RETIRE",
      rockdevProblemId: PROBLEM_ID,
      expectedCatalogVersion: 4,
    });
    input.operations.push({
      operation: "PROBLEM_REACTIVATE",
      rockdevProblemId: PROBLEM_ID,
      expectedCatalogVersion: 4,
    });
    expect(CatalogManagedRevisionRequestSchema.safeParse(input).success).toBe(false);
  });
});
