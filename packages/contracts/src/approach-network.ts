import {z} from 'zod';
import {PathSectionMetadataSchema,PathTraversalSchema} from './path-evidence.js';
import {IsoDateTimeSchema,Sha256Schema} from './common.js';

export const ApproachCoordinateSchema=z.tuple([z.number().finite().min(-180).max(180),z.number().finite().min(-85).max(85)]);
export type ApproachCoordinate=z.infer<typeof ApproachCoordinateSchema>;
export const ApproachSnapRadiusSchema=z.number().finite().min(1).max(100);
export const DEFAULT_APPROACH_SNAP_RADIUS_METRES=25;
const Bounds=z.tuple([z.number().finite().min(-180).max(180),z.number().finite().min(-85).max(85),
  z.number().finite().min(-180).max(180),z.number().finite().min(-85).max(85)])
  .refine(b=>b[0]<b[2]&&b[1]<b[3],'Network bounds must be ordered');
const Id=z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,239}$/u);
const NodeId=z.string().regex(/^[1-9][0-9]{0,19}$/u);
const Tags=z.record(z.string().min(1).max(80),z.string().max(500)).refine(t=>Object.keys(t).length<=64,'Too many OSM tags');
const walkingHighways=new Set(['path','footway','steps','pedestrian','bridleway','track','cycleway',
  'living_street','residential','service','unclassified','tertiary','secondary','primary',
  'tertiary_link','secondary_link','primary_link']);
const prohibited=new Set(['no','private','use_sidepath']);
export function pedestrianDirection(tags:Record<string,string>):'BOTH'|'FORWARD'|'BACKWARD'|undefined{
  if(!walkingHighways.has(tags.highway??'')||tags.area==='yes'||prohibited.has(tags.access??'')||prohibited.has(tags.foot??''))return undefined;
  let forward=!prohibited.has(tags['foot:forward']??''),backward=!prohibited.has(tags['foot:backward']??'');
  if(['yes','1','true'].includes(tags['oneway:foot']??''))backward=false;
  if(tags['oneway:foot']==='-1')forward=false;
  return forward&&backward?'BOTH':forward?'FORWARD':backward?'BACKWARD':undefined;
}
export const ApproachNetworkEdgeSchema=z.object({edgeId:Id,wayId:NodeId,fromNode:NodeId,toNode:NodeId,
  nodeIds:z.array(NodeId).min(2).max(4096),coordinates:z.array(ApproachCoordinateSchema).min(2).max(4096),
  direction:z.enum(['BOTH','FORWARD','BACKWARD']),tags:Tags}).strict().superRefine((edge,ctx)=>{
    if(edge.nodeIds.length!==edge.coordinates.length||edge.nodeIds[0]!==edge.fromNode||edge.nodeIds.at(-1)!==edge.toNode||
      pedestrianDirection(edge.tags)!==edge.direction||approachLength(edge.coordinates)<=0)ctx.addIssue({code:'custom',message:'Edge must bind original nodes, nonempty geometry and pedestrian access/direction'});
  });
export type ApproachNetworkEdge=z.infer<typeof ApproachNetworkEdgeSchema>;
export const ApproachNetworkShardSchema=z.object({schemaVersion:z.literal(1),contract:z.literal('topomare.rockdev.approach-network-shard.v1'),
  releaseId:Id,shardId:Id,bounds:Bounds,edges:z.array(ApproachNetworkEdgeSchema).max(100_000)}).strict()
  .refine(s=>new Set(s.edges.map(e=>e.edgeId)).size===s.edges.length,'Shard edge identities must be unique');
export type ApproachNetworkShard=z.infer<typeof ApproachNetworkShardSchema>;
export const ApproachNetworkManifestSchema=z.object({schemaVersion:z.literal(1),contract:z.literal('topomare.rockdev.approach-network.v1'),
  releaseId:Id,createdAt:IsoDateTimeSchema,source:z.object({kind:z.literal('OSM_HIGHWAY'),snapshot:Id,sha256:Sha256Schema,
    license:z.literal('ODbL-1.0'),attribution:z.string().min(1).max(500)}).strict(),
  shards:z.array(z.object({shardId:Id,bounds:Bounds,sha256:Sha256Schema,byteSize:z.number().int().positive().max(16_777_216),
    path:z.string().regex(/^approach-network\/[a-zA-Z0-9._/-]+\.json$/u).refine(p=>!p.split('/').includes('..'))}).strict()).min(1).max(20_000)
}).strict().refine(m=>new Set(m.shards.map(s=>s.shardId)).size===m.shards.length&&new Set(m.shards.map(s=>s.path)).size===m.shards.length,
  'Network shard identities and immutable paths must be unique');
