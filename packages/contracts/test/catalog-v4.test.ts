import {describe,expect,it} from "vitest";
import {CATALOG_PROPOSAL_V4_CONTRACT,CatalogProposalEnvelopeV4Schema,CHARACTERISTIC_REGISTRY_CONTRACT,
  CHARACTERISTIC_REGISTRY_SHA256,CHARACTERISTIC_REGISTRY_VERSION} from "../src/index.js";

const id=(digit:string)=>`${digit.repeat(8)}-${digit.repeat(4)}-4${digit.repeat(3)}-8${digit.repeat(3)}-${digit.repeat(12)}`;
const sha=(digit:string)=>digit.repeat(64);
const envelope=()=>({schemaVersion:4,contract:CATALOG_PROPOSAL_V4_CONTRACT,
  characteristicRegistry:{contract:CHARACTERISTIC_REGISTRY_CONTRACT,version:CHARACTERISTIC_REGISTRY_VERSION,
    sha256:CHARACTERISTIC_REGISTRY_SHA256},sourceSystem:"ROCKDEV",sourceRecordId:"place:fixture",sourceVersion:"fixture:1",
  idempotencyKey:"fixture:1",submittedByUserId:id("1"),changes:[
    {entityKind:"PLACE",localRef:"place:boulder",placeKind:"BOULDER",name:"Boulder",aliases:[],characteristics:[],visibility:"MEMBERS"},
    {entityKind:"PROBLEM",localRef:`line:${id("2")}:problem`,boulder:{kind:"SOURCE",localRef:"place:boulder"},name:null,
      stableCode:"R001",description:"Verified line",characteristics:[],visibility:"MEMBERS"},
    {entityKind:"TOPO",localRef:`drawing:${id("3")}:topo`,origin:"ROCKDEV_DRAWPILE",photoBlobSha256:sha("a"),
      backgroundPixelSha256:sha("b"),exportBundleSha256:sha("c"),drawingDocumentId:id("3"),drawingExportBundleId:id("4"),
      drawingRevision:{drawingRevisionId:id("5"),revisionNumber:1,recordingPrefixSha256:sha("d"),snapshotSha256:sha("e"),
        renderedPngSha256:sha("f"),verifiedAt:"2026-09-22T00:00:00.000Z"},visibility:"MEMBERS",
      lines:[{problem:{kind:"SOURCE",localRef:`line:${id("2")}:problem`},layerId:id("6"),label:"R001"}]},
  ],provenance:[{kind:"DRAWING_EXPORT",reference:"revision:fixture",observedAt:"2026-09-22T00:00:00.000Z"}]});

describe("Catalog proposal v4",()=>{it("requires immutable problem identity and verified drawing-revision evidence",()=>{
  expect(CatalogProposalEnvelopeV4Schema.parse(envelope()).changes).toHaveLength(3);
  const missing=envelope();delete (missing.changes[2] as {drawingRevision?:unknown}).drawingRevision;
  expect(CatalogProposalEnvelopeV4Schema.safeParse(missing).success).toBe(false);
});it("keeps Rockdev routes named",()=>{
  const route={entityKind:"ROUTE",localRef:"route:fixture",routeType:"SPORT",name:"Named route",
    place:{kind:"CATALOG",catalogEntityId:id("7"),catalogVersion:1},visibility:"MEMBERS"};
  expect(CatalogProposalEnvelopeV4Schema.safeParse({...envelope(),changes:[route]}).success).toBe(true);
  expect(CatalogProposalEnvelopeV4Schema.safeParse({...envelope(),changes:[{...route,name:""}]}).success).toBe(false);
});});
