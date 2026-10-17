import {createHash} from 'node:crypto';
import {RockdevCatalogProjectionV1Schema,ProjectionReceiptV1Schema,canonicalFactsJson} from '@topomare/rockdb-contracts';
import type {DatabasePool} from './database.js';
export const projectionDigest=(value:unknown)=>createHash('sha256').update(canonicalFactsJson(value)).digest('hex');
export class ProjectionError extends Error {constructor(readonly code:string,readonly statusCode=409){super(code);}}
export class RockdevProjectionService {
  constructor(private readonly pool:DatabasePool){}
  async receive(raw:unknown){
    const payload=RockdevCatalogProjectionV1Schema.parse(raw),sha256=projectionDigest(payload),client=await this.pool.connect();
    try{
      await client.query('BEGIN');await client.query("SET LOCAL statement_timeout='30s'");
      await client.query("SELECT pg_advisory_xact_lock(hashtext('rockdb.automatic-rockdev-projection.v1'))");
      const previous=(await client.query('SELECT sha256,receipt FROM catalog.rockdev_projection_snapshots WHERE snapshot_id=$1',[payload.snapshotId])).rows[0];
      if(previous){if(previous.sha256!==sha256)throw new ProjectionError('projection_idempotency_conflict');await client.query('COMMIT');return ProjectionReceiptV1Schema.parse(previous.receipt);}
      const head=(await client.query('SELECT * FROM catalog.rockdev_projection_head WHERE singleton')).rows[0];
      if(head&&(head.source_id!==payload.sourceId||Number(head.revision)+1!==payload.revision||head.sha256!==payload.previousSha256)||!head&&payload.revision!==1)
        throw new ProjectionError('projection_predecessor_mismatch');
      const receivedAt=new Date().toISOString(),receipt=ProjectionReceiptV1Schema.parse({schemaVersion:1,contract:'rockdb.projection-receipt.v1',sourceId:payload.sourceId,
        snapshotId:payload.snapshotId,revision:payload.revision,sha256,receivedAt,nodeCount:payload.nodes.length});
      await client.query(`INSERT INTO catalog.rockdev_projection_snapshots(snapshot_id,source_id,revision,sha256,previous_sha256,payload,receipt,received_at)
        VALUES($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8)`,[payload.snapshotId,payload.sourceId,payload.revision,sha256,payload.previousSha256,JSON.stringify(payload),JSON.stringify(receipt),receivedAt]);
      // One transaction swaps the complete closure. Omitted nodes are withdrawals;
      // shared parents/access survive while at least one eligible root needs them.
      await client.query('DELETE FROM catalog.rockdev_explorer_nodes WHERE source_id=$1',[payload.sourceId]);
      await client.query(`INSERT INTO catalog.rockdev_explorer_nodes(source_id,id,parent_id,kind,name,root_ids,context,body,geometry,extent,snapshot_id)
        SELECT $1,(n->>'id')::uuid,(n->>'parentId')::uuid,n->>'kind',n->>'name',
          ARRAY(SELECT jsonb_array_elements_text(n->'rootIds'))::uuid[],(n->>'context')::boolean,n,
          CASE WHEN n->'geometry'<>'null'::jsonb THEN ST_SetSRID(ST_GeomFromGeoJSON((n->'geometry')::text),4326) END,
          CASE WHEN n->'extent'<>'null'::jsonb THEN ST_SetSRID(ST_GeomFromGeoJSON((n->'extent')::text),4326) END,$3
        FROM jsonb_array_elements($2::jsonb) n`,[payload.sourceId,JSON.stringify(payload.nodes),payload.snapshotId]);
      await client.query(`INSERT INTO catalog.rockdev_projection_head(singleton,source_id,snapshot_id,revision,sha256) VALUES(true,$1,$2,$3,$4)
        ON CONFLICT(singleton) DO UPDATE SET snapshot_id=excluded.snapshot_id,revision=excluded.revision,sha256=excluded.sha256`,[payload.sourceId,payload.snapshotId,payload.revision,sha256]);
      await client.query(`INSERT INTO audit.events(actor_service,action,target_type,target_id,detail) VALUES('rockdev.projection','rockdb.projection.received','rockdb.projection',$1,$2::jsonb)`,
        [payload.snapshotId,JSON.stringify({sourceId:payload.sourceId,revision:payload.revision,sha256,nodeCount:payload.nodes.length})]);
      await client.query('COMMIT');return receipt;
    }catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}finally{client.release();}
  }
}
