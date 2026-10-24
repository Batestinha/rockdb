import {z} from 'zod';
import {GeographyScopeSchema} from './geography.js';
import {SpatialFactFeedV1Schema,SpatialFactFeedItemV1Schema} from './spatial-observations.js';
export const ScopedFactFeedRequestSchema=z.object({after:z.number().int().nonnegative().safe(),through:z.number().int().nonnegative().safe().optional(),limit:z.number().int().min(1).max(25).default(25),
  scope:GeographyScopeSchema,scopeRevision:z.string().regex(/^[a-f0-9]{64}$/u)}).strict();
export const ScopedFactFeedSchema=SpatialFactFeedV1Schema.extend({schemaVersion:z.literal(2),contract:z.literal('catalog.spatial-facts.v2'),scopeRevision:z.string().regex(/^[a-f0-9]{64}$/u),
  hydration:z.array(SpatialFactFeedItemV1Schema).max(5000)}).strict();
