import {z} from 'zod';
import {UuidSchema,Sha256Schema} from './common.js';
import {SpatialGeometryV1Schema,SpatialPolygonV1Schema} from './spatial-observations.js';

/** Display-only container extents; analytical source observations keep their contract. */
export const DisplayExtentV1Schema=z.union([SpatialGeometryV1Schema,
  z.object({type:z.literal('MultiPolygon'),coordinates:z.array(SpatialPolygonV1Schema.shape.coordinates).min(1).max(64)}).strict()
    .refine(geometry=>geometry.coordinates.reduce((total,polygon)=>total+polygon.reduce((sum,ring)=>sum+ring.length,0),0)<=65536,'Container extent exceeds its point limit')]);

export const ROCKDEV_CATALOG_PROJECTION_V1='rockdev.catalog-projection.v1' as const;
export const ProjectionMediaV1Schema=z.object({
  id:UuidSchema,kind:z.enum(['PHOTO','TOPO']),sha256:Sha256Schema.nullable(),
  byteSize:z.number().int().positive().max(64*1024*1024).nullable(),
  mimeType:z.enum(['image/png','image/jpeg','image/webp']).nullable(),
  status:z.enum(['READY','PENDING']),revisionId:UuidSchema.nullable(),
  attribution:z.string().max(1000),
}).strict().superRefine((m,c)=>{if(m.status==='READY'&&(!m.sha256||!m.byteSize||!m.mimeType))c.addIssue({code:'custom',message:'Ready media requires immutable byte evidence'});});
export const ProjectionNodeV1Schema=z.object({
  id:UuidSchema,parentId:UuidSchema.nullable(),
  kind:z.enum(['REGION','AREA','SECTOR','BOULDER','SEARCH_AREA','PROBLEM','PARKING','APPROACH']),
  name:z.string().trim().min(1).max(500),description:z.string().max(100000).default(''),
  lifecycle:z.enum(['POTENTIAL_UNVISITED','SCOUTED','DEVELOPMENT_STARTED','DEVELOPMENT_ADVANCED']).nullable(),
  rootIds:z.array(UuidSchema).min(1).max(10000),context:z.boolean(),
  geometry:SpatialGeometryV1Schema.nullable(),extent:DisplayExtentV1Schema.nullable(),
  revision:z.number().int().positive().safe(),updatedAt:z.string().datetime({offset:true}),
  details:z.record(z.unknown()),media:z.array(ProjectionMediaV1Schema).max(1000),
  provenance:z.object({source:z.string().max(100),scannerDerived:z.boolean(),humanEdited:z.boolean().optional()}).strict(),
}).strict();
export const RockdevCatalogProjectionV1Schema=z.object({
  schemaVersion:z.literal(1),contract:z.literal(ROCKDEV_CATALOG_PROJECTION_V1),
  sourceId:UuidSchema,snapshotId:UuidSchema,revision:z.number().int().positive().safe(),
  previousSha256:Sha256Schema.nullable(),createdAt:z.string().datetime({offset:true}),
  nodes:z.array(ProjectionNodeV1Schema).max(10000),
}).strict().superRefine((p,c)=>{
  const ids=new Map(p.nodes.map(n=>[n.id,n]));
  const issue=(message:string)=>c.addIssue({code:'custom',message});
  if(ids.size!==p.nodes.length)issue('Duplicate node identity');
  if((p.revision===1)!==(p.previousSha256===null))issue('Missing snapshot predecessor');
  for(const n of p.nodes){
    if(new Set(n.rootIds).size!==n.rootIds.length)issue('Duplicate root reference');
    for(const id of n.rootIds)if(ids.get(id)?.lifecycle!=='DEVELOPMENT_ADVANCED'||ids.get(id)?.context)issue('Root must be an included advanced place');
    if(!n.context&&(!n.rootIds.includes(n.id)||n.lifecycle!=='DEVELOPMENT_ADVANCED'))issue('Eligible places must be advanced roots');
    let parent=n.parentId;const seen=new Set([n.id]);
    while(parent){if(seen.has(parent)||seen.size>34){issue('Invalid hierarchy');break;}seen.add(parent);const node=ids.get(parent);if(!node){issue('Missing parent context');break;}parent=node.parentId;}
  }
});
export const ProjectionReceiptV1Schema=z.object({
  schemaVersion:z.literal(1),contract:z.literal('rockdb.projection-receipt.v1'),
  sourceId:UuidSchema,snapshotId:UuidSchema,revision:z.number().int().positive().safe(),
  sha256:Sha256Schema,receivedAt:z.string().datetime({offset:true}),nodeCount:z.number().int().nonnegative(),
}).strict();
export type ProjectionNodeV1=z.infer<typeof ProjectionNodeV1Schema>;
export type ProjectionMediaV1=z.infer<typeof ProjectionMediaV1Schema>;
export type RockdevCatalogProjectionV1=z.infer<typeof RockdevCatalogProjectionV1Schema>;
export type ProjectionReceiptV1=z.infer<typeof ProjectionReceiptV1Schema>;

