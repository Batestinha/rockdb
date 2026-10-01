import {ApprovedSourceDeliveryPageSchema,ApprovedSourceDeliveryDetailSchema,ApprovedSourceFactDispositionSchema,
  ApprovedFactsEnvelopeSchema,type ApprovedSourceFactDisposition,type PlatformResourceScopeV1,canonicalJson} from '@topomare/rockdb-contracts';
import type {DatabasePool} from './database.js';
import {ApprovedFactDeliveryError} from './approved-fact-delivery.js';

const date=(value:unknown)=>value instanceof Date?value.toISOString():String(value);
export class ApprovedSourceReviewService {
  constructor(private readonly pool:DatabasePool){}
  async list(query:string,limit:number,offset:number,scope:PlatformResourceScopeV1){
    const result=await this.pool.query(`WITH authorized AS (
      SELECT d.* FROM catalog.approved_source_deliveries d WHERE ($1::boolean OR d.id=ANY($2::uuid[])) AND NOT(d.id=ANY($3::uuid[]))
    ), filtered AS (SELECT d.* FROM authorized d WHERE $4='' OR EXISTS(SELECT 1 FROM jsonb_array_elements(d.payload->'facts') f
      WHERE concat_ws(' ',f->>'field',f->>'value',f->'citation'->>'sourceText') ILIKE '%'||$4||'%')),
    page AS (SELECT * FROM filtered ORDER BY received_at DESC,id LIMIT $5 OFFSET $6)
    SELECT (SELECT count(*)::int FROM filtered) AS total,COALESCE(jsonb_agg(jsonb_build_object(
      'id',p.id,'sourceDocumentId',p.source_document_id,'receivedAt',p.received_at,'approvingUserId',p.approving_user_id,
      'payloadSha256',p.payload_sha256,'factCount',jsonb_array_length(p.payload->'facts'),
      'pendingCount',(SELECT count(*)::int FROM jsonb_array_elements(p.payload->'facts') f WHERE NOT EXISTS(
        SELECT 1 FROM catalog.approved_source_fact_dispositions x WHERE x.delivery_id=p.id AND x.fact_sha256=f->>'factSha256')))
      ORDER BY p.received_at DESC,p.id) FILTER(WHERE p.id IS NOT NULL),'[]') AS items FROM page p`,
      [scope.allowAll,scope.allowedResourceIds,scope.deniedResourceIds,query.trim(),limit,offset]);
    const row=result.rows[0];
    return ApprovedSourceDeliveryPageSchema.parse({items:row?.items??[],total:row?.total??0,limit,offset});
  }
  async detail(id:string){
    const row=(await this.pool.query('SELECT * FROM catalog.approved_source_deliveries WHERE id=$1',[id])).rows[0];
    if(!row)throw new ApprovedFactDeliveryError('approved_source_not_found',404);
    const dispositions=(await this.pool.query(`SELECT DISTINCT ON(fact_sha256) fact_sha256 AS "factSha256",disposition,
      proposal_id AS "proposalId",curator_user_id AS "curatorUserId",note,created_at AS "createdAt"
      FROM catalog.approved_source_fact_dispositions WHERE delivery_id=$1 ORDER BY fact_sha256,created_at DESC,id DESC`,[id])).rows;
    return ApprovedSourceDeliveryDetailSchema.parse({id,payload:row.payload,receivedAt:date(row.received_at),
      dispositions:dispositions.map(row=>({...row,createdAt:date(row.createdAt)}))});
  }
  async decide(id:string,raw:ApprovedSourceFactDisposition,actorUserId:string,providerDecisionId:string){
    const input=ApprovedSourceFactDispositionSchema.parse(raw),client=await this.pool.connect();
    try{
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',[`approved-source:${id}`]);
      const row=(await client.query('SELECT payload FROM catalog.approved_source_deliveries WHERE id=$1',[id])).rows[0];
      if(!row)throw new ApprovedFactDeliveryError('approved_source_not_found',404);
      const payload=ApprovedFactsEnvelopeSchema.parse(row.payload),selected=payload.facts.filter(f=>input.factSha256s.includes(f.factSha256));
      if(selected.length!==input.factSha256s.length)throw new ApprovedFactDeliveryError('approved_fact_not_found',409);
      if(input.proposalId){
        const proposal=(await client.query('SELECT payload FROM catalog.publication_proposals WHERE id=$1',[input.proposalId])).rows[0];
        if(!proposal||proposal.payload.sourceSystem!=='CLIMBING_INGEST'||
          !Array.isArray(proposal.payload.provenance)||!proposal.payload.provenance.some((item:{kind?:string;reference?:string})=>
            item.kind==='SOURCE_DOCUMENT'&&item.reference===`sha256:${payload.sourceSha256}`))
          throw new ApprovedFactDeliveryError('proposal_source_mismatch',409);
      }
      const replay=(await client.query('SELECT * FROM catalog.approved_source_fact_dispositions WHERE request_id=$1',[input.requestId])).rows;
      if(replay.length){
        if(replay.length!==selected.length||replay.some(r=>r.delivery_id!==id||r.curator_user_id!==actorUserId||
          r.disposition!==input.disposition||r.proposal_id!==(input.proposalId??null)||r.note!==input.note||!input.factSha256s.includes(r.fact_sha256)))
          throw new ApprovedFactDeliveryError('source_decision_idempotency_conflict',409);
      }else{
        for(const fact of selected)await client.query(`INSERT INTO catalog.approved_source_fact_dispositions
          (delivery_id,fact_sha256,disposition,proposal_id,curator_user_id,provider_decision_id,request_id,note)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,[id,fact.factSha256,input.disposition,input.proposalId??null,actorUserId,providerDecisionId,input.requestId,input.note]);
        await client.query(`INSERT INTO audit.events(actor_user_id,authorization_decision_id,action,target_type,target_id,detail)
          VALUES($1,$2,'catalog.approved_facts.disposition','catalog.proposal',$3,$4::jsonb)`,
          [actorUserId,providerDecisionId,id,canonicalJson({requestId:input.requestId,disposition:input.disposition,
            factSha256s:input.factSha256s,proposalId:input.proposalId??null})]);
      }
      await client.query('COMMIT');return {id,requestId:input.requestId};
    }catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}finally{client.release();}
  }
}
