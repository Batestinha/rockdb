import { describe, expect, it } from "vitest";
import { CatalogProposalEnvelopeV2Schema, CATALOG_PROPOSAL_V2_CONTRACT } from "./catalog-v2.js";

const area="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const crag="bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const actor="cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const envelope={schemaVersion:2,contract:CATALOG_PROPOSAL_V2_CONTRACT,sourceSystem:"CLIMBING_INGEST",
  sourceRecordId:"cycle:group",sourceVersion:"revision:1",idempotencyKey:"batch:1",submittedByUserId:actor,
  provenance:[{kind:"SOURCE_DOCUMENT",reference:`sha256:${"a".repeat(64)}`,
    citation:JSON.stringify({sourceDocumentId:"dddddddd-dddd-4ddd-8ddd-dddddddddddd"})}],
  changes:[{localRef:`fact:${area}`,entityKind:"PLACE",placeKind:"AREA",name:"Bay",aliases:[],visibility:"MEMBERS"},
    {localRef:`fact:${crag}`,entityKind:"PLACE",placeKind:"CRAG",name:"Cliff",aliases:[],visibility:"MEMBERS",
      parent:{kind:"SOURCE",localRef:`fact:${area}`}}]};

describe("RockIngest complete fact group",()=>{
  it("accepts a jointly reviewed source parent chain",()=>{
    expect(CatalogProposalEnvelopeV2Schema.safeParse(envelope).success).toBe(true);
  });
  it("rejects an unresolved source parent and unstable local fact IDs",()=>{
    expect(CatalogProposalEnvelopeV2Schema.safeParse({...envelope,changes:[envelope.changes[1]]}).success).toBe(false);
    expect(CatalogProposalEnvelopeV2Schema.safeParse({...envelope,changes:[{...envelope.changes[0],localRef:"fact:temporary"}]}).success).toBe(false);
  });
});
