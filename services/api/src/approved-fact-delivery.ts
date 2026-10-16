import {createHash,timingSafeEqual} from 'node:crypto';
import {ApprovedFactsDeliverySchema,ApprovedDeliveryAuthorizationSchema,canonicalJson,type ApprovedFactsEnvelope,
  RockingestApprovalSealSchema,type RockingestApprovalSeal,
  RockdbServiceOriginSchema} from '@topomare/rockdb-contracts';
import type {DatabasePool} from './database.js';
import type {BearerTokenProvider} from './oidc-client-credentials-token-provider.js';
import {readBoundedResponseText} from './bounded-response.js';
import type {SourceCopyVerifier} from './source-copy-verifier.js';

export class ApprovedFactDeliveryError extends Error {
  constructor(readonly code:string,readonly statusCode=503){super(code);}
}
export interface ApprovedDeliveryVerifier {
  verify(authorizationId:string,payload:ApprovedFactsEnvelope,payloadSha256:string):Promise<void>;
}
export interface ApprovedSourceProofVerifier {
  verify(authorizationId:string,payload:ApprovedFactsEnvelope,payloadSha256:string):Promise<RockingestApprovalSeal>;
}
export class HttpApprovedSourceProofVerifier implements ApprovedSourceProofVerifier{
  readonly origin:string;
  constructor(origin:string,private readonly token:string,private readonly timeoutMs:number){this.origin=RockdbServiceOriginSchema.parse(origin);}
  async verify(authorizationId:string,payload:ApprovedFactsEnvelope,payloadSha256:string){
    let proof:RockingestApprovalSeal;
    try{
      const response=await fetch(`${this.origin}/internal/v1/approval-seal`,{method:'POST',redirect:'error',
        headers:{authorization:`Bearer ${this.token}`,'content-type':'application/json'},signal:AbortSignal.timeout(this.timeoutMs),
        body:JSON.stringify({schemaVersion:1,contract:'rockingest.approval-seal.request.v1',authorizationId,payloadSha256,idempotencyKey:payload.idempotencyKey})});
      if(!response.ok)throw new Error();
      proof=RockingestApprovalSealSchema.parse(JSON.parse(await readBoundedResponseText(response,128*1024)));
    }catch{throw new ApprovedFactDeliveryError('delivery_source_proof_unavailable');}
    const {evidenceSha256,...unsigned}=proof;
    const generatedAt=Date.parse(proof.generatedAt),expiresAt=Date.parse(proof.expiresAt),now=Date.now();
    const expectedSources=new Set([payload.sourceDocumentId,...payload.facts.flatMap(fact=>[fact.approval.documentId,fact.citation.sourceDocumentId])]);
    if(createHash('sha256').update(canonicalJson(unsigned)).digest('hex')!==evidenceSha256||
      proof.authorizationId!==authorizationId||proof.payloadSha256!==payloadSha256||proof.idempotencyKey!==payload.idempotencyKey||
      proof.approvingUserId!==payload.submittedByUserId||proof.sourceDocumentId!==payload.sourceDocumentId||proof.sourceSha256!==payload.sourceSha256||
      proof.factCount!==payload.facts.length||generatedAt>now+30_000||generatedAt<now-120_000||expiresAt<=now||expiresAt>generatedAt+120_000||
      proof.sources.length!==expectedSources.size||new Set(proof.sources.map(source=>source.sourceDocumentId)).size!==proof.sources.length||
      proof.sources.some(source=>!expectedSources.has(source.sourceDocumentId))||
      !proof.sources.some(source=>source.sourceDocumentId===payload.sourceDocumentId&&source.sha256===payload.sourceSha256))
      throw new ApprovedFactDeliveryError('delivery_source_proof_invalid');
    return proof;
  }
}
export class HttpApprovedDeliveryVerifier implements ApprovedDeliveryVerifier {
  readonly origin:string;
  constructor(origin:string,private readonly tokenProvider:BearerTokenProvider,private readonly timeoutMs:number){
    this.origin=RockdbServiceOriginSchema.parse(origin);
  }
  async verify(authorizationId:string,payload:Pick<ApprovedFactsEnvelope,'idempotencyKey'|'submittedByUserId'>,payloadSha256:string){
    let response:Response;
    try{response=await fetch(`${this.origin}/internal/v1/approved-delivery-authorization`,{method:'POST',redirect:'error',
      headers:{authorization:`Bearer ${await this.tokenProvider.getToken()}`,'content-type':'application/json'},
      body:JSON.stringify({schemaVersion:1,contract:'platform.approved-delivery.verify.v1',authorizationId,payloadSha256,
        idempotencyKey:payload.idempotencyKey,approvingUserId:payload.submittedByUserId,destination:'rockdb'}),signal:AbortSignal.timeout(this.timeoutMs)});
    }catch{throw new ApprovedFactDeliveryError('delivery_authorization_unavailable');}
    if(!response.ok){let code='delivery_authorization_unavailable';
      if(response.status===403){try{const body=JSON.parse(await readBoundedResponseText(response,8192));
        code=body.error==='delivery_authorization_revoked'?'delivery_authorization_revoked':'delivery_permission_denied';}catch{code='delivery_permission_denied';}}
      throw new ApprovedFactDeliveryError(code,response.status===403?403:503);
    }
    const claim=ApprovedDeliveryAuthorizationSchema.parse(JSON.parse(await readBoundedResponseText(response,8192)));
    if(claim.id!==authorizationId||claim.payloadSha256!==payloadSha256||claim.idempotencyKey!==payload.idempotencyKey||claim.approvingUserId!==payload.submittedByUserId)
      throw new ApprovedFactDeliveryError('delivery_authorization_invalid');
  }
}

