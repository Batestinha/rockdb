import {z} from "zod";
import {CatalogDrawpileTopoChangeV2Schema,CatalogEntityReferenceV2Schema,CatalogPitchChangeV2Schema,
  CatalogRouteChangeV2Schema} from "./catalog-v2.js";
import {CatalogPlaceChangeV3Schema,CatalogProblemChangeV3Schema,CatalogRockdevAccessFeatureChangeV3Schema} from "./catalog-v3.js";
import {CatalogProvenanceSchema,MAX_CATALOG_PROPOSAL_CHANGES,MAX_CATALOG_PROPOSAL_PROVENANCE,
  MAX_CATALOG_TOPOS_PER_PROPOSAL} from "./catalog-shared.js";
import {CHARACTERISTIC_REGISTRY_CONTRACT,CHARACTERISTIC_REGISTRY_SHA256,CHARACTERISTIC_REGISTRY_VERSION} from "./characteristics.js";
import {NonEmptyIdentifierSchema,Sha256Schema,UuidSchema} from "./common.js";

export const CATALOG_PROPOSAL_V4_CONTRACT="topomare.rockdb.catalog-proposal.v4" as const;
export const CATALOG_CAPABILITIES_V4_CONTRACT="topomare.rockdb.catalog-capabilities.v4" as const;
const Version=z.number().int().positive().safe();
// V4 owns nullable display names and immutable Drawpile problem codes. V3 stays unchanged.
export const CatalogProblemChangeV4Schema=CatalogProblemChangeV3Schema.innerType().extend({
  name:z.string().trim().min(1).max(240).nullable(),
  stableCode:z.string().regex(/^R[0-9]{3,}$/u),
  description:z.string().trim().min(1).max(10_000),
}).strict().superRefine((value,context)=>{
  if((value.gradeSystem===undefined)!==(value.gradeValue===undefined))context.addIssue({
    code:z.ZodIssueCode.custom,message:"grade system and value must be supplied together"});
  if(value.characteristics.some(item=>!["LANDING","HIGHBALL","TIDE_DEPENDENT"].includes(item.key)))context.addIssue({
    code:z.ZodIssueCode.custom,path:["characteristics"],message:"only problem characteristics apply to problems"});
});
export const CatalogDrawingRevisionEvidenceV4Schema=z.object({drawingRevisionId:UuidSchema,revisionNumber:Version,
  recordingPrefixSha256:Sha256Schema,snapshotSha256:Sha256Schema,renderedPngSha256:Sha256Schema,
  verifiedAt:z.string().datetime({offset:true})}).strict();
export const CatalogDrawpileTopoChangeV4Schema=CatalogDrawpileTopoChangeV2Schema.extend({
  drawingRevision:CatalogDrawingRevisionEvidenceV4Schema,
}).strict();
export const CatalogProposalChangeV4Schema=z.union([CatalogPlaceChangeV3Schema,CatalogProblemChangeV4Schema,
  CatalogRouteChangeV2Schema,CatalogPitchChangeV2Schema,CatalogDrawpileTopoChangeV4Schema,
  CatalogRockdevAccessFeatureChangeV3Schema]);
