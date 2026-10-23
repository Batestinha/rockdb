import {z} from 'zod';
import {IsoDateTimeSchema} from './common.js';
/** Display metadata only. Private scanner packages never cross this boundary. */
export const ExplorerOverlaySchema=z.object({key:z.string().max(200),color:z.string().regex(/^#[a-f0-9]{6}$/iu),status:z.enum(['READY','STALE']),
 snapshotId:z.string().uuid(),featureCount:z.number().int().nonnegative(),sourceUrl:z.string().url().nullable(),metadataUrl:z.string().url().nullable(),
 license:z.string().max(4000),acquiredAt:IsoDateTimeSchema.nullable(),sourceDate:z.string().max(200).nullable()}).strict();
export type ExplorerOverlay=z.infer<typeof ExplorerOverlaySchema>;
const Coordinate=z.tuple([z.number().min(-180).max(180),z.number().min(-85).max(85)]);
export const ExplorerTrailSchema=z.object({id:z.string().uuid(),name:z.string().max(1000),notes:z.string().max(10000),revision:z.number().int().positive(),
 parts:z.array(z.object({coordinates:z.array(Coordinate).min(2).max(16384),difficulty:z.enum(['T1','T2','T3','T4','T5','T6']).nullable()}).strict()).max(512),
}).strict().refine(r=>r.parts.reduce((sum,p)=>sum+p.coordinates.length,0)<=16384,'Trail vertex budget exceeded');
export const ExplorerTrailsSchema=z.object({schemaVersion:z.literal(1),contract:z.literal('topomare.explorer-trails.v1'),records:z.array(ExplorerTrailSchema).max(200),nextCursor:z.string().uuid().nullable()}).strict();
export const ExplorerTrailsQuerySchema=z.object({bbox:z.string().max(120).refine(s=>{const n=s.split(',').map(Number);return n.length===4&&n.every(Number.isFinite)&&n[0]!>=-180&&n[2]!<=180&&n[1]!>=-85&&n[3]!<=85&&n[0]!<n[2]!&&n[1]!<n[3]!;}).optional(),search:z.string().max(240).optional(),cursor:z.string().uuid().optional(),limit:z.coerce.number().int().min(1).max(200).default(100)}).strict();
export type ExplorerTrail=z.infer<typeof ExplorerTrailSchema>;
export const ExplorerParkingSchema=z.object({id:z.string().uuid(),name:z.string().max(1000),notes:z.string().max(10000),revision:z.number().int().positive(),
 capacity:z.number().int().nonnegative().nullable(),geometry:z.object({type:z.literal('Point'),coordinates:Coordinate}).strict()}).strict();
export const ExplorerParkingsSchema=z.object({schemaVersion:z.literal(1),contract:z.literal('topomare.explorer-parkings.v1'),records:z.array(ExplorerParkingSchema).max(200),nextCursor:z.string().uuid().nullable()}).strict();
export type ExplorerParking=z.infer<typeof ExplorerParkingSchema>;