export function deliveryServiceAuthenticated(authorization:string|undefined,token:string):boolean{
  const actual=Buffer.from(authorization??''),expected=Buffer.from(`Bearer ${token}`);
  return actual.length===expected.length&&timingSafeEqual(actual,expected);
}
export class ApprovedFactDeliveryService {
  constructor(private readonly database:DatabasePool,private readonly verifier:ApprovedDeliveryVerifier,
    private readonly sourceProof:ApprovedSourceProofVerifier,private readonly sourceCopy:SourceCopyVerifier){}
  async receive(raw:unknown){
    const input=ApprovedFactsDeliverySchema.parse(raw),payload=input.payload;
    const payloadSha256=createHash('sha256').update(canonicalJson(payload)).digest('hex');
    await this.verifier.verify(input.authorizationId,payload,payloadSha256);
    const proof=await this.sourceProof.verify(input.authorizationId,payload,payloadSha256);
    await this.sourceCopy.verify(proof.sources.map(source=>({kind:'SOURCE_DOCUMENT',reference:`sha256:${source.sha256}`,
      citation:JSON.stringify({sourceDocumentId:source.sourceDocumentId})})));
    // Source transfer can take time. Recheck current authority and the exact
    // approval seal immediately before recording intake.
    await this.verifier.verify(input.authorizationId,payload,payloadSha256);
    await this.sourceProof.verify(input.authorizationId,payload,payloadSha256);
    const client=await this.database.connect();
    try{
      await client.query('BEGIN');
      const inserted=await client.query(`INSERT INTO catalog.approved_source_deliveries(source_system,source_document_id,
        approving_user_id,authorization_id,idempotency_key,payload_sha256,payload) VALUES('CLIMBING_INGEST',$1,$2,$3,$4,$5,$6::jsonb)
        ON CONFLICT(idempotency_key) DO NOTHING RETURNING id`,[payload.sourceDocumentId,payload.submittedByUserId,input.authorizationId,
        payload.idempotencyKey,payloadSha256,JSON.stringify(payload)]);
      const row=inserted.rows[0]??(await client.query('SELECT id,payload_sha256 FROM catalog.approved_source_deliveries WHERE idempotency_key=$1',[payload.idempotencyKey])).rows[0];
      if(!row||row.payload_sha256&&row.payload_sha256!==payloadSha256)throw new ApprovedFactDeliveryError('delivery_idempotency_conflict',409);
      if(inserted.rowCount)await client.query(`INSERT INTO audit.events(actor_service,action,target_type,target_id,detail)
        VALUES('rockingest.approved-delivery','catalog.approved_facts.received','catalog.proposal',$1,$2::jsonb)`,
        [row.id,JSON.stringify({authorizationId:input.authorizationId,approvingUserId:payload.submittedByUserId,payloadSha256})]);
      await client.query('COMMIT');return {id:row.id,payloadSha256,idempotencyKey:payload.idempotencyKey};
    }catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}finally{client.release();}
  }
}
