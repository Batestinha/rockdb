import {z} from 'zod';
import {IsoDateTimeSchema,UuidSchema} from './common.js';

const Color=z.string().regex(/^#[0-9a-fA-F]{6}$/u).transform(value=>value.toUpperCase());
/** Read-only projection of the versioned Rockdev map-appearance provider. */
export const ExplorerMapAppearanceV1Schema=z.object({
  schemaVersion:z.literal(1),revision:z.number().int().positive().safe(),
  containerColors:z.object({REGION:Color,AREA:Color,SECTOR:Color}).strict(),
  updatedAt:IsoDateTimeSchema,updatedBy:UuidSchema.nullable(),
}).strict();
export type ExplorerMapAppearanceV1=z.infer<typeof ExplorerMapAppearanceV1Schema>;
