import {z} from 'zod';
import type {DatabasePool} from './database.js';

export const SourceLabelsSchema=z.object({schemaVersion:z.literal(1),contract:z.literal('rockingest.source-labels.v1'),
  sources:z.array(z.object({sourceId:z.string().uuid(),title:z.string().min(1).max(500),kind:z.enum(['file','web']),
    url:z.string().max(2000).nullable(),edition:z.string().max(200).nullable(),guide:z.string().max(500).nullable()}).strict()).max(5000)}).strict();

/** Names only: which facts exist and who approved them still come through deliveries. */
export class SourceLabelService{
  constructor(private readonly write:DatabasePool){}
  async receive(raw:unknown){
    const {sources}=SourceLabelsSchema.parse(raw);
    if(sources.length)await this.write.query(`INSERT INTO catalog.source_labels(source_id,title,kind,url,edition,guide)
      SELECT * FROM jsonb_to_recordset($1::jsonb) AS item("sourceId" uuid,title text,kind text,url text,edition text,guide text)
      ON CONFLICT(source_id) DO UPDATE SET title=excluded.title,kind=excluded.kind,url=excluded.url,edition=excluded.edition,guide=excluded.guide,updated_at=clock_timestamp()
      WHERE (source_labels.title,source_labels.kind,source_labels.url,source_labels.edition,source_labels.guide) IS DISTINCT FROM (excluded.title,excluded.kind,excluded.url,excluded.edition,excluded.guide)`,[JSON.stringify(sources)]);
    return {received:sources.length};
  }
}
