import {geographyDatabaseArea,ScopedFactFeedRequestSchema,ScopedFactFeedSchema,type GeographyScope} from '@topomare/rockdb-contracts';
import {createHash,randomUUID} from 'node:crypto';
import {
  ApprovedDeliveryReceiptV2Schema,ReviewedFactRevisionV1Schema,SourceSpatialObservationV1Schema,
  SpatialFactFeedQueryV1Schema,SpatialFactFeedV1Schema,canonicalFactsJson,reviewedFactHashInput,
  type ReviewedFactsEnvelope,type ReviewedFactRevisionV1,
} from '@topomare/rockdb-contracts';
import type {DatabasePool} from './database.js';
import {ApprovedFactDeliveryError} from './approved-fact-delivery.js';
import {rebuildSourcePlaceTree} from './source-place-tree.js';

export const factDigest=(value:unknown)=>createHash('sha256').update(canonicalFactsJson(value)).digest('hex');
const fail=(code:string):never=>{throw new ApprovedFactDeliveryError(code,409);};

export class ReviewedFactLedger {
  constructor(private readonly database:DatabasePool){}

  async receive(payload:ReviewedFactsEnvelope,authorizationId:string){
    let committed=false;
    const payloadSha256=factDigest(payload);
    for(const fact of payload.facts){
      ReviewedFactRevisionV1Schema.parse(fact);
      if(fact.visibility==='PRIVATE')throw new ApprovedFactDeliveryError('private_facts_removed',400);
      if(factDigest(reviewedFactHashInput(fact))!==fact.factSha256)
        throw new ApprovedFactDeliveryError('fact_hash_mismatch',400);
    }
    const client=await this.database.connect();
    try{
      await client.query('BEGIN');
      await client.query("SET LOCAL statement_timeout='30s'");
      // Allocate feed sequence numbers in commit order, so a concurrent writer
      // cannot commit behind an already-issued consumer cursor.
      await client.query("SELECT pg_advisory_xact_lock(hashtext('catalog.reviewed-fact-ledger.v1'))");
      const existing=(await client.query(`SELECT payload_sha256,receipt FROM catalog.reviewed_fact_deliveries
        WHERE source_system=$1 AND source_id=$2 AND idempotency_key=$3`,
        [payload.sourceSystem,payload.sourceId,payload.idempotencyKey])).rows[0];
      if(existing){
        if(existing.payload_sha256!==payloadSha256)fail('delivery_idempotency_conflict');
        await client.query('COMMIT');return ApprovedDeliveryReceiptV2Schema.parse(existing.receipt);
      }
      const receivedAt=new Date().toISOString();
      for(const fact of [...payload.facts].sort((a,b)=>a.revision-b.revision||a.observationId.localeCompare(b.observationId))){
        const duplicate=(await client.query(`SELECT fact_sha256 FROM catalog.reviewed_fact_revisions
          WHERE source_system=$1 AND source_id=$2 AND revision_id=$3`,[payload.sourceSystem,payload.sourceId,fact.revisionId])).rows[0];
        if(duplicate){if(duplicate.fact_sha256!==fact.factSha256)fail('fact_revision_conflict');continue;}
        const previous=(await client.query(`SELECT * FROM catalog.current_reviewed_facts
          WHERE source_system=$1 AND source_id=$2 AND observation_id=$3`,[payload.sourceSystem,payload.sourceId,fact.observationId])).rows[0];
        if(!previous&&fact.revision!==1)fail('fact_predecessor_missing');
        if(previous&&(previous.revision+1!==fact.revision||previous.revision_id!==fact.previousRevisionId)){
          if(fact.revision>previous.revision+1)fail('fact_predecessor_missing');
          fail('fact_revision_conflict');
        }
        if(previous&&(previous.source_subject_id!==fact.sourceSubjectId||previous.field!==fact.field))
          fail('fact_identity_conflict');
        if(previous?.scanner_derived&&!fact.derivation.scannerDerived)fail('fact_lineage_conflict');
        for(const input of fact.derivation.inputs){
          const ancestor=(await client.query(`SELECT scanner_derived FROM catalog.reviewed_fact_revisions
            WHERE source_system=$1 AND source_id=$2 AND observation_id=$3 AND revision_id=$4`,
            [input.sourceSystem,input.sourceId,input.observationId,input.revisionId])).rows[0];
          if(!ancestor)fail('fact_lineage_unavailable');
          if(ancestor.scanner_derived&&!fact.derivation.scannerDerived)fail('fact_lineage_conflict');
        }
        const spatial=fact.operation==='upsert'&&fact.field==='spatial_observation'?SourceSpatialObservationV1Schema.parse(fact.value):null;
        // Extent is source-supported geometry, never an invented accuracy buffer.
        const geometry=spatial?.normalized?(spatial.extent??spatial.normalized.geometry):null;
        await client.query(`INSERT INTO catalog.reviewed_fact_revisions(source_system,source_id,observation_id,revision_id,revision,
          previous_revision_id,source_subject_id,subject_kind,field,operation,visibility,previous_visibility,scanner_derived,
          fact_sha256,fact,geometry,received_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,
          CASE WHEN $16::text IS NULL THEN NULL ELSE ST_SetSRID(ST_GeomFromGeoJSON($16::text),4326) END,$17)`,
          [payload.sourceSystem,payload.sourceId,fact.observationId,fact.revisionId,fact.revision,fact.previousRevisionId,
            fact.sourceSubjectId,fact.subjectKind,fact.field,fact.operation,fact.visibility,previous?.visibility??null,
            fact.derivation.scannerDerived,fact.factSha256,JSON.stringify(fact),geometry?JSON.stringify(geometry):null,receivedAt]);
        await client.query(`INSERT INTO catalog.reviewed_fact_heads(source_system,source_id,observation_id,revision_id)
          VALUES($1,$2,$3,$4) ON CONFLICT(source_system,source_id,observation_id) DO UPDATE SET revision_id=excluded.revision_id`,
          [payload.sourceSystem,payload.sourceId,fact.observationId,fact.revisionId]);
      }
      const through=Number((await client.query('SELECT coalesce(max(sequence),0) AS sequence FROM catalog.reviewed_fact_revisions')).rows[0].sequence);
      const receipt=ApprovedDeliveryReceiptV2Schema.parse({schemaVersion:2,contract:'catalog.approved-delivery.receipt.v2',id:randomUUID(),
        payloadSha256,idempotencyKey:payload.idempotencyKey,receivedAt,revisionIds:payload.facts.map(f=>f.revisionId),through});
      await client.query(`INSERT INTO catalog.reviewed_fact_deliveries(id,source_system,source_id,authorization_id,idempotency_key,
        payload_sha256,payload,receipt,received_at) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9)`,
        [receipt.id,payload.sourceSystem,payload.sourceId,authorizationId,payload.idempotencyKey,payloadSha256,JSON.stringify(payload),JSON.stringify(receipt),receivedAt]);
      await client.query(`INSERT INTO audit.events(actor_service,action,target_type,target_id,detail)
        VALUES('catalog.reviewed-facts','catalog.reviewed_facts.received','catalog.fact-delivery',$1,$2::jsonb)`,
        [receipt.id,JSON.stringify({authorizationId,sourceSystem:payload.sourceSystem,sourceId:payload.sourceId,
          approvingUserId:payload.submittedByUserId,payloadSha256,revisionIds:receipt.revisionIds})]);
      await client.query('COMMIT');
      committed=true;
      return receipt;
    }catch(error){await client.query('ROLLBACK').catch(()=>undefined);
      if((error as {code?:string}).code==='23514')throw new ApprovedFactDeliveryError('invalid_fact_geometry',400);
      throw error;
    }finally{client.release();
      // The facts are safe by now, and the periodic check picks up a rebuild that fails here.
      if(committed)await rebuildSourcePlaceTree(this.database).catch(error=>console.error('Source place tree rebuild failed',error));
    }
  }

