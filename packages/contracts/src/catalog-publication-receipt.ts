import {z} from 'zod';
import {UuidSchema,Sha256Schema,NonEmptyIdentifierSchema,IsoDateTimeSchema} from './common.js';

export const CatalogPublicationReceiptV1Schema=z.object({
  schemaVersion:z.literal(1),contract:z.literal('topomare.rockdb.publication-receipt.v1'),
  sourceSystem:z.literal('ROCKDEV'),sourceRecordId:NonEmptyIdentifierSchema,sourceVersion:NonEmptyIdentifierSchema,
  submittedByUserId:UuidSchema,payloadSha256:Sha256Schema,requestSha256:Sha256Schema,resultSha256:Sha256Schema,
  publishedAt:IsoDateTimeSchema,
  result:z.object({proposalId:UuidSchema,entities:z.array(z.object({localRef:NonEmptyIdentifierSchema,
    entityId:UuidSchema,version:z.number().int().positive().safe()}).strict()).min(1).max(1000)}).strict(),
}).strict().superRefine((value,ctx)=>{
  if(new Set(value.result.entities.map(e=>e.localRef)).size!==value.result.entities.length)
    ctx.addIssue({code:z.ZodIssueCode.custom,path:['result','entities'],message:'Publication local references must be unique'});
});
export type CatalogPublicationReceiptV1=z.infer<typeof CatalogPublicationReceiptV1Schema>;
