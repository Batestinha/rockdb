import {z} from 'zod';
import {UuidSchema,Sha256Schema} from './common.js';
import {SpatialGeometryV1Schema} from './spatial-observations.js';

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
  geometry:SpatialGeometryV1Schema.nullable(),extent:SpatialGeometryV1Schema.nullable(),
  revision:z.number().int().positive().safe(),updatedAt:z.string().datetime({offset:true}),
  details:z.record(z.unknown()),media:z.array(ProjectionMediaV1Schema).max(1000),
  provenance:z.object({source:z.string().max(100),scannerDerived:z.boolean()}).strict(),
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
