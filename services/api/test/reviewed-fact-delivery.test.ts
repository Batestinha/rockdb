import {readFileSync} from 'node:fs';
import {afterEach,describe,it,expect,vi} from 'vitest';
import {RockdevReviewedFactsV1Schema,reviewedFactHashInput} from '@topomare/rockdb-contracts';
import {HttpReviewedDeliveryVerifier,ReviewedFactDeliveryService} from '../src/reviewed-fact-delivery.js';
import {factDigest} from '../src/reviewed-fact-ledger.js';
import type {DatabasePool} from '../src/database.js';
const wire=JSON.parse(readFileSync(new URL('../../../packages/contracts/schemas/spatial-facts.fixtures.v1.json',import.meta.url),'utf8')).wire;
function fixture(){const p=structuredClone(wire.payload);Object.assign(p,{schemaVersion:1,contract:'rockdev.reviewed-facts.v1',sourceSystem:'ROCKDEV'});
  const f=p.facts[0];f.sourceVersionId=p.sourceDocumentId;f.citation.evidenceSha256=p.sourceSha256;
  f.approval={...f.approval,kind:'field_review',documentId:p.sourceDocumentId,evidenceSha256:p.sourceSha256};
  f.factSha256=factDigest(reviewedFactHashInput(f));f.approval.factSha256=f.factSha256;return RockdevReviewedFactsV1Schema.parse(p);}
afterEach(()=>vi.unstubAllGlobals());
describe('reviewed Rockdev fact transport',()=>{
  it('requires current Platform authority and a fresh exact human review proof',async()=>{
    const p=fixture(),hash=factDigest(p),authorizationId=wire.authorizationId;
    const claim={schemaVersion:1,contract:'platform.reviewed-delivery.v1',applicationKey:'rockdev',destination:'rockdb',id:authorizationId,
      payloadSha256:hash,idempotencyKey:p.idempotencyKey,approvingUserId:p.submittedByUserId};
    const unsigned={schemaVersion:1,contract:'rockdev.review-seal.v1',authorizationId,payloadSha256:hash,idempotencyKey:p.idempotencyKey,
      sourceId:p.sourceId,sourceDocumentId:p.sourceDocumentId,sourceSha256:p.sourceSha256,approvingUserId:p.submittedByUserId,
      factCount:p.facts.length,generatedAt:new Date().toISOString(),expiresAt:new Date(Date.now()+60000).toISOString()};
    let proof={...unsigned,evidenceSha256:factDigest(unsigned)};
    const fetcher=vi.fn(async(url:string)=>new Response(JSON.stringify(url.startsWith('https://platform.test')?claim:proof)));
    vi.stubGlobal('fetch',fetcher);
    const verifier=new HttpReviewedDeliveryVerifier('https://platform.test',{getToken:async()=>'test-service'},'https://rockdev.test','test-evidence');
    await expect(verifier.verify(authorizationId,p,hash)).resolves.toBeUndefined();
    expect(fetcher.mock.calls.map(c=>c[0])).toEqual(['https://platform.test/internal/v1/rockdev-reviewed-delivery-authorization','https://rockdev.test/internal/v1/reviewed-facts/seal']);
    proof={...proof,factCount:2};await expect(verifier.verify(authorizationId,p,hash)).rejects.toMatchObject({code:'delivery_source_proof_invalid'});
  });
  it('refuses scanner or source assertions without Rockdev field review before making any database request',async()=>{
    const never=vi.fn(),p=fixture();p.facts[0]!.approval.kind='fact_decision';
    const service=new ReviewedFactDeliveryService({connect:never} as unknown as DatabasePool,{verify:never});
    await expect(service.receive({schemaVersion:1,contract:'catalog.reviewed-delivery.v1',authorizationId:wire.authorizationId,payload:p}))
      .rejects.toMatchObject({code:'delivery_review_binding_invalid'});expect(never).not.toHaveBeenCalled();
  });
});
