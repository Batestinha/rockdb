import {z} from 'zod';
import {CatalogEntityReferenceV2Schema,CatalogPitchChangeV2Schema,CatalogRouteChangeV2Schema} from './catalog-v2.js';
import {CatalogPlaceChangeV3Schema} from './catalog-v3.js';
import {CatalogDrawpileTopoChangeV4Schema,CatalogProblemChangeV4Schema,CatalogProposalEnvelopeV4Schema,
  CATALOG_V4_FAMILY_CONTRACTS,CatalogCapabilitiesV4Schema} from './catalog-v4.js';
import {CatalogRockdevAccessFeatureChangeV4Schema} from './catalog-access-v4.js';
import {MAX_CATALOG_PROPOSAL_CHANGES,MAX_CATALOG_TOPOS_PER_PROPOSAL} from './catalog-shared.js';

export const CATALOG_PROPOSAL_V5_CONTRACT='topomare.rockdb.catalog-proposal.v5' as const;
export const CATALOG_CAPABILITIES_V5_CONTRACT='topomare.rockdb.catalog-capabilities.v5' as const;
export const CatalogProposalChangeV5Schema=z.union([CatalogPlaceChangeV3Schema,CatalogProblemChangeV4Schema,
  CatalogRouteChangeV2Schema,CatalogPitchChangeV2Schema,CatalogDrawpileTopoChangeV4Schema,CatalogRockdevAccessFeatureChangeV4Schema]);
export type CatalogProposalChangeV5=z.infer<typeof CatalogProposalChangeV5Schema>;
export function catalogChangeReferencesV5(c:CatalogProposalChangeV5):z.infer<typeof CatalogEntityReferenceV2Schema>[] {
  if('placeKind' in c)return c.parent?[c.parent]:[];
  if('boulder' in c)return [c.boulder];
  if('routeType' in c)return [c.place];
  if('pitchNumber' in c)return [c.route];
  if('lines' in c)return c.lines.map(l=>l.problem);
  if(c.featureKind==='PARKING')return c.servedPlaces;
  if(c.featureKind==='SECTOR_MARKER')return [c.place];
  return [c.parking,...c.owners.map(o=>o.sector),...c.paths.map(p=>p.entryPoint)];
}
export const CatalogProposalEnvelopeV5Schema=CatalogProposalEnvelopeV4Schema.innerType().extend({schemaVersion:z.literal(5),
  contract:z.literal(CATALOG_PROPOSAL_V5_CONTRACT),changes:z.array(CatalogProposalChangeV5Schema).min(1).max(MAX_CATALOG_PROPOSAL_CHANGES),
}).strict().superRefine((e,ctx)=>{
  const issue=(message:string,index?:number)=>ctx.addIssue({code:'custom',message,path:index===undefined?['changes']:['changes',index]});
  const changes=new Map(e.changes.map(c=>[c.localRef,c])),versions=new Map<string,number>();
  if(changes.size!==e.changes.length)issue('Proposal local references must be unique');
  const targets=e.changes.flatMap(c=>c.targetCatalogEntityId?.toLowerCase()??[]);
  if(new Set(targets).size!==targets.length)issue('One proposal cannot target an entity twice');
  if(e.changes.filter(c=>c.entityKind==='TOPO').length>MAX_CATALOG_TOPOS_PER_PROPOSAL)issue('Proposal exceeds the topo batch bound');
  const approachIds=e.changes.flatMap(c=>'paths' in c?[c.approachId]:[]);
  if(new Set(approachIds).size!==approachIds.length)issue('One proposal cannot split a shared approach identity');
  e.changes.forEach((c,index)=>{
    if((c.targetCatalogEntityId===undefined)!==(c.baseCatalogVersion===undefined))issue('Catalog target and base version must be supplied together',index);
    if('lines' in c){
      if(new Set(c.lines.map(l=>l.layerId)).size!==c.lines.length||new Set(c.lines.map(l=>l.problem.kind==='SOURCE'?`S:${l.problem.localRef}`:`C:${l.problem.catalogEntityId.toLowerCase()}`)).size!==c.lines.length)
        issue('Each topo layer and logical problem may appear only once',index);
      for(const line of c.lines)if(line.problem.kind==='SOURCE'){
        const p=changes.get(line.problem.localRef);
        if(!p||!('boulder' in p)||line.label!==p.stableCode)issue('Drawpile layer titles must equal the immutable problem stable code',index);
      }
    }
    for(const r of catalogChangeReferencesV5(c)){
      if(r.kind==='CATALOG'){
        const key=r.catalogEntityId.toLowerCase(),previous=versions.get(key);
        if(previous!==undefined&&previous!==r.catalogVersion)issue('Accepted references cannot have conflicting versions',index);
        versions.set(key,r.catalogVersion);continue;
      }
      const t=changes.get(r.localRef);let compatible=!!t&&t.localRef!==c.localRef;
      if('placeKind' in c)compatible&&=!!t&&'placeKind' in t;
      else if('boulder' in c)compatible&&=!!t&&'placeKind' in t&&t.placeKind==='BOULDER';
      else if('routeType' in c)compatible&&=!!t&&'placeKind' in t;
      else if('pitchNumber' in c)compatible&&=!!t&&'routeType' in t;
      else if('lines' in c)compatible&&=!!t&&'boulder' in t;
      else if(c.featureKind==='PARKING')compatible&&=!!t&&'placeKind' in t&&['AREA','SECTOR'].includes(t.placeKind);
      else if(c.featureKind==='SECTOR_MARKER')compatible&&=!!t&&'placeKind' in t&&t.placeKind==='SECTOR';
      else if(r===c.parking)compatible&&=!!t&&'featureKind' in t&&t.featureKind==='PARKING';
      else if(c.owners.some(o=>o.sector===r))compatible&&=!!t&&'placeKind' in t&&t.placeKind==='SECTOR';
      else compatible&&=!!t&&'featureKind' in t&&t.featureKind==='SECTOR_MARKER';
      if(!compatible)issue('Source reference must resolve to the required proposed entity kind',index);
    }
  });
});
export type CatalogProposalEnvelopeV5=z.infer<typeof CatalogProposalEnvelopeV5Schema>;
export const CATALOG_V5_FAMILY_CONTRACTS={...CATALOG_V4_FAMILY_CONTRACTS,ACCESS_FEATURE:'topomare.rockdb.catalog-access-feature.v4'} as const;
export const CatalogCapabilitiesV5Schema=CatalogCapabilitiesV4Schema.innerType().extend({schemaVersion:z.literal(5),
  contract:z.literal(CATALOG_CAPABILITIES_V5_CONTRACT),proposalContract:z.literal(CATALOG_PROPOSAL_V5_CONTRACT)}).strict().superRefine((v,ctx)=>{
    if(new Set(v.families.map(f=>f.family)).size!==v.families.length||v.families.some(f=>f.contract!==CATALOG_V5_FAMILY_CONTRACTS[f.family]))
      ctx.addIssue({code:'custom',message:'Capabilities must advertise unique exact family contracts'});
  });
export type CatalogCapabilitiesV5=z.infer<typeof CatalogCapabilitiesV5Schema>;
export function requireCatalogCapabilitiesV5(e:CatalogProposalEnvelopeV5,input:unknown){
  const c=CatalogCapabilitiesV5Schema.parse(input),families=new Set(c.families.map(f=>f.family));
  for(const change of e.changes){const family=change.entityKind==='TOPO'?'ROCKDEV_TOPO':change.entityKind;
    if(!families.has(family))throw Error(`RockDB does not advertise the required ${family} contract`);}
  return c;
}
