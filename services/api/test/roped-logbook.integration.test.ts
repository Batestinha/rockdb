import {ownerFixture,fixtureRecord} from './owner-fixture.js';
import pg from 'pg';
import {createHash,randomUUID} from 'node:crypto';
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
  const owner=randomUUID(),route={...ropedCreationRecord(randomUUID(),'ROUTE','sector','Trad route'),revision:1,visibility:'PUBLIC' as const,grade:{system:'French',value:'6b'}},
    pitches=[0,1].map(i=>({...ropedCreationRecord(randomUUID(),'PITCH',route.id,'Pitch '+(i+1)),revision:1,visibility:'PUBLIC' as const}));
  route.route={...route.route!,pitchIds:pitches.map(p=>p.id),pitchSequenceComplete:true,statedPitchCount:2};
  const records=[fixtureRecord('sector','SECTOR'),route,...pitches],fixture=ownerFixture(records);
  const auth:CatalogAuthorization={actor:{topomareUserId:owner,displayName:'Roped fixture',credentialKind:'BROWSER_SESSION',providerDecisionId:randomUUID(),providerDecisionSha256:createHash('sha256').update(owner).digest('hex')},catalogVisibilities:['MEMBERS'],climbingCredential:'synthetic-roped-human'};
  const {client,hidden}=fixture;await fixture.cache(pool);
  const service=new LogbookService(pool,undefined,undefined,client),id=randomUUID();
  const request={version:0,entry:{climbId:route.id,kind:'ASCENT',style:'REDPOINT',completion:'PARTIAL',role:'ALTERNATING',climbedOn:'2026-11-01',pitches:[{pitchId:pitches[0]!.id,completed:true,role:'LEAD',style:'REDPOINT'}]}};
  expect(await service.putEntry(id,request,auth)).toMatchObject({id,completion:'PARTIAL',role:'ALTERNATING',version:1,pitches:request.entry.pitches});
  expect(await service.putEntry(id,request,auth)).toMatchObject({version:1});
  expect((await service.climbCommunity(route.id,auth,false)).grade).toMatchObject({official:'6b',displayed:'6b',voteCount:0});
  await expect(service.putEntry(randomUUID(),{...request,entry:{...request.entry,completion:'COMPLETE'}},auth)).rejects.toMatchObject({statusCode:400});
  fixture.historical.add(route.id);
  await expect(service.putEntry(randomUUID(),request,auth)).rejects.toMatchObject({statusCode:409});
  await expect(service.putEntry(id,{...request,version:1},auth)).rejects.toMatchObject({statusCode:409});
  expect(await service.putEntry(id,request,auth)).toMatchObject({version:1});
  expect((await service.listMine(auth,{climbId:route.id})).entries).toHaveLength(1);
  hidden.add(pitches[0]!.id);
  expect((await service.listMine(auth,{climbId:route.id})).entries[0]!.pitches).toEqual([]);
  expect((await pool.query('SELECT roped_log FROM community.logbook_entries WHERE id=$1',[id])).rows[0].roped_log.pitches).toHaveLength(1);
 });
});
