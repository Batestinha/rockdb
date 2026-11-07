import {describe,expect,it,vi} from 'vitest';
import {createServer} from '../src/server.js';
import type {DatabasePool} from '../src/database.js';
import type {ClimbingClient} from '@topomare/rockexplorer/climbing/client';

// The ingest producer reads the points people gave its records through the viewer,
// which holds the owner's producer token; the viewer relays, never interprets.
describe('corrected positions proxy',()=>{
  const never=vi.fn(async()=>{throw new Error('Unexpected dependency call');});
  const pool={query:never,connect:never} as unknown as DatabasePool;
  const base={readPool:pool,writePool:pool,platformAuthorization:{authorize:never},rockdevEvidence:{load:never},
    catalogMediaObjectImporter:{copy:never},approvedDeliveryV2:{token:'test-transport',verifier:{verify:never},sourceProof:{verify:never},sourceCopy:{verify:never}}} as const;
  it('refuses callers without the delivery token and browsers',async()=>{
    const server=createServer({...base});
    try{
      for(const headers of [{},{authorization:'Bearer incorrect'},{authorization:'Bearer test-transport',cookie:'session=browser'}]){
        const result=await server.inject({method:'GET',url:'/v2/catalog/sources/abc-123/corrected-positions',headers});
        expect(result.statusCode).toBe(401);expect(result.headers['cache-control']).toBe('no-store');
      }
      expect(never).not.toHaveBeenCalled();
    }finally{await server.close();}
  });
  it('answers pending while the owner transport is not configured',async()=>{
    const server=createServer({...base});
    try{
      const result=await server.inject({method:'GET',url:'/v2/catalog/sources/abc-123/corrected-positions',headers:{authorization:'Bearer test-transport'}});
      expect(result.statusCode).toBe(503);expect(result.json()).toEqual({error:'climbing_owner_delivery_pending'});
    }finally{await server.close();}
  });
  it('relays the owner answer for the decoded source id',async()=>{
    const body={sourceId:'abc-123',positions:[{subjectId:'s1',point:[-9.1,38.7],uncertaintyMetres:null,correctedAt:'2026-11-07T18:00:00Z'}]};
    const correctedPositions=vi.fn(async(sourceId:string)=>({status:200,body:{...body,sourceId}}));
    const server=createServer({...base,climbing:{} as unknown as ClimbingClient,climbingSourceTransport:{deliver:never,correctedPositions}});
    try{
      const result=await server.inject({method:'GET',url:'/v2/catalog/sources/abc-123/corrected-positions',headers:{authorization:'Bearer test-transport'}});
      expect(result.statusCode).toBe(200);expect(result.json()).toEqual(body);
      expect(correctedPositions).toHaveBeenCalledWith('abc-123');
      const refused=await server.inject({method:'GET',url:'/v2/catalog/sources/bad%20id/corrected-positions',headers:{authorization:'Bearer test-transport'}});
      expect(refused.statusCode).toBeGreaterThanOrEqual(400);expect(correctedPositions).toHaveBeenCalledTimes(1);
    }finally{await server.close();}
  });
});
