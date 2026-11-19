import {randomUUID} from 'node:crypto';
import {describe,it,expect,vi} from 'vitest';
import {facilityCreationRecord} from '@topomare/rockexplorer/climbing/facility-command';
import {emptyFacility,facilityAliases} from '@topomare/rockexplorer/climbing/facility';
import {createServer} from '../src/server.js';
import {ClimbingSourceTransport} from '../src/climbing-source-transport.js';
import type {DatabasePool} from '../src/database.js';

/** One checked reading of a public gym, as Rockingest delivers it (rocksuite.facility-contribution.v1). */
function contribution(){
  const {id:_id,revision:_revision,...base}=facilityCreationRecord('fixture','Climb Hub Lisboa');
  const fields={...base,spatial:{point:{type:'Point' as const,coordinates:[-9.1393,38.7223] as [number,number]},footprint:null,precision:'APPROXIMATE' as const,
    horizontalUncertaintyMetres:30,evidenceIds:['reading-map']},
    facility:{...emptyFacility(),status:'OPEN' as const,access:'PUBLIC' as const,verifiedAt:'2026-11-19T10:00:00Z',
      references:[{url:'https://climbhub.example.pt/',checkedAt:'2026-11-19T10:00:00Z',note:'Operator site'}],
      externalIds:[{source:'OPERATOR' as const,id:'climbhub.example.pt'}]}};
  return {schemaVersion:1,contract:'rocksuite.facility-contribution.v1',idempotencyKey:randomUUID(),facilityId:randomUUID(),revision:1,
    revisionId:randomUUID(),previousRevisionId:null,operation:'UPSERT',
    assembly:{id:randomUUID(),recipe:'facility-reading-v1',rulesVersion:1,dependencySha256:'d'.repeat(64),completedAt:'2026-11-19T11:00:00Z',assessmentIds:[]},
    record:{id:randomUUID(),revision:1,fields,aliases:facilityAliases(fields),evidenceIds:['reading-operator','reading-map'],
      factEvidence:{status:['reading-operator'],access:['reading-operator']}},
    sources:[{sourceId:randomUUID(),sourceDocumentId:randomUUID(),sha256:'e'.repeat(64)}],approvals:[]};
}
function fixture(){
  const never=vi.fn(async()=>{throw Error('Unexpected application state access');});
  const pool={query:never,connect:never} as unknown as DatabasePool;
  const body={contract:'rocksuite.facility-receipt.v1'},deliver=vi.fn(async()=>({status:200,body}));
  const facilityReceipt=vi.fn(async()=>({status:200,body}));
  const facilitySnapshot=vi.fn(async()=>({status:200,body:{contract:'rocksuite.facility-snapshot.v1',facilities:[],heads:[]}}));
  const server=createServer({readPool:pool,writePool:pool,platformAuthorization:{authorize:never},rockdevEvidence:{load:never},
    catalogMediaObjectImporter:{copy:never},climbingSourceTransport:{deliver,assemblySnapshot:never,climbReceipt:never,approachEvidence:never,
      correctedPositions:never,facilityReceipt,facilitySnapshot},
    approvedDeliveryV2:{token:'climb-transport',verifier:{verify:never},sourceProof:{verify:never},sourceCopy:{verify:never}}});
  return {server,never,deliver,facilityReceipt,facilitySnapshot};
}
const headers={authorization:'Bearer climb-transport'};
describe('RockSuite facility transport',()=>{
  it('relays a valid venue byte-for-byte and refuses an invalid one before forwarding',async()=>{
    const f=fixture(),venue=contribution();
    try{
      const result=await f.server.inject({method:'POST',url:'/v1/climbing/facility-deliveries',headers,payload:venue});
      expect([result.statusCode,result.json()]).toEqual([200,{contract:'rocksuite.facility-receipt.v1'}]);
      expect(f.deliver).toHaveBeenCalledExactlyOnceWith('rockingest','/v1/climbing/facility-deliveries',venue);
      // The owner refuses unnormalized text; the relay must not trim it into a different payload than the producer sealed.
      const untrimmed={...venue,record:{...venue.record,fields:{...venue.record.fields,name:'Climb Hub Lisboa '}}};
      await f.server.inject({method:'POST',url:'/v1/climbing/facility-deliveries',headers,payload:untrimmed});
      expect(f.deliver).toHaveBeenLastCalledWith('rockingest','/v1/climbing/facility-deliveries',untrimmed);
      const invalid=await f.server.inject({method:'POST',url:'/v1/climbing/facility-deliveries',headers,payload:{...venue,replaces:[]}});
      expect(invalid.statusCode).toBe(400);expect(f.deliver).toHaveBeenCalledTimes(2);
      expect(f.never).not.toHaveBeenCalled();
    }finally{await f.server.close();}
  });
  it('reads receipts by exact identity and the producer snapshot',async()=>{
    const f=fixture(),id=randomUUID(),sha='a'.repeat(64);
    try{
      expect((await f.server.inject({method:'GET',url:`/v1/climbing/facility-deliveries/${id}/receipt?payloadSha256=${sha}`,headers})).statusCode).toBe(200);
      expect(f.facilityReceipt).toHaveBeenCalledExactlyOnceWith(id,sha);
      expect((await f.server.inject({method:'GET',url:'/v1/climbing/facility-snapshot',headers})).json()).toMatchObject({contract:'rocksuite.facility-snapshot.v1'});
      expect((await f.server.inject({method:'GET',url:'/v1/climbing/facility-snapshot?all=1',headers})).statusCode).toBe(400);
      expect(f.facilitySnapshot).toHaveBeenCalledOnce();
    }finally{await f.server.close();}
  });
  it('refuses browser credentials and unauthenticated requests',async()=>{
    const f=fixture(),id=randomUUID();
    try{
      for(const auth of [{},{authorization:'Bearer wrong'},{...headers,cookie:'session=browser'}])for(const request of [
        {method:'POST' as const,url:'/v1/climbing/facility-deliveries',payload:contribution()},
        {method:'GET' as const,url:`/v1/climbing/facility-deliveries/${id}/receipt?payloadSha256=${'a'.repeat(64)}`},
        {method:'GET' as const,url:'/v1/climbing/facility-snapshot'},
      ])expect((await f.server.inject({...request,headers:auth})).statusCode).toBe(401);
      expect(f.deliver).not.toHaveBeenCalled();expect(f.facilityReceipt).not.toHaveBeenCalled();expect(f.facilitySnapshot).not.toHaveBeenCalled();
    }finally{await f.server.close();}
  });
  it('forwards to the owner with the producer credential',async()=>{
    const fetch=vi.fn(async()=>Response.json({contract:'rocksuite.facility-snapshot.v1'}));vi.stubGlobal('fetch',fetch);
    try{
      const transport=new ClimbingSourceTransport('https://owner.example',{rockingest:'ingest-token',rockdev:'editor-token'});
      expect(await transport.facilitySnapshot()).toEqual({status:200,body:{contract:'rocksuite.facility-snapshot.v1'}});
      expect(fetch).toHaveBeenCalledWith(new URL('https://owner.example/v1/climbing/facility-snapshot'),
        expect.objectContaining({redirect:'error',headers:{authorization:'Bearer ingest-token'}}));
      await transport.deliver('rockingest','/v1/climbing/facility-deliveries',{});
      expect(fetch).toHaveBeenLastCalledWith(new URL('https://owner.example/v1/climbing/facility-deliveries'),expect.objectContaining({method:'POST'}));
      await expect(transport.deliver('rockdev','/v1/climbing/facility-deliveries',{})).rejects.toThrow();
      await expect(transport.facilityReceipt('not-a-uuid','a'.repeat(64))).rejects.toThrow();
    }finally{vi.unstubAllGlobals();}
  });
});