export type ApproachNetworkManifest=z.infer<typeof ApproachNetworkManifestSchema>;
export function approachNetworkShardsForAnchors(manifest:ApproachNetworkManifest,anchors:readonly ApproachCoordinate[]){
  if(anchors.length<2||anchors.length>128)throw Error('A Follow section needs 2–128 anchors');
  const latitude=anchors.reduce((sum,p)=>sum+p[1],0)/anchors.length;
  // A deterministic, bounded five-kilometre halo allows pedestrian detours.
  // Browser and server validate against the same geographic selection.
  const dy=5000/111_195,dx=dy/Math.cos(latitude*Math.PI/180);
  const bounds=[Math.min(...anchors.map(p=>p[0]))-dx,Math.min(...anchors.map(p=>p[1]))-dy,
    Math.max(...anchors.map(p=>p[0]))+dx,Math.max(...anchors.map(p=>p[1]))+dy];
  return manifest.shards.filter(s=>s.bounds[0]<=bounds[2]!&&s.bounds[2]>=bounds[0]!&&s.bounds[1]<=bounds[3]!&&s.bounds[3]>=bounds[1]!);
}
export const ApproachNetworkBindingSchema=z.object({releaseId:Id,manifestSha256:Sha256Schema}).strict();
export const ApproachEdgeStepSchema=z.object({edgeId:Id,fromFraction:z.number().finite().min(0).max(1),
  toFraction:z.number().finite().min(0).max(1)}).strict();
export type ApproachEdgeStep=z.infer<typeof ApproachEdgeStepSchema>;
export const ApproachFreeSectionSchema=z.object({mode:z.literal('FREE'),coordinates:z.array(ApproachCoordinateSchema).min(2).max(4096),path:PathSectionMetadataSchema.optional(),traversal:PathTraversalSchema.optional()}).strict();
export const ApproachFollowSectionSchema=z.object({mode:z.literal('FOLLOW'),network:ApproachNetworkBindingSchema,
  radiusMetres:ApproachSnapRadiusSchema,anchors:z.array(ApproachCoordinateSchema).min(2).max(128),
  steps:z.array(ApproachEdgeStepSchema).max(8192),coordinates:z.array(ApproachCoordinateSchema).min(2).max(16_384),
  connectors:z.array(ApproachFreeSectionSchema).max(256)}).strict();
export const ApproachSectionSchema=z.discriminatedUnion('mode',[ApproachFreeSectionSchema,ApproachFollowSectionSchema]);
export type ApproachSection=z.infer<typeof ApproachSectionSchema>;
export type ApproachFollowSection=z.infer<typeof ApproachFollowSectionSchema>;

const earthRadius=6_371_008.8;
export function approachMetres(a:ApproachCoordinate,b:ApproachCoordinate):number{
  const radians=Math.PI/180,lat=(b[1]-a[1])*radians,lon=(b[0]-a[0])*radians;
  const h=Math.sin(lat/2)**2+Math.cos(a[1]*radians)*Math.cos(b[1]*radians)*Math.sin(lon/2)**2;
  return 2*earthRadius*Math.asin(Math.min(1,Math.sqrt(h)));
}
export function approachLength(coordinates:readonly ApproachCoordinate[]):number{
  let metres=0;for(let i=1;i<coordinates.length;i++)metres+=approachMetres(coordinates[i-1]!,coordinates[i]!);return metres;
}
export function sameApproachPosition(a:ApproachCoordinate,b:ApproachCoordinate):boolean{return approachMetres(a,b)<0.01;}
export function joinApproachCoordinates(parts:readonly (readonly ApproachCoordinate[])[]):ApproachCoordinate[]{
  const result:ApproachCoordinate[]=[];
  for(const part of parts){if(!part.length)continue;
    if(result.length&&!sameApproachPosition(result.at(-1)!,part[0]!))throw Error('Approach sections must form a connected ordered path');
    result.push(...(result.length?part.slice(1):part));
  }return result;
}
