import {z} from "zod";
import {
  ApproachDistanceCharacteristicValueV1Schema,ApproachSafetyCharacteristicValueV1Schema,
  ApproachSteepnessCharacteristicValueV1Schema,CHARACTERISTIC_REGISTRY_CONTRACT,
  CHARACTERISTIC_REGISTRY_SHA256,CHARACTERISTIC_REGISTRY_VERSION,HighballCharacteristicValueV1Schema,
  LandingCharacteristicValueV1Schema,TideDependentCharacteristicValueV1Schema,
  approachDistanceCharacteristic,
} from "./characteristics.js";
import {CatalogEntityReferenceV2Schema,CatalogPlaceKindV2Schema,CatalogRouteChangeV2Schema,
  CatalogPitchChangeV2Schema,CatalogDrawpileTopoChangeV2Schema} from "./catalog-v2.js";
import {CatalogProvenanceSchema,MAX_CATALOG_PROPOSAL_CHANGES,MAX_CATALOG_PROPOSAL_PROVENANCE,
  MAX_CATALOG_TOPOS_PER_PROPOSAL} from "./catalog-shared.js";
import {GeoJsonPointSchema,NonEmptyIdentifierSchema,UuidSchema} from "./common.js";
import {RockdevAccessProvenanceSchema,RockdevApproachLineStringSchema} from "./rockdev-access.js";

export const CATALOG_PROPOSAL_V3_CONTRACT="topomare.rockdb.catalog-proposal.v3" as const;
export const CATALOG_CAPABILITIES_V3_CONTRACT="topomare.rockdb.catalog-capabilities.v3" as const;
const Name=z.string().trim().min(1).max(240),Version=z.number().int().positive().safe();
const CommonChange={localRef:NonEmptyIdentifierSchema,targetCatalogEntityId:UuidSchema.optional(),
  baseCatalogVersion:Version.optional(),visibility:z.enum(["PRIVATE","MEMBERS","PUBLIC"])} as const;
const Metadata={valueSchemaVersion:z.literal(1),resolution:z.enum(["DIRECT","DERIVED"])} as const;
export const CatalogCharacteristicV3Schema=z.discriminatedUnion("key",[
  z.object({key:z.literal("LANDING"),...Metadata,resolution:z.literal("DIRECT"),value:LandingCharacteristicValueV1Schema}).strict(),
  z.object({key:z.literal("HIGHBALL"),...Metadata,resolution:z.literal("DIRECT"),value:HighballCharacteristicValueV1Schema}).strict(),
  z.object({key:z.literal("TIDE_DEPENDENT"),...Metadata,resolution:z.literal("DIRECT"),value:TideDependentCharacteristicValueV1Schema}).strict(),
  z.object({key:z.literal("APPROACH_DISTANCE"),...Metadata,resolution:z.literal("DERIVED"),value:ApproachDistanceCharacteristicValueV1Schema}).strict(),
  z.object({key:z.literal("APPROACH_STEEPNESS"),...Metadata,resolution:z.literal("DIRECT"),value:ApproachSteepnessCharacteristicValueV1Schema}).strict(),
  z.object({key:z.literal("APPROACH_SAFETY"),...Metadata,resolution:z.literal("DIRECT"),value:ApproachSafetyCharacteristicValueV1Schema}).strict(),
]);
export type CatalogCharacteristicV3=z.infer<typeof CatalogCharacteristicV3Schema>;
const CompleteCharacteristicsSchema=z.array(CatalogCharacteristicV3Schema).max(32).superRefine((values,context)=>{
  const keys=values.map(value=>value.key);
  if(new Set(keys).size!==keys.length||keys.some((key,index)=>index>0&&keys[index-1]!>=key))context.addIssue({
    code:z.ZodIssueCode.custom,message:"characteristics must be a complete unique set sorted by key"});
});
const EmptyCharacteristicsSchema=z.array(CatalogCharacteristicV3Schema).length(0);
export const CatalogPlaceChangeV3Schema=z.object({...CommonChange,entityKind:z.literal("PLACE"),placeKind:CatalogPlaceKindV2Schema,
  parent:CatalogEntityReferenceV2Schema.optional(),name:Name,aliases:z.array(Name).max(50).default([]),
  location:GeoJsonPointSchema.optional(),characteristics:CompleteCharacteristicsSchema}).strict().superRefine((value,context)=>{
    if(value.characteristics.some(item=>item.key!=="TIDE_DEPENDENT")||
      (value.characteristics.length>0&&!["AREA","SECTOR","BOULDER"].includes(value.placeKind)))context.addIssue({
        code:z.ZodIssueCode.custom,path:["characteristics"],message:"place characteristics do not apply to this place kind"});
  });
