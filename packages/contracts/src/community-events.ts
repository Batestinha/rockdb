import {z} from 'zod';
import {ExplorerIdSchema} from './explorer.js';

export const COMMUNITY_QUALITY_RULES={minimumVotes:5,scale:3,version:1} as const;
export const CommunityQualitySchema=z.object({scale:z.literal(3),voteCount:z.number().int().nonnegative(),
  mean:z.number().min(0).max(3).nullable(),distribution:z.record(z.number().int().nonnegative()).nullable(),
  status:z.enum(['UNRATED','INSUFFICIENT_VOTES','RATED']),revision:z.string(),updatedAt:z.string().nullable(),
  calculationVersion:z.literal(1)}).strict();
export type CommunityQuality=z.infer<typeof CommunityQualitySchema>;
export const CommunityCursorSchema=z.string().regex(/^(0|[1-9][0-9]{0,18})$/u)
  .refine(v=>BigInt(v)<=9223372036854775807n,'Cursor is too large');
export const CommunityConsumerNameSchema=z.string().regex(/^[a-z][a-z0-9._-]{0,63}$/u);
export const CommunityCheckpointSchema=z.object({through:CommunityCursorSchema}).strict();
export const CommunityEventSchema=z.object({schemaVersion:z.literal(1),id:z.string().uuid(),sequence:CommunityCursorSchema,
  type:z.enum(['logbook.entry.created','logbook.entry.updated','logbook.entry.deleted','climb.grade.changed','climb.quality.changed','climb.source.changed']),
  subjectId:ExplorerIdSchema,climbId:ExplorerIdSchema,revision:CommunityCursorSchema,
  occurredAt:z.string().datetime({offset:true}),climbedOn:z.string().nullable()}).strict();
export type CommunityEvent=z.infer<typeof CommunityEventSchema>;
export const CommunityChangesRequestSchema=z.object({consumer:CommunityConsumerNameSchema,
  after:CommunityCursorSchema.optional(),limit:z.coerce.number().int().min(1).max(100).default(50)}).strict();
export const CommunityChangesSchema=z.object({schemaVersion:z.literal(1),events:z.array(CommunityEventSchema).max(100),
  through:CommunityCursorSchema,hasMore:z.boolean(),invalidateClimbs:z.boolean()}).strict();
export const CommunitySnapshotRequestSchema=z.object({kind:z.enum(['CLIMBS','LOGBOOK']),through:CommunityCursorSchema.optional(),
  after:z.string().max(1000).default(''),limit:z.coerce.number().int().min(1).max(100).default(50)}).strict();
