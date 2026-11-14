import pg from 'pg';
import {createHash,randomUUID} from 'node:crypto';
import {afterAll,describe,expect,it,vi} from 'vitest';
import {LogbookService} from '../src/logbook-service.js';
import {ExplorerService} from '../src/explorer-service.js';
import {CommunityEventsService,appendCommunityEvent,lockCommunityEvents,retainCommunityEvents} from '../src/community-events.js';
import {communityQuality,recomputeQuality} from '../src/community-quality.js';
import {applyCommunityReplica} from '../src/climbing-community-cache.js';
import type {CatalogAuthorization} from '../src/platform-authorization-provider.js';

const url=process.env.ROCKDB_QUALITY_TEST_DATABASE_URL,suite=url?describe:describe.skip;
const pool=new pg.Pool({connectionString:url}),writer=new pg.Pool({connectionString:url,options:'-c role=rockdb_api_write'});
const records=new Map<string,any>();
const auth=():CatalogAuthorization=>({actor:{topomareUserId:randomUUID(),displayName:'Fixture climber',credentialKind:'BEARER',
  providerDecisionId:randomUUID(),providerDecisionSha256:createHash('sha256').update(randomUUID()).digest('hex')},catalogVisibilities:['PUBLIC','MEMBERS']});
const logbook=new LogbookService(writer),events=new CommunityEventsService(writer,logbook);
const climb=()=>{const id=randomUUID();records.set(id,{id,kind:'PROBLEM',name:'Quality fixture',revision:1,path:[],details:{gradeValue:'6A',gradeSystem:'FONT',
  characteristics:[{key:'QUALITY',valueSchemaVersion:1,value:{stars:3}}]},provenance:{sources:['fixture-guide']}});return id;};
vi.spyOn(ExplorerService.prototype,'detail').mockImplementation(async id=>{const item=records.get(id);if(!item)throw Object.assign(new Error('unavailable'),{statusCode:404});return item;});
vi.spyOn(ExplorerService.prototype,'resolveVisibleDetails').mockImplementation(async ids=>new Map(ids.flatMap(id=>records.has(id)?[[id,{canonical:id,grade:'6A',gradeSystem:'FONT',kind:'PROBLEM'}] as const]:[])));
const body=(id:string,stars:number|null,extra:Record<string,unknown>={})=>({version:0,entry:{climbId:id,kind:'ASCENT',style:'FLASH',climbedOn:'2026-01-01',stars,...extra}});
const transaction=async(fn:(c:pg.PoolClient)=>Promise<unknown>)=>{const c=await writer.connect();try{await c.query('BEGIN');await lockCommunityEvents(c);const result=await fn(c);await c.query('COMMIT');return result;}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}};
const head=async()=>String((await pool.query('SELECT through FROM community.event_clock WHERE singleton')).rows[0].through);
afterAll(async()=>{vi.restoreAllMocks();await writer.end();await pool.end();});

