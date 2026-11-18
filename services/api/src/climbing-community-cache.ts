import type {PoolClient} from 'pg';
import type {ClimbingClient} from '@topomare/rockexplorer/climbing/client';
import {ClimbingReplicaSchema,type ClimbingReplica} from '@topomare/rockexplorer/climbing/replica';
import type {DatabasePool} from './database.js';
import {ProjectionError} from './rockdev-projection-service.js';
import {deliverOwnerVotes} from './owner-votes.js';

export async function requireClimbingCache(db:Pick<PoolClient,'query'>){
  if(!(await db.query(`SELECT ready AND refreshed_at>clock_timestamp()-interval '60 seconds' current
    FROM community.climbing_cache_state WHERE singleton`)).rows[0]?.current)
    throw new ProjectionError('climbing_community_cache_unavailable',503);
}
export async function climbingCanonical(db:Pick<PoolClient,'query'>,id:string){
  return (await db.query(`SELECT id FROM community.climbing_cache WHERE $1=ANY(aliases)
    UNION ALL SELECT id FROM community.climbing_cache WHERE id=$1 LIMIT 1`,[id])).rows[0]?.id as string|undefined;
}
export async function climbingKeys(db:Pick<PoolClient,'query'>,id:string){
  const row=(await db.query('SELECT aliases FROM community.climbing_cache WHERE id=$1',[id])).rows[0];
  return [...new Set<string>([id,...row?.aliases??[]])];
}
export async function applyCommunityReplica(c:PoolClient,after:string,raw:ClimbingReplica){
  const page=ClimbingReplicaSchema.parse(raw);
  if(page.consumer!=='rockdb-community'||BigInt(page.through)<BigInt(after)||page.hasMore&&page.through===after)
    throw Error('Invalid climbing community page');
  for(const entry of page.entries){
    const result=await c.query(`INSERT INTO community.climbing_cache(id,revision,available,aliases,kind,grade) VALUES($1,$2,$3,$4,$5,$6)
      ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,available=excluded.available,aliases=excluded.aliases,kind=excluded.kind,
        grade=excluded.grade,updated_at=clock_timestamp() WHERE community.climbing_cache.revision<excluded.revision RETURNING id`,
      [entry.id,entry.revision,entry.available,entry.aliases,entry.kind,entry.grade?JSON.stringify(entry.grade):null]);
    if(result.rowCount)await c.query(`INSERT INTO community.climbing_recompute_queue(id)
      SELECT $2 WHERE EXISTS(SELECT 1 FROM community.logbook_entries WHERE climb_id=ANY($1::text[]))
        OR EXISTS(SELECT 1 FROM community.grade_controls WHERE climb_id=ANY($1::text[]))
        OR EXISTS(SELECT 1 FROM community.displayed_grades WHERE climb_id=ANY($1::text[]))
      UNION SELECT climb_id FROM community.displayed_grades WHERE climb_id=ANY($1::text[])
      ON CONFLICT(id) DO NOTHING`,[[entry.id,...entry.aliases],entry.id]);
  }
  const updated=await c.query(`UPDATE community.climbing_cache_state SET through=$2,ready=NOT $3,
    refreshed_at=CASE WHEN NOT $3 THEN clock_timestamp() ELSE refreshed_at END WHERE singleton AND through=$1`,[after,page.through,page.hasMore]);
  if(updated.rowCount!==1)throw Error('Climbing community cursor changed');
}
export class ClimbingCommunityCache{
  constructor(private readonly pool:DatabasePool,private readonly client:ClimbingClient){}
  async poll(){const c=await this.pool.connect();try{
    await c.query('BEGIN');await c.query("SET LOCAL statement_timeout='30s'");
    if(!(await c.query("SELECT pg_try_advisory_xact_lock(hashtextextended('rockdb:climbing-cache',0)) locked")).rows[0].locked){await c.query('ROLLBACK');return false;}
    const state=(await c.query('SELECT through::text FROM community.climbing_cache_state WHERE singleton FOR UPDATE')).rows[0];
    const page=await this.client.replica('rockdb-community',{after:state.through,limit:100});
    await applyCommunityReplica(c,state.through,page);await c.query('COMMIT');
    const votesPending=await deliverOwnerVotes(c,this.client);return page.hasMore||votesPending;
  }catch(error){await c.query('ROLLBACK');throw error;}finally{c.release();}}
}
export function startClimbingCommunityCache(service:ClimbingCommunityCache,onError:(error:unknown)=>void){
  let stopped=false,timer:ReturnType<typeof setTimeout>|undefined,pending:Promise<void>|undefined;
  const run=async()=>{let more=false;try{more=await service.poll();}catch(error){onError(error);}
    if(!stopped){timer=setTimeout(()=>{pending=run();},more?100:5000);timer.unref();}};
  pending=run();return async()=>{stopped=true;if(timer)clearTimeout(timer);await pending;};
}
