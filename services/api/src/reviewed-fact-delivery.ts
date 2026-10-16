import {ReviewedFactsDeliveryV1Schema,RockdevDeliveryAuthorizationV1Schema,RockdevReviewSealV1Schema,
  RockdbServiceOriginSchema,type RockdevReviewedFactsV1} from '@topomare/rockdb-contracts';
import type {DatabasePool} from './database.js';
import type {BearerTokenProvider} from './oidc-client-credentials-token-provider.js';
import {ApprovedFactDeliveryError} from './approved-fact-delivery.js';
import {readBoundedResponseText} from './bounded-response.js';
import {ReviewedFactLedger,factDigest} from './reviewed-fact-ledger.js';

export interface ReviewedDeliveryVerifier {
  verify(authorizationId:string,payload:RockdevReviewedFactsV1,payloadSha256:string):Promise<void>;
}
export class HttpReviewedDeliveryVerifier implements ReviewedDeliveryVerifier {
  private readonly platform:string;
  private readonly rockdev:string;
  constructor(platform:string,private readonly serviceToken:BearerTokenProvider,rockdev:string,
    private readonly evidenceToken:string,private readonly timeoutMs=10000){
    this.platform=RockdbServiceOriginSchema.parse(platform);this.rockdev=RockdbServiceOriginSchema.parse(rockdev);
  }
  async verify(authorizationId:string,payload:RockdevReviewedFactsV1,payloadSha256:string){
    const binding={authorizationId,payloadSha256,idempotencyKey:payload.idempotencyKey};
    const authorization=await fetch(`${this.platform}/internal/v1/rockdev-reviewed-delivery-authorization`,{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(this.timeoutMs),
      headers:{authorization:`Bearer ${await this.serviceToken.getToken()}`,'content-type':'application/json'},
      body:JSON.stringify({...binding,schemaVersion:1,contract:'platform.approved-delivery.verify.v1',
        approvingUserId:payload.submittedByUserId,destination:'rockdb'}),
    }).catch(()=>{throw new ApprovedFactDeliveryError('delivery_authorization_unavailable');});
    if(!authorization.ok)throw new ApprovedFactDeliveryError('delivery_permission_denied',authorization.status===403?403:503);
    const claim=RockdevDeliveryAuthorizationV1Schema.parse(JSON.parse(await readBoundedResponseText(authorization,8192)));
    if(claim.id!==authorizationId||claim.payloadSha256!==payloadSha256||claim.idempotencyKey!==payload.idempotencyKey||
      claim.approvingUserId!==payload.submittedByUserId)throw new ApprovedFactDeliveryError('delivery_authorization_invalid');
    const response=await fetch(`${this.rockdev}/internal/v1/reviewed-facts/seal`,{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(this.timeoutMs),
      headers:{authorization:`Bearer ${this.evidenceToken}`,'content-type':'application/json'},
      body:JSON.stringify({...binding,schemaVersion:1,contract:'rockdev.review-seal.request.v1'}),
    }).catch(()=>{throw new ApprovedFactDeliveryError('delivery_source_proof_unavailable');});
    if(!response.ok)throw new ApprovedFactDeliveryError('delivery_source_proof_unavailable');
    const proof=RockdevReviewSealV1Schema.parse(JSON.parse(await readBoundedResponseText(response,8192)));
    const {evidenceSha256,...unsigned}=proof,now=Date.now(),generated=Date.parse(proof.generatedAt),expires=Date.parse(proof.expiresAt);
    if(factDigest(unsigned)!==evidenceSha256||proof.authorizationId!==authorizationId||proof.payloadSha256!==payloadSha256||
      proof.idempotencyKey!==payload.idempotencyKey||proof.sourceId!==payload.sourceId||proof.sourceDocumentId!==payload.sourceDocumentId||
      proof.sourceSha256!==payload.sourceSha256||proof.approvingUserId!==payload.submittedByUserId||proof.factCount!==payload.facts.length||
      generated>now+30000||generated<now-120000||expires<=now||expires>generated+120000)
      throw new ApprovedFactDeliveryError('delivery_source_proof_invalid');
  }
}
export class ReviewedFactDeliveryService {
  constructor(private readonly database:DatabasePool,private readonly verifier:ReviewedDeliveryVerifier){}
  async receive(raw:unknown){
    const {authorizationId,payload}=ReviewedFactsDeliveryV1Schema.parse(raw),hash=factDigest(payload);
    // The retained producer snapshot, human approval and current Platform
    // authority bind the exact delivery. Raw scanner output is never intake.
    if(payload.facts.some(f=>f.approval.kind!=='field_review'||f.sourceVersionId!==payload.sourceDocumentId||
      f.citation.sourceDocumentId!==payload.sourceDocumentId||f.approval.documentId!==payload.sourceDocumentId||
      f.citation.evidenceSha256!==payload.sourceSha256))throw new ApprovedFactDeliveryError('delivery_review_binding_invalid',400);
    await this.verifier.verify(authorizationId,payload,hash);
    return new ReviewedFactLedger(this.database).receive(payload,authorizationId);
  }
}
