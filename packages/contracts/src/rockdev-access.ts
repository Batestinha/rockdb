import {z} from "zod";
import {GeoJsonPointSchema,Sha256Schema} from "./common.js";

const CoordinateSchema=z.tuple([z.number().finite().min(-180).max(180),z.number().finite().min(-90).max(90)]);
export const RockdevApproachLineStringSchema=z.object({type:z.literal("LineString"),
  coordinates:z.array(CoordinateSchema).min(2).max(4_096)}).strict().superRefine((line,context)=>{
    if(new Set(line.coordinates.map(point=>point.join(":"))).size<2)context.addIssue({code:z.ZodIssueCode.custom,
      message:"approach geometry must contain two distinct positions"});
  });
export const RockdevAccessProvenanceSchema=z.discriminatedUnion("source",[
  z.object({source:z.literal("MANUAL")}).strict(),
  z.object({source:z.literal("GPS"),sourceSha256:Sha256Schema}).strict(),
  z.object({source:z.literal("GPX"),sourceSha256:Sha256Schema,
    originalFileName:z.string().trim().min(1).max(255).optional()}).strict(),
  z.object({source:z.literal("OSM"),sourceSha256:Sha256Schema,snapshot:z.string().trim().min(1).max(255),
    elementIds:z.array(z.string().regex(/^(?:node|way|relation)\/[1-9][0-9]*$/u)).min(1).max(4_096)}).strict(),
]);
export const RockdevParkingPointSchema=GeoJsonPointSchema;
