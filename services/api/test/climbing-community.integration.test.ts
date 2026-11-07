import pg from 'pg';
import {randomUUID} from 'node:crypto';
import {afterAll,describe,it,expect,vi} from 'vitest';
import {ClimbingClient} from '@topomare/rockexplorer/climbing/client';
import {ClimbingRecordSchema} from '@topomare/rockexplorer/climbing/model';
import {ClimbingExplorerIndex} from '@topomare/rockexplorer/climbing/explorer';
import {applyCommunityReplica} from '../src/climbing-community-cache.js';
import {LogbookService} from '../src/logbook-service.js';
import type {CatalogAuthorization} from '../src/platform-authorization-provider.js';

const url=process.env.ROCKDB_CLIMBING_TEST_DATABASE_URL,suite=url?describe:describe.skip;
const pool=new pg.Pool({connectionString:url,options:'-c role=rockdb_api_write'});
afterAll(async()=>pool.end());
suite('community records use canonical climbing identities',()=>{
 it('retains alias entries and curator controls, forwards human credentials and rejects stale cache replay',async()=>{
  const id=randomUUID(),owner=randomUUID(),alias='saved-climb:'+randomUUID(),entryId=randomUUID();
  const auth:CatalogAuthorization={actor:{topomareUserId:owner,displayName:'Fixture climber',credentialKind:'BROWSER_SESSION',
    providerDecisionId:randomUUID(),providerDecisionSha256:'b'.repeat(64)},catalogVisibilities:['MEMBERS'],climbingCredential:'synthetic_human'};
  const record=ClimbingRecordSchema.parse({id,revision:1,kind:'PROBLEM',name:'Canonical climb',parentId:null,description:'',visibility:'MEMBERS',
    stage:'DEVELOPMENT_ADVANCED',generated:false,spatial:{point:null,footprint:null,precision:'UNKNOWN',horizontalUncertaintyMetres:null,evidenceIds:[]},
    sources:[],characteristics:[],media:[],establishment:[],grade:{system:'FONT',value:'6A'},sectorIds:[],sectorId:null,parkingId:null,segmentIds:[],line:null});
  let listed=true;
  const index=new ClimbingExplorerIndex([{record,updatedAt:'2026-11-05T00:00:00.000Z'}],new Map([[alias,id]]),'one');
  const fetcher=vi.fn<typeof fetch>().mockImplementation(async (raw,options)=>{
    expect(options?.headers).toMatchObject({'x-topomare-climbing-credential':auth.climbingCredential});
    const path=new URL(String(raw));let result:unknown;
    if(path.pathname.endsWith('/resolve'))result={revision:'one',items:JSON.parse(path.searchParams.get('ids')!).map((ref:string)=>({id:ref,record:listed?index.item(ref):null}))};
    else if(!listed)return new Response('{}',{status:404,headers:{'content-type':'application/json'}});
    else if(path.pathname.endsWith('/evidence'))result={id,revision:1,facts:[]};
    else result=index.item(path.searchParams.get('id')!);
    return new Response(JSON.stringify(result),{headers:{'content-type':'application/json'}});
  });
  const service=new LogbookService(pool,undefined,undefined,new ClimbingClient('https://core.test','x'.repeat(43),fetcher));
  await pool.query(`INSERT INTO community.logbook_entries(id,owner_id,climb_ref,climb_id,climb_name,kind,style,climbed_on,suggested_grade,visibility,payload_sha256)
    VALUES($1,$2,$3,$3,'Retained historical name','ASCENT','FLASH','2026-11-01','6B','MEMBERS',$4)`,[entryId,owner,alias,'a'.repeat(64)]);
  const control=randomUUID();await pool.query(`INSERT INTO community.grade_controls(id,climb_id,action,grade,actor_id,reason)
    VALUES($1,$2,'LOCK','6B',$3,'Retained curator decision')`,[control,alias,owner]);
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    const entry={id,revision:1,available:true,aliases:[id,alias],kind:record.kind,visibility:record.visibility,stage:record.stage,grade:record.grade};
    await applyCommunityReplica(client,'0',{consumer:'rockdb-community',through:'1',hasMore:false,entries:[entry]});
    await client.query('COMMIT');await service.recomputeDue();
    expect((await service.climbCommunity(alias,auth,true)).grade).toMatchObject({displayed:'6B',source:'LOCKED',official:'6A',voteCount:1});
    expect((await service.listMine(auth,{climbId:id})).entries[0]).toMatchObject({id:entryId,climbId:id,climbRef:alias,climbListed:true});
    const created=await service.putEntry(randomUUID(),{version:0,entry:{climbId:alias,kind:'ASCENT',style:'FLASH',climbedOn:'2026-11-02',suggestedGrade:'6B'}},auth);
    expect(created).toMatchObject({climbId:id,climbRef:alias});
    expect((await pool.query('SELECT climb_id FROM community.grade_controls WHERE id=$1',[control])).rows[0].climb_id).toBe(alias);
    listed=false;
    await expect(service.climbCommunity(id,auth,false)).rejects.toMatchObject({statusCode:404});
    expect((await service.listMine(auth,{})).entries.every(e=>!e.climbListed)).toBe(true);
    await client.query('BEGIN');
    await applyCommunityReplica(client,'1',{consumer:'rockdb-community',through:'2',hasMore:false,entries:[{...entry,revision:2,available:false}]});
    await applyCommunityReplica(client,'2',{consumer:'rockdb-community',through:'3',hasMore:false,entries:[entry]});
    await client.query('COMMIT');await service.recomputeDue();
    expect((await pool.query('SELECT revision,available FROM community.climbing_cache WHERE id=$1',[id])).rows[0]).toMatchObject({revision:'2',available:false});
    expect((await service.grade(id)).source).toBe('NONE');
  }finally{await client.query('ROLLBACK');client.release();}
 });
});