export const CatalogProblemChangeV3Schema=z.object({...CommonChange,entityKind:z.literal("PROBLEM"),
  boulder:CatalogEntityReferenceV2Schema,name:Name,gradeSystem:z.string().trim().min(1).max(50).optional(),
  gradeValue:z.string().trim().min(1).max(50).optional(),description:z.string().trim().max(10_000).optional(),
  characteristics:CompleteCharacteristicsSchema}).strict().superRefine((value,context)=>{
  if((value.gradeSystem===undefined)!==(value.gradeValue===undefined))context.addIssue({code:z.ZodIssueCode.custom,
      message:"grade system and value must be supplied together"});
    if(value.characteristics.some(item=>!["LANDING","HIGHBALL","TIDE_DEPENDENT"].includes(item.key)))context.addIssue({
      code:z.ZodIssueCode.custom,path:["characteristics"],message:"only problem characteristics apply to problems"});
  });
const ParkingChange=z.object({...CommonChange,entityKind:z.literal("ACCESS_FEATURE"),featureKind:z.literal("PARKING"),
  visibility:z.literal("MEMBERS"),name:Name,servedPlaces:z.array(CatalogEntityReferenceV2Schema).min(1).max(100),
  geometry:GeoJsonPointSchema,capacity:z.number().int().positive().safe().optional(),notes:z.string().trim().max(10_000).optional(),
  provenance:RockdevAccessProvenanceSchema,characteristics:EmptyCharacteristicsSchema}).strict();
const SectorMarkerChange=z.object({...CommonChange,entityKind:z.literal("ACCESS_FEATURE"),featureKind:z.literal("SECTOR_MARKER"),
  visibility:z.literal("MEMBERS"),name:Name,place:CatalogEntityReferenceV2Schema,geometry:GeoJsonPointSchema,
  notes:z.string().trim().max(10_000).optional(),provenance:RockdevAccessProvenanceSchema,
  characteristics:EmptyCharacteristicsSchema}).strict();
const ApproachChange=z.object({...CommonChange,entityKind:z.literal("ACCESS_FEATURE"),featureKind:z.literal("APPROACH"),
  visibility:z.literal("MEMBERS"),name:Name,parking:CatalogEntityReferenceV2Schema,destination:z.discriminatedUnion("kind",[
    z.object({kind:z.literal("SECTOR_ACCESS_POINT"),accessPoint:CatalogEntityReferenceV2Schema}).strict(),
    z.object({kind:z.literal("BOULDER"),boulder:CatalogEntityReferenceV2Schema}).strict(),
  ]),geometry:RockdevApproachLineStringSchema,direction:z.enum(["BOTH","PARKING_TO_PLACE","PLACE_TO_PARKING"]),
  distanceMetres:z.number().finite().positive().max(1_000_000),estimatedMinutes:z.number().int().positive().max(1_440).optional(),
  notes:z.string().trim().max(10_000).optional(),provenance:RockdevAccessProvenanceSchema,
  characteristics:CompleteCharacteristicsSchema}).strict().superRefine((value,context)=>{
    const distance=value.characteristics.find(item=>item.key==="APPROACH_DISTANCE");
    const expectedDistance=approachDistanceCharacteristic(value.distanceMetres);
    if(!distance||distance.key!=="APPROACH_DISTANCE"||Math.abs(distance.value.distanceMetres-value.distanceMetres)>0.01||
      distance.value.stars!==expectedDistance.stars)
      context.addIssue({code:z.ZodIssueCode.custom,path:["characteristics"],message:"approach characteristics must include the matching derived distance"});
    if(value.characteristics.some(item=>!item.key.startsWith("APPROACH_")))context.addIssue({code:z.ZodIssueCode.custom,
      path:["characteristics"],message:"only approach characteristics apply to an approach feature"});
  });
