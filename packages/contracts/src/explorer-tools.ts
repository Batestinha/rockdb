import {z} from 'zod';
const UuidSchema=z.string().uuid(),Sha256Schema=z.string().regex(/^[a-f0-9]{64}$/u),IsoDateTimeSchema=z.string().datetime({offset:true});
const GeoJsonPointSchema=z.object({type:z.literal('Point'),coordinates:z.tuple([z.number().min(-180).max(180),z.number().min(-90).max(90)])}).strict();
export const OverlayObjectRefSchema=z.discriminatedUnion('kind',[
  z.object({kind:z.literal('SOURCE'),sourceId:UuidSchema,snapshotId:UuidSchema,featureId:z.string().min(1).max(500)}).strict(),
  z.object({kind:z.literal('GEOLOGY'),releaseId:UuidSchema,collectionId:z.string().min(1).max(120),
    featureId:z.string().min(1).max(200),componentId:Sha256Schema}).strict(),
]);
export type OverlayObjectRef=z.infer<typeof OverlayObjectRefSchema>;
export const OverlayFeatureSchema=z.object({
  ref:OverlayObjectRefSchema,name:z.string(),layerTitle:z.string(),designation:z.string().nullable(),
  selectable:z.boolean(),bounds:z.tuple([z.number(),z.number(),z.number(),z.number()]),
  acquiredAt:IsoDateTimeSchema,sourceUrl:z.string().url().nullable(),properties:z.record(z.unknown()),
}).strict();
export type OverlayFeature=z.infer<typeof OverlayFeatureSchema>;
export const CoordinateContextRequestSchema=z.object({
  coordinate:z.tuple([z.number().min(-180).max(180),z.number().min(-90).max(90)]),
}).strict();
export const IcnfReleaseSourceSchema=z.object({sourceId:UuidSchema,snapshotId:UuidSchema,key:z.string(),title:z.string(),
  acquiredAt:IsoDateTimeSchema,sourceUrl:z.string().url(),sourceDate:z.string().nullable(),featureCount:z.number().int().nonnegative()}).strict();
export const IcnfIdentifyRequestSchema=CoordinateContextRequestSchema.extend({releaseId:UuidSchema.optional(),cursor:z.string().max(1000).optional()}).strict();
export const IcnfIdentifyResponseSchema=z.object({schemaVersion:z.literal(1),releaseId:UuidSchema.nullable(),
  status:z.enum(['READY','STALE','UNAVAILABLE']),sources:z.array(IcnfReleaseSourceSchema).max(18),expectedSources:z.number().int().min(0).max(18),
  items:z.array(OverlayFeatureSchema).max(50),nextCursor:z.string().nullable()}).strict();
export type IcnfIdentifyResponse=z.infer<typeof IcnfIdentifyResponseSchema>;

export const LandRecordSchema=z.object({source:z.string(),featureId:z.string(),releaseId:UuidSchema,acquiredAt:IsoDateTimeSchema,
  sourceUrl:z.string().url(),properties:z.record(z.unknown())}).strict();
