import {z} from 'zod';
import {GeoJsonPointSchema,UuidSchema} from './common.js';
import {CatalogRetainedApproachV5Schema} from './catalog-access-v5.js';
const Version=z.number().int().positive().safe();
const Parking=z.object({entityId:UuidSchema,version:Version,name:z.string().min(1).max(240),geometry:GeoJsonPointSchema,
  notes:z.string().max(10_000).nullable()}).strict();
const PreferredPath=z.object({approachId:UuidSchema,sectorId:UuidSchema,pathId:UuidSchema}).strict();
export const CatalogSharedApproachReadV5Schema=z.object({entityId:UuidSchema,version:Version,
  approach:CatalogRetainedApproachV5Schema,parking:Parking,preferredPaths:z.array(PreferredPath).max(4096)}).strict().superRefine((r,ctx)=>{
    const a=r.approach;
    const ownerKeys=new Set(a.owners.map(o=>o.sector.kind==='CATALOG'?`${o.sector.catalogEntityId}:${o.pathId}`:''));
    if(a.parking.kind!=='CATALOG'||a.parking.catalogEntityId!==r.parking.entityId||a.owners.some(o=>o.sector.kind!=='CATALOG')||
      new Set(r.preferredPaths.map(p=>`${p.approachId}:${p.sectorId}:${p.pathId}`)).size!==r.preferredPaths.length||
      r.preferredPaths.some(p=>p.approachId!==a.approachId||!ownerKeys.has(`${p.sectorId}:${p.pathId}`)))
      ctx.addIssue({code:'custom',message:'Canonical shared access must resolve its parking and every Sector/path association'});
  });
export type CatalogSharedApproachReadV5=z.infer<typeof CatalogSharedApproachReadV5Schema>;
export const CatalogSectorAccessV5Schema=z.object({schemaVersion:z.literal(5),contract:z.literal('topomare.rockdb.sector-access.v5'),
  sectorId:UuidSchema,approaches:z.array(CatalogSharedApproachReadV5Schema).max(128)}).strict();
export type CatalogSectorAccessV5=z.infer<typeof CatalogSectorAccessV5Schema>;
