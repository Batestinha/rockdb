import {z} from 'zod';
import {ClimbingExplorerItemSchema,ClimbingExplorerQuerySchema} from '@topomare/rockexplorer/climbing/explorer';
import {SpatialGeometryV1Schema} from './spatial-observations.js';
import {DisplayExtentV1Schema,ProjectionMediaV1Schema,ProjectionNodeV1Schema} from './rockdev-catalog-projection.js';
export const ExplorerIdSchema=z.string().min(1).max(1000);
const LegacyExplorerItemV1Schema=z.object({
  // An owner view that fails its own contract cannot be downgraded into an unmarked legacy item.
  view:z.never().optional(),
  id:ExplorerIdSchema,source:z.enum(['ROCKDEV','CLIMBING_INGEST']),sourceId:z.string().uuid(),subjectId:z.string(),
  parentId:ExplorerIdSchema.nullable(),kind:z.string(),name:z.string(),description:z.string(),context:z.boolean(),
  geometry:SpatialGeometryV1Schema.nullable(),extent:DisplayExtentV1Schema.nullable(),
  revision:z.number().int().nonnegative(),updatedAt:z.string(),details:z.record(z.unknown()),
  rootIds:z.array(z.string()),media:z.array(ProjectionMediaV1Schema),
  /** Rockdev working stage; published places may be at any active stage. Absent for other sources. */
  lifecycle:ProjectionNodeV1Schema.shape.lifecycle.optional(),
  provenance:z.record(z.unknown()),
  /** Bounded, authorized ancestry supplied only by list/detail reads. */
  path:z.array(z.object({id:ExplorerIdSchema,name:z.string(),kind:z.string()})).max(35).optional(),
  hasChildren:z.boolean().optional(),
  hasProblems:z.boolean().optional(),
});
export const ExplorerItemV1Schema=z.union([ClimbingExplorerItemSchema,LegacyExplorerItemV1Schema]);
export const ExplorerPageV1Schema=z.object({schemaVersion:z.literal(1),contract:z.literal('rockdb.explorer-page.v1'),
  items:z.array(ExplorerItemV1Schema),total:z.number().int().nonnegative(),offset:z.number().int().nonnegative(),
  limit:z.number().int().positive(),revision:z.string(),unlocated:z.number().int().nonnegative(),
  /** Sent when climbs are counted by sector: all that match, and those whose place nobody knows. */
  matches:z.number().int().nonnegative().optional(),unplaced:z.number().int().nonnegative().optional()});
export const ExplorerQueryV1Schema=z.object({
  ...ClimbingExplorerQuerySchema.innerType().pick({facilityClimbing:true,facilityBoard:true,discipline:true,protectionStyle:true,minimumGrade:true,maximumGrade:true,minimumPitches:true,maximumPitches:true,browse:true,placeUnknown:true,group:true,outline:true,quality:true,angle:true,landing:true,holds:true,movement:true,traits:true,rock:true}).shape,
  hideEmptyBoulders:z.union([z.boolean(),z.enum(['true','false']).transform(value=>value==='true')]).default(false),
  q:z.string().max(240).default(''),source:z.enum(['ROCKDEV','CLIMBING_INGEST','ROCKEXPLORER']).optional(),kind:z.string().regex(/^[A-Z_]{1,40}$/u).optional(),
  parent:ExplorerIdSchema.optional(),within:ExplorerIdSchema.optional(),related:ExplorerIdSchema.optional(),mode:z.enum(['TREE','FLAT']).default('FLAT'),
  sort:z.enum(['NAME','UPDATED','GRADE','QUALITY']).default('NAME'),limit:z.coerce.number().int().min(1).max(5000).default(100),
  offset:z.coerce.number().int().min(0).max(1000000).default(0),
  bounds:z.string().regex(/^-?[\d.]+,-?[\d.]+,-?[\d.]+,-?[\d.]+$/u).optional(),
}).strict().superRefine((q,c)=>{const filters=ClimbingExplorerQuerySchema.safeParse({facilityClimbing:q.facilityClimbing,facilityBoard:q.facilityBoard,discipline:q.discipline,protectionStyle:q.protectionStyle,minimumGrade:q.minimumGrade,maximumGrade:q.maximumGrade,minimumPitches:q.minimumPitches,maximumPitches:q.maximumPitches});if(!filters.success)for(const issue of filters.error.issues)c.addIssue(issue);if(q.bounds){const [w,s,e,n]=q.bounds.split(',').map(Number) as [number,number,number,number];
  if(![w,s,e,n].every(Number.isFinite)||w< -180||w>180||e< -180||e>180||s< -90||n>90||w===e||s>=n)c.addIssue({code:'custom',message:'Invalid map bounds'});}});
export type ExplorerItemV1=z.infer<typeof ExplorerItemV1Schema>;
export type ExplorerPageV1=z.infer<typeof ExplorerPageV1Schema>;