export const CatalogRockdevAccessFeatureChangeV3Schema=z.union([ParkingChange,SectorMarkerChange,ApproachChange]);
export const CatalogProposalChangeV3Schema=z.union([CatalogPlaceChangeV3Schema,CatalogProblemChangeV3Schema,
  CatalogRouteChangeV2Schema,CatalogPitchChangeV2Schema,CatalogDrawpileTopoChangeV2Schema,
  CatalogRockdevAccessFeatureChangeV3Schema]);
export type CatalogProposalChangeV3=z.infer<typeof CatalogProposalChangeV3Schema>;
export function catalogChangeReferencesV3(change:CatalogProposalChangeV3){
  if("placeKind" in change)return change.parent?[change.parent]:[];
  if("boulder" in change)return [change.boulder];
  if("routeType" in change)return [change.place];
  if("pitchNumber" in change)return [change.route];
  if("lines" in change)return change.lines.map(line=>line.problem);
  if(change.featureKind==="PARKING")return change.servedPlaces;
  if(change.featureKind==="SECTOR_MARKER")return [change.place];
  return [change.parking,change.destination.kind==="BOULDER"?change.destination.boulder:change.destination.accessPoint];
}
export const CatalogProposalEnvelopeV3Schema=z.object({schemaVersion:z.literal(3),contract:z.literal(CATALOG_PROPOSAL_V3_CONTRACT),
  characteristicRegistry:z.object({contract:z.literal(CHARACTERISTIC_REGISTRY_CONTRACT),version:z.literal(CHARACTERISTIC_REGISTRY_VERSION),
    sha256:z.literal(CHARACTERISTIC_REGISTRY_SHA256)}).strict(),sourceSystem:z.literal("ROCKDEV"),
  sourceRecordId:NonEmptyIdentifierSchema,sourceVersion:NonEmptyIdentifierSchema,idempotencyKey:NonEmptyIdentifierSchema,
  submittedByUserId:UuidSchema,changes:z.array(CatalogProposalChangeV3Schema).min(1).max(MAX_CATALOG_PROPOSAL_CHANGES),
  provenance:z.array(CatalogProvenanceSchema).min(1).max(MAX_CATALOG_PROPOSAL_PROVENANCE)}).strict().superRefine((envelope,context)=>{
    const issue=(message:string,path:(string|number)[]=[])=>context.addIssue({code:z.ZodIssueCode.custom,message,path});
    const changes=new Map(envelope.changes.map(change=>[change.localRef,change]));
    if(changes.size!==envelope.changes.length)issue("proposal local references must be unique",["changes"]);
    const targets=envelope.changes.flatMap(change=>change.targetCatalogEntityId?.toLowerCase()??[]);
    if(new Set(targets).size!==targets.length)issue("one proposal cannot target an entity twice",["changes"]);
    if(envelope.changes.filter(change=>change.entityKind==="TOPO").length>MAX_CATALOG_TOPOS_PER_PROPOSAL)
      issue("proposal exceeds the topo batch bound",["changes"]);
    envelope.changes.forEach((change,index)=>{
      if(change.entityKind==="ROUTE"&&change.name==="")
        issue("unnamed climbs require Rockingest source evidence",["changes",index,"name"]);
      if((change.targetCatalogEntityId===undefined)!==(change.baseCatalogVersion===undefined))
        issue("catalog target and base version must be supplied together",["changes",index]);
      for(const reference of catalogChangeReferencesV3(change)){
        if(reference.kind==="CATALOG")continue;
        const target=changes.get(reference.localRef);let compatible=target!==undefined&&target.localRef!==change.localRef;
        if("placeKind" in change)compatible&&=target!==undefined&&"placeKind" in target;
        else if("boulder" in change)compatible&&=target!==undefined&&"placeKind" in target&&target.placeKind==="BOULDER";
        else if("routeType" in change)compatible&&=target!==undefined&&"placeKind" in target;
        else if("pitchNumber" in change)compatible&&=target!==undefined&&"routeType" in target;
        else if("lines" in change)compatible&&=target!==undefined&&"boulder" in target;
        else if(change.featureKind==="PARKING")compatible&&=target!==undefined&&"placeKind" in target&&["AREA","SECTOR"].includes(target.placeKind);
        else if(change.featureKind==="SECTOR_MARKER")compatible&&=target!==undefined&&"placeKind" in target&&target.placeKind==="SECTOR";
        else if(reference===change.parking)compatible&&=target!==undefined&&"featureKind" in target&&target.featureKind==="PARKING";
        else compatible&&=change.destination.kind==="BOULDER"?target!==undefined&&"placeKind" in target&&target.placeKind==="BOULDER":
          target!==undefined&&"featureKind" in target&&target.featureKind==="SECTOR_MARKER";
        if(!compatible)issue("source reference must resolve to the required proposed entity kind",["changes",index]);
      }
    });
  });