  async scopedFeed(raw:unknown):Promise<ReturnType<typeof ScopedFactFeedSchema.parse>>{
    const q=ScopedFactFeedRequestSchema.parse(raw);
    if(createHash('sha256').update(JSON.stringify(q.scope)).digest('hex')!==q.scopeRevision)throw new ApprovedFactDeliveryError('invalid_scope_revision',400);
    const result=await this.feed({after:q.after,...(q.through===undefined?{}:{through:q.through}),limit:q.limit,sourceSystem:'CLIMBING_INGEST'},['PUBLIC','MEMBERS'],q.scope);
    const subjects=result.items.filter(i=>i.fact).map(i=>({sourceId:i.sourceId,subjectId:i.fact!.sourceSubjectId}));
    // A place that has just been located brings along its children that appear at it. They were out of
    // scope when they were published, so the cursor has already passed them and they would never arrive.
    const located=result.items.filter(i=>i.fact?.field==='spatial_observation'&&i.fact.operation==='upsert').map(i=>({sourceId:i.sourceId,subjectId:i.fact!.sourceSubjectId}));
    const client=await this.database.connect();try{
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');await client.query("SET LOCAL statement_timeout='15s'");
      // One source at a time: fourteen sources together took over a minute, and one takes half a second.
      const rows:any[]=[];
      for(const sourceId of new Set(subjects.map(item=>item.sourceId))){
      rows.push(...(await client.query(`WITH RECURSIVE edges AS (
        SELECT DISTINCT ON(source_id,observation_id) source_id,source_subject_id,field,operation,visibility,fact
        FROM catalog.reviewed_fact_revisions WHERE source_system='CLIMBING_INGEST' AND sequence<=$2
          AND source_id=ANY($4::uuid[]) AND field IN ('subject_relation','spatial_observation')
        ORDER BY source_id,observation_id,sequence DESC
      ), subjects(source_id,subject_id) AS (
        SELECT (x->>'sourceId')::uuid,x->>'subjectId' FROM jsonb_array_elements($1::jsonb) x
        UNION SELECT r.source_id,CASE WHEN r.field='subject_relation' THEN r.fact#>>'{value,targetSourceSubjectId}'
          ELSE r.fact#>>'{value,subject,parentSourceSubjectId}' END FROM edges r
          JOIN subjects s ON s.source_id=r.source_id AND s.subject_id=r.source_subject_id
          WHERE r.operation='upsert' AND r.visibility IN ('PUBLIC','MEMBERS')
            AND ((r.field='subject_relation' AND r.fact#>>'{value,relation}'='parent') OR
              (r.field='spatial_observation' AND r.fact#>>'{value,subject,parentSourceSubjectId}' IS NOT NULL))
      ), followers(source_id,subject_id) AS (
        SELECT (x->>'sourceId')::uuid,x->>'subjectId' FROM jsonb_array_elements($3::jsonb) x
        UNION SELECT child.source_id,child.source_subject_id FROM edges child
          JOIN followers parent ON parent.source_id=child.source_id AND parent.subject_id=child.fact#>>'{value,targetSourceSubjectId}'
          WHERE child.field='subject_relation' AND child.operation='upsert' AND child.visibility IN ('PUBLIC','MEMBERS')
            AND child.fact#>>'{value,relation}'='parent'
            -- A child with its own position brings its own children when that position arrives.
            AND NOT EXISTS(SELECT 1 FROM edges own WHERE own.source_id=child.source_id AND own.source_subject_id=child.source_subject_id
              AND own.field='spatial_observation' AND own.operation='upsert' AND own.visibility IN ('PUBLIC','MEMBERS')
              AND own.fact#>'{value,normalized,geometry}' IS NOT NULL AND own.fact#>'{value,normalized,geometry}'<>'null'::jsonb
              AND own.fact#>>'{value,role}' IN ('subject_position','area_reference'))
      ), wanted AS (SELECT source_id,subject_id FROM subjects UNION SELECT source_id,subject_id FROM followers
      ), latest AS (SELECT DISTINCT ON(r.source_id,r.observation_id) r.* FROM catalog.reviewed_fact_revisions r
        JOIN wanted s ON s.source_id=r.source_id AND s.subject_id=r.source_subject_id
        WHERE r.sequence<=$2 AND r.source_system='CLIMBING_INGEST' ORDER BY r.source_id,r.observation_id,r.sequence DESC)
      SELECT r.sequence,r.source_system,r.source_id,r.observation_id,r.revision_id,r.received_at,
        CASE WHEN r.visibility IN ('PUBLIC','MEMBERS') AND h.visibility IN ('PUBLIC','MEMBERS') THEN r.fact ELSE NULL END fact
      FROM latest r JOIN catalog.current_reviewed_facts h USING(source_system,source_id,observation_id)
      ORDER BY r.sequence LIMIT 5001`,[JSON.stringify(subjects.filter(item=>item.sourceId===sourceId)),result.through,JSON.stringify(located.filter(item=>item.sourceId===sourceId)),[sourceId]])).rows);
      }
      rows.sort((a,b)=>Number(a.sequence)-Number(b.sequence));
      // A smaller page brings fewer children, so one large place cannot stop the feed.
      if(rows.length>5000&&q.limit>1){await client.query('ROLLBACK');return this.scopedFeed({...q,limit:Math.floor(q.limit/2)});}
      if(rows.length>5000)throw new ApprovedFactDeliveryError('scope_hydration_too_large',422);
      const hydration=rows.map(r=>({sequence:Number(r.sequence),sourceSystem:r.source_system,sourceId:r.source_id,observationId:r.observation_id,revisionId:r.revision_id,receivedAt:new Date(r.received_at).toISOString(),unavailable:r.fact===null,fact:r.fact}));
      await client.query('COMMIT');return ScopedFactFeedSchema.parse({...result,schemaVersion:2,contract:'catalog.spatial-facts.v2',scopeRevision:q.scopeRevision,hydration});
    }catch(e){
      await client.query('ROLLBACK');
      // A page that takes too long is tried smaller, so a slow one cannot stop the feed.
      if((e as {code?:string}).code==='57014'&&q.limit>1)return this.scopedFeed({...q,limit:Math.floor(q.limit/2)});
      throw e;
    }finally{client.release();}
  }