export type LandRecord=z.infer<typeof LandRecordSchema>;
export const OwnershipCategorySchema=z.enum(['COMMUNAL','STATE','MUNICIPAL','OTHER_INSTITUTIONAL','PRIVATE_VERIFIED','UNKNOWN','CONFLICTING']);
export type OwnershipCategory=z.infer<typeof OwnershipCategorySchema>;
export const ContextAvailabilitySchema=z.enum(['READY','STALE','NO_MATCH','UNAVAILABLE']);
export const LandContextRequestSchema=CoordinateContextRequestSchema.extend({section:z.enum(['classification','ownership']).optional()}).strict();
export const LandContextResponseSchema=z.object({schemaVersion:z.literal(1),
  classification:z.object({status:ContextAvailabilitySchema,records:z.array(LandRecordSchema).max(100),
    estimate:z.enum(['LIKELY','NOT_INDICATED','UNCERTAIN']),ruleVersion:z.literal(1),message:z.string().nullable()}).strict(),
  ownership:z.object({status:ContextAvailabilitySchema,category:OwnershipCategorySchema,
    evidence:z.array(LandRecordSchema.extend({category:OwnershipCategorySchema,rawValue:z.string().nullable()}).strict()).max(150),
    message:z.string().nullable()}).strict(),
}).strict();
export type LandContextResponse=z.infer<typeof LandContextResponseSchema>;
export const CadastralContextSchema=z.object({schemaVersion:z.literal(1),status:ContextAvailabilitySchema,
  observedAt:IsoDateTimeSchema,sourceUrl:z.string().url(),viewerUrl:z.string().url(),message:z.string().nullable(),
  parcels:z.array(z.object({reference:z.string(),properties:z.record(z.unknown())}).strict()).max(100)}).strict();
export type CadastralContext=z.infer<typeof CadastralContextSchema>;
export const GeographicTerritorySchema = z.enum(["MAINLAND", "MADEIRA", "AZORES"]);
export const GeographicBoundsSchema = z.object({
  west: z.coerce.number().min(-32.5).max(-5.2), south: z.coerce.number().min(28.5).max(43),
  east: z.coerce.number().min(-32.5).max(-5.2), north: z.coerce.number().min(28.5).max(43),
}).strict().refine(b => b.west < b.east && b.south < b.north, "Invalid geographic extent");
export const GeographicSearchSnapshotSchema = z.object({
  snapshotId: z.string().min(1).max(255), sourceUrl: z.string().url().max(2048),
  sourceSha256: Sha256Schema, snapshotAt: IsoDateTimeSchema,
  license: z.string().min(1).max(240), attribution: z.string().min(1).max(500),
  territories: z.array(GeographicTerritorySchema).min(1).max(3).refine(items => new Set(items).size === items.length, "Geographic territories must be unique"),
}).strict();
export type GeographicSearchSnapshot = z.infer<typeof GeographicSearchSnapshotSchema>;
export const GeographicSearchEntrySchema = z.object({
  origin: z.literal("GEOGRAPHIC"), featureId: z.string().min(1).max(255), name: z.string().min(1).max(240),
  aliases: z.array(z.string().min(1).max(240)).max(32), category: z.string().min(1).max(80),
  locality: z.string().min(1).max(240).nullable(), localityRelation: z.enum(["WITHIN", "NEAR", "UNKNOWN"]),
  territory: GeographicTerritorySchema, location: GeoJsonPointSchema,
  bounds: GeographicBoundsSchema.nullable(), sourceSnapshotId: z.string().min(1).max(255),
  importance: z.number().min(0).max(1),
}).strict();
export type GeographicSearchEntry = z.infer<typeof GeographicSearchEntrySchema>;
export const ExplorerToolCapabilitiesSchema=z.object({schemaVersion:z.literal(1),contract:z.literal('topomare.explorer-tools.v1'),search:z.boolean(),route:z.boolean(),inspect:z.boolean()}).strict();
export const ExplorerGeographicQuerySchema=z.object({q:z.string().trim().max(240),limit:z.coerce.number().int().min(1).max(100).default(25),geographicCursor:z.string().min(1).max(2048).optional(),longitude:z.coerce.number().min(-180).max(180).optional(),latitude:z.coerce.number().min(-90).max(90).optional()}).strict().refine(q=>(q.longitude===undefined)===(q.latitude===undefined),'Search proximity requires both coordinates');
export const ExplorerGeographicResultSchema=z.object({state:z.enum(['READY','UNAVAILABLE','NOT_REQUESTED']),entries:z.array(GeographicSearchEntrySchema).max(100),nextCursor:z.string().max(2048).nullable(),message:z.string().max(500).nullable(),snapshot:GeographicSearchSnapshotSchema.nullable(),coverage:z.enum(['PORTUGAL','DOWNLOADED','UNAVAILABLE'])}).strict().superRefine((result,context)=>{
  if(result.state!=='READY'&&(result.entries.length||result.nextCursor))context.addIssue({code:'custom',message:'Search group does not match its state'});
  if(result.coverage!=='DOWNLOADED'&&result.entries.some(entry=>entry.sourceSnapshotId!==result.snapshot?.snapshotId))context.addIssue({code:'custom',message:'Search entries belong to a different source snapshot'});
});
export const ExplorerRouteRequestSchema=z.object({origin:GeoJsonPointSchema.shape.coordinates,destination:GeoJsonPointSchema.shape.coordinates,mode:z.enum(['walking','cycling','car']),language:z.enum(['pt-PT','en-US'])}).strict();

