import {afterEach,describe,expect,it,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {HttpApprovedDeliveryVerifier,HttpApprovedSourceProofVerifier,deliveryServiceAuthenticated} from '../src/approved-fact-delivery.js';
import {approvedSource,approvalProof,hash} from './fixtures/approved-facts.js';
import {createServer} from '../src/server.js';
import type {DatabasePool} from '../src/database.js';
import type {ClimbingClient} from '@topomare/rockexplorer/climbing/client';
const token='isolated-test-transport-credential';
afterEach(()=>vi.unstubAllGlobals());

describe('approved fact delivery protocol',()=>{
  it('ends obsolete publication retries without touching canonical state after the owner cutover',async()=>{
    const unreachable=vi.fn(async()=>{throw Error('Retired publication must not reach application state');});
    const pool={query:unreachable,connect:unreachable} as unknown as DatabasePool;
    const server=createServer({readPool:pool,writePool:pool,platformAuthorization:{authorize:unreachable},
      rockdevEvidence:{load:unreachable},catalogMediaObjectImporter:{copy:unreachable},climbing:{} as ClimbingClient,
      approvedDelivery:{token,verifier:{verify:unreachable},sourceProof:{verify:unreachable},sourceCopy:{verify:unreachable}}});
    try{
      for(const url of ['/v1/catalog/proposals','/v6/catalog/proposals','/v1/catalog/managed-links','/v2/rockdev-projections']){
        const response=await server.inject({method:'POST',url,payload:{}});
        expect(response.statusCode).toBe(410);expect(response.headers['retry-after']).toBeUndefined();
      }
      const response=await server.inject({method:'POST',url:'/v1/catalog/approved-deliveries',headers:{authorization:'Bearer '+token},payload:{}});
      expect(response.statusCode).toBe(410);expect(response.json()).toMatchObject({deliveryPath:'/v2/catalog/approved-deliveries'});
      expect(unreachable).not.toHaveBeenCalled();
    }finally{await server.close();}
  });
  it('requires the distinct machine transport credential and refuses browser cookies',async()=>{
    const unreachable=vi.fn(async()=>{throw new Error('Must not reach application state');});
    const pool={query:unreachable,connect:unreachable} as unknown as DatabasePool;
    const server=createServer({readPool:pool,writePool:pool,platformAuthorization:{authorize:unreachable},
      rockdevEvidence:{load:unreachable},catalogMediaObjectImporter:{copy:unreachable},approvedDelivery:{token,
        verifier:{verify:unreachable},sourceProof:{verify:unreachable},sourceCopy:{verify:unreachable}}});
    try{
      for(const headers of [{},{authorization:'Bearer reviewer-session'},
        {authorization:`Bearer ${token}`,cookie:'platform_session=browser-session'}]){
        const response=await server.inject({method:'POST',url:'/v1/catalog/approved-deliveries',headers,payload:{}});
        expect(response.statusCode).toBe(401);expect(response.headers['cache-control']).toBe('no-store');
      }
      expect(unreachable).not.toHaveBeenCalled();
      expect(deliveryServiceAuthenticated(`Bearer ${token}`,token)).toBe(true);
    }finally{await server.close();}
  });
  it('requires a current Platform authorization bound to exactly this reviewer and payload',async()=>{
    const {payload,authorizationId}=approvedSource(),payloadSha256=hash(payload);
    const claim={schemaVersion:1,contract:'platform.approved-delivery.v1',id:authorizationId,payloadSha256,
      idempotencyKey:payload.idempotencyKey,approvingUserId:payload.submittedByUserId,destination:'rockdb',applicationKey:'climbing-ingest'};
    const fetcher=vi.fn(async()=>new Response(JSON.stringify(claim)));vi.stubGlobal('fetch',fetcher);
    const verifier=new HttpApprovedDeliveryVerifier('https://platform.test',{getToken:async()=>token},1000);
    await verifier.verify(authorizationId,payload,payloadSha256);
    await expect(verifier.verify(authorizationId,{...payload,submittedByUserId:randomUUID()},payloadSha256))
      .rejects.toMatchObject({code:'delivery_authorization_invalid'});
    fetcher.mockImplementation(async()=>new Response(JSON.stringify({error:'delivery_authorization_revoked'}),{status:403}));
    await expect(verifier.verify(authorizationId,payload,payloadSha256)).rejects.toMatchObject({code:'delivery_authorization_revoked'});
  });
  it('requires fresh immutable approval evidence and all original approval source copies',async()=>{
    const {payload,authorizationId}=approvedSource(),proof=approvalProof(payload,authorizationId);
    let response=proof;vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify(response))));
    const verifier=new HttpApprovedSourceProofVerifier('https://rockingest.test',token,1000);
    await expect(verifier.verify(authorizationId,payload,hash(payload))).resolves.toEqual(proof);
    for(const change of [{expiresAt:new Date(Date.now()+86400000).toISOString()},
      {generatedAt:new Date(Date.now()-300000).toISOString()},
      {sources:[...proof.sources,...proof.sources]},
      {sources:[{sourceDocumentId:payload.sourceDocumentId,sha256:'b'.repeat(64)}]}]){
      const {evidenceSha256,...unsigned}={...proof,...change};response={...unsigned,evidenceSha256:hash(unsigned)};
      await expect(verifier.verify(authorizationId,payload,hash(payload))).rejects.toMatchObject({code:'delivery_source_proof_invalid'});
    }
    response={...proof,factCount:2};
    await expect(verifier.verify(authorizationId,payload,hash(payload))).rejects.toMatchObject({code:'delivery_source_proof_invalid'});
  });
});
