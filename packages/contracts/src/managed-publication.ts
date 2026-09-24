import { z } from "zod";
import { CatalogDrawpileRevisionCopySourceSchema } from "./catalog.js";
import { CatalogCharacteristicV3Schema } from "./catalog-v3.js";
import { NonEmptyIdentifierSchema, UuidSchema } from "./common.js";

export const CATALOG_MANAGED_LINK_V1_CONTRACT="topomare.rockdb.managed-link.v1" as const;
export const CATALOG_MANAGED_REVISION_V1_CONTRACT="topomare.rockdb.managed-revision.v1" as const;

const Version=z.number().int().positive().safe();
const StableCode=z.string().regex(/^R[0-9]{3,}$/u);
const OptionalName=z.string().trim().min(1).max(240).nullable();
const Description=z.string().trim().min(1).max(10_000);
const Grade=z.object({system:z.string().trim().min(1).max(50),value:z.string().trim().min(1).max(50)}).strict().nullable();
const RenderEvidence=z.object({drawingRevisionId:UuidSchema,revisionNumber:Version,
  source:CatalogDrawpileRevisionCopySourceSchema}).strict().superRefine((value,context)=>{
    if(value.drawingRevisionId!==value.source.drawingRevisionId||value.revisionNumber!==value.source.revisionNumber)
      context.addIssue({code:"custom",path:["source"],message:"managed render source must match the drawing revision identity"});
  });

export const CatalogManagedLinkCreateRequestSchema=z.object({schemaVersion:z.literal(1),
  contract:z.literal(CATALOG_MANAGED_LINK_V1_CONTRACT),proposalId:UuidSchema,idempotencyKey:NonEmptyIdentifierSchema,
  drawingDocumentId:UuidSchema,boulderEntityId:UuidSchema,topoEntityId:UuidSchema,topoVersion:Version,
  visibility:z.enum(["PRIVATE","MEMBERS","PUBLIC"]),
  problems:z.array(z.object({rockdevProblemId:UuidSchema,stableCode:StableCode,entityId:UuidSchema,version:Version}).strict())
    .min(1).max(500)}).strict().superRefine((value,context)=>{
      if(new Set(value.problems.map(item=>item.rockdevProblemId)).size!==value.problems.length||
        new Set(value.problems.map(item=>item.entityId)).size!==value.problems.length||
        new Set(value.problems.map(item=>item.stableCode)).size!==value.problems.length)
        context.addIssue({code:"custom",path:["problems"],message:"managed problem mappings must be unique"});
    });
export type CatalogManagedLinkCreateRequest=z.infer<typeof CatalogManagedLinkCreateRequestSchema>;

const ProblemMetadata={problemName:OptionalName,stableCode:StableCode,grade:Grade,description:Description,
  characteristics:z.array(CatalogCharacteristicV3Schema).max(3)} as const;
export const CatalogManagedRevisionOperationSchema=z.discriminatedUnion("operation",[
  z.object({operation:z.literal("PROBLEM_CREATE"),rockdevProblemId:UuidSchema,boulderEntityId:UuidSchema,
    layerId:NonEmptyIdentifierSchema,visibility:z.enum(["PRIVATE","MEMBERS","PUBLIC"]),...ProblemMetadata}).strict(),
  z.object({operation:z.literal("PROBLEM_UPDATE"),rockdevProblemId:UuidSchema,expectedCatalogVersion:Version,...ProblemMetadata}).strict(),
  z.object({operation:z.literal("PROBLEM_RETIRE"),rockdevProblemId:UuidSchema,expectedCatalogVersion:Version}).strict(),
  z.object({operation:z.literal("PROBLEM_REACTIVATE"),rockdevProblemId:UuidSchema,expectedCatalogVersion:Version}).strict(),
  z.object({operation:z.literal("TOPO_UPDATE"),expectedCatalogVersion:Version,render:RenderEvidence}).strict(),
  z.object({operation:z.literal("TOPO_RETIRE"),expectedCatalogVersion:Version}).strict(),
  z.object({operation:z.literal("TOPO_REACTIVATE"),expectedCatalogVersion:Version}).strict(),
]);
export const CatalogManagedRevisionRequestSchema=z.object({schemaVersion:z.literal(1),
  contract:z.literal(CATALOG_MANAGED_REVISION_V1_CONTRACT),linkId:UuidSchema,idempotencyKey:NonEmptyIdentifierSchema,
  sourceRevision:NonEmptyIdentifierSchema,operations:z.array(CatalogManagedRevisionOperationSchema).min(1).max(500)}).strict()
  .superRefine((value,context)=>{const keys=value.operations.map(operation=>"rockdevProblemId" in operation
    ?`PROBLEM:${operation.rockdevProblemId}`:"TOPO");if(new Set(keys).size!==keys.length)
    context.addIssue({code:"custom",path:["operations"],message:"one managed revision may mutate each entity once"});
    if(value.operations.some(operation=>["PROBLEM_CREATE","PROBLEM_RETIRE","PROBLEM_REACTIVATE"].includes(operation.operation))&&
      !value.operations.some(operation=>operation.operation==="TOPO_UPDATE"))
      context.addIssue({code:"custom",path:["operations"],message:"problem relationship changes require the same managed topo revision"});});
export type CatalogManagedRevisionRequest=z.infer<typeof CatalogManagedRevisionRequestSchema>;

export const CatalogManagedPublicationResponseSchema=z.object({schemaVersion:z.literal(1),linkId:UuidSchema,
  state:z.enum(["ACTIVE","PAUSED_CONFLICT","DISCONNECTED"]),replayed:z.boolean(),
  mappings:z.array(z.object({rockdevProblemId:UuidSchema,entityId:UuidSchema,version:Version,state:z.enum(["PUBLISHED","RETIRED"])}).strict()).max(500),
  topo:z.object({entityId:UuidSchema,version:Version,state:z.enum(["PUBLISHED","RETIRED"])}).strict(),
  conflict:z.object({entityId:UuidSchema,expectedVersion:Version,actualVersion:Version}).strict().optional(),
}).strict();

export const CatalogManagedDisconnectRequestSchema=z.object({mutationId:UuidSchema,
  reason:z.string().trim().min(1).max(10_000)}).strict();