export const LnegScaleSchema=z.union([z.literal(50000),z.literal(200000),z.literal(1000000)]);
const OfficialUrl=z.string().url().max(1000).refine(value=>{
  const url=new URL(value);return url.protocol==='https:'&&['geoportal.lneg.pt','sig.lneg.pt','www.lneg.pt'].includes(url.hostname);
},'Use an official LNEG source URL');
export const LnegMapSummarySchema=z.object({id:z.string().regex(/^[a-z0-9][a-z0-9._-]{0,79}$/u),scale:LnegScaleSchema,title:z.string().min(1).max(250),sourcePage:OfficialUrl,revision:z.string().regex(/^[0-9]{1,18}$/u),legendCount:z.number().int().nonnegative()}).strict();
export const LnegUnitSchema=z.object({collectionId:z.string().min(1).max(120),featureId:z.string().min(1).max(200),
  scale:LnegScaleSchema,name:z.string().min(1).max(4000),lithology:z.string().max(4000).nullable(),
  age:z.string().max(4000).nullable()}).strict();
export type LnegUnit=z.infer<typeof LnegUnitSchema>;
export const LnegContextRequestSchema=z.object({coordinates:z.array(z.tuple([z.number().min(-180).max(180),
  z.number().min(-85).max(85)])).min(1).max(16)}).strict();
export const LnegContextResponseSchema=z.object({schemaVersion:z.literal(5),contract:z.literal('topomare.rockdev.geology-context.v5'),
  observedAt:IsoDateTimeSchema,source:z.literal('LNEG OGC API'),samples:z.array(z.object({coordinate:z.tuple([z.number(),z.number()]),
    status:z.enum(['MAPPED','MISSING']),selectedScale:LnegScaleSchema.nullable(),units:z.array(LnegUnitSchema).max(8),
    maps:z.array(LnegMapSummarySchema).max(16)}).strict()).min(1).max(16)}).strict();
export type LnegContextResponse=z.infer<typeof LnegContextResponseSchema>;

export const GeographicOfflineRequestSchema = GeographicBoundsSchema.refine(b =>
  (b.east - b.west) * (b.north - b.south) * 12392 * Math.cos((b.north + b.south) * Math.PI / 360) <= 500,
"Choose a geographic search extent no larger than 500 square kilometres");
export const GeographicOfflineRegionSchema = z.object({
  schemaVersion: z.literal(5), contract: z.literal("topomare.rockdev.geographic-search-pack.v5"),
  snapshot: GeographicSearchSnapshotSchema, bounds: GeographicOfflineRequestSchema,
  entries: z.array(GeographicSearchEntrySchema).max(50_000),
}).strict().superRefine((region, ctx) => {
  if (new Set(region.entries.map(entry => entry.featureId)).size !== region.entries.length ||
      region.entries.some(entry => entry.sourceSnapshotId !== region.snapshot.snapshotId)) {
    ctx.addIssue({ code: "custom", message: "Geographic pack contains duplicate or foreign source entries" });
  }
});
export type GeographicOfflineRegion = z.infer<typeof GeographicOfflineRegionSchema>;
