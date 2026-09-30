import { createHash } from "node:crypto";
import { canonicalJson, CatalogMediaCopyReceiptV1Schema, CatalogMediaCopyRequestV1Schema,
  CatalogPhotoReplacementReceiptSchema, CatalogPhotoReplacementRequestSchema,
  type CatalogMediaCopyReceiptV1, type CatalogMediaCopyRequestV1,
  type CatalogPhotoReplacementRequest, type RockdevPhotoReplacementEvidence } from "@topomare/rockdb-contracts";
import type { PoolClient } from "pg";
import type { CatalogMediaObjectImporter } from "./catalog-media-import-service.js";
import type { DatabasePool } from "./database.js";
import type { RockdevEvidenceProvider } from "./rockdev-evidence-provider.js";

const digest=(value:unknown)=>createHash("sha256").update(canonicalJson(value)).digest("hex");
const fail=(code:string,message:string)=>new CatalogPhotoReplacementError(code,message);
type Link={id:string;accepted_proposal_id:string;drawing_document_id:string;topo_entity_id:string;
  state:string;accepted_by:string};
type Topo={entity_id:string;photo_asset_id:string;export_asset_id:string;background_sha256:string;
  drawing_document_id:string;media_checkpoint_id:string;current_version:number;entity_state:string};
type Mapping={rockdev_problem_id:string;stable_code:string;layer_id:string;sort_order:number;
  problem_entity_id:string;current_version:number;state:string;canonical_name:string|null;
  grade_system:string|null;grade_value:string|null;description:string|null};

export class CatalogPhotoReplacementError extends Error {
  constructor(readonly code:string,message:string){super(message);}
}

function copyId(role:string,request:CatalogPhotoReplacementRequest,sha:string) {
  const bytes=createHash("sha256").update(`catalog-photo-replacement-v1\n${role}\n${request.linkId}\n${request.replacementId}\n${sha}`)
    .digest().subarray(0,16);
  bytes[6]=(bytes[6]!&0x0f)|0x50;bytes[8]=(bytes[8]!&0x3f)|0x80;
  const hex=bytes.toString("hex");return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}

export class CatalogPhotoReplacementService {
  constructor(private readonly pool:DatabasePool,private readonly importer:CatalogMediaObjectImporter,
    private readonly provider:RockdevEvidenceProvider) {}

