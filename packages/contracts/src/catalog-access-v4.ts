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
export const CatalogApproachSegmentV4Schema=z.object({segmentId:UuidSchema,revision:Revision,
  sections:z.array(ApproachSectionSchema).min(1).max(128)}).strict();
export const CatalogApproachPathV4Schema=z.object({pathId:UuidSchema,entryPoint:CatalogEntityReferenceV2Schema,
  segmentIds:z.array(UuidSchema).min(1).max(128),geometryRevision:Revision,notesRevision:Revision,characteristicsRevision:Revision,
  coordinates:z.array(ApproachCoordinateSchema).min(2).max(65_536),distanceMetres:z.number().finite().positive().max(100_000),
  notes:z.string().max(10_000),characteristics:z.array(Characteristic).max(2)}).strict();
const SharedApproachBaseSchema=z.object({entityKind:z.literal('ACCESS_FEATURE'),featureKind:z.literal('APPROACH'),
  localRef:NonEmptyIdentifierSchema,targetCatalogEntityId:UuidSchema.optional(),baseCatalogVersion:Revision.optional(),
  visibility:z.literal('MEMBERS'),approachId:UuidSchema,name:z.string().trim().min(1).max(240),parking:CatalogEntityReferenceV2Schema,
  identityRevision:Revision,membershipRevision:Revision,segments:z.array(CatalogApproachSegmentV4Schema).min(1).max(2048),
  paths:z.array(CatalogApproachPathV4Schema).min(1).max(128),
  owners:z.array(z.object({sector:CatalogEntityReferenceV2Schema,pathId:UuidSchema,membershipRevision:Revision,
    preferenceTier:z.number().int().positive().safe().nullable(),preferenceRevision:Revision}).strict()).min(1).max(128),
  provenance:RockdevAccessProvenanceSchema,
  retirement:z.object({retiredAt:z.string().datetime({offset:true}),reason:z.string().trim().min(1).max(2000)}).strict().optional(),
}).strict();
type ValidationApproach=Omit<z.infer<typeof SharedApproachBaseSchema>,'paths'>&{paths:Array<
  Omit<z.infer<typeof CatalogApproachPathV4Schema>,'characteristics'>&{characteristics:Array<
    Pick<z.infer<typeof Characteristic>,'key'|'geometryRevision'|'status'>>}>};
function validateApproach(a:ValidationApproach,ctx:z.RefinementCtx){
  const issue=(message:string)=>ctx.addIssue({code:'custom',message});
  if(a.retirement&&(!a.targetCatalogEntityId||!a.baseCatalogVersion))issue('Retirement requires the existing canonical approach and its observed version');
  const ref=(r:z.infer<typeof CatalogEntityReferenceV2Schema>)=>r.kind==='SOURCE'?`S:${r.localRef}`:`C:${r.catalogEntityId.toLowerCase()}`;
  const segments=new Map(a.segments.map(s=>[s.segmentId,s])),paths=new Map(a.paths.map(p=>[p.pathId,p]));
  if(segments.size!==a.segments.length||paths.size!==a.paths.length||new Set(a.owners.map(o=>ref(o.sector))).size!==a.owners.length||
    new Set(a.owners.map(o=>o.pathId)).size!==a.owners.length||paths.size!==a.owners.length||a.owners.some(o=>!paths.has(o.pathId)))
    issue('A shared approach needs unique components and one complete path for every sector owner');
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
export const CatalogSharedApproachChangeV4Schema=SharedApproachBaseSchema.superRefine(validateApproach);
/** Old accepted contracts preserved ratings but carried no observer or
 * observation time. Reads expose that missing evidence explicitly; new
 * proposals still require exact authored evidence. */
const RetainedCharacteristic=z.union([Characteristic,Characteristic.extend({
  observedAt:z.null(),actorUserId:z.null(),legacyPublication:z.object({proposalId:UuidSchema,
    publishedAt:z.string().datetime({offset:true})}).strict(),
}).strict()]);
export const CatalogRetainedApproachV4Schema=SharedApproachBaseSchema.extend({
  paths:z.array(CatalogApproachPathV4Schema.extend({characteristics:z.array(RetainedCharacteristic).max(2)}).strict()).min(1).max(128),
}).strict().superRefine(validateApproach);
export type CatalogSharedApproachChangeV4=z.infer<typeof CatalogSharedApproachChangeV4Schema>;
// Parking and named sector entries retain their existing semantics. Legacy
// boulder-target routes remain readable through the older access contract.
export const CatalogRockdevAccessFeatureChangeV4Schema=z.union([
  CatalogRockdevAccessFeatureChangeV3Schema.options[0],CatalogRockdevAccessFeatureChangeV3Schema.options[1],
  CatalogSharedApproachChangeV4Schema,
]);
