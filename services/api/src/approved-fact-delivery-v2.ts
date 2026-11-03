import {
  ApprovedFactsDeliveryV2Schema,RockingestApprovalSealV2Schema,RockdbServiceOriginSchema,
  type ApprovedFactsEnvelopeV2,
} from '@topomare/rockdb-contracts';
import type {DatabasePool} from './database.js';
import type {SourceCopyVerifier} from './source-copy-verifier.js';
import {readBoundedResponseText} from './bounded-response.js';
import {ApprovedFactDeliveryError} from './approved-fact-delivery.js';
import {ReviewedFactLedger,factDigest} from './reviewed-fact-ledger.js';
import type {z} from 'zod';

type Seal=z.infer<typeof RockingestApprovalSealV2Schema>;
export interface ApprovedDeliveryV2Verifier{
  verify(authorizationId:string,payload:ApprovedFactsEnvelopeV2,payloadSha256:string):Promise<void>;
}
export interface ApprovedSourceV2Verifier{
  verify(authorizationId:string,payload:ApprovedFactsEnvelopeV2,payloadSha256:string):Promise<Seal>;
}
export class HttpApprovedSourceV2Verifier implements ApprovedSourceV2Verifier{
  private readonly origin:string;
  constructor(origin:string,private readonly token:string,private readonly timeoutMs:number){this.origin=RockdbServiceOriginSchema.parse(origin);}
  async verify(authorizationId:string,payload:ApprovedFactsEnvelopeV2,payloadSha256:string):Promise<Seal>{
    let proof:Seal;
    try{
      const response=await fetch(`${this.origin}/internal/v2/approval-seal`,{method:'POST',redirect:'error',
        headers:{authorization:`Bearer ${this.token}`,'content-type':'application/json'},signal:AbortSignal.timeout(this.timeoutMs),
        body:JSON.stringify({schemaVersion:2,contract:'rockingest.approval-seal.request.v2',authorizationId,payloadSha256,idempotencyKey:payload.idempotencyKey})});
      if(!response.ok)throw new Error();
      proof=RockingestApprovalSealV2Schema.parse(JSON.parse(await readBoundedResponseText(response,128*1024)));
    }catch{throw new ApprovedFactDeliveryError('delivery_source_proof_unavailable');}
    const {evidenceSha256,...unsigned}=proof,now=Date.now(),generatedAt=Date.parse(proof.generatedAt),expiresAt=Date.parse(proof.expiresAt);
    const sources=new Set([payload.sourceDocumentId,...payload.facts.flatMap(f=>[f.approval.documentId,f.citation.sourceDocumentId,f.sourceVersionId])]);
    if(factDigest(unsigned)!==evidenceSha256||proof.authorizationId!==authorizationId||proof.payloadSha256!==payloadSha256||
      proof.idempotencyKey!==payload.idempotencyKey||proof.approvingUserId!==payload.submittedByUserId||
      proof.sourceDocumentId!==payload.sourceDocumentId||proof.sourceSha256!==payload.sourceSha256||proof.factCount!==payload.facts.length||
      generatedAt>now+30_000||generatedAt<now-120_000||expiresAt<=now||expiresAt>generatedAt+120_000||
      proof.sources.length!==sources.size||new Set(proof.sources.map(s=>s.sourceDocumentId)).size!==proof.sources.length||
      proof.sources.some(s=>!sources.has(s.sourceDocumentId))||
      !proof.sources.some(s=>s.sourceDocumentId===payload.sourceDocumentId&&s.sha256===payload.sourceSha256))
      throw new ApprovedFactDeliveryError('delivery_source_proof_invalid');
    return proof;
  }
}
/** Calculated positions and migrations from Climbing Ingest: no person approved these exact revisions. */
export class SystemFactDeliveryService{
  private readonly ledger:ReviewedFactLedger;
  constructor(database:DatabasePool){this.ledger=new ReviewedFactLedger(database);}
  async receive(raw:unknown){
    const {authorizationId,payload}=ApprovedFactsDeliveryV2Schema.parse(raw);
    if(payload.sourceSystem!=='CLIMBING_INGEST'||payload.facts.some(fact=>fact.approval.kind!=='system_derivation'))
      throw new ApprovedFactDeliveryError('system_delivery_requires_system_derivation',400);
    return this.ledger.receive(payload,authorizationId);
  }
}
export class ApprovedFactDeliveryV2Service{
  private readonly ledger:ReviewedFactLedger;
  constructor(database:DatabasePool,private readonly verifier:ApprovedDeliveryV2Verifier,
    private readonly proof:ApprovedSourceV2Verifier,private readonly copy:SourceCopyVerifier){this.ledger=new ReviewedFactLedger(database);}
  async receive(raw:unknown){
    const {authorizationId,payload}=ApprovedFactsDeliveryV2Schema.parse(raw),sha256=factDigest(payload);
    await this.verifier.verify(authorizationId,payload,sha256);
    const proof=await this.proof.verify(authorizationId,payload,sha256);
    await this.copy.verify(proof.sources.map(source=>({kind:'SOURCE_DOCUMENT',reference:`sha256:${source.sha256}`,
      citation:JSON.stringify({sourceDocumentId:source.sourceDocumentId})})));
    await this.verifier.verify(authorizationId,payload,sha256);
    await this.proof.verify(authorizationId,payload,sha256);
    return this.ledger.receive(payload,authorizationId);
  }
}
