import {z} from 'zod';
import {IsoDateTimeSchema,UuidSchema,Sha256Schema} from './common.js';
const Revision=z.number().int().positive().safe();
const Coordinate=z.tuple([z.number().finite().min(-180).max(180),z.number().finite().min(-85).max(85)]);
export const PathSourceSchema=z.object({sourceId:z.string().trim().min(1).max(240),edition:z.string().trim().min(1).max(240),
  kind:z.enum(['SURVEY','GPS','GPX','OSM','IMAGERY','UNKNOWN']),permission:z.enum(['ALLOWED','UNKNOWN','BLOCKED']),
  permissionReference:z.string().max(2000).optional(),recordedAt:IsoDateTimeSchema}).strict();
export type PathSource=z.infer<typeof PathSourceSchema>;
export const PathAttributesSchema=z.object({realName:z.string().trim().min(1).max(240).optional(),
  highway:z.enum(['path','footway','steps','track','pedestrian','bridleway']).optional(),
  surface:z.enum(['ground','dirt','rock','gravel','sand','asphalt','paved','concrete','wood','grass']).optional(),
  widthMetres:z.number().finite().positive().max(100).optional(),
  trailVisibility:z.enum(['excellent','good','intermediate','bad','horrible','no']).optional(),
  sacScale:z.enum(['hiking','mountain_hiking','demanding_mountain_hiking','alpine_hiking','demanding_alpine_hiking','difficult_alpine_hiking']).optional(),
  access:z.enum(['yes','permissive','private','no','destination']).optional(),foot:z.enum(['yes','permissive','private','no']).optional(),
  steps:z.number().int().positive().max(100000).optional(),
}).strict();
export const PathEvidenceSchema=z.object({method:z.enum(['UNKNOWN','ON_SITE','GPS','GPX','PERMITTED_IMAGERY']),
  surveyedAt:z.string().regex(/^\d{4}-\d{2}-\d{2}$/u).optional(),observerUserId:UuidSchema.optional(),
  notes:z.string().max(10000),trackId:UuidSchema.optional(),trackSegment:z.number().int().nonnegative().optional(),
  photoIds:z.array(UuidSchema).max(32),attributeSources:z.record(z.string().max(80),z.array(PathSourceSchema).min(1).max(16)).optional(),
}).strict();
export const PathSectionMetadataSchema=z.object({schemaVersion:z.literal(1),segmentId:UuidSchema,revision:Revision,
  classification:z.enum(['PHYSICAL_PATH','OFF_PATH','UNVERIFIED']),sources:z.array(PathSourceSchema).min(1).max(32),
  evidence:PathEvidenceSchema,attributes:PathAttributesSchema,
  // Lineage cannot be discarded when moving vertices or changing map providers.
  derivedFrom:z.array(z.object({segmentId:UuidSchema,revision:Revision}).strict()).max(32),
}).strict();
export type PathSectionMetadata=z.infer<typeof PathSectionMetadataSchema>;
export const PathTraversalSchema=z.object({fromFraction:z.number().finite().min(0).max(1),toFraction:z.number().finite().min(0).max(1)}).strict()
  .refine(v=>v.fromFraction!==v.toFraction,'Choose a nonempty portion of the shared path');
export const PathSegmentRecordSchema=z.object({metadata:PathSectionMetadataSchema,coordinates:z.array(Coordinate).min(2).max(16384),
  actorUserId:UuidSchema,createdAt:IsoDateTimeSchema,sha256:Sha256Schema}).strict();
export type PathSegmentRecord=z.infer<typeof PathSegmentRecordSchema>;
export const PathTrackFixSchema=z.object({coordinate:Coordinate,timestamp:IsoDateTimeSchema.nullable(),accuracyMetres:z.number().finite().nonnegative().max(20000000).nullable(),
  elevationMetres:z.number().finite().min(-12000).max(100000).nullable()}).strict();
export const PathTrackSchema=z.object({schemaVersion:z.literal(1),trackId:UuidSchema,origin:z.enum(['GPS','GPX']),
  createdAt:IsoDateTimeSchema,status:z.enum(['RECORDING','PAUSED','FINISHED']),
  segments:z.array(z.object({reason:z.enum(['START','RESUME','GAP','HIDDEN','ERROR','IMPORT']),fixes:z.array(PathTrackFixSchema).max(100000)}).strict()).max(2048),
  originalFileSha256:Sha256Schema.optional(),source:PathSourceSchema}).strict();
export type PathTrack=z.infer<typeof PathTrackSchema>;
/** Preliminary UI guidance only. Server also resolves the immutable source registry. */
export function pathReadiness(metadata:PathSectionMetadata):string[]{
  const issues:string[]=[];
  if(metadata.classification!=='PHYSICAL_PATH')issues.push('Verify that this is an existing physical path.');
  if(metadata.evidence.method==='UNKNOWN'||!metadata.evidence.surveyedAt)issues.push('Record how and when this path was verified.');
  if(metadata.sources.some(s=>s.permission!=='ALLOWED'||s.kind==='UNKNOWN'))issues.push('Geometry needs sources permitted for OpenStreetMap.');
  if(metadata.sources.some(s=>/google/i.test(s.sourceId)))issues.push('Google-derived geometry cannot be contributed to OpenStreetMap.');
  if(!metadata.attributes.highway)issues.push('Choose the physical path type.');
  return issues;
}
