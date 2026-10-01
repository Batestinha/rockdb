import {randomUUID,createHash} from 'node:crypto';
import {ApprovedFactsEnvelopeSchema,canonicalJson,type ApprovedFactsEnvelope} from '@topomare/rockdb-contracts';

export const hash=(value:unknown)=>createHash('sha256').update(canonicalJson(value)).digest('hex');
export function approvedSource(){
  const document=randomUUID(),actor=randomUUID(),factSha256=hash({subject:'route-7',grade:'6b'}),evidenceSha256='c'.repeat(64);
  const payload=ApprovedFactsEnvelopeSchema.parse({schemaVersion:1,contract:'rockingest.approved-facts.v1',
    sourceSystem:'CLIMBING_INGEST',sourceId:randomUUID(),sourceDocumentId:document,ingestionRunId:randomUUID(),
    sourceSha256:'a'.repeat(64),idempotencyKey:randomUUID(),submittedByUserId:actor,
    facts:[{subjectKey:'route-7',subjectKind:'sport_route',field:'grade',value:'6b',removed:false,uncertain:false,verificationNote:null,
      factSha256,citation:{sourceDocumentId:document,pageId:randomUUID(),pageNumber:1,sourceText:'7 Atlantic 6b',imageUrl:null,locator:{printedLabel:7},evidenceSha256},
      approval:{id:randomUUID(),actorUserId:actor,documentId:document,factSha256,evidenceSha256,kind:'fact_decision'}}]});
  const authorizationId=randomUUID();
  return {payload,authorizationId,wire:{schemaVersion:1,contract:'catalog.approved-delivery.v1',authorizationId,payload}};
}
export function approvalProof(payload:ApprovedFactsEnvelope,authorizationId:string){
  const now=Date.now();
  const unsigned={schemaVersion:1,contract:'rockingest.approval-seal.v1',authorizationId,payloadSha256:hash(payload),
    idempotencyKey:payload.idempotencyKey,sourceDocumentId:payload.sourceDocumentId,sourceSha256:payload.sourceSha256,
    approvingUserId:payload.submittedByUserId,factCount:payload.facts.length,
    sources:[{sourceDocumentId:payload.sourceDocumentId,sha256:payload.sourceSha256}],
    generatedAt:new Date(now).toISOString(),expiresAt:new Date(now+120000).toISOString()};
  return {...unsigned,evidenceSha256:hash(unsigned)};
}