export type CatalogProposalChangeV4=z.infer<typeof CatalogProposalChangeV4Schema>;
export function catalogChangeReferencesV4(change:CatalogProposalChangeV4):z.infer<typeof CatalogEntityReferenceV2Schema>[] {
  if("placeKind" in change)return change.parent?[change.parent]:[];if("boulder" in change)return [change.boulder];
  if("routeType" in change)return [change.place];if("pitchNumber" in change)return [change.route];
  if("lines" in change)return change.lines.map(line=>line.problem);if(change.featureKind==="PARKING")return change.servedPlaces;
  if(change.featureKind==="SECTOR_MARKER")return [change.place];
  return [change.parking,change.destination.kind==="BOULDER"?change.destination.boulder:change.destination.accessPoint];
}
export const CatalogProposalEnvelopeV4Schema=z.object({schemaVersion:z.literal(4),contract:z.literal(CATALOG_PROPOSAL_V4_CONTRACT),
  characteristicRegistry:z.object({contract:z.literal(CHARACTERISTIC_REGISTRY_CONTRACT),version:z.literal(CHARACTERISTIC_REGISTRY_VERSION),
    sha256:z.literal(CHARACTERISTIC_REGISTRY_SHA256)}).strict(),sourceSystem:z.literal("ROCKDEV"),sourceRecordId:NonEmptyIdentifierSchema,
  sourceVersion:NonEmptyIdentifierSchema,idempotencyKey:NonEmptyIdentifierSchema,submittedByUserId:UuidSchema,
  changes:z.array(CatalogProposalChangeV4Schema).min(1).max(MAX_CATALOG_PROPOSAL_CHANGES),
  provenance:z.array(CatalogProvenanceSchema).min(1).max(MAX_CATALOG_PROPOSAL_PROVENANCE)}).strict().superRefine((envelope,context)=>{
    const issue=(message:string,path:(string|number)[]=[])=>context.addIssue({code:z.ZodIssueCode.custom,message,path});
    const changes=new Map(envelope.changes.map(change=>[change.localRef,change]));
    if(changes.size!==envelope.changes.length)issue("proposal local references must be unique",["changes"]);
    const targets=envelope.changes.flatMap(change=>change.targetCatalogEntityId?.toLowerCase()??[]);
    if(new Set(targets).size!==targets.length)issue("one proposal cannot target an entity twice",["changes"]);
    if(envelope.changes.filter(change=>change.entityKind==="TOPO").length>MAX_CATALOG_TOPOS_PER_PROPOSAL)issue("proposal exceeds the topo batch bound",["changes"]);
    envelope.changes.forEach((change,index)=>{
      if(change.entityKind==="ROUTE"&&change.name==="")
        issue("unnamed climbs require RockIngest source evidence",["changes",index,"name"]);
      if((change.targetCatalogEntityId===undefined)!==(change.baseCatalogVersion===undefined))issue("catalog target and base version must be supplied together",["changes",index]);
      if(change.entityKind==="TOPO"&&(new Set(change.lines.map(line=>line.layerId)).size!==change.lines.length||
        new Set(change.lines.map(line=>line.problem.kind==="SOURCE"?`S:${line.problem.localRef}`:`C:${line.problem.catalogEntityId}`)).size!==change.lines.length))
        issue("each topo layer and logical problem may appear only once",["changes",index,"lines"]);
      if(change.entityKind==="TOPO")change.lines.forEach((line,lineIndex)=>{if(line.problem.kind==="SOURCE"){
        const problem=changes.get(line.problem.localRef);if(!problem||!("boulder" in problem)||line.label!==problem.stableCode)
          issue("Drawpile layer titles must equal the accepted immutable problem stable code",["changes",index,"lines",lineIndex,"label"]);}});
      for(const reference of catalogChangeReferencesV4(change)){if(reference.kind==="CATALOG")continue;
        const target=changes.get(reference.localRef);let compatible=!!target&&target.localRef!==change.localRef;
        if("placeKind" in change)compatible&&=!!target&&"placeKind" in target;
        else if("boulder" in change)compatible&&=!!target&&"placeKind" in target&&target.placeKind==="BOULDER";
        else if("routeType" in change)compatible&&=!!target&&"placeKind" in target;
        else if("pitchNumber" in change)compatible&&=!!target&&"routeType" in target;
        else if("lines" in change)compatible&&=!!target&&"boulder" in target;
        else if(change.featureKind==="PARKING")compatible&&=!!target&&"placeKind" in target&&["AREA","SECTOR"].includes(target.placeKind);
        else if(change.featureKind==="SECTOR_MARKER")compatible&&=!!target&&"placeKind" in target&&target.placeKind==="SECTOR";
        else if(reference===change.parking)compatible&&=!!target&&"featureKind" in target&&target.featureKind==="PARKING";
        else compatible&&=change.destination.kind==="BOULDER"?!!target&&"placeKind" in target&&target.placeKind==="BOULDER":
          !!target&&"featureKind" in target&&target.featureKind==="SECTOR_MARKER";
        if(!compatible)issue("source reference must resolve to the required proposed entity kind",["changes",index]);}
    });
  });
export type CatalogProposalEnvelopeV4=z.infer<typeof CatalogProposalEnvelopeV4Schema>;
export const CATALOG_V4_FAMILY_CONTRACTS={PLACE:"topomare.rockdb.catalog-place.v3",PROBLEM:"topomare.rockdb.catalog-problem.v4",
  ROUTE:"topomare.rockdb.catalog-route.v2",PITCH:"topomare.rockdb.catalog-pitch.v2",ROCKDEV_TOPO:"topomare.rockdb.catalog-drawpile-topo.v4",
  ACCESS_FEATURE:"topomare.rockdb.catalog-access-feature.v3"} as const;
const FamilySchema=z.enum(["PLACE","PROBLEM","ROUTE","PITCH","ROCKDEV_TOPO","ACCESS_FEATURE"]);
export const CatalogCapabilitiesV4Schema=z.object({schemaVersion:z.literal(4),contract:z.literal(CATALOG_CAPABILITIES_V4_CONTRACT),
  proposalContract:z.literal(CATALOG_PROPOSAL_V4_CONTRACT),characteristicRegistry:z.object({contract:z.literal(CHARACTERISTIC_REGISTRY_CONTRACT),
    version:z.literal(CHARACTERISTIC_REGISTRY_VERSION),sha256:z.literal(CHARACTERISTIC_REGISTRY_SHA256)}).strict(),
  families:z.array(z.object({family:FamilySchema,contract:z.string().min(1)}).strict()).max(6)}).strict().superRefine((value,context)=>{
    if(new Set(value.families.map(item=>item.family)).size!==value.families.length||value.families.some(item=>item.contract!==CATALOG_V4_FAMILY_CONTRACTS[item.family]))
      context.addIssue({code:z.ZodIssueCode.custom,message:"capabilities must advertise unique exact family contracts"});});
export type CatalogCapabilitiesV4=z.infer<typeof CatalogCapabilitiesV4Schema>;
export function requireCatalogCapabilitiesV4(envelope:CatalogProposalEnvelopeV4,input:unknown){const capabilities=CatalogCapabilitiesV4Schema.parse(input),
  available=new Set(capabilities.families.map(item=>item.family));for(const change of envelope.changes){const family=change.entityKind==="TOPO"?"ROCKDEV_TOPO":change.entityKind;
    if(!available.has(family))throw new Error(`RockDB does not advertise the required ${family} contract`);}return capabilities;}
