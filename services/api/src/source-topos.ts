import {createHash} from 'node:crypto';
import {z} from 'zod';
import type {DatabasePool} from './database.js';

const Sha=z.string().regex(/^[a-f0-9]{64}$/u);
const Fraction=z.number().finite().min(0).max(1);
export const SourceTopoSchema=z.object({
  schemaVersion:z.literal(1),contract:z.literal('rockingest.source-topo.v1'),
  sourceId:z.string().uuid(),sourceDocumentId:z.string().uuid(),imageSha256:Sha,mimeType:z.literal('image/jpeg'),
  width:z.number().int().min(1).max(20000),height:z.number().int().min(1).max(20000),
  page:z.number().int().min(1),citation:z.string().min(1).max(2000),
  lines:z.array(z.object({sourceSubjectId:z.string().min(1).max(200),label:z.string().min(1).max(100),
    points:z.array(z.object({x:Fraction,y:Fraction}).strict()).min(2).max(1024)}).strict()).min(1).max(256),
  imageBase64:z.string().min(1).max(45_000_000),
  /** The guide's own photo, printed lines and all, shown read-only until its cleaned photo replaces it. */
  provisional:z.boolean().optional(),
}).strict();

type Line=z.infer<typeof SourceTopoSchema>['lines'][number];
type Delivered={sequence:string;request_sha256:string;source_id:string;width:number;height:number;page:number;lines:Line[]};

/** The same photo of the same page, every earlier line unchanged, and at least one more. */
export function addsLines(earlier:Pick<Delivered,'source_id'|'width'|'height'|'page'|'lines'>,topo:z.infer<typeof SourceTopoSchema>){
  if(earlier.source_id!==topo.sourceId||earlier.width!==topo.width||earlier.height!==topo.height||earlier.page!==topo.page)return false;
  // Stored lines come back from jsonb with their keys reordered: compare what they say, in one order.
  const same=(line:Line)=>JSON.stringify([line.sourceSubjectId,line.label,line.points.map(point=>[point.x,point.y])]);
  const now=new Map(topo.lines.map(line=>[line.sourceSubjectId,same(line)]));
  return earlier.lines.every(line=>now.get(line.sourceSubjectId)===same(line))&&topo.lines.length>earlier.lines.length;
}

export class SourceTopoConflictError extends Error{readonly code='source_topo_conflict';readonly statusCode=409;}

/** Passes photos and lines on unchanged. Rockdev decides when they can be drawn. */
export class SourceTopoService{
  constructor(private readonly write:DatabasePool,private readonly read:DatabasePool){}
  /** A photo is delivered once; a later delivery of the same photo may only add lines to it
   * (a line the reader found since), keeping every earlier line as it was. It joins the feed as
   * a new item, and Rockdev draws the added lines on the photo it already has. */
  async receive(raw:unknown){
    const topo=SourceTopoSchema.parse(raw),image=Buffer.from(topo.imageBase64,'base64');
    if(createHash('sha256').update(image).digest('hex')!==topo.imageSha256)throw new SourceTopoConflictError('The photo does not match its digest');
    const {imageBase64:_image,...declared}=topo,requestSha256=createHash('sha256').update(JSON.stringify(declared)).digest('hex');
    const earlier=(await this.write.query<Delivered>(`SELECT sequence::text,request_sha256,source_id::text,width,height,page,lines
      FROM catalog.source_topo_deliveries WHERE source_document_id=$1 AND image_sha256=$2
      ORDER BY request_sha256=$3 DESC,sequence DESC LIMIT 1`,[topo.sourceDocumentId,topo.imageSha256,requestSha256])).rows[0];
    if(earlier?.request_sha256===requestSha256)return {sequence:Number(earlier.sequence),replayed:true};
    if(earlier&&!addsLines(earlier,topo))throw new SourceTopoConflictError('This photo was already delivered with different lines; a later delivery may only add lines');
    const inserted=await this.write.query<{sequence:string}>(`INSERT INTO catalog.source_topo_deliveries
      (source_id,source_document_id,image_sha256,mime_type,width,height,page,citation,lines,image_bytes,request_sha256,provisional)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12) ON CONFLICT(source_document_id,image_sha256,request_sha256) DO NOTHING RETURNING sequence::text`,
    [topo.sourceId,topo.sourceDocumentId,topo.imageSha256,topo.mimeType,topo.width,topo.height,topo.page,topo.citation,JSON.stringify(topo.lines),image,requestSha256,topo.provisional??false]);
    if(inserted.rows[0])return {sequence:Number(inserted.rows[0].sequence),replayed:false};
    const same=(await this.write.query<{sequence:string}>(`SELECT sequence::text FROM catalog.source_topo_deliveries
      WHERE source_document_id=$1 AND image_sha256=$2 AND request_sha256=$3`,[topo.sourceDocumentId,topo.imageSha256,requestSha256])).rows[0]!;
    return {sequence:Number(same.sequence),replayed:true};
  }
  async feed(after:number,limit:number){
    const rows=(await this.read.query<{sequence:string;source_id:string;source_document_id:string;image_sha256:string;mime_type:string;width:number;height:number;
      page:number;citation:string;lines:unknown;image_bytes:Buffer;provisional:boolean}>(`SELECT sequence::text,source_id,source_document_id,image_sha256,mime_type,width,height,page,citation,lines,image_bytes,provisional
      FROM catalog.source_topo_deliveries delivery WHERE delivery.sequence>$1 ORDER BY delivery.sequence LIMIT $2`,[after,limit])).rows;
    return {items:rows.map(row=>({sequence:Number(row.sequence),sourceId:row.source_id,sourceDocumentId:row.source_document_id,imageSha256:row.image_sha256,
      mimeType:row.mime_type,width:row.width,height:row.height,page:row.page,citation:row.citation,lines:row.lines,imageBase64:row.image_bytes.toString('base64'),
      ...(row.provisional?{provisional:true}:{})}))};
  }
}