  async feed(raw:unknown,visibilities:Array<'PUBLIC'|'MEMBERS'|'PRIVATE'>,scope?:GeographyScope){
    const q=SpatialFactFeedQueryV1Schema.parse(raw),client=await this.database.connect();
    try{
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await client.query("SET LOCAL statement_timeout='15s'");
      const maximum=Number((await client.query(`SELECT coalesce(max(sequence),0) AS sequence FROM catalog.reviewed_fact_revisions
        WHERE (visibility=ANY($1::catalog.visibility[]) OR previous_visibility=ANY($1::catalog.visibility[]))
        AND ($2::text IS NULL OR source_system=$2)`,[visibilities,q.sourceSystem??null])).rows[0].sequence);
      const through=q.through??maximum;
      if(through>maximum||q.after>through)throw new ApprovedFactDeliveryError('invalid_feed_cursor',400);
      const bbox=q.bbox?.split(',').map(Number)??null;
      const rows=(await client.query(`WITH RECURSIVE relevant(source_system,source_id,source_subject_id) AS (
          SELECT DISTINCT geo.source_system,geo.source_id,geo.source_subject_id FROM catalog.reviewed_fact_revisions geo
          WHERE ($4::float8[] IS NOT NULL OR $7::jsonb IS NOT NULL) AND geo.sequence<=$3 AND geo.visibility=ANY($1::catalog.visibility[])
            AND (($7::jsonb IS NOT NULL AND ST_Intersects(geo.geometry,ST_WrapX(ST_SetSRID(ST_GeomFromGeoJSON($7::jsonb),4326),180,-360))) OR ($7::jsonb IS NULL AND geo.geometry && ST_MakeEnvelope(($4::float8[])[1],($4::float8[])[2],($4::float8[])[3],($4::float8[])[4],4326)))
          UNION
          SELECT child.source_system,child.source_id,child.source_subject_id FROM catalog.reviewed_fact_revisions child
          JOIN relevant parent ON parent.source_system=child.source_system AND parent.source_id=child.source_id
            AND parent.source_subject_id=child.fact#>>'{value,targetSourceSubjectId}'
          WHERE child.operation='upsert' AND child.field='subject_relation' AND child.fact#>>'{value,relation}'='parent'
            AND child.sequence<=$3 AND child.visibility=ANY($1::catalog.visibility[])
            AND NOT EXISTS(SELECT 1 FROM (SELECT DISTINCT ON (own.observation_id) own.geometry,own.operation,own.visibility,own.fact
              FROM catalog.reviewed_fact_revisions own WHERE own.source_system=child.source_system AND own.source_id=child.source_id
                AND own.source_subject_id=child.source_subject_id AND own.field='spatial_observation' AND own.sequence<=$3
              ORDER BY own.observation_id,own.sequence DESC) positioned
              WHERE positioned.operation='upsert' AND positioned.geometry IS NOT NULL AND positioned.visibility=ANY($1::catalog.visibility[])
                AND positioned.fact#>>'{value,role}' IN ('subject_position','area_reference'))
        ) SELECT revision.sequence,revision.source_system,revision.source_id,revision.observation_id,revision.revision_id,revision.received_at,
          CASE WHEN revision.visibility=ANY($1::catalog.visibility[]) AND head.visibility=ANY($1::catalog.visibility[])
            THEN revision.fact ELSE NULL END AS fact
        FROM catalog.reviewed_fact_revisions revision
        JOIN catalog.current_reviewed_facts head USING(source_system,source_id,observation_id)
        WHERE revision.sequence>$2 AND revision.sequence<=$3
          AND (revision.visibility=ANY($1::catalog.visibility[]) OR revision.previous_visibility=ANY($1::catalog.visibility[]))
          AND ($5::text IS NULL OR revision.source_system=$5)
          AND (($4::float8[] IS NULL AND $7::jsonb IS NULL) OR EXISTS(SELECT 1 FROM relevant r WHERE r.source_system=revision.source_system
            AND r.source_id=revision.source_id AND r.source_subject_id=revision.source_subject_id))
        ORDER BY revision.sequence LIMIT $6`,[visibilities,q.after,through,bbox,q.sourceSystem??null,q.limit+1,scope&&scope!=='WORLD'?JSON.stringify(geographyDatabaseArea(scope)):null])).rows;
      const hasMore=rows.length>q.limit,selected=rows.slice(0,q.limit);
      const items=selected.map(row=>({sequence:Number(row.sequence),sourceSystem:row.source_system,sourceId:row.source_id,
        observationId:row.observation_id,revisionId:row.revision_id,receivedAt:new Date(row.received_at).toISOString(),
        unavailable:row.fact===null,fact:row.fact as ReviewedFactRevisionV1|null}));
      const result=SpatialFactFeedV1Schema.parse({schemaVersion:1,contract:'catalog.spatial-facts.v1',through,
        nextAfter:hasMore?items.at(-1)!.sequence:through,hasMore,items});
      await client.query('COMMIT');return result;
    }catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}finally{client.release();}
  }
}
