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
 const capabilities={contract:'rocksuite.climb-delivery-capabilities.v1',rulesVersion:8,
  pendingSourceLines:true,markedCliffPlacement:false,markedPublicReview:true};
 const climbDeliveryCapabilities=vi.fn(async()=>({status:200,body:capabilities}));
 const documentary={contract:'rocksuite.climb-delivery-documentary-capability.v1',documentaryPhotos:false};
 const climbDocumentaryCapability=vi.fn(async()=>({status:200,body:documentary}));
 const server=createServer({readPool:pool,writePool:pool,platformAuthorization:{authorize:never},rockdevEvidence:{load:never},
  catalogMediaObjectImporter:{copy:never},climbingSourceTransport:{deliver,assemblySnapshot,climbReceipt,approachEvidence,climbDeliveryCapabilities,climbDocumentaryCapability,correctedPositions:never},
  approvedDeliveryV2:{token:'climb-transport',verifier:{verify:never},sourceProof:{verify:never},sourceCopy:{verify:never}}});
 return {server,never,deliver,assemblySnapshot,climbReceipt,approachEvidence,climbDeliveryCapabilities,capabilities,documentary,climbDocumentaryCapability};
}
const headers={authorization:'Bearer climb-transport'};
describe('RockSuite Climb transport',()=>{
 it('relays current owner capabilities only under the producer bearer and never caches them',async()=>{
  const f=fixture(),url='/v1/climbing/climb-delivery-capabilities';
  try{
   for(const auth of [{},{authorization:'Bearer wrong'},{...headers,cookie:'session=browser'}]){
    const refused=await f.server.inject({method:'GET',url,headers:auth});
    expect(refused.statusCode).toBe(401);expect(refused.headers['cache-control']).toBe('no-store');
   }
   expect((await f.server.inject({method:'GET',url:url+'?override=1',headers})).statusCode).toBe(400);
   expect(f.climbDeliveryCapabilities).not.toHaveBeenCalled();
   const result=await f.server.inject({method:'GET',url,headers});
   expect(result.statusCode).toBe(200);expect(result.json()).toEqual(f.capabilities);
   expect(result.headers['cache-control']).toBe('no-store');
   expect(f.climbDeliveryCapabilities).toHaveBeenCalledTimes(1);expect(f.never).not.toHaveBeenCalled();
  }finally{await f.server.close();}
 });
 it('forwards separate documentary negotiation under the same producer scope without caching',async()=>{
  const f=fixture(),url='/v1/climbing/climb-delivery-documentary-capability';
  try{
   for(const auth of [{},{authorization:'Bearer wrong'},{...headers,cookie:'session=browser'}])
    expect((await f.server.inject({method:'GET',url,headers:auth})).statusCode).toBe(401);
   expect((await f.server.inject({method:'GET',url:url+'?enable=true',headers})).statusCode).toBe(400);
   expect(f.climbDocumentaryCapability).not.toHaveBeenCalled();
   const first=await f.server.inject({method:'GET',url,headers});
   expect(first.json()).toEqual(f.documentary);expect(first.headers['cache-control']).toBe('no-store');
   f.documentary.documentaryPhotos=true;
   expect((await f.server.inject({method:'GET',url,headers})).json()).toEqual(f.documentary);
   expect(f.never).not.toHaveBeenCalled();
  }finally{await f.server.close();}
 });
 it('forwards bounded immutable pages and commits only under the producer credential',async()=>{
  const f=fixture(),binding={idempotencyKey:randomUUID(),wireSha256:'a'.repeat(64),payloadSha256:'b'.repeat(64),pageCount:2};
  try{
   const page={...binding,contract:'rocksuite.delivery-page.v1',index:1,sha256:'c'.repeat(64),data:'eA=='};
   const commit={...binding,contract:'rocksuite.delivery-commit.v1'};
   for(const [path,payload] of [['/v1/climbing/climb-delivery-pages',page],['/v1/climbing/climb-delivery-commit',commit]] as const){
    expect((await f.server.inject({method:'POST',url:path,payload})).statusCode).toBe(401);
    expect((await f.server.inject({method:'POST',url:path,headers,payload})).statusCode).toBe(200);
    expect(f.deliver).toHaveBeenCalledWith('rockingest',path,payload);
   }
   expect(f.never).not.toHaveBeenCalled();
  }finally{await f.server.close();}
 });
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
 it('forwards a climb whose readings are marked unverified intact (core 2.6.0; the owner decides on them)',async()=>{
  const f=fixture(),climb=completeDelivery(),record=climb.records.at(-1)! as typeof climb.records[number]&{unverified?:unknown};
  record.unverified=[{field:'name',reason:'DOUBTFUL',note:'name read from a blurred page'}];
  try{
   const result=await f.server.inject({method:'POST',url:'/v1/climbing/climb-deliveries',headers,payload:climb});
   expect(result.statusCode,result.body).toBe(200);
   expect(f.deliver).toHaveBeenCalledExactlyOnceWith('rockingest','/v1/climbing/climb-deliveries',climb);
  }finally{await f.server.close();}
 });
 it('reconciles by exact receipt identity and reads the owner snapshot',async()=>{
  const f=fixture(),id=randomUUID(),sha='a'.repeat(64);
  try{
   const result=await f.server.inject({method:'GET',url:`/v1/climbing/climb-deliveries/${id}/receipt?payloadSha256=${sha}`,headers});
   expect(result.statusCode).toBe(200);expect(f.climbReceipt).toHaveBeenCalledExactlyOnceWith(id,sha);
   const snapshot=await f.server.inject({method:'GET',url:`/v1/climbing/sources/${id}/assembly-snapshot`,headers});
   expect(snapshot.json()).toEqual({records:[],heads:[]});expect(f.assemblySnapshot).toHaveBeenCalledExactlyOnceWith(id,undefined);
   // Owner 2.8.3 tags the snapshot: the relay passes the tag back and a matching request gets a bodiless 304 (11-20).
   const tag='"'+'c'.repeat(64)+'"';
   f.assemblySnapshot.mockResolvedValueOnce({status:200,body:{records:[],heads:[]},etag:tag} as never);
   const tagged=await f.server.inject({method:'GET',url:`/v1/climbing/sources/${id}/assembly-snapshot`,headers});
   expect(tagged.headers.etag).toBe(tag);expect(tagged.headers['cache-control']).toBe('no-cache');
   f.assemblySnapshot.mockResolvedValueOnce({status:304,body:null,etag:tag} as never);
   const unchanged=await f.server.inject({method:'GET',url:`/v1/climbing/sources/${id}/assembly-snapshot`,headers:{...headers,'if-none-match':tag}});
   expect(unchanged.statusCode).toBe(304);expect(unchanged.body).toBe('');expect(unchanged.headers.etag).toBe(tag);
   expect(f.assemblySnapshot).toHaveBeenLastCalledWith(id,tag);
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
