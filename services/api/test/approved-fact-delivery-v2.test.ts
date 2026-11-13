import {readFileSync} from 'node:fs';
import {afterEach,describe,it,expect,vi} from 'vitest';
import {ApprovedFactsEnvelopeV2Schema} from '@topomare/rockdb-contracts';
import {HttpApprovedSourceV2Verifier} from '../src/approved-fact-delivery-v2.js';
import {factDigest} from '../src/reviewed-fact-ledger.js';
import {createServer} from '../src/server.js';
import type {DatabasePool} from '../src/database.js';
import type {ClimbingClient} from '@topomare/rockexplorer/climbing/client';
const wire=JSON.parse(readFileSync(new URL('../../../packages/contracts/schemas/spatial-facts.fixtures.v1.json',import.meta.url),'utf8')).wire;
afterEach(()=>vi.unstubAllGlobals());
describe('version 2 approved delivery boundary',()=>{
  it('forwards a citation-rich sealed delivery over 2 MiB unchanged and refuses bodies over 8 MiB',async()=>{
    const never=vi.fn(async()=>{throw new Error('Unexpected dependency call');}),pool={query:never,connect:never} as unknown as DatabasePool;
    const deliver=vi.fn(async()=>({status:200,body:{accepted:true}}));
    const server=createServer({readPool:pool,writePool:pool,platformAuthorization:{authorize:never},rockdevEvidence:{load:never},
      catalogMediaObjectImporter:{copy:never},climbing:{} as ClimbingClient,climbingSourceTransport:{deliver,correctedPositions:never},
      approvedDeliveryV2:{token:'test-transport',verifier:{verify:never},sourceProof:{verify:never},sourceCopy:{verify:never}}});
    const payload={...wire,payload:{...wire.payload,facts:Array.from({length:500},()=>({...wire.payload.facts[0],
      citation:{...wire.payload.facts[0].citation,sourceText:'Source citation. '.repeat(375)}}))}};
    expect(Buffer.byteLength(JSON.stringify(payload))).toBeGreaterThan(2*1024*1024);
    try{
      for(const url of ['/v2/catalog/approved-deliveries','/v2/catalog/system-deliveries']){
        expect((await server.inject({method:'POST',url,headers:{authorization:'Bearer test-transport'},payload})).statusCode).toBe(200);
        expect(deliver).toHaveBeenLastCalledWith('rockingest',url,payload);
        expect((await server.inject({method:'POST',url,headers:{authorization:'Bearer test-transport'},payload:{padding:'x'.repeat(8*1024*1024)}})).statusCode).toBe(413);
      }
      expect(deliver).toHaveBeenCalledTimes(2);expect(never).not.toHaveBeenCalled();
    }finally{await server.close();}
  });
  it('binds the new seal to exact approved bytes and document versions',async()=>{
    const payload=ApprovedFactsEnvelopeV2Schema.parse(wire.payload),now=Date.now();
    const unsigned={schemaVersion:2,contract:'rockingest.approval-seal.v2',authorizationId:wire.authorizationId,payloadSha256:factDigest(payload),
      idempotencyKey:payload.idempotencyKey,sourceDocumentId:payload.sourceDocumentId,sourceSha256:payload.sourceSha256,
      approvingUserId:payload.submittedByUserId,factCount:payload.facts.length,sources:[{sourceDocumentId:payload.sourceDocumentId,sha256:payload.sourceSha256}],
      generatedAt:new Date(now).toISOString(),expiresAt:new Date(now+120000).toISOString()};
    let response={...unsigned,evidenceSha256:factDigest(unsigned)};
    const fetcher=vi.fn(async()=>new Response(JSON.stringify(response)));vi.stubGlobal('fetch',fetcher);
    const verifier=new HttpApprovedSourceV2Verifier('https://rockingest.test','isolated-proof-token',1000);
    await expect(verifier.verify(wire.authorizationId,payload,factDigest(payload))).resolves.toEqual(response);
    expect(fetcher.mock.calls[0]?.[0]).toBe('https://rockingest.test/internal/v2/approval-seal');
    response={...response,payloadSha256:'0'.repeat(64)};
    await expect(verifier.verify(wire.authorizationId,payload,factDigest(payload))).rejects.toMatchObject({code:'delivery_source_proof_invalid'});
  });
  it('rejects unauthenticated and browser deliveries before any dependency is called',async()=>{
    const never=vi.fn(async()=>{throw new Error('Unexpected dependency call');}),pool={query:never,connect:never} as unknown as DatabasePool;
    const server=createServer({readPool:pool,writePool:pool,platformAuthorization:{authorize:never},rockdevEvidence:{load:never},
      catalogMediaObjectImporter:{copy:never},approvedDeliveryV2:{token:'test-transport',verifier:{verify:never},sourceProof:{verify:never},sourceCopy:{verify:never}}});
    try{
      for(const headers of [{},{authorization:'Bearer incorrect'},{authorization:'Bearer test-transport',cookie:'session=browser'}]){
        const result=await server.inject({method:'POST',url:'/v2/catalog/approved-deliveries',headers,payload:wire});
        expect(result.statusCode).toBe(401);expect(result.headers['cache-control']).toBe('no-store');
      }
      expect(never).not.toHaveBeenCalled();
    }finally{await server.close();}
  });
});