/**
 * v2: publication is an explicit, audited approval of a root place at any active stage.
 * Lifecycle no longer decides eligibility; every non-context node carries its approval.
 */
export const ROCKDEV_CATALOG_PROJECTION_V2='rockdev.catalog-projection.v2' as const;
export const ProjectionApprovalV2Schema=z.object({
  approvalId:UuidSchema,approvedRevision:z.number().int().positive().safe(),approvedAt:z.string().datetime({offset:true}),
  origin:z.enum(['CURATOR','V1_MIGRATION','STAGE_AUTOMATIC']),
}).strict();
export const ProjectionNodeV2Schema=ProjectionNodeV1Schema.extend({publication:ProjectionApprovalV2Schema.nullable()}).strict();
/** The first v2 snapshot continues from the receiver's confirmed v1 head and names the undelivered v1 revisions it supersedes. */
export const ProjectionTransitionV2Schema=z.object({
  fromContract:z.literal(ROCKDEV_CATALOG_PROJECTION_V1),cutoverId:UuidSchema,
  confirmedRevision:z.number().int().nonnegative().safe(),confirmedSha256:Sha256Schema.nullable(),
  skippedRevisions:z.array(z.number().int().positive().safe()).max(100000),
}).strict();
export const RockdevCatalogProjectionV2Schema=z.object({
  schemaVersion:z.literal(2),contract:z.literal(ROCKDEV_CATALOG_PROJECTION_V2),
  sourceId:UuidSchema,snapshotId:UuidSchema,revision:z.number().int().positive().safe(),
  previousSha256:Sha256Schema.nullable(),createdAt:z.string().datetime({offset:true}),
  transition:ProjectionTransitionV2Schema.nullable(),
  nodes:z.array(ProjectionNodeV2Schema).max(10000),
}).strict().superRefine((p,c)=>{
  const ids=new Map(p.nodes.map(n=>[n.id,n]));
  const issue=(message:string)=>c.addIssue({code:'custom',message});
  if(ids.size!==p.nodes.length)issue('Duplicate node identity');
  if(p.transition){
    if(p.previousSha256!==p.transition.confirmedSha256)issue('Transition must continue from the confirmed head');
    if(p.revision<=p.transition.confirmedRevision)issue('Transition revision must follow the confirmed head');
    const expected=p.revision-p.transition.confirmedRevision-1;
    if(p.transition.skippedRevisions.length!==expected||p.transition.skippedRevisions.some((r,i)=>r!==p.transition!.confirmedRevision+1+i))issue('Skipped revisions must be the exact gap');
  }else if((p.revision===1)!==(p.previousSha256===null))issue('Missing snapshot predecessor');
  for(const n of p.nodes){
    if(new Set(n.rootIds).size!==n.rootIds.length)issue('Duplicate root reference');
    for(const id of n.rootIds){const root=ids.get(id);if(!root||root.context||!root.publication)issue('Root must be an included approved place');}
    if(n.publication?.origin==='STAGE_AUTOMATIC'&&(n.kind!=='BOULDER'||!['DEVELOPMENT_STARTED','DEVELOPMENT_ADVANCED'].includes(n.lifecycle??'')))issue('Automatic roots must be boulders in development');
    if(n.context!==(n.publication===null))issue('Only approved roots carry publication approval');
    if(!n.context&&(!n.rootIds.includes(n.id)||n.lifecycle===null))issue('Approved roots must be active places');
    let parent=n.parentId;const seen=new Set([n.id]);
    while(parent){if(seen.has(parent)||seen.size>34){issue('Invalid hierarchy');break;}seen.add(parent);const node=ids.get(parent);if(!node){issue('Missing parent context');break;}parent=node.parentId;}
  }
});
export const ProjectionReceiptV2Schema=z.object({
  schemaVersion:z.literal(2),contract:z.literal('rockdb.projection-receipt.v2'),
  sourceId:UuidSchema,snapshotId:UuidSchema,revision:z.number().int().positive().safe(),
  sha256:Sha256Schema,receivedAt:z.string().datetime({offset:true}),nodeCount:z.number().int().nonnegative(),
  skippedRevisions:z.number().int().nonnegative(),
}).strict();
/** Fences further v1 deliveries for one source and reports the receiver's confirmed head. Replaying a cutoverId returns the same receipt. */
export const ProjectionCutoverRequestV1Schema=z.object({
  schemaVersion:z.literal(1),contract:z.literal('rockdb.projection-cutover.v1'),
  sourceId:UuidSchema,cutoverId:UuidSchema,acceptedContract:z.literal(ROCKDEV_CATALOG_PROJECTION_V2),
}).strict();
export const ProjectionHeadV1Schema=z.object({snapshotId:UuidSchema,revision:z.number().int().positive().safe(),sha256:Sha256Schema,
  contract:z.enum([ROCKDEV_CATALOG_PROJECTION_V1,ROCKDEV_CATALOG_PROJECTION_V2])}).strict();
