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
}).strict();

export class SourceTopoConflictError extends Error{readonly code='source_topo_conflict';readonly statusCode=409;}

/** Passes photos and lines on unchanged. Rockdev decides when they can be drawn. */
export class SourceTopoService{
  constructor(private readonly write:DatabasePool,private readonly read:DatabasePool){}
  async receive(raw:unknown){
    const topo=SourceTopoSchema.parse(raw),image=Buffer.from(topo.imageBase64,'base64');
    if(createHash('sha256').update(image).digest('hex')!==topo.imageSha256)throw new SourceTopoConflictError('The photo does not match its digest');
    const {imageBase64:_image,...declared}=topo,requestSha256=createHash('sha256').update(JSON.stringify(declared)).digest('hex');
    const inserted=await this.write.query<{sequence:string}>(`INSERT INTO catalog.source_topo_deliveries
      (source_id,source_document_id,image_sha256,mime_type,width,height,page,citation,lines,image_bytes,request_sha256)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11) ON CONFLICT(source_document_id,image_sha256) DO NOTHING RETURNING sequence::text`,
    [topo.sourceId,topo.sourceDocumentId,topo.imageSha256,topo.mimeType,topo.width,topo.height,topo.page,topo.citation,JSON.stringify(topo.lines),image,requestSha256]);
    if(inserted.rows[0])return {sequence:Number(inserted.rows[0].sequence),replayed:false};
    const existing=(await this.write.query<{sequence:string;request_sha256:string}>(`SELECT sequence::text,request_sha256 FROM catalog.source_topo_deliveries
      WHERE source_document_id=$1 AND image_sha256=$2`,[topo.sourceDocumentId,topo.imageSha256])).rows[0]!;
    if(existing.request_sha256!==requestSha256)throw new SourceTopoConflictError('This photo was already delivered with different lines');
    return {sequence:Number(existing.sequence),replayed:true};
  }
  async feed(after:number,limit:number){
    const rows=(await this.read.query<{sequence:string;source_id:string;source_document_id:string;image_sha256:string;mime_type:string;width:number;height:number;
      page:number;citation:string;lines:unknown;image_bytes:Buffer}>(`SELECT sequence::text,source_id,source_document_id,image_sha256,mime_type,width,height,page,citation,lines,image_bytes
      FROM catalog.source_topo_deliveries delivery WHERE delivery.sequence>$1 ORDER BY delivery.sequence LIMIT $2`,[after,limit])).rows;
    return {items:rows.map(row=>({sequence:Number(row.sequence),sourceId:row.source_id,sourceDocumentId:row.source_document_id,imageSha256:row.image_sha256,
      mimeType:row.mime_type,width:row.width,height:row.height,page:row.page,citation:row.citation,lines:row.lines,imageBase64:row.image_bytes.toString('base64')}))};
  }
}