  async replace(input:CatalogPhotoReplacementRequest,actorId:string,authorizationDecisionId:string) {
    const request=CatalogPhotoReplacementRequestSchema.parse(input),requestSha=digest(request);
    const previous=await this.replay(request,requestSha);
    if(previous)return previous;
    if(!this.provider.loadReplacement)throw fail("evidence_unavailable","Rockdev replacement evidence provider is unavailable");
    const evidence=await this.provider.loadReplacement(request.replacementId,requestSha);
    this.assertEvidence(request,requestSha,evidence);
    const linkContext=(await this.pool.query<Link&{topo_local_ref:string}>(`
      SELECT link.*,proposal_link.source_entity_ref topo_local_ref
      FROM catalog.managed_source_links link
      JOIN catalog.proposal_entity_links proposal_link
        ON proposal_link.proposal_id=link.accepted_proposal_id
          AND proposal_link.entity_id=link.topo_entity_id
      WHERE link.id=$1`,[request.linkId])).rows[0];
    if(!linkContext)throw fail("link_not_found","Managed Catalog link was not found");
    const photoRequest=CatalogMediaCopyRequestV1Schema.parse({schemaVersion:1,
      requestId:copyId("photo",request,evidence.photo.sha256),proposalId:linkContext.accepted_proposal_id,
      topoLocalRef:linkContext.topo_local_ref,source:evidence.photo});
    const renderRequest=CatalogMediaCopyRequestV1Schema.parse({schemaVersion:1,
      requestId:copyId("render",request,evidence.render.source.sha256),proposalId:linkContext.accepted_proposal_id,
      topoLocalRef:linkContext.topo_local_ref,source:evidence.render.source});
    let photoReceipt:CatalogMediaCopyReceiptV1,renderReceipt:CatalogMediaCopyReceiptV1;
    try{[photoReceipt,renderReceipt]=await Promise.all([this.importer.copy(photoRequest),this.importer.copy(renderRequest)]);}
    catch{throw fail("media_copy_failed","Catalog could not copy and verify the replacement media");}
    this.assertCopy(photoRequest,photoReceipt);this.assertCopy(renderRequest,renderReceipt);
    if(Date.parse(evidence.expiresAt)<=Date.now())throw fail("evidence_stale","Replacement evidence expired before publication");

    const client=await this.pool.connect();
    try{await client.query("BEGIN");
      const link=(await client.query<Link>(`SELECT * FROM catalog.managed_source_links WHERE id=$1 FOR UPDATE`,
      [request.linkId])).rows[0];
      if(!link)throw fail("link_not_found","Managed Catalog link was not found");
      const replay=(await client.query<{request_sha256:string;response_payload:unknown}>(`
        SELECT request_sha256,response_payload FROM catalog.photo_replacement_requests
        WHERE link_id=$1 AND idempotency_key=$2`,[link.id,request.idempotencyKey])).rows[0];
      if(replay){if(replay.request_sha256!==requestSha)throw fail("idempotency_conflict","Replacement key was reused");
        await client.query("COMMIT");return CatalogPhotoReplacementReceiptSchema.parse({...replay.response_payload as object,replayed:true});}
      if(link.state!=="ACTIVE"||link.drawing_document_id!==request.sourceDrawingDocumentId)
        throw fail("link_changed","Managed Catalog link changed before replacement");
      const topo=(await client.query<Topo>(`SELECT topo.*,entity.current_version,entity.state::text entity_state
        FROM catalog.topos topo JOIN catalog.entities entity ON entity.id=topo.entity_id
        WHERE topo.entity_id=$1 FOR UPDATE OF topo,entity`,[link.topo_entity_id])).rows[0];
      if(!topo||topo.entity_state!=="PUBLISHED"||topo.current_version!==request.expectedTopoVersion||
        topo.drawing_document_id!==request.sourceDrawingDocumentId)throw fail("catalog_version_conflict",
        "Catalog topo version changed before replacement");
      const oldPhoto=(await client.query<{protected_photo_id:string}>(`
        SELECT candidate_photo_id protected_photo_id FROM catalog.managed_photo_media_versions
        WHERE topo_entity_id=$1 AND entity_version<=$2 ORDER BY entity_version DESC LIMIT 1`,
      [topo.entity_id,topo.current_version])).rows[0] ??
        (await client.query<{protected_photo_id:string}>(`SELECT protected_photo_id FROM catalog.topo_media_checkpoints
          WHERE id=$1`,[topo.media_checkpoint_id])).rows[0];
      if(oldPhoto?.protected_photo_id!==request.sourcePhotoId)throw fail("source_photo_conflict",
        "Catalog photo changed before replacement");
      const mappings=(await client.query<Mapping>(`
        SELECT mapping.rockdev_problem_id,mapping.stable_code,mapping.layer_id,mapping.sort_order,
          mapping.problem_entity_id,entity.current_version,entity.state::text state,
          problem.canonical_name,problem.grade_system,problem.grade_value,problem.description
        FROM catalog.managed_problem_mappings mapping
        JOIN catalog.entities entity ON entity.id=mapping.problem_entity_id
        JOIN catalog.problems problem ON problem.entity_id=entity.id
        WHERE mapping.link_id=$1 ORDER BY mapping.stable_code FOR UPDATE OF entity`,[link.id])).rows;
      const active=mappings.filter((mapping)=>mapping.state==="PUBLISHED");
      if(active.length!==evidence.problems.length)throw fail("problem_set_conflict",
        "Catalog problem set changed before replacement");
      const bySource=new Map(active.map((mapping)=>[mapping.rockdev_problem_id,mapping]));
      for(const problem of evidence.problems){
        const mapping=bySource.get(problem.sourceProblemId);
        if(!mapping||mapping.stable_code!==problem.stableCode||
          mapping.problem_entity_id!==problem.catalogEntityId||
          mapping.current_version!==problem.expectedCatalogVersion||
          mapping.canonical_name!==problem.problemName||
          mapping.grade_system!==(problem.grade?.system??null)||
          mapping.grade_value!==(problem.grade?.value??null)||
          mapping.description!==problem.description)
          throw fail("problem_metadata_conflict","Catalog problem identity or metadata changed");
        const characteristics=(await client.query<{key:string;value_schema_version:number;
          resolution:string;payload:unknown}>(`
          SELECT key::text,value_schema_version,resolution::text,payload
          FROM catalog.entity_characteristics WHERE entity_id=$1 ORDER BY key`,
        [mapping.problem_entity_id])).rows.map((item)=>({key:item.key,
          valueSchemaVersion:item.value_schema_version,resolution:item.resolution,value:item.payload}));
        if(canonicalJson(characteristics)!==canonicalJson(problem.characteristics))throw fail(
          "problem_metadata_conflict","Catalog problem characteristics changed");
      }
      const version=topo.current_version+1;
      const photoAssetId=await this.recordAsset(client,link.accepted_by,photoReceipt);
      const renderAssetId=await this.recordAsset(client,link.accepted_by,renderReceipt);
      await client.query(`UPDATE catalog.topos SET photo_asset_id=$2,export_asset_id=$3,
        background_sha256=$4,drawing_document_id=$5,managed_drawing_revision_id=$6,
        managed_revision_number=$7,managed_rendered_png_sha256=$8,managed_render_verified_at=$9
        WHERE entity_id=$1`,[topo.entity_id,photoAssetId,renderAssetId,evidence.photo.canonicalPixelSha256,
        request.candidateDrawingDocumentId,evidence.render.drawingRevisionId,evidence.render.revisionNumber,
        evidence.render.source.sha256,renderReceipt.verifiedAt]);
      await client.query(`UPDATE catalog.managed_source_links SET drawing_document_id=$2 WHERE id=$1`,
        [link.id,request.candidateDrawingDocumentId]);
      for(const problem of evidence.problems)await client.query(`UPDATE catalog.managed_problem_mappings
        SET rockdev_problem_id=$3,layer_id=$4 WHERE link_id=$1 AND rockdev_problem_id=$2`,
      [link.id,problem.sourceProblemId,problem.candidateProblemId,problem.semanticLayerId]);
      await client.query(`DELETE FROM catalog.topo_lines WHERE topo_entity_id=$1`,[topo.entity_id]);
      for(const mapping of active){const problem=evidence.problems.find((item)=>item.sourceProblemId===mapping.rockdev_problem_id)!;
        await client.query(`INSERT INTO catalog.topo_lines(topo_entity_id,problem_entity_id,layer_id,label,sort_order)
          VALUES($1,$2,$3,$4,$5)`,[topo.entity_id,mapping.problem_entity_id,problem.semanticLayerId,
          mapping.stable_code,mapping.sort_order]);}
      await client.query(`UPDATE catalog.entities SET current_version=$2 WHERE id=$1`,[topo.entity_id,version]);
      const history={schemaVersion:4,sourceSystem:"ROCKDEV",managed:{linkId:link.id,
        sourceRevision:request.replacementId,operation:"PHOTO_REPLACE"},
        change:{request,evidenceSha256:evidence.evidenceSha256}};
      await client.query(`INSERT INTO catalog.entity_versions(entity_id,version,proposal_id,snapshot,
        snapshot_sha256,published_by,managed_link_id,managed_source_revision)
        VALUES($1,$2,NULL,$3::jsonb,$4,NULL,$5,$6)`,
      [topo.entity_id,version,canonicalJson(history),digest(history),link.id,request.replacementId]);
      await client.query(`INSERT INTO catalog.managed_entity_versions(link_id,entity_id,version,
        source_revision,operation,snapshot,snapshot_sha256)
        VALUES($1,$2,$3,$4,'UPDATE',$5::jsonb,$6)`,
      [link.id,topo.entity_id,version,request.replacementId,canonicalJson(request),digest(request)]);
      await client.query(`INSERT INTO catalog.managed_topo_media_versions(link_id,topo_entity_id,
        entity_version,source_revision,drawing_revision_id,drawing_revision_number,
        copy_request,copy_request_sha256,copy_receipt,copy_receipt_sha256,
        export_asset_id,rendered_png_sha256,verified_at)
        VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9::jsonb,$10,$11,$12,$13)`,
      [link.id,topo.entity_id,version,request.replacementId,evidence.render.drawingRevisionId,
        evidence.render.revisionNumber,canonicalJson(renderRequest),digest(renderRequest),
        canonicalJson(renderReceipt),renderReceipt.receiptSha256,renderAssetId,
        evidence.render.source.sha256,renderReceipt.verifiedAt]);
      await client.query(`INSERT INTO catalog.managed_photo_media_versions(link_id,topo_entity_id,
        entity_version,replacement_id,source_photo_id,candidate_photo_id,
        candidate_drawing_document_id,drawing_revision_id,photo_asset_id,export_asset_id,
        background_pixel_sha256,photo_copy_request,photo_copy_request_sha256,
        photo_copy_receipt,photo_copy_receipt_sha256,evidence_sha256,verified_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
      [link.id,topo.entity_id,version,request.replacementId,request.sourcePhotoId,
        request.candidatePhotoId,request.candidateDrawingDocumentId,evidence.render.drawingRevisionId,
        photoAssetId,renderAssetId,evidence.photo.canonicalPixelSha256,canonicalJson(photoRequest),
        digest(photoRequest),canonicalJson(photoReceipt),photoReceipt.receiptSha256,
        evidence.evidenceSha256,photoReceipt.verifiedAt]);
      const receipt=CatalogPhotoReplacementReceiptSchema.parse({schemaVersion:1,
        contract:"topomare.rockdb.photo-replacement.v1",replacementId:request.replacementId,
        linkId:link.id,requestSha256:requestSha,topoEntityId:topo.entity_id,topoVersion:version,
        sourcePhotoId:request.sourcePhotoId,candidatePhotoId:request.candidatePhotoId,
        candidateDrawingDocumentId:request.candidateDrawingDocumentId,
        drawingRevisionId:evidence.render.drawingRevisionId,photoAssetId,renderAssetId,
        photoCopyReceiptSha256:photoReceipt.receiptSha256,
        renderCopyReceiptSha256:renderReceipt.receiptSha256,
        problems:evidence.problems.map((item)=>({sourceProblemId:item.sourceProblemId,
          candidateProblemId:item.candidateProblemId,catalogEntityId:item.catalogEntityId,
          catalogVersion:item.expectedCatalogVersion,stableCode:item.stableCode})),
        publishedAt:new Date().toISOString(),replayed:false});
      await client.query(`INSERT INTO catalog.photo_replacement_requests(link_id,idempotency_key,
        replacement_id,request_sha256,request_payload,evidence,evidence_sha256,response_payload)
        VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,$8::jsonb)`,
      [link.id,request.idempotencyKey,request.replacementId,requestSha,canonicalJson(request),
        canonicalJson(evidence),evidence.evidenceSha256,canonicalJson(receipt)]);
      await client.query(`INSERT INTO audit.events(actor_user_id,authorization_decision_id,
        action,target_type,target_id,detail)
        VALUES($1,$2,'catalog.photo.replacement.published','catalog.topo',$3,$4::jsonb)`,
      [actorId,authorizationDecisionId,topo.entity_id,JSON.stringify({replacementId:request.replacementId,
        sourcePhotoId:request.sourcePhotoId,candidatePhotoId:request.candidatePhotoId,
        newVersion:version})]);
      await client.query("COMMIT");return receipt;
    }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}
    finally{client.release();}
  }

  private assertEvidence(request:CatalogPhotoReplacementRequest,requestSha:string,evidence:RockdevPhotoReplacementEvidence){
    if(evidence.requestSha256!==requestSha||evidence.replacementId!==request.replacementId||
      evidence.sourceSnapshotSha256!==request.sourceSnapshotSha256||
      evidence.sourcePhotoId!==request.sourcePhotoId||
      evidence.candidatePhotoId!==request.candidatePhotoId||
      evidence.sourceDrawingDocumentId!==request.sourceDrawingDocumentId||
      evidence.candidateDrawingDocumentId!==request.candidateDrawingDocumentId||
      evidence.render.drawingRevisionId!==request.drawingRevisionId||
      evidence.problems.some((problem)=>problem.verifiedPixelCount<1))throw fail(
      "evidence_conflict","Rockdev replacement evidence differs from the frozen request");
  }
  private assertCopy(request:CatalogMediaCopyRequestV1,input:CatalogMediaCopyReceiptV1){
    const receipt=CatalogMediaCopyReceiptV1Schema.parse(input),{receiptSha256,...body}=receipt;
    if(receipt.requestId!==request.requestId||receipt.requestSha256!==digest(request)||
      receiptSha256!==digest(body)||receipt.sha256!==request.source.sha256||
      receipt.byteSize!==request.source.byteSize||receipt.mimeType!==request.source.mimeType||
      (request.source.kind==="ROCKDEV_PHOTO"&&(
        receipt.width!==request.source.width||receipt.height!==request.source.height||
        receipt.canonicalPixelSha256!==request.source.canonicalPixelSha256||
        receipt.pixelDecoderSha256!==request.source.pixelDecoderSha256)))throw fail(
      "media_copy_conflict","Catalog media copy receipt does not match verified source");
  }
  private async replay(request:CatalogPhotoReplacementRequest,requestSha:string){
    const row=(await this.pool.query<{request_sha256:string;response_payload:unknown}>(`
      SELECT request_sha256,response_payload FROM catalog.photo_replacement_requests
      WHERE link_id=$1 AND idempotency_key=$2`,[request.linkId,request.idempotencyKey])).rows[0];
    if(!row)return undefined;
    if(row.request_sha256!==requestSha)throw fail("idempotency_conflict","Replacement key was reused");
    return CatalogPhotoReplacementReceiptSchema.parse({...row.response_payload as object,replayed:true});
  }
  private async recordAsset(client:PoolClient,createdBy:string,receipt:CatalogMediaCopyReceiptV1){
    const inserted=await client.query<{id:string}>(`INSERT INTO catalog.media_assets(object_key,sha256,
      mime_type,byte_size,width,height,canonical_pixel_sha256,pixel_decoder_sha256,created_by,created_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
      ON CONFLICT(sha256) DO NOTHING RETURNING id`,[receipt.catalogObjectKey,receipt.sha256,
      receipt.mimeType,receipt.byteSize,receipt.width,receipt.height,
      receipt.canonicalPixelSha256,receipt.pixelDecoderSha256,createdBy,receipt.verifiedAt]);
    if(inserted.rows[0])return inserted.rows[0].id;
    const old=(await client.query<{id:string;object_key:string;mime_type:string;byte_size:string;
      width:number;height:number;canonical_pixel_sha256:string;pixel_decoder_sha256:string}>(`
      SELECT id,object_key,mime_type,byte_size::text,width,height,canonical_pixel_sha256,
        pixel_decoder_sha256 FROM catalog.media_assets WHERE sha256=$1`,[receipt.sha256])).rows[0];
    if(!old||old.object_key!==receipt.catalogObjectKey||old.mime_type!==receipt.mimeType||
      Number(old.byte_size)!==receipt.byteSize||old.width!==receipt.width||old.height!==receipt.height||
      old.canonical_pixel_sha256!==receipt.canonicalPixelSha256||
      old.pixel_decoder_sha256!==receipt.pixelDecoderSha256)throw fail("media_asset_conflict",
      "Existing Catalog media asset differs from the verified replacement bytes");
    return old.id;
  }
}