export const ProjectionCutoverReceiptV1Schema=z.object({
  schemaVersion:z.literal(1),contract:z.literal('rockdb.projection-cutover-receipt.v1'),
  sourceId:UuidSchema,cutoverId:UuidSchema,acceptedContract:z.literal(ROCKDEV_CATALOG_PROJECTION_V2),
  fencedAt:z.string().datetime({offset:true}),head:ProjectionHeadV1Schema.nullable(),
}).strict();
export const ProjectionStatusV1Schema=z.object({
  schemaVersion:z.literal(1),contract:z.literal('rockdb.projection-status.v1'),sourceId:UuidSchema,
  acceptedContract:z.enum([ROCKDEV_CATALOG_PROJECTION_V1,ROCKDEV_CATALOG_PROJECTION_V2]),
  cutover:z.object({cutoverId:UuidSchema,fencedAt:z.string().datetime({offset:true})}).strict().nullable(),
  head:ProjectionHeadV1Schema.nullable(),
}).strict();
export type ProjectionNodeV2=z.infer<typeof ProjectionNodeV2Schema>;
export type ProjectionApprovalV2=z.infer<typeof ProjectionApprovalV2Schema>;
export type RockdevCatalogProjectionV2=z.infer<typeof RockdevCatalogProjectionV2Schema>;
export type ProjectionReceiptV2=z.infer<typeof ProjectionReceiptV2Schema>;
export type ProjectionCutoverRequestV1=z.infer<typeof ProjectionCutoverRequestV1Schema>;
export type ProjectionCutoverReceiptV1=z.infer<typeof ProjectionCutoverReceiptV1Schema>;
export type ProjectionStatusV1=z.infer<typeof ProjectionStatusV1Schema>;
