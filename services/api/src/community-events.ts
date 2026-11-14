import {randomUUID} from 'node:crypto';
import type {PoolClient} from 'pg';
import {CommunityChangesRequestSchema,CommunityChangesSchema,CommunityConsumerNameSchema,CommunityCursorSchema,CommunityCheckpointSchema,
  CommunitySnapshotRequestSchema,type CommunityEvent} from '@topomare/rockdb-contracts';
import type {DatabasePool} from './database.js';
import type {CatalogAuthorization} from './platform-authorization-provider.js';
import type {LogbookService} from './logbook-service.js';
import {ProjectionError} from './rockdev-projection-service.js';

type Db=Pick<PoolClient,'query'>;
/** Take this before any community write locks. Held until commit, without a
 * lock-only UPDATE or sequence allocation that could escape a rollback. */
export async function lockCommunityEvents(db:Db){
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdb:community-events',0))");
}
export async function appendCommunityEvent(db:Db,event:{type:CommunityEvent['type'];subjectId:string;climbId:string;
  revision:string|number;ownerId?:string;climbedOn?:string|Date}){
  await lockCommunityEvents(db);
  const {through}=(await db.query('UPDATE community.event_clock SET through=through+1 WHERE singleton RETURNING through::text')).rows[0];
  await db.query(`INSERT INTO community.outbox(sequence,id,type,subject_id,climb_id,revision,owner_id,climbed_on)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,[through,randomUUID(),event.type,event.subjectId,event.climbId,event.revision,event.ownerId??null,event.climbedOn??null]);
}
export async function retainCommunityEvents(db:Db){
  await lockCommunityEvents(db);
  const rows=(await db.query(`SELECT sequence::text,occurred_at<clock_timestamp()-interval '30 days' expired
    FROM community.outbox o ORDER BY o.sequence LIMIT 1000`)).rows;
  let through:string|undefined;
  for(const row of rows){if(!row.expired)break;through=row.sequence;}
  if(through!==undefined){
    await db.query('DELETE FROM community.outbox WHERE sequence<=$1::bigint',[through]);
    await db.query('UPDATE community.event_clock SET floor=$1 WHERE singleton',[through]);
  }
  await db.query("DELETE FROM community.event_consumers WHERE updated_at<clock_timestamp()-interval '90 days'");
}

/** Authenticated invalidations plus current-state reads. No voter identities,
 * notes, videos or historical rating payloads are copied into the outbox. */
export class CommunityEventsService{
  constructor(private readonly pool:DatabasePool,private readonly logbook:LogbookService){}
  private async cursor(raw:string|undefined){
    const state=(await this.pool.query('SELECT through::text,floor::text FROM community.event_clock WHERE singleton')).rows[0];
    const cursor=raw===undefined?state.through:CommunityCursorSchema.parse(raw);
    if(BigInt(cursor)<BigInt(state.floor))throw new ProjectionError('community_resync_required',410);
    if(BigInt(cursor)>BigInt(state.through))throw new ProjectionError('community_cursor_ahead',400);
    return {cursor,through:state.through as string};
  }
  async bootstrap(name:string,raw:unknown,auth:CatalogAuthorization){
    const consumer=CommunityConsumerNameSchema.parse(name),{through}=CommunityCheckpointSchema.parse(raw);
    await this.cursor(through);
    const c=await this.pool.connect();
    try{
      await c.query('BEGIN');await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,7340))',[auth.actor.topomareUserId]);
      const exists=(await c.query('SELECT 1 FROM community.event_consumers WHERE owner_id=$1 AND name=$2',[auth.actor.topomareUserId,consumer])).rowCount;
      if(!exists&&Number((await c.query('SELECT count(*) n FROM community.event_consumers WHERE owner_id=$1',[auth.actor.topomareUserId])).rows[0].n)>=100)
        throw new ProjectionError('too_many_community_consumers',409);
      await c.query(`INSERT INTO community.event_consumers(owner_id,name,acknowledged,offered) VALUES($1,$2,$3,$3)
        ON CONFLICT(owner_id,name) DO UPDATE SET acknowledged=excluded.acknowledged,offered=excluded.offered,updated_at=clock_timestamp()`,
        [auth.actor.topomareUserId,consumer,through]);
      await c.query('COMMIT');return {consumer,through};
    }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
  }
  async acknowledge(name:string,raw:unknown,auth:CatalogAuthorization){
    const consumer=CommunityConsumerNameSchema.parse(name),{through}=CommunityCheckpointSchema.parse(raw);
    await this.cursor(through);
    const result=await this.pool.query(`UPDATE community.event_consumers SET acknowledged=greatest(acknowledged,$3::bigint),updated_at=clock_timestamp()
      WHERE owner_id=$1 AND name=$2 AND offered>=$3::bigint RETURNING acknowledged::text`,[auth.actor.topomareUserId,consumer,through]);
    if(!result.rowCount)throw new ProjectionError('community_checkpoint_unoffered',409);
    return {consumer,through:result.rows[0].acknowledged as string};
  }
  async changes(raw:unknown,auth:CatalogAuthorization){
    const q=CommunityChangesRequestSchema.parse(raw),owner=auth.actor.topomareUserId;
    const consumer=(await this.pool.query('SELECT acknowledged::text FROM community.event_consumers WHERE owner_id=$1 AND name=$2',[owner,q.consumer])).rows[0];
    if(!consumer)throw new ProjectionError('community_consumer_bootstrap_required',409);
    const {cursor,through:head}=await this.cursor(q.after??consumer.acknowledged);
    const rows=(await this.pool.query(`SELECT id,sequence::text,revision::text,type,subject_id,climb_id,owner_id,climbed_on,occurred_at FROM community.outbox o
      WHERE sequence>$1::bigint AND sequence<=$2::bigint AND (owner_id IS NULL OR owner_id=$3)
      ORDER BY o.sequence LIMIT $4`,[cursor,head,owner,q.limit])).rows;
    const visible=await this.logbook.visibleCommunityClimbs([...new Set(rows.filter(r=>r.owner_id===null).map(r=>r.climb_id as string))],auth);
    let invalidateClimbs=false;
    const events=rows.flatMap(row=>{
      if(row.owner_id===null&&!visible.has(row.climb_id)){invalidateClimbs=true;return [];}
      return [{schemaVersion:1 as const,id:row.id,sequence:row.sequence,type:row.type,subjectId:row.subject_id,climbId:row.climb_id,
        revision:row.revision,occurredAt:new Date(row.occurred_at).toISOString(),
        climbedOn:row.climbed_on?new Date(row.climbed_on).toISOString().slice(0,10):null}];
    });
    const through=rows.length===q.limit?rows.at(-1)!.sequence:head;
    // Only the returned page can be acknowledged; retries return the same IDs.
    await this.pool.query(`UPDATE community.event_consumers SET offered=greatest(offered,$3::bigint)
      WHERE owner_id=$1 AND name=$2 AND offered<$3::bigint`,[owner,q.consumer,through]);
    // Retention racing the page must force a resnapshot, not silently skip it.
    await this.cursor(cursor);
    return CommunityChangesSchema.parse({schemaVersion:1,events,through,hasMore:BigInt(through)<BigInt(head),invalidateClimbs});
  }
  async snapshot(raw:unknown,auth:CatalogAuthorization){
    const q=CommunitySnapshotRequestSchema.parse(raw),{cursor:through}=await this.cursor(q.through);
    const ids=q.kind==='LOGBOOK'?(await this.pool.query(`SELECT id::text FROM community.logbook_entries
      WHERE owner_id=$1 AND deleted_at IS NULL AND id::text>$2 ORDER BY id::text LIMIT $3`,[auth.actor.topomareUserId,q.after,q.limit])).rows:
      (await this.pool.query(`SELECT id FROM community.climbing_cache WHERE available AND kind IN('PROBLEM','ROUTE','PITCH')
        AND id COLLATE "C">$1 ORDER BY id COLLATE "C" LIMIT $2`,[q.after,q.limit])).rows;
    const keys=ids.map(r=>r.id as string),visible=q.kind==='CLIMBS'?await this.logbook.visibleCommunityClimbs(keys,auth):null;
    const items:unknown[]=q.kind==='LOGBOOK'?await this.logbook.ownCommunityEntries(keys,auth):[];
    let bytes=0;
    if(q.kind==='CLIMBS')for(const id of keys){
      if(!visible!.has(id))continue;
      const item=await this.logbook.communityState(id,auth);bytes+=Buffer.byteLength(JSON.stringify(item));
      if(bytes>8*1024*1024)throw new ProjectionError('community_snapshot_page_too_large',413);
      items.push(item);
    }
    await this.cursor(through);
    return {schemaVersion:1,kind:q.kind,through,items,next:ids.length===q.limit?ids.at(-1)!.id:null};
  }
}