suite('quality and the transactional consumer interface',()=>{
  it('counts one rating per climber, preserves zero and ignores unrated repeats',async()=>{
    const id=climb(),a=auth(),entryId=randomUUID(),first=body(id,0);
    await logbook.putEntry(entryId,first,a);const once=await head();
    await logbook.putEntry(entryId,first,a);expect(await head()).toBe(once);
    await logbook.putEntry(randomUUID(),body(id,null,{climbedOn:'2026-01-02',style:'REPEAT'}),a);
    expect(await communityQuality(writer,id)).toMatchObject({voteCount:1,mean:null,distribution:null});
    for(const stars of [3,2,1,3])await logbook.putEntry(randomUUID(),body(id,stars),auth());
    expect(await communityQuality(writer,id)).toMatchObject({voteCount:5,mean:1.8,distribution:{'0':1,'1':1,'2':1,'3':2}});
    const state=await logbook.communityState(id,a);
    expect(state.authoredQuality).toMatchObject({value:{stars:3}});expect(state.authoredQuality?.value).not.toHaveProperty('outOf');
    const before=await head();await transaction(c=>logbook.recompute(c,id));expect(await head()).toBe(before);
  });
  it('separates private grade consent and never resurrects older ratings after withdrawal',async()=>{
    const id=climb(),a=auth();await logbook.putEntry(randomUUID(),body(id,3),a);
    const entryId=randomUUID(),privateBody=body(id,0,{climbedOn:'2026-01-03',visibility:'PRIVATE',countPrivateVote:true});
    await logbook.putEntry(entryId,privateBody,a);
    expect((await communityQuality(writer,id)).voteCount).toBe(0);
    await logbook.putEntry(entryId,{version:1,entry:{...privateBody.entry,countPrivateQualityVote:true}},a);
    expect((await communityQuality(writer,id)).voteCount).toBe(1);
    await logbook.putEntry(entryId,{version:2,entry:{...privateBody.entry,stars:null}},a);
    expect((await communityQuality(writer,id)).voteCount).toBe(0);
    await logbook.deleteEntry(entryId,a);expect((await communityQuality(writer,id)).voteCount).toBe(0);
  });
  it('does not count partial routes and deduplicates opinions after a canonical merge',async()=>{
    const one=climb(),two=climb(),merged=climb(),a=auth();
    await logbook.putEntry(randomUUID(),body(one,1),a);
    await logbook.putEntry(randomUUID(),body(two,3,{climbedOn:'2026-01-04'}),a);
    await transaction(c=>recomputeQuality(c,merged,[one,two]));expect((await communityQuality(writer,merged)).voteCount).toBe(1);
    expect((await pool.query('SELECT mean FROM community.quality_summaries WHERE climb_id=$1',[merged])).rows[0].mean).toBe(3);
    const route=climb();records.get(route).kind='ROUTE';records.get(route).details={gradeValue:'6a',gradeSystem:'FRENCH'};
    await logbook.putEntry(randomUUID(),body(route,3,{completion:'PARTIAL'}),auth());
    expect((await communityQuality(writer,route)).voteCount).toBe(0);
  });
  it('deleting an older rating on the same day does not withdraw a newer opinion',async()=>{
    const id=climb(),a=auth(),old=randomUUID();
    await logbook.putEntry(old,body(id,1),a);await logbook.putEntry(randomUUID(),body(id,3),a);
    await logbook.deleteEntry(old,a);
    expect((await pool.query('SELECT mean,vote_count FROM community.quality_summaries WHERE climb_id=$1',[id])).rows[0]).toEqual({mean:3,vote_count:1});
    expect((await pool.query('SELECT stars,withdrawn FROM community.quality_opinions WHERE entry_id=$1',[old])).rows[0]).toEqual({stars:null,withdrawn:true});
  });
  it('commits events atomically and never advances a cursor past an uncommitted writer',async()=>{
    const before=await head(),a=await writer.connect(),b=await writer.connect(),id=climb();
    try{
      await a.query('BEGIN');await appendCommunityEvent(a,{type:'climb.quality.changed',subjectId:id,climbId:id,revision:1});
      expect(await head()).toBe(before);
      await b.query('BEGIN');let acquired=false;
      const waiting=lockCommunityEvents(b).then(()=>{acquired=true;});
      await new Promise(resolve=>setTimeout(resolve,40));expect(acquired).toBe(false);
      await a.query('ROLLBACK');await waiting;
      await appendCommunityEvent(b,{type:'climb.quality.changed',subjectId:id,climbId:id,revision:2});await b.query('COMMIT');
      expect(BigInt(await head())).toBe(BigInt(before)+1n);
      expect((await pool.query('SELECT revision::text FROM community.outbox WHERE sequence>$1',[before])).rows).toEqual([{revision:'2'}]);
    }finally{await a.query('ROLLBACK');await b.query('ROLLBACK');a.release();b.release();}
  });
  it('rolls the entry, opinion and event back together when recomputation fails',async()=>{
    const id=climb(),entryId=randomUUID(),before=await head();
    const failure=vi.spyOn(logbook,'recompute').mockRejectedValueOnce(new Error('Synthetic recomputation failure'));
    try{await expect(logbook.putEntry(entryId,body(id,3),auth())).rejects.toThrow('Synthetic recomputation failure');}
    finally{failure.mockRestore();}
    expect(await head()).toBe(before);
    expect((await pool.query('SELECT 1 FROM community.logbook_entries WHERE id=$1',[entryId])).rowCount).toBe(0);
    expect((await pool.query('SELECT 1 FROM community.quality_opinions WHERE entry_id=$1',[entryId])).rowCount).toBe(0);
  });
  it('replays changes made while a caller pages its baseline snapshot',async()=>{
    const a=auth(),id=climb(),entryId=randomUUID();
    await logbook.putEntry(entryId,body(id,1),a);
    const baseline=await events.snapshot({kind:'LOGBOOK',limit:1},a);
    expect(baseline.items).toEqual([expect.objectContaining({id:entryId,stars:1})]);
    await logbook.deleteEntry(entryId,a);
    const added=randomUUID();await logbook.putEntry(added,body(id,3),a);
    await events.bootstrap('snapshot-race',{through:baseline.through},a);
    const replay=await events.changes({consumer:'snapshot-race'},a);
    expect(replay.events).toEqual(expect.arrayContaining([
      expect.objectContaining({type:'logbook.entry.deleted',subjectId:entryId}),
      expect.objectContaining({type:'logbook.entry.created',subjectId:added}),
    ]));
    expect((await events.snapshot({kind:'LOGBOOK',through:baseline.through},a)).items)
      .toEqual([expect.objectContaining({id:added,stars:3})]);
  });
  it('retries with stable event IDs, keeps checkpoints independent, and restricts personal events to their owner',async()=>{
    const id=climb(),a=auth(),other=auth(),from=await head();
    for(const who of [a,other])await events.bootstrap('test',{through:from},who);
    await events.bootstrap('second',{through:from},a);
    const entryId=randomUUID();await logbook.putEntry(entryId,body(id,2,{visibility:'PRIVATE'}),a);
    expect(await logbook.getOwnEntry(entryId,a)).toMatchObject({id:entryId,stars:2});
    await expect(logbook.getOwnEntry(entryId,other)).rejects.toMatchObject({statusCode:404});
    const first=await events.changes({consumer:'test'},a),again=await events.changes({consumer:'test'},a);
    expect(first.events.map(e=>e.sequence)).toEqual([...first.events].sort((x,y)=>BigInt(x.sequence)<BigInt(y.sequence)?-1:1).map(e=>e.sequence));
    expect(again.events.map(e=>e.id)).toEqual(first.events.map(e=>e.id));
    expect(first.events.some(e=>e.subjectId===entryId&&e.type==='logbook.entry.created')).toBe(true);
    expect((await events.changes({consumer:'test'},other)).events.some(e=>e.subjectId===entryId)).toBe(false);
    await events.acknowledge('test',{through:first.through},a);
    expect((await events.changes({consumer:'test'},a)).events).toEqual([]);
    expect((await events.changes({consumer:'second'},a)).events.map(e=>e.id)).toEqual(first.events.map(e=>e.id));
    await expect(events.acknowledge('second',{through:String(BigInt(await head())+1n)},a)).rejects.toMatchObject({statusCode:400});
    await logbook.deleteEntry(entryId,a);
    await expect(logbook.getOwnEntry(entryId,a)).rejects.toMatchObject({statusCode:404});
    expect((await events.changes({consumer:'test'},a)).events).toEqual(expect.arrayContaining([expect.objectContaining({type:'logbook.entry.deleted',subjectId:entryId,revision:'2'})]));
    expect((await events.snapshot({kind:'LOGBOOK'},a)).items).toEqual([]);
  });
  it('retains owner provenance in the V2 cache and does not emit duplicate source events',async()=>{
    const id=climb(),after=String((await pool.query('SELECT through FROM community.climbing_cache_state WHERE singleton')).rows[0].through);
    const entry={id,revision:3,available:true,aliases:['old:'+id],kind:'PROBLEM' as const,visibility:'PUBLIC' as const,stage:'DEVELOPMENT_ADVANCED' as const,
      grade:{system:'FONT',value:'7B'},quality:{stars:3},sources:[{sourceId:'guide',subjectId:'page'}]};
    const through=String(BigInt(after)+1n);
    await transaction(c=>applyCommunityReplica(c,after,{schemaVersion:2,consumer:'rockdb-community',through,hasMore:false,entries:[entry]}));
    const before=await head();
    await transaction(c=>applyCommunityReplica(c,through,{schemaVersion:2,consumer:'rockdb-community',through,hasMore:false,entries:[entry]}));
    expect(await head()).toBe(before);
    expect((await pool.query('SELECT quality,quality_sources FROM community.climbing_cache WHERE id=$1',[id])).rows[0])
      .toEqual({quality:{stars:3},quality_sources:[{sourceId:'guide',subjectId:'page'}]});
  });
  it('invalidates unavailable climb caches without exposing their IDs and forces resnapshot after expiry',async()=>{
    const a=auth(),id=climb(),from=await head();await events.bootstrap('retention',{through:from},a);
    await transaction(c=>appendCommunityEvent(c,{type:'climb.source.changed',subjectId:id,climbId:id,revision:1}));records.delete(id);
    const page=await events.changes({consumer:'retention'},a);
    expect(page.invalidateClimbs).toBe(true);expect(JSON.stringify(page)).not.toContain(id);
    await pool.query("UPDATE community.outbox SET occurred_at=clock_timestamp()-interval '31 days'");
    await transaction(retainCommunityEvents);
    expect((await pool.query('SELECT floor::text FROM community.event_clock WHERE singleton')).rows[0].floor).toBe(await head());
    await expect(events.changes({consumer:'retention'},a)).rejects.toMatchObject({statusCode:410});
    const snap=await events.snapshot({kind:'LOGBOOK'},a);await events.bootstrap('retention',{through:snap.through},a);
    expect((await events.changes({consumer:'retention'},a)).events).toEqual([]);
  });
});