export type CatalogProposalEnvelopeV3=z.infer<typeof CatalogProposalEnvelopeV3Schema>;
export const CATALOG_V3_FAMILY_CONTRACTS={PLACE:"topomare.rockdb.catalog-place.v3",PROBLEM:"topomare.rockdb.catalog-problem.v3",
  ROUTE:"topomare.rockdb.catalog-route.v2",PITCH:"topomare.rockdb.catalog-pitch.v2",ROCKDEV_TOPO:"topomare.rockdb.catalog-drawpile-topo.v2",
  ACCESS_FEATURE:"topomare.rockdb.catalog-access-feature.v3"} as const;
const FamilySchema=z.enum(["PLACE","PROBLEM","ROUTE","PITCH","ROCKDEV_TOPO","ACCESS_FEATURE"]);
export const CatalogCapabilitiesV3Schema=z.object({schemaVersion:z.literal(3),contract:z.literal(CATALOG_CAPABILITIES_V3_CONTRACT),
  proposalContract:z.literal(CATALOG_PROPOSAL_V3_CONTRACT),characteristicRegistry:z.object({contract:z.literal(CHARACTERISTIC_REGISTRY_CONTRACT),
    version:z.literal(CHARACTERISTIC_REGISTRY_VERSION),sha256:z.literal(CHARACTERISTIC_REGISTRY_SHA256)}).strict(),
  families:z.array(z.object({family:FamilySchema,contract:z.string().min(1)}).strict()).max(6)}).strict().superRefine((value,context)=>{
    if(new Set(value.families.map(item=>item.family)).size!==value.families.length||value.families.some(item=>item.contract!==CATALOG_V3_FAMILY_CONTRACTS[item.family]))
      context.addIssue({code:z.ZodIssueCode.custom,message:"capabilities must advertise unique exact family contracts"});
  });
export type CatalogCapabilitiesV3=z.infer<typeof CatalogCapabilitiesV3Schema>;
export function requireCatalogCapabilitiesV3(envelope:CatalogProposalEnvelopeV3,input:unknown){
  const capabilities=CatalogCapabilitiesV3Schema.parse(input),available=new Set(capabilities.families.map(item=>item.family));
  for(const change of envelope.changes){const family=change.entityKind==="TOPO"?"ROCKDEV_TOPO":change.entityKind;
    if(!available.has(family))throw new Error(`RockDB does not advertise the required ${family} contract`);}
  return capabilities;
}
