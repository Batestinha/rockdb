import pg from 'pg';
import {randomUUID} from 'node:crypto';
import {afterAll,describe,it,expect} from 'vitest';
import {ClimbingClient} from '@topomare/rockexplorer/climbing/client';
import {ropedCreationRecord} from '@topomare/rockexplorer/climbing/roped-command';
import {ClimbingRecordSchema} from '@topomare/rockexplorer/climbing/model';
import {ClimbingExplorerIndex} from '@topomare/rockexplorer/climbing/explorer';
import {LogbookService} from '../src/logbook-service.js';
import type {CatalogAuthorization} from '../src/platform-authorization-provider.js';
const url=process.env.ROCKDB_CLIMBING_TEST_DATABASE_URL,pool=new pg.Pool({connectionString:url,options:'-c role=rockdb_api_write'});
afterAll(()=>pool.end());
describe.skipIf(!url)('roped community entries on PostgreSQL',()=>{
 it('retains partial ascents without whole-route votes, replays saves and conceals newly hidden pitches',async()=>{
  const owner=randomUUID(),route={...ropedCreationRecord(randomUUID(),'ROUTE','sector','Trad route'),revision:1,visibility:'MEMBERS' as const,grade:{system:'French',value:'6b/6b+'}},
    pitches=[0,1].map(i=>({...ropedCreationRecord(randomUUID(),'PITCH',route.id,'Pitch '+(i+1)),revision:1,visibility:'MEMBERS' as const}));
  route.route={...route.route!,pitchIds:pitches.map(p=>p.id),pitchSequenceComplete:true,statedPitchCount:2};
  const records=[route,...pitches],sector=ClimbingRecordSchema.parse({...route,roped:undefined,route:undefined,grade:null,id:'sector',kind:'SECTOR',parentId:null}),index=new ClimbingExplorerIndex([sector,...records].map(record=>({record,updatedAt:new Date().toISOString()})),new Map(),'roped');
  const auth:CatalogAuthorization={actor:{topomareUserId:owner,displayName:'Roped fixture',credentialKind:'BROWSER_SESSION',providerDecisionId:randomUUID(),providerDecisionSha256:'c'.repeat(64)},catalogVisibilities:['MEMBERS'],climbingCredential:'synthetic-roped-human'};
  const hidden=new Set<string>();
  const client=new ClimbingClient('https://core.test','x'.repeat(43),async(raw,options)=>{
   expect(options?.headers).toMatchObject({'x-topomare-climbing-credential':auth.climbingCredential});
   const path=new URL(String(raw));let result:unknown;
   if(path.pathname.endsWith('/resolve'))result={revision:'roped',items:JSON.parse(path.searchParams.get('ids')!).map((id:string)=>({id,record:hidden.has(id)?null:index.item(id)}))};
   else if(path.pathname.endsWith('/evidence'))result={id:route.id,revision:1,facts:[]};
   else result=index.item(path.searchParams.get('id')!);
   return new Response(JSON.stringify(result),{headers:{'content-type':'application/json'}});
  });
  for(const r of records)await pool.query(`INSERT INTO community.climbing_cache(id,revision,available,aliases,kind,grade) VALUES($1,1,true,$2,$3,$4)`,[r.id,[r.id],r.kind,JSON.stringify(r.grade)]);
  await pool.query('UPDATE community.climbing_cache_state SET ready=true,refreshed_at=clock_timestamp() WHERE singleton');
  const service=new LogbookService(pool,undefined,undefined,client),id=randomUUID();
  const request={version:0,entry:{climbId:route.id,kind:'ASCENT',style:'REDPOINT',completion:'PARTIAL',role:'ALTERNATING',climbedOn:'2026-11-01',pitches:[{pitchId:pitches[0]!.id,completed:true,role:'LEAD',style:'REDPOINT'}]}};
  expect(await service.putEntry(id,request,auth)).toMatchObject({id,completion:'PARTIAL',role:'ALTERNATING',version:1,pitches:request.entry.pitches});
  expect(await service.putEntry(id,request,auth)).toMatchObject({version:1});
  expect((await service.climbCommunity(route.id,auth,false)).grade).toMatchObject({official:'6b/6b+',displayed:'6b/6b+',voteCount:0});
  await expect(service.putEntry(randomUUID(),{...request,entry:{...request.entry,completion:'COMPLETE'}},auth)).rejects.toMatchObject({statusCode:400});
  hidden.add(pitches[0]!.id);
  expect((await service.listMine(auth,{climbId:route.id})).entries[0]!.pitches).toEqual([]);
  expect((await pool.query('SELECT roped_log FROM community.logbook_entries WHERE id=$1',[id])).rows[0].roped_log.pitches).toHaveLength(1);
 });
});
