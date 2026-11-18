import pg from 'pg';
import {randomUUID} from 'node:crypto';
import {afterAll,describe,it,expect} from 'vitest';
import {enqueueOwnerVotes,deliverOwnerVotes} from '../src/owner-votes.js';
import {CommunityVoteEventV1Schema} from '@topomare/rockexplorer/climbing/ratings';

const url=process.env.ROCKDB_CLIMBING_TEST_DATABASE_URL,pool=new pg.Pool({connectionString:url,options:'-c role=rockdb_api_write'});
afterAll(()=>pool.end());
describe.skipIf(!url)('private logbooks produce minimal owner votes',()=>{
  it('selects the latest eligible ascent independently per field, withdraws consent, and rebinds aliases without double votes',async()=>{
    const voter=randomUUID(),climb=randomUUID(),alias='saved:'+randomUUID();
    const entry=async(day:string,grade:string|null,stars:number|null,extra:{kind?:string;visibility?:string;consent?:boolean;completion?:string}={})=>{
      const id=randomUUID();await pool.query(`INSERT INTO community.logbook_entries(id,owner_id,climb_ref,climb_id,climb_name,kind,style,climbed_on,
        suggested_grade,stars,visibility,count_private_vote,roped_log,payload_sha256)
        VALUES($1,$2,$3,$3,'Private notes must not leave RockDB',$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [id,voter,alias,extra.kind??'ASCENT',extra.kind==='ATTEMPT'?null:'REDPOINT',day,grade,stars,extra.visibility??'MEMBERS',extra.consent??false,
          JSON.stringify({completion:extra.completion??'COMPLETE',role:null,pitches:[]}),'a'.repeat(64)]);return id;
    };
    const events=async()=> (await pool.query('SELECT payload FROM community.owner_vote_outbox WHERE payload->>\'climbId\'=$1 ORDER BY revision',[climb])).rows.map(r=>CommunityVoteEventV1Schema.parse(r.payload));
    await entry('2026-11-01','6a',0);
    await entry('2026-11-02','6b',null);
    await entry('2026-11-03',null,3);
    await entry('2026-11-04','8a',2,{visibility:'PRIVATE'});
    await entry('2026-11-05','8b',2,{completion:'PARTIAL'});
    await entry('2026-11-06',null,null,{kind:'ATTEMPT'});
    await enqueueOwnerVotes(pool,climb,[climb,alias],'FRENCH');
    expect(await events()).toHaveLength(1);
    expect((await events())[0]).toMatchObject({voterId:voter,grade:'6b',quality:3,operation:'UPSERT'});
    expect(Object.keys((await events())[0]!)).toEqual(expect.arrayContaining(['contract','eventId','climbId','voterId','revision','operation','eligibleCompletedAscent','consented','scale','grade','quality']));
    await enqueueOwnerVotes(pool,climb,[alias,climb],'FRENCH');expect(await events()).toHaveLength(1);
    const consented=await entry('2026-11-07','6c',1,{visibility:'PRIVATE',consent:true});
    await enqueueOwnerVotes(pool,climb,[climb,alias],'FRENCH');expect((await events()).at(-1)).toMatchObject({grade:'6c',quality:1});
    await pool.query('UPDATE community.logbook_entries SET count_private_vote=false WHERE id=$1',[consented]);
    await enqueueOwnerVotes(pool,climb,[climb,alias],'FRENCH');expect((await events()).at(-1)).toMatchObject({grade:'6b',quality:3});
    const before=(await events()).at(-1)!.revision;
    await enqueueOwnerVotes(pool,climb,[climb,alias,'merged-alias'],'FRENCH');
    expect((await events()).at(-1)!.revision).toBeGreaterThan(before);
    await pool.query("UPDATE community.logbook_entries SET deleted_at=clock_timestamp(),quarantine_after=clock_timestamp()+interval '30 days' WHERE owner_id=$1",[voter]);
    await enqueueOwnerVotes(pool,climb,[climb,alias,'merged-alias'],'FRENCH');
    expect((await events()).at(-1)).toMatchObject({operation:'WITHDRAW',grade:null,quality:null,consented:false,eligibleCompletedAscent:false});
    const seen:string[]=[],client={communityVote:async(raw:unknown)=>{const e=CommunityVoteEventV1Schema.parse(raw);seen.push(e.eventId);
      return {contract:'rocksuite.community-vote-receipt.v1' as const,eventId:e.eventId,climbId:e.climbId,revision:1,replayed:false};}};
    await expect(deliverOwnerVotes(pool,{communityVote:async()=>{throw Error('connection lost');}})).rejects.toThrow('connection lost');
    expect((await pool.query('SELECT count(*)::int n FROM community.owner_vote_outbox WHERE delivered_at IS NULL AND payload->>\'climbId\'=$1',[climb])).rows[0].n).toBe((await events()).length);
    await deliverOwnerVotes(pool,client);const delivered=seen.length;await deliverOwnerVotes(pool,client);expect(seen).toHaveLength(delivered);
    const event=(await events())[0]!;
    await expect(pool.query('UPDATE community.owner_vote_outbox SET payload=\'{}\' WHERE event_id=$1',[event.eventId])).rejects.toThrow();
  });
});
