import {z} from 'zod';
import {CatalogEntityReferenceV2Schema} from './catalog-v2.js';
import {CatalogRockdevAccessFeatureChangeV3Schema} from './catalog-v3.js';
import {NonEmptyIdentifierSchema,UuidSchema} from './common.js';
import {RockdevAccessProvenanceSchema} from './rockdev-access.js';
import {ApproachCoordinateSchema,ApproachSectionSchema,approachLength,joinApproachCoordinates} from './approach-network.js';
import {CharacteristicStarsSchema} from './characteristics.js';

const Revision=z.number().int().positive().safe();
const Characteristic=z.object({key:z.enum(['APPROACH_STEEPNESS','APPROACH_SAFETY']),valueSchemaVersion:z.literal(1),
  value:z.object({stars:CharacteristicStarsSchema}).strict(),geometryRevision:Revision,
  status:z.enum(['ACTIVE','NEEDS_REVIEW']),observedAt:z.string().datetime({offset:true}),actorUserId:UuidSchema}).strict();
export const CatalogApproachSegmentV5Schema=z.object({segmentId:UuidSchema,revision:Revision,
  sections:z.array(ApproachSectionSchema).min(1).max(128)}).strict();
export const CatalogApproachPathV5Schema=z.object({pathId:UuidSchema,
  segmentIds:z.array(UuidSchema).min(1).max(128),geometryRevision:Revision,notesRevision:Revision,characteristicsRevision:Revision,
  coordinates:z.array(ApproachCoordinateSchema).min(2).max(65_536),distanceMetres:z.number().finite().positive().max(100_000),
  notes:z.string().max(10_000),characteristics:z.array(Characteristic).max(2)}).strict();
const Owner=z.object({sector:CatalogEntityReferenceV2Schema,pathId:UuidSchema,membershipRevision:Revision,
  preferenceTier:z.number().int().positive().safe().nullable(),preferenceRevision:Revision}).strict();
const SharedApproachBaseSchema=z.object({entityKind:z.literal('ACCESS_FEATURE'),featureKind:z.literal('APPROACH'),
  localRef:NonEmptyIdentifierSchema,targetCatalogEntityId:UuidSchema.optional(),baseCatalogVersion:Revision.optional(),
  visibility:z.literal('MEMBERS'),approachId:UuidSchema,name:z.string().trim().max(240).nullable().optional().transform(value=>value||null),parking:CatalogEntityReferenceV2Schema,
  identityRevision:Revision,membershipRevision:Revision,segments:z.array(CatalogApproachSegmentV5Schema).min(1).max(2048),
  paths:z.array(CatalogApproachPathV5Schema).min(1).max(128),owners:z.array(Owner).min(1).max(4096),
  provenance:RockdevAccessProvenanceSchema,
  retirement:z.object({retiredAt:z.string().datetime({offset:true}),reason:z.string().trim().min(1).max(2000)}).strict().optional(),
}).strict();
type ValidationApproach=Omit<z.infer<typeof SharedApproachBaseSchema>,'paths'>&{paths:Array<
  Omit<z.infer<typeof CatalogApproachPathV5Schema>,'characteristics'>&{characteristics:Array<
    Pick<z.infer<typeof Characteristic>,'key'|'geometryRevision'|'status'>>}>};
function validateApproach(a:ValidationApproach,ctx:z.RefinementCtx){
  const issue=(message:string)=>ctx.addIssue({code:'custom',message});
  if(a.retirement&&(!a.targetCatalogEntityId||!a.baseCatalogVersion))issue('Retirement requires the existing canonical approach and its observed version');
  const ref=(r:z.infer<typeof CatalogEntityReferenceV2Schema>)=>r.kind==='SOURCE'?`S:${r.localRef}`:`C:${r.catalogEntityId.toLowerCase()}`;
  const segments=new Map(a.segments.map(s=>[s.segmentId,s])),paths=new Map(a.paths.map(p=>[p.pathId,p]));
  const ownerKeys=a.owners.map(o=>`${ref(o.sector)}:${o.pathId.toLowerCase()}`);
  if(segments.size!==a.segments.length||paths.size!==a.paths.length||new Set(ownerKeys).size!==ownerKeys.length||
    a.owners.some(o=>!paths.has(o.pathId))||a.paths.some(p=>!a.owners.some(o=>o.pathId===p.pathId)))
    issue('A shared approach needs unique components and unique Sector/path associations covering every path');
  for(const path of a.paths)try{
    if(new Set(path.segmentIds).size!==path.segmentIds.length||new Set(path.characteristics.map(c=>c.key)).size!==path.characteristics.length)
      throw Error('Path references and characteristics must be unique');
    const coordinates=joinApproachCoordinates(path.segmentIds.map(id=>{const segment=segments.get(id);
      if(!segment)throw Error('Path references an absent shared segment');return joinApproachCoordinates(segment.sections.map(s=>s.coordinates));}));
    if(coordinates.length!==path.coordinates.length||coordinates.some((p,i)=>p[0]!==path.coordinates[i]![0]||p[1]!==path.coordinates[i]![1])||
      Math.abs(approachLength(coordinates)-path.distanceMetres)>.01)throw Error('Complete path geometry and distance must match the ordered shared segments');
    if(path.characteristics.some(c=>c.status!==(c.geometryRevision===path.geometryRevision?'ACTIVE':'NEEDS_REVIEW')))
      throw Error('Characteristic review status must match its authored geometry revision');
  }catch(e){issue(e instanceof Error?e.message:String(e));}
}
export const CatalogSharedApproachChangeV5Schema=SharedApproachBaseSchema.superRefine(validateApproach);
const RetainedCharacteristic=z.union([Characteristic,Characteristic.extend({observedAt:z.null(),actorUserId:z.null(),
  legacyPublication:z.object({proposalId:UuidSchema,publishedAt:z.string().datetime({offset:true})}).strict()}).strict()]);
export const CatalogRetainedApproachV5Schema=SharedApproachBaseSchema.extend({
  paths:z.array(CatalogApproachPathV5Schema.extend({characteristics:z.array(RetainedCharacteristic).max(2)}).strict()).min(1).max(128),
}).strict().superRefine(validateApproach);
export type CatalogSharedApproachChangeV5=z.infer<typeof CatalogSharedApproachChangeV5Schema>;
export const CatalogRockdevAccessFeatureChangeV5Schema=z.union([
  CatalogRockdevAccessFeatureChangeV3Schema.options[0],CatalogRockdevAccessFeatureChangeV3Schema.options[1],
  CatalogSharedApproachChangeV5Schema,
]);
