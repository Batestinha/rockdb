import {randomUUID} from 'node:crypto';
import {describe,it,expect,vi} from 'vitest';
import {createServer} from '../src/server.js';
import {completeDelivery} from './fixtures/climb-delivery.js';
import type {DatabasePool} from '../src/database.js';

function fixture(){
 const never=vi.fn(async()=>{throw Error('Unexpected application state access');});
 const pool={query:never,connect:never} as unknown as DatabasePool;
 const body={accepted:true},deliver=vi.fn(async()=>({status:200,body}));
 const assemblySnapshot=vi.fn(async()=>({status:200,body:{records:[],heads:[]}}));
 const approachEvidence=vi.fn(async()=>({status:200,body:{contract:'rocksuite.approach-evidence.v1'}}));
 const climbReceipt=vi.fn(async()=>({status:200,body}));
 const server=createServer({readPool:pool,writePool:pool,platformAuthorization:{authorize:never},rockdevEvidence:{load:never},
  catalogMediaObjectImporter:{copy:never},climbingSourceTransport:{deliver,assemblySnapshot,climbReceipt,approachEvidence,correctedPositions:never},
  approvedDeliveryV2:{token:'climb-transport',verifier:{verify:never},sourceProof:{verify:never},sourceCopy:{verify:never}}});
 return {server,never,deliver,assemblySnapshot,climbReceipt,approachEvidence};
}
const headers={authorization:'Bearer climb-transport'};
describe('RockSuite Climb transport',()=>{
 it('forwards one validated climb intact and rejects Raw Facts before forwarding',async()=>{
  const f=fixture(),climb=completeDelivery();
  try{
   const result=await f.server.inject({method:'POST',url:'/v1/climbing/climb-deliveries',headers,payload:climb});
   expect(result.statusCode).toBe(200);
   expect(f.deliver).toHaveBeenCalledExactlyOnceWith('rockingest','/v1/climbing/climb-deliveries',climb);
   const raw=await f.server.inject({method:'POST',url:'/v1/climbing/climb-deliveries',headers,payload:{facts:[]}});
   expect(raw.statusCode).toBe(400);expect(f.deliver).toHaveBeenCalledTimes(1);
   expect(f.never).not.toHaveBeenCalled();
  }finally{await f.server.close();}
 });
 it('reconciles by exact receipt identity and reads the owner snapshot',async()=>{
  const f=fixture(),id=randomUUID(),sha='a'.repeat(64);
  try{
   const result=await f.server.inject({method:'GET',url:`/v1/climbing/climb-deliveries/${id}/receipt?payloadSha256=${sha}`,headers});
   expect(result.statusCode).toBe(200);expect(f.climbReceipt).toHaveBeenCalledExactlyOnceWith(id,sha);
   const snapshot=await f.server.inject({method:'GET',url:`/v1/climbing/sources/${id}/assembly-snapshot`,headers});
   expect(snapshot.json()).toEqual({records:[],heads:[]});expect(f.assemblySnapshot).toHaveBeenCalledExactlyOnceWith(id);
   const payload={requestId:randomUUID(),point:[-8,40]},evidence=await f.server.inject({method:'POST',url:`/v1/climbing/sources/${id}/approach-evidence`,headers,payload});
   expect(evidence.statusCode).toBe(200);expect(evidence.json()).toEqual({contract:'rocksuite.approach-evidence.v1'});
   expect(f.approachEvidence).toHaveBeenCalledExactlyOnceWith(id,payload);
   expect(f.never).not.toHaveBeenCalled();
  }finally{await f.server.close();}
 });
 it('refuses browser credentials and unauthenticated producer requests',async()=>{
  const f=fixture(),id=randomUUID();
  try{
   for(const auth of [{},{authorization:'Bearer wrong'},{...headers,cookie:'session=browser'}]){
    for(const request of [
     {method:'POST' as const,url:'/v1/climbing/climb-deliveries',payload:{}},
     {method:'POST' as const,url:'/v1/climbing/assets',payload:{}},
     {method:'GET' as const,url:`/v1/climbing/sources/${id}/assembly-snapshot`},
     {method:'POST' as const,url:`/v1/climbing/sources/${id}/approach-evidence`,payload:{}},
     {method:'GET' as const,url:`/v1/climbing/climb-deliveries/${id}/receipt?payloadSha256=${'a'.repeat(64)}`},
    ])expect((await f.server.inject({...request,headers:auth})).statusCode).toBe(401);
   }
   expect(f.deliver).not.toHaveBeenCalled();expect(f.never).not.toHaveBeenCalled();
  }finally{await f.server.close();}
 });
});
