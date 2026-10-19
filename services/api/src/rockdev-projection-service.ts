import {createHash} from 'node:crypto';
import type {PoolClient} from 'pg';
import {z} from 'zod';
import {RockdevCatalogProjectionV1Schema,ProjectionReceiptV1Schema,RockdevCatalogProjectionV2Schema,ProjectionReceiptV2Schema,ProjectionCutoverRequestV1Schema,
  ProjectionCutoverReceiptV1Schema,ProjectionStatusV1Schema,ProjectionHeadV1Schema,ROCKDEV_CATALOG_PROJECTION_V1,ROCKDEV_CATALOG_PROJECTION_V2,UuidSchema,canonicalFactsJson,
  type ProjectionNodeV1} from '@topomare/rockdb-contracts';
import type {DatabasePool} from './database.js';
export const projectionDigest=(value:unknown)=>createHash('sha256').update(canonicalFactsJson(value)).digest('hex');
export class ProjectionError extends Error {constructor(readonly code:string,readonly statusCode=409){super(code);}}
export const ProjectionStatusQuerySchema=z.object({sourceId:UuidSchema}).strict();
type Head={source_id:string;snapshot_id:string;revision:string;sha256:string;contract_version:1|2};
// Storage records the contract by version number; the wire names it.
const contracts={1:ROCKDEV_CATALOG_PROJECTION_V1,2:ROCKDEV_CATALOG_PROJECTION_V2} as const;
const headView=(head:Head|undefined)=>head?ProjectionHeadV1Schema.parse({snapshotId:head.snapshot_id,revision:Number(head.revision),sha256:head.sha256,contract:contracts[head.contract_version]}):null;
export class RockdevProjectionService {
  constructor(private readonly pool:DatabasePool){}
  // Every intake path for one receiver shares this lock, so fence, head and closure change together.
  private async locked<T>(work:(client:PoolClient)=>Promise<T>){
    const client=await this.pool.connect();
    try{
      await client.query('BEGIN');await client.query("SET LOCAL statement_timeout='30s'");
      await client.query("SELECT pg_advisory_xact_lock(hashtext('rockdb.automatic-rockdev-projection.v1'))");
      const result=await work(client);await client.query('COMMIT');return result;
    }catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}finally{client.release();}
  }
  private async head(client:PoolClient){return (await client.query<Head>('SELECT * FROM catalog.rockdev_projection_head WHERE singleton')).rows[0];}
  private async fence(client:PoolClient,sourceId:string){
    return (await client.query<{cutover_id:string;receipt:unknown}>('SELECT cutover_id,receipt FROM catalog.rockdev_projection_cutovers WHERE source_id=$1',[sourceId])).rows[0];
  }
  private async replay(client:PoolClient,snapshotId:string,sha256:string){
    const previous=(await client.query('SELECT sha256,receipt FROM catalog.rockdev_projection_snapshots WHERE snapshot_id=$1',[snapshotId])).rows[0];
    if(previous&&previous.sha256!==sha256)throw new ProjectionError('projection_idempotency_conflict');
    return previous?.receipt as unknown;
  }
  // One transaction swaps the complete closure. Omitted nodes are withdrawals;
  // shared parents/access survive while at least one eligible root needs them.
  private async apply(client:PoolClient,input:{contractVersion:1|2;sourceId:string;snapshotId:string;revision:number;sha256:string;previousSha256:string|null;
    payload:unknown;receipt:{receivedAt:string};nodes:ProjectionNodeV1[];cutoverId:string|null;skippedRevisions:number[]}){
    await client.query(`INSERT INTO catalog.rockdev_projection_snapshots(snapshot_id,source_id,revision,sha256,previous_sha256,payload,receipt,received_at,contract_version,transition_cutover_id,skipped_revisions)
      VALUES($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8,$9,$10,$11::bigint[])`,[input.snapshotId,input.sourceId,input.revision,input.sha256,input.previousSha256,JSON.stringify(input.payload),
      JSON.stringify(input.receipt),input.receipt.receivedAt,input.contractVersion,input.cutoverId,input.skippedRevisions]);
    await client.query('DELETE FROM catalog.rockdev_explorer_nodes WHERE source_id=$1',[input.sourceId]);
    await client.query(`INSERT INTO catalog.rockdev_explorer_nodes(source_id,id,parent_id,kind,name,root_ids,context,body,geometry,extent,snapshot_id)
      SELECT $1,(n->>'id')::uuid,(n->>'parentId')::uuid,n->>'kind',n->>'name',
        ARRAY(SELECT jsonb_array_elements_text(n->'rootIds'))::uuid[],(n->>'context')::boolean,n,
        CASE WHEN n->'geometry'<>'null'::jsonb THEN ST_SetSRID(ST_GeomFromGeoJSON((n->'geometry')::text),4326) END,
        CASE WHEN n->'extent'<>'null'::jsonb THEN ST_SetSRID(ST_GeomFromGeoJSON((n->'extent')::text),4326) END,$3
      FROM jsonb_array_elements($2::jsonb) n`,[input.sourceId,JSON.stringify(input.nodes),input.snapshotId]);
    await client.query(`INSERT INTO catalog.rockdev_projection_head(singleton,source_id,snapshot_id,revision,sha256,contract_version) VALUES(true,$1,$2,$3,$4,$5)
      ON CONFLICT(singleton) DO UPDATE SET snapshot_id=excluded.snapshot_id,revision=excluded.revision,sha256=excluded.sha256,contract_version=excluded.contract_version`,
      [input.sourceId,input.snapshotId,input.revision,input.sha256,input.contractVersion]);
    await client.query(`INSERT INTO audit.events(actor_service,action,target_type,target_id,detail) VALUES('rockdev.projection','rockdb.projection.received','rockdb.projection',$1,$2::jsonb)`,
      [input.snapshotId,JSON.stringify({sourceId:input.sourceId,contract:contracts[input.contractVersion],revision:input.revision,sha256:input.sha256,nodeCount:input.nodes.length,
        ...(input.cutoverId?{cutoverId:input.cutoverId,skippedRevisions:input.skippedRevisions}:{})})]);
  }
  async receive(raw:unknown){
    const payload=RockdevCatalogProjectionV1Schema.parse(raw),sha256=projectionDigest(payload);
    return this.locked(async client=>{
      const previous=await this.replay(client,payload.snapshotId,sha256);if(previous)return ProjectionReceiptV1Schema.parse(previous);
      if(await this.fence(client,payload.sourceId))throw new ProjectionError('projection_contract_fenced');
      const head=await this.head(client);
      if(head&&(head.source_id!==payload.sourceId||Number(head.revision)+1!==payload.revision||head.sha256!==payload.previousSha256)||!head&&payload.revision!==1)
        throw new ProjectionError('projection_predecessor_mismatch');
      const receipt=ProjectionReceiptV1Schema.parse({schemaVersion:1,contract:'rockdb.projection-receipt.v1',sourceId:payload.sourceId,
        snapshotId:payload.snapshotId,revision:payload.revision,sha256,receivedAt:new Date().toISOString(),nodeCount:payload.nodes.length});
      await this.apply(client,{...payload,contractVersion:1,sha256,payload,receipt,cutoverId:null,skippedRevisions:[]});
      return receipt;
    });
  }
  async receiveV2(raw:unknown){
    const payload=RockdevCatalogProjectionV2Schema.parse(raw),sha256=projectionDigest(payload);
    return this.locked(async client=>{
      const previous=await this.replay(client,payload.snapshotId,sha256);if(previous)return ProjectionReceiptV2Schema.parse(previous);
      const fence=await this.fence(client,payload.sourceId);
      if(!fence)throw new ProjectionError('projection_contract_not_accepted');
      const head=await this.head(client),t=payload.transition;
      if(head&&head.source_id!==payload.sourceId)throw new ProjectionError('projection_predecessor_mismatch');
      if(t){
        // The transition is the first v2 snapshot and must name this source's fence and confirmed head exactly.
        if(t.cutoverId!==fence.cutover_id)throw new ProjectionError('projection_cutover_mismatch');
        if(head?.contract_version===2||t.confirmedRevision!==(head?Number(head.revision):0)||t.confirmedSha256!==(head?.sha256??null)||payload.previousSha256!==(head?.sha256??null))
          throw new ProjectionError('projection_predecessor_mismatch');
      }else if(!head||head.contract_version!==2||Number(head.revision)+1!==payload.revision||head.sha256!==payload.previousSha256)
        throw new ProjectionError('projection_predecessor_mismatch');
      const skippedRevisions=t?.skippedRevisions??[];
      const receipt=ProjectionReceiptV2Schema.parse({schemaVersion:2,contract:'rockdb.projection-receipt.v2',sourceId:payload.sourceId,snapshotId:payload.snapshotId,
        revision:payload.revision,sha256,receivedAt:new Date().toISOString(),nodeCount:payload.nodes.length,skippedRevisions:skippedRevisions.length});
      await this.apply(client,{...payload,contractVersion:2,sha256,payload,receipt,cutoverId:t?.cutoverId??null,skippedRevisions});
      return receipt;
    });
  }
  async cutover(raw:unknown){
    const request=ProjectionCutoverRequestV1Schema.parse(raw);
    return this.locked(async client=>{
      const existing=(await client.query<{source_id:string;cutover_id:string;receipt:unknown}>('SELECT source_id,cutover_id,receipt FROM catalog.rockdev_projection_cutovers WHERE source_id=$1 OR cutover_id=$2',
        [request.sourceId,request.cutoverId])).rows;
      if(existing.length){
        const same=existing.find(r=>r.source_id===request.sourceId&&r.cutover_id===request.cutoverId);
        if(!same)throw new ProjectionError('projection_cutover_conflict');
        return ProjectionCutoverReceiptV1Schema.parse(same.receipt);
      }
      const current=await this.head(client);
      if(current&&current.source_id!==request.sourceId)throw new ProjectionError('projection_source_mismatch');
      const head=headView(current),fencedAt=new Date().toISOString(),receipt=ProjectionCutoverReceiptV1Schema.parse({schemaVersion:1,contract:'rockdb.projection-cutover-receipt.v1',
        sourceId:request.sourceId,cutoverId:request.cutoverId,acceptedContract:request.acceptedContract,fencedAt,head});
      await client.query(`INSERT INTO catalog.rockdev_projection_cutovers(source_id,cutover_id,accepted_contract_version,fenced_at,head_snapshot_id,head_revision,head_sha256,receipt)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb)`,[request.sourceId,request.cutoverId,2,fencedAt,head?.snapshotId??null,head?.revision??null,head?.sha256??null,JSON.stringify(receipt)]);
      await client.query(`INSERT INTO audit.events(actor_service,action,target_type,target_id,detail) VALUES('rockdev.projection','rockdb.projection.cutover','rockdb.projection-source',$1,$2::jsonb)`,
        [request.sourceId,JSON.stringify({cutoverId:request.cutoverId,acceptedContract:request.acceptedContract,fencedAt,head})]);
      return receipt;
    });
  }
  async status(raw:unknown){
    const {sourceId}=ProjectionStatusQuerySchema.parse(raw),client=await this.pool.connect();
    try{
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const fence=(await client.query<{cutover_id:string;receipt:{fencedAt:string}}>('SELECT cutover_id,receipt FROM catalog.rockdev_projection_cutovers WHERE source_id=$1',[sourceId])).rows[0];
      const head=(await client.query<Head>('SELECT * FROM catalog.rockdev_projection_head WHERE singleton AND source_id=$1',[sourceId])).rows[0];
      await client.query('COMMIT');
      return ProjectionStatusV1Schema.parse({schemaVersion:1,contract:'rockdb.projection-status.v1',sourceId,
        acceptedContract:fence?ROCKDEV_CATALOG_PROJECTION_V2:ROCKDEV_CATALOG_PROJECTION_V1,
        cutover:fence?{cutoverId:fence.cutover_id,fencedAt:fence.receipt.fencedAt}:null,head:headView(head)});
    }catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}finally{client.release();}
  }
}
