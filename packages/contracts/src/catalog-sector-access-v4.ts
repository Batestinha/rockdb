import {z} from 'zod';
import {GeoJsonPointSchema,UuidSchema} from './common.js';
import {CatalogSharedApproachChangeV4Schema} from './catalog-access-v4.js';
const Version=z.number().int().positive().safe();
const Endpoint=z.object({entityId:UuidSchema,version:Version,name:z.string().min(1).max(240),geometry:GeoJsonPointSchema,
  notes:z.string().max(10_000).nullable()}).strict();
export const CatalogSharedApproachReadV4Schema=z.object({entityId:UuidSchema,version:Version,
  approach:CatalogSharedApproachChangeV4Schema,parking:Endpoint,
  entries:z.array(Endpoint.extend({sectorId:UuidSchema}).strict()).min(1).max(128),
  preferredSectorIds:z.array(UuidSchema).max(128)}).strict().superRefine((r,ctx)=>{
    const a=r.approach;
    if(a.parking.kind!=='CATALOG'||a.parking.catalogEntityId!==r.parking.entityId||
      a.paths.some(p=>p.entryPoint.kind!=='CATALOG'||!r.entries.some(e=>p.entryPoint.kind==='CATALOG'&&e.entityId===p.entryPoint.catalogEntityId))||
      a.owners.some(o=>o.sector.kind!=='CATALOG')||new Set(r.entries.map(e=>e.entityId)).size!==r.entries.length||
      new Set(r.preferredSectorIds).size!==r.preferredSectorIds.length||
      r.preferredSectorIds.some(id=>!a.owners.some(o=>o.sector.kind==='CATALOG'&&o.sector.catalogEntityId===id)))
      ctx.addIssue({code:'custom',message:'Canonical shared access must resolve every endpoint and Sector owner'});
  });
export type CatalogSharedApproachReadV4=z.infer<typeof CatalogSharedApproachReadV4Schema>;
export const CatalogSectorAccessV4Schema=z.object({schemaVersion:z.literal(4),contract:z.literal('topomare.rockdb.sector-access.v4'),
  sectorId:UuidSchema,approaches:z.array(CatalogSharedApproachReadV4Schema).max(128)}).strict();
export type CatalogSectorAccessV4=z.infer<typeof CatalogSectorAccessV4Schema>;
