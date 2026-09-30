import {createHash} from 'node:crypto';
import {canonicalJson,CatalogPublicationReceiptV1Schema,UuidSchema} from '@topomare/rockdb-contracts';
import type {DatabasePool} from './database.js';

export class PublicationReceiptReadError extends Error {
  constructor(readonly code:'publication_pending'|'publication_receipt_invalid') {super(code);}
}

/** Immutable evidence is available only to its original Rockdev submitter.
 * This is not a Catalog review or publication authority. */
export async function readPublicationReceipt(pool:DatabasePool,proposalId:string,actorUserId:string) {
  UuidSchema.parse(proposalId);UuidSchema.parse(actorUserId);
  const row=(await pool.query(`SELECT p.source_record_id,p.source_version,p.submitted_by,p.payload_sha256,p.state,
    catalog.canonical_json_sha256(p.payload)=p.payload_sha256 payload_valid,
    r.request_sha256,r.result_sha256,r.published_at,
    CASE WHEN octet_length(r.result::text)<=524288 THEN r.result ELSE NULL END result
    FROM catalog.publication_proposals p LEFT JOIN catalog.publication_receipts r ON r.proposal_id=p.id
    WHERE p.id=$1 AND p.submitted_by=$2 AND p.source_system='ROCKDEV'`,[proposalId,actorUserId])).rows[0];
  if(!row)return undefined;
  if(!row.request_sha256)throw new PublicationReceiptReadError('publication_pending');
  if(row.state!=='ACCEPTED'||!row.payload_valid)throw new PublicationReceiptReadError('publication_receipt_invalid');
  const parsed=CatalogPublicationReceiptV1Schema.safeParse({schemaVersion:1,contract:'topomare.rockdb.publication-receipt.v1',
    sourceSystem:'ROCKDEV',sourceRecordId:row.source_record_id,sourceVersion:row.source_version,submittedByUserId:row.submitted_by,
    payloadSha256:row.payload_sha256,requestSha256:row.request_sha256,resultSha256:row.result_sha256,
    publishedAt:new Date(row.published_at).toISOString(),result:row.result});
  if(!parsed.success||parsed.data.result.proposalId!==proposalId||
    createHash('sha256').update(canonicalJson(parsed.data.result)).digest('hex')!==parsed.data.resultSha256)
    throw new PublicationReceiptReadError('publication_receipt_invalid');
  return parsed.data;
}
