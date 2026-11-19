import {randomUUID} from 'node:crypto';
import {describe,it,expect,vi} from 'vitest';
import {createServer} from '../src/server.js';
import {ClimbingSourceTransport} from '../src/climbing-source-transport.js';
import type {DatabasePool} from '../src/database.js';

/** Rockingest announces that a release changes these climbs (rocksuite.climb-obsolete.v1). */
const notice=()=>({contract:'rocksuite.climb-obsolete.v1',schemaVersion:1,sourceId:randomUUID(),climbIds:[randomUUID(),randomUUID()],
  producerGeneration:'engine-2026.11.20:access-v3',reason:'Access reading v3 re-reads parkings and approaches',issuedAt:'2026-11-19T21:50:00Z'});
function fixture(){
  const never=vi.fn(async()=>{throw Error('Unexpected application state access');});
  const pool={query:never,connect:never} as unknown as DatabasePool;
  const deliver=vi.fn(async()=>({status:200,body:{contract:'rocksuite.climb-obsolete-receipt.v1'}}));
  const server=createServer({readPool:pool,writePool:pool,platformAuthorization:{authorize:never},rockdevEvidence:{load:never},
    catalogMediaObjectImporter:{copy:never},climbingSourceTransport:{deliver,assemblySnapshot:never,climbReceipt:never,approachEvidence:never,
      correctedPositions:never,facilityReceipt:never,facilitySnapshot:never},
    approvedDeliveryV2:{token:'climb-transport',verifier:{verify:never},sourceProof:{verify:never},sourceCopy:{verify:never}}});
  return {server,deliver};
}
describe('RockSuite climb-obsolete transport',()=>{
  it('relays a valid notice unchanged and refuses an invalid or unauthenticated one before forwarding',async()=>{
    const f=fixture(),body=notice();
    try{
      const ok=await f.server.inject({method:'POST',url:'/v1/climbing/climb-obsolete-notices',headers:{authorization:'Bearer climb-transport'},payload:body});
      expect(ok.statusCode).toBe(200);
      expect(f.deliver).toHaveBeenCalledExactlyOnceWith('rockingest','/v1/climbing/climb-obsolete-notices',body);
      const invalid=await f.server.inject({method:'POST',url:'/v1/climbing/climb-obsolete-notices',headers:{authorization:'Bearer climb-transport'},
        payload:{...body,climbIds:[]}});
      expect(invalid.statusCode).toBe(400);
      const anonymous=await f.server.inject({method:'POST',url:'/v1/climbing/climb-obsolete-notices',payload:body});
      expect(anonymous.statusCode).toBe(401);
      expect(f.deliver).toHaveBeenCalledTimes(1);
    }finally{await f.server.close();}
  });
  it('lets the transport carry the notice path to the owner',async()=>{
    const fetch=vi.fn(async()=>new Response(JSON.stringify({error:'obsolete_records_disabled'}),{status:503,headers:{'content-type':'application/json'}}));
    vi.stubGlobal('fetch',fetch);
    try{
      const result=await new ClimbingSourceTransport('https://owner.test',{rockingest:'producer',rockdev:'editor'})
        .deliver('rockingest','/v1/climbing/climb-obsolete-notices',notice());
      expect(result.status).toBe(503);
      expect(String((fetch.mock.calls[0] as unknown[])[0])).toBe('https://owner.test/v1/climbing/climb-obsolete-notices');
    }finally{vi.unstubAllGlobals();}
  });
});
