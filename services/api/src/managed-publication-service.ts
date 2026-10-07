import {createHash,randomUUID} from "node:crypto";
import {
  canonicalJson,CatalogManagedDisconnectRequestSchema,CatalogManagedLinkCreateRequestSchema,
  CatalogMediaCopyReceiptV1Schema,CatalogMediaCopyRequestV1Schema,
  CatalogManagedPublicationResponseSchema,CatalogManagedRevisionRequestSchema,
  CatalogProposalEnvelopeV4Schema,
  CatalogProposalEnvelopeV5Schema,
  CatalogProposalEnvelopeV6Schema,
  type CatalogManagedLinkCreateRequest,type CatalogManagedRevisionRequest,
  type CatalogMediaCopyReceiptV1,type CatalogMediaCopyRequestV1,
} from "@topomare/rockdb-contracts";
import type {PoolClient} from "pg";
import type {CatalogMediaObjectImporter} from "./catalog-media-import-service.js";
import type {DatabasePool} from "./database.js";

const digest=(value:unknown)=>createHash("sha256").update(canonicalJson(value)).digest("hex");
type LinkRow={id:string;accepted_proposal_id:string;drawing_document_id:string;boulder_entity_id:string;topo_entity_id:string;
  state:"ACTIVE"|"PAUSED_CONFLICT"|"DISCONNECTED";admission_idempotency_key:string;admission_request_sha256:string;accepted_by:string};
type EntityRow={id:string;current_version:number;state:"PUBLISHED"|"RETIRED"};
type MappingRow={rockdev_problem_id:string;stable_code:string;layer_id:string;sort_order:number;
  problem_entity_id:string;current_version:number;state:"PUBLISHED"|"RETIRED"};
type AcceptedEntityRow={source_entity_ref:string;entity_id:string;current_version:number;kind:string;visibility:string};
type PreparedRenderCopy={request:CatalogMediaCopyRequestV1;receipt:CatalogMediaCopyReceiptV1};

function deterministicUuid(domain:string,value:string){const bytes=createHash("sha256").update(`${domain}\n${value}`).digest().subarray(0,16);
  bytes[6]=(bytes[6]!&0x0f)|0x50;bytes[8]=(bytes[8]!&0x3f)|0x80;const hex=bytes.toString("hex");
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;}

export class CatalogManagedPublicationError extends Error{
  constructor(readonly code:string,message:string){super(message);}
}

export class CatalogManagedPublicationService{
  constructor(private readonly pool:DatabasePool,private readonly importer:CatalogMediaObjectImporter){}

  async admit(input:CatalogManagedLinkCreateRequest,curatorId:string,authorizationDecisionId:string){
    const request=CatalogManagedLinkCreateRequestSchema.parse(input),requestSha=digest(request),client=await this.pool.connect();
    try{await client.query("BEGIN");
      const existing=(await client.query<LinkRow>("SELECT * FROM catalog.managed_source_links WHERE accepted_proposal_id=$1 FOR UPDATE",[request.proposalId])).rows[0];
      if(existing){
        if(existing.admission_idempotency_key!==request.idempotencyKey||existing.admission_request_sha256!==requestSha)
          throw new CatalogManagedPublicationError("idempotency_conflict","This accepted proposal is already bound to a different managed link request");
        const response=await this.response(client,existing,true);await client.query("COMMIT");return response;
      }
      const proposal=(await client.query<{source_system:string;state:string;payload:unknown;payload_sha256:string}>(
        "SELECT source_system::text,state::text,payload,payload_sha256 FROM catalog.publication_proposals WHERE id=$1 FOR UPDATE",[request.proposalId])).rows[0];
      if(!proposal)throw new CatalogManagedPublicationError("proposal_not_found","Accepted proposal was not found");
      if(proposal.source_system!=="ROCKDEV"||proposal.state!=="ACCEPTED")
        throw new CatalogManagedPublicationError("proposal_not_accepted","Only an accepted Rockdev proposal can become managed");
      const schemaVersion=(proposal.payload as {schemaVersion?:unknown})?.schemaVersion;
      const envelope=schemaVersion===6?CatalogProposalEnvelopeV6Schema.safeParse(proposal.payload)
        :schemaVersion===5?CatalogProposalEnvelopeV5Schema.safeParse(proposal.payload):CatalogProposalEnvelopeV4Schema.safeParse(proposal.payload);
      if(!envelope.success||digest(envelope.data)!==proposal.payload_sha256)
        throw new CatalogManagedPublicationError("proposal_evidence_invalid","Accepted proposal evidence failed integrity validation");
      const accepted=(await client.query<AcceptedEntityRow>(`SELECT link.source_entity_ref,link.entity_id,
        entity.current_version,entity.kind::text,entity.visibility::text FROM catalog.proposal_entity_links link
        JOIN catalog.entities entity ON entity.id=link.entity_id WHERE link.proposal_id=$1 FOR SHARE OF entity`,
      [request.proposalId])).rows;
      const acceptedByRef=new Map(accepted.map(item=>[item.source_entity_ref,item]));
      const topoChanges=envelope.data.changes.filter(change=>change.entityKind==="TOPO"&&
        change.origin==="ROCKDEV_DRAWPILE"&&change.drawingDocumentId===request.drawingDocumentId);
      if(topoChanges.length!==1)throw new CatalogManagedPublicationError("proposal_evidence_mismatch",
        "Accepted proposal does not contain exactly one matching Rockdev drawing");
      const topoChange=topoChanges[0]!;
      if(topoChange.entityKind!=="TOPO"||topoChange.origin!=="ROCKDEV_DRAWPILE")
        throw new CatalogManagedPublicationError("proposal_evidence_mismatch","Accepted topo evidence has the wrong origin");
      const acceptedTopo=acceptedByRef.get(topoChange.localRef);
      if(!acceptedTopo||acceptedTopo.kind!=="TOPO")throw new CatalogManagedPublicationError("proposal_evidence_mismatch",
        "Accepted proposal topo mapping is unavailable");
      const derivedProblems:{rockdevProblemId:string;stableCode:string;layerId:string;sortOrder:number;entityId:string;version:number;boulderEntityId:string}[]=[];
      for(const [sortOrder,line] of topoChange.lines.entries()){
        if(line.problem.kind!=="SOURCE")throw new CatalogManagedPublicationError("proposal_evidence_mismatch",
          "Managed Rockdev topo lines must reference problems accepted in the same proposal");
        const problemRef=line.problem.localRef;
        const problemChange=envelope.data.changes.find(change=>change.entityKind==="PROBLEM"&&change.localRef===problemRef);
        const acceptedProblem=acceptedByRef.get(problemRef);
        const identity=/^line:([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}):problem$/iu.exec(problemRef);
        if(!problemChange||problemChange.entityKind!=="PROBLEM"||!acceptedProblem||acceptedProblem.kind!=="PROBLEM"||!identity)
          throw new CatalogManagedPublicationError("proposal_evidence_mismatch","Accepted proposal problem mapping is invalid");
        const boulderEntityId=problemChange.boulder.kind==="SOURCE"
          ? acceptedByRef.get(problemChange.boulder.localRef)?.entity_id : problemChange.boulder.catalogEntityId;
        if(!boulderEntityId)throw new CatalogManagedPublicationError("proposal_evidence_mismatch",
          "Accepted proposal Boulder mapping is unavailable");
        derivedProblems.push({rockdevProblemId:identity[1]!.toLowerCase(),stableCode:problemChange.stableCode,layerId:line.layerId,sortOrder,
          entityId:acceptedProblem.entity_id,version:acceptedProblem.current_version,boulderEntityId});
      }
      const boulderIds=new Set(derivedProblems.map(item=>item.boulderEntityId));
      if(boulderIds.size!==1)throw new CatalogManagedPublicationError("proposal_evidence_mismatch",
        "Managed topo problems do not share one accepted Boulder");
      const boulderEntityId=[...boulderIds][0]!;
      const requestedProblems=new Map(request.problems.map(item=>[item.rockdevProblemId,item]));
      if(request.topoEntityId!==acceptedTopo.entity_id||request.topoVersion!==acceptedTopo.current_version||
        request.visibility!==acceptedTopo.visibility||request.boulderEntityId!==boulderEntityId||
        request.problems.length!==derivedProblems.length||derivedProblems.some(item=>{
          const supplied=requestedProblems.get(item.rockdevProblemId);
          return !supplied||supplied.stableCode!==item.stableCode||supplied.entityId!==item.entityId||supplied.version!==item.version;
        }))throw new CatalogManagedPublicationError("proposal_evidence_mismatch",
          "Managed link request differs from the accepted proposal evidence");
      await this.assertEntity(client,acceptedTopo.entity_id,"TOPO",acceptedTopo.current_version,acceptedTopo.visibility);
      await this.assertEntity(client,boulderEntityId,"PLACE");
      const linkId=randomUUID();
      await client.query(`INSERT INTO catalog.managed_source_links(id,accepted_proposal_id,drawing_document_id,boulder_entity_id,
        topo_entity_id,visibility,admission_idempotency_key,admission_request_sha256,accepted_by,accepted_authorization_decision_id)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,[linkId,request.proposalId,request.drawingDocumentId,boulderEntityId,
        acceptedTopo.entity_id,acceptedTopo.visibility,request.idempotencyKey,requestSha,curatorId,authorizationDecisionId]);
      for(const item of derivedProblems){
        await this.assertEntity(client,item.entityId,"PROBLEM",item.version);
        const updated=await client.query(`UPDATE catalog.problems SET stable_code=coalesce(stable_code,$2)
          WHERE entity_id=$1 AND (stable_code IS NULL OR stable_code=$2)`,[item.entityId,item.stableCode]);
        if(updated.rowCount!==1)throw new CatalogManagedPublicationError("stable_code_conflict","Catalog problem has a different Rockdev stable code");
        await client.query(`INSERT INTO catalog.managed_problem_mappings(link_id,rockdev_problem_id,stable_code,layer_id,sort_order,problem_entity_id)
          VALUES($1,$2,$3,$4,$5,$6)`,[linkId,item.rockdevProblemId,item.stableCode,item.layerId,item.sortOrder,item.entityId]);
      }
      await client.query(`INSERT INTO audit.events(actor_user_id,authorization_decision_id,action,target_type,target_id,detail)
        VALUES($1,$2,'catalog.managed_link.accepted','catalog.managed_source_link',$3,$4::jsonb)`,
      [curatorId,authorizationDecisionId,linkId,JSON.stringify({proposalId:request.proposalId,drawingDocumentId:request.drawingDocumentId})]);
      const link=(await client.query<LinkRow>("SELECT * FROM catalog.managed_source_links WHERE id=$1",[linkId])).rows[0]!;
      const response=await this.response(client,link,false);await client.query("COMMIT");return response;
    }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}finally{client.release();}
  }

  async apply(input:CatalogManagedRevisionRequest){
    const request=CatalogManagedRevisionRequestSchema.parse(input),requestSha=digest(request);
    const preparedRender=await this.prepareRenderCopy(request,requestSha),client=await this.pool.connect();
    try{await client.query("BEGIN");
      const link=(await client.query<LinkRow>("SELECT * FROM catalog.managed_source_links WHERE id=$1 FOR UPDATE",[request.linkId])).rows[0];
      if(!link)throw new CatalogManagedPublicationError("link_not_found","Managed source link was not found");
      const replay=(await client.query<{request_sha256:string;response_payload:unknown}>(`SELECT request_sha256,response_payload
        FROM catalog.managed_revision_requests WHERE link_id=$1 AND idempotency_key=$2`,[link.id,request.idempotencyKey])).rows[0];
      if(replay){if(replay.request_sha256!==requestSha)throw new CatalogManagedPublicationError("idempotency_conflict","Managed revision key was reused");
        await client.query("COMMIT");return CatalogManagedPublicationResponseSchema.parse({...replay.response_payload as object,replayed:true});}
      if(link.state==="DISCONNECTED")throw new CatalogManagedPublicationError("link_disconnected","Managed publication was disconnected by a curator");
      if(link.state==="PAUSED_CONFLICT")throw new CatalogManagedPublicationError("link_paused","Managed publication needs curator attention");
      const mappings=await this.mappings(client,link.id),mappingBySource=new Map(mappings.map(item=>[item.rockdev_problem_id,item]));
      let conflict:{entityId:string;expectedVersion:number;actualVersion:number}|undefined;
      const ordered=[...request.operations.filter(operation=>!operation.operation.startsWith("TOPO_")),
        ...request.operations.filter(operation=>operation.operation.startsWith("TOPO_"))];
      for(const operation of ordered){
        if(operation.operation==="PROBLEM_CREATE"){
          if(mappingBySource.has(operation.rockdevProblemId))throw new CatalogManagedPublicationError("mapping_exists","Rockdev problem is already mapped");
          if(operation.boulderEntityId!==link.boulder_entity_id)throw new CatalogManagedPublicationError("boulder_mismatch","New problem must remain on the accepted Boulder");
          continue;
        }
        const target="rockdevProblemId" in operation
          ?mappingBySource.get(operation.rockdevProblemId):await this.entity(client,link.topo_entity_id);
        if(!target)throw new CatalogManagedPublicationError("mapping_not_found","Managed problem mapping was not found");
        if(operation.operation==="PROBLEM_UPDATE"&&"stable_code" in target&&target.stable_code!==operation.stableCode)
          throw new CatalogManagedPublicationError("stable_code_immutable","Managed problem stable codes cannot change");
        if(target.current_version!==operation.expectedCatalogVersion){conflict={entityId:"id" in target?target.id:target.problem_entity_id,
          expectedVersion:operation.expectedCatalogVersion,actualVersion:target.current_version};break;}
      }
      if(conflict){await client.query("UPDATE catalog.managed_source_links SET state='PAUSED_CONFLICT',conflict_detail=$2::jsonb WHERE id=$1",
        [link.id,JSON.stringify(conflict)]);const paused={...(await this.response(client,{...link,state:"PAUSED_CONFLICT"},false)),conflict};
        await this.storeRequest(client,request,requestSha,paused);await client.query("COMMIT");return paused;}
      // Relationship changes must be visible before the topo snapshot is rebuilt,
      // regardless of the caller's operation ordering.
      for(const operation of ordered){
        if(operation.operation==="PROBLEM_CREATE"){
          const entityId=randomUUID();
          await client.query("INSERT INTO catalog.entities(id,kind,visibility,state,current_version) VALUES($1,'PROBLEM',$2,'PUBLISHED',1)",
            [entityId,operation.visibility]);
          await client.query(`INSERT INTO catalog.problems(entity_id,boulder_entity_id,canonical_name,stable_code,grade_system,grade_value,description)
            VALUES($1,$2,$3,$4,$5,$6,$7)`,[entityId,link.boulder_entity_id,operation.problemName,operation.stableCode,
            operation.grade?.system??null,operation.grade?.value??null,operation.description]);
          const sortOrder=mappings.reduce((maximum,item)=>Math.max(maximum,item.sort_order),-1)+1;
          await client.query(`INSERT INTO catalog.managed_problem_mappings(link_id,rockdev_problem_id,stable_code,layer_id,sort_order,problem_entity_id)
            VALUES($1,$2,$3,$4,$5,$6)`,[link.id,operation.rockdevProblemId,operation.stableCode,operation.layerId,sortOrder,entityId]);
          const created:MappingRow={rockdev_problem_id:operation.rockdevProblemId,stable_code:operation.stableCode,
            layer_id:operation.layerId,sort_order:sortOrder,problem_entity_id:entityId,current_version:1,state:"PUBLISHED"};
          mappings.push(created);mappingBySource.set(operation.rockdevProblemId,created);
          await this.characteristics(client,entityId,link.accepted_proposal_id,operation.characteristics);
          await this.version(client,link.id,entityId,1,request.sourceRevision,"CREATE",operation);
        }else if(operation.operation==="PROBLEM_UPDATE"){
          const mapping=mappingBySource.get(operation.rockdevProblemId)!;const version=operation.expectedCatalogVersion+1;
          await client.query(`UPDATE catalog.problems SET canonical_name=$2,stable_code=$3,grade_system=$4,grade_value=$5,description=$6 WHERE entity_id=$1`,
            [mapping.problem_entity_id,operation.problemName,operation.stableCode,operation.grade?.system??null,operation.grade?.value??null,operation.description]);
          await client.query("UPDATE catalog.entities SET current_version=$2 WHERE id=$1",[mapping.problem_entity_id,version]);
          await this.characteristics(client,mapping.problem_entity_id,link.accepted_proposal_id,operation.characteristics);
          await this.version(client,link.id,mapping.problem_entity_id,version,request.sourceRevision,"UPDATE",operation);
        }else{
          const entityId="rockdevProblemId" in operation
            ?mappingBySource.get(operation.rockdevProblemId)!.problem_entity_id:link.topo_entity_id;
          const version=operation.expectedCatalogVersion+1;
          let managedAssetId:string|undefined;
          if(operation.operation==="TOPO_UPDATE"){
            if(!preparedRender)throw new CatalogManagedPublicationError("media_copy_missing","Managed topo revision lacks a verified media copy");
            managedAssetId=await this.recordAsset(client,link.accepted_by,preparedRender.receipt);
            await client.query(`UPDATE catalog.topos SET managed_drawing_revision_id=$2,
              managed_revision_number=$3,managed_rendered_png_sha256=$4,managed_render_verified_at=$5,export_asset_id=$6 WHERE entity_id=$1`,
            [entityId,operation.render.drawingRevisionId,operation.render.revisionNumber,operation.render.source.sha256,
              preparedRender.receipt.verifiedAt,managedAssetId]);
            await client.query("DELETE FROM catalog.topo_lines WHERE topo_entity_id=$1",[entityId]);
            for(const mapping of await this.mappings(client,link.id))if(mapping.state==="PUBLISHED")await client.query(`INSERT INTO catalog.topo_lines(
              topo_entity_id,problem_entity_id,layer_id,label,sort_order) VALUES($1,$2,$3,$4,$5)`,
            [entityId,mapping.problem_entity_id,mapping.layer_id,mapping.stable_code,mapping.sort_order]);
          }
          const state=operation.operation.endsWith("RETIRE")?"RETIRED":operation.operation.endsWith("REACTIVATE")?"PUBLISHED":undefined;
          await client.query(`UPDATE catalog.entities SET current_version=$2${state?",state=$3::catalog.entity_state":""} WHERE id=$1`,
            state?[entityId,version,state]:[entityId,version]);
          await this.version(client,link.id,entityId,version,request.sourceRevision,
            operation.operation.endsWith("RETIRE")?"RETIRE":operation.operation.endsWith("REACTIVATE")?"REACTIVATE":"UPDATE",operation);
          if(operation.operation==="TOPO_UPDATE")await client.query(`INSERT INTO catalog.managed_topo_media_versions(
            link_id,topo_entity_id,entity_version,source_revision,drawing_revision_id,drawing_revision_number,
            copy_request,copy_request_sha256,copy_receipt,copy_receipt_sha256,export_asset_id,rendered_png_sha256,verified_at)
            VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9::jsonb,$10,$11,$12,$13)`,[link.id,entityId,version,request.sourceRevision,
            operation.render.drawingRevisionId,operation.render.revisionNumber,canonicalJson(preparedRender!.request),digest(preparedRender!.request),
            canonicalJson(preparedRender!.receipt),preparedRender!.receipt.receiptSha256,managedAssetId!,operation.render.source.sha256,
            preparedRender!.receipt.verifiedAt]);
        }
      }
      const response=await this.response(client,link,false);await this.storeRequest(client,request,requestSha,response);
      await client.query(`INSERT INTO audit.events(actor_service,action,target_type,target_id,detail)
        VALUES('rockdev-managed-publication','catalog.managed_revision.applied','catalog.managed_source_link',$1,$2::jsonb)`,
      [link.id,JSON.stringify({sourceRevision:request.sourceRevision,idempotencyKey:request.idempotencyKey})]);
      await client.query("COMMIT");return response;
    }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}finally{client.release();}
  }

  async disconnect(linkId:string,input:unknown,curatorId:string,authorizationDecisionId:string){
    const request=CatalogManagedDisconnectRequestSchema.parse(input),client=await this.pool.connect();
    try{await client.query("BEGIN");const link=(await client.query<LinkRow&{disconnect_mutation_id:string|null}>(
      "SELECT * FROM catalog.managed_source_links WHERE id=$1 FOR UPDATE",[linkId])).rows[0];
      if(!link)throw new CatalogManagedPublicationError("link_not_found","Managed source link was not found");
      const transitioned=link.state!=="DISCONNECTED";
      if(!transitioned){
        if(link.disconnect_mutation_id!==request.mutationId)throw new CatalogManagedPublicationError("already_disconnected","Managed link was disconnected by another decision");
      }else await client.query(`UPDATE catalog.managed_source_links SET state='DISCONNECTED',conflict_detail=NULL,disconnected_by=$2,
        disconnected_authorization_decision_id=$3,disconnect_mutation_id=$4,disconnected_at=clock_timestamp(),disconnect_reason=$5 WHERE id=$1`,
      [linkId,curatorId,authorizationDecisionId,request.mutationId,request.reason]);
      if(transitioned)await client.query(`INSERT INTO audit.events(actor_user_id,authorization_decision_id,action,target_type,target_id,detail)
        VALUES($1,$2,'catalog.managed_link.disconnected','catalog.managed_source_link',$3,$4::jsonb)`,
      [curatorId,authorizationDecisionId,linkId,JSON.stringify({reason:request.reason,mutationId:request.mutationId})]);
      await client.query("COMMIT");return {linkId,state:"DISCONNECTED" as const,replayed:link.state==="DISCONNECTED"};
    }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}finally{client.release();}
  }

  private async prepareRenderCopy(request:CatalogManagedRevisionRequest,requestSha:string):Promise<PreparedRenderCopy|undefined>{
    const render=request.operations.find(operation=>operation.operation==="TOPO_UPDATE");
    if(!render)return undefined;
    const replay=(await this.pool.query<{request_sha256:string}>(`SELECT request_sha256 FROM catalog.managed_revision_requests
      WHERE link_id=$1 AND idempotency_key=$2`,[request.linkId,request.idempotencyKey])).rows[0];
    if(replay){if(replay.request_sha256!==requestSha)throw new CatalogManagedPublicationError("idempotency_conflict","Managed revision key was reused");
      return undefined;}
    const context=(await this.pool.query<LinkRow&{topo_local_ref:string}>(`SELECT link.*,proposal_link.source_entity_ref topo_local_ref
      FROM catalog.managed_source_links link JOIN catalog.proposal_entity_links proposal_link
        ON proposal_link.proposal_id=link.accepted_proposal_id AND proposal_link.entity_id=link.topo_entity_id
      WHERE link.id=$1`,[request.linkId])).rows[0];
    if(!context)throw new CatalogManagedPublicationError("link_not_found","Managed source link was not found");
    if(render.render.source.drawingDocumentId!==context.drawing_document_id)
      throw new CatalogManagedPublicationError("media_evidence_mismatch","Managed render belongs to a different drawing document");
    const copyRequest=CatalogMediaCopyRequestV1Schema.parse({schemaVersion:1,
      requestId:deterministicUuid("catalog-managed-topo-copy-v1",`${request.linkId}\n${request.idempotencyKey}\n${render.render.source.sha256}`),
      proposalId:context.accepted_proposal_id,topoLocalRef:context.topo_local_ref,source:render.render.source});
    let receiptInput:CatalogMediaCopyReceiptV1;
    try{receiptInput=await this.importer.copy(copyRequest);}catch{
      throw new CatalogManagedPublicationError("media_copy_failed","Catalog could not copy and verify the managed topo render");}
    const parsed=CatalogMediaCopyReceiptV1Schema.safeParse(receiptInput);
    if(!parsed.success)throw new CatalogManagedPublicationError("copy_receipt_invalid","Managed topo copy receipt is invalid");
    const receipt=parsed.data,{receiptSha256:_receiptSha256,...receiptBody}=receipt;
    if(receipt.requestId!==copyRequest.requestId||receipt.requestSha256!==digest(copyRequest)||receipt.receiptSha256!==digest(receiptBody)
      ||receipt.sha256!==copyRequest.source.sha256||receipt.byteSize!==copyRequest.source.byteSize||receipt.mimeType!=="image/png")
      throw new CatalogManagedPublicationError("copy_receipt_invalid","Managed topo copy receipt is not bound to the frozen request");
    return {request:copyRequest,receipt};
  }

  private async recordAsset(client:PoolClient,createdBy:string,receipt:CatalogMediaCopyReceiptV1){
    const inserted=await client.query<{id:string}>(`INSERT INTO catalog.media_assets(object_key,sha256,mime_type,byte_size,width,height,
      canonical_pixel_sha256,pixel_decoder_sha256,created_by,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
      ON CONFLICT(sha256) DO NOTHING RETURNING id`,[receipt.catalogObjectKey,receipt.sha256,receipt.mimeType,receipt.byteSize,
      receipt.width,receipt.height,receipt.canonicalPixelSha256,receipt.pixelDecoderSha256,createdBy,receipt.verifiedAt]);
    if(inserted.rows[0])return inserted.rows[0].id;
    const existing=(await client.query<{id:string;object_key:string;byte_size:string;mime_type:string;width:number;height:number;
      canonical_pixel_sha256:string;pixel_decoder_sha256:string}>(`SELECT id,object_key,byte_size::text,mime_type,width,height,
      canonical_pixel_sha256,pixel_decoder_sha256 FROM catalog.media_assets WHERE sha256=$1`,[receipt.sha256])).rows[0];
    if(!existing||existing.object_key!==receipt.catalogObjectKey||Number(existing.byte_size)!==receipt.byteSize||
      existing.mime_type!==receipt.mimeType||existing.width!==receipt.width||existing.height!==receipt.height||
      existing.canonical_pixel_sha256!==receipt.canonicalPixelSha256||existing.pixel_decoder_sha256!==receipt.pixelDecoderSha256)
      throw new CatalogManagedPublicationError("media_asset_conflict","Managed render conflicts with retained Catalog media");
    return existing.id;
  }

  private async assertEntity(client:PoolClient,id:string,kind:"PLACE"|"PROBLEM"|"TOPO",version?:number,visibility?:string){
    const row=(await client.query<{kind:string;current_version:number;state:string;visibility:string}>(
      "SELECT kind::text,current_version,state::text,visibility::text FROM catalog.entities WHERE id=$1 FOR SHARE",[id])).rows[0];
    if(!row||row.kind!==kind||row.state!=="PUBLISHED")throw new CatalogManagedPublicationError("entity_mismatch",`Managed ${kind} entity is unavailable`);
    if(version!==undefined&&row.current_version!==version)throw new CatalogManagedPublicationError("catalog_version_conflict","Catalog entity version changed before admission");
    if(visibility!==undefined&&row.visibility!==visibility)throw new CatalogManagedPublicationError("visibility_mismatch","Managed topo visibility differs from admission");
  }
  private async entity(client:PoolClient,id:string){return (await client.query<EntityRow>(
    "SELECT id,current_version,state::text state FROM catalog.entities WHERE id=$1 FOR UPDATE",[id])).rows[0]!;}
  private async mappings(client:PoolClient,linkId:string){return (await client.query<MappingRow>(`SELECT mapping.rockdev_problem_id,mapping.stable_code,
    mapping.layer_id,mapping.sort_order,mapping.problem_entity_id,entity.current_version,entity.state::text state FROM catalog.managed_problem_mappings mapping
    JOIN catalog.entities entity ON entity.id=mapping.problem_entity_id WHERE mapping.link_id=$1 ORDER BY mapping.stable_code
    FOR UPDATE OF entity`,[linkId])).rows;}
  private async response(client:PoolClient,link:LinkRow,replayed:boolean){const topo=await this.entity(client,link.topo_entity_id),mappings=await this.mappings(client,link.id);
    return CatalogManagedPublicationResponseSchema.parse({schemaVersion:1,linkId:link.id,state:link.state,replayed,
      mappings:mappings.map(item=>({rockdevProblemId:item.rockdev_problem_id,entityId:item.problem_entity_id,version:item.current_version,state:item.state})),
      topo:{entityId:topo.id,version:topo.current_version,state:topo.state}});}
  private async characteristics(client:PoolClient,entityId:string,proposalId:string,values:Array<{key:string;valueSchemaVersion:number;resolution:string;value:unknown}>){
    await client.query("DELETE FROM catalog.entity_characteristics WHERE entity_id=$1",[entityId]);
    for(const value of values)await client.query(`INSERT INTO catalog.entity_characteristics(entity_id,key,value_schema_version,resolution,payload,updated_by_proposal_id)
      VALUES($1,$2,$3,$4,$5::jsonb,$6)`,[entityId,value.key,value.valueSchemaVersion,value.resolution,JSON.stringify(value.value),proposalId]);
  }
  private async version(client:PoolClient,linkId:string,entityId:string,version:number,sourceRevision:string,operation:string,snapshot:unknown){
    const history={schemaVersion:4,sourceSystem:"ROCKDEV",managed:{linkId,sourceRevision,operation},change:snapshot};
    await client.query(`INSERT INTO catalog.entity_versions(entity_id,version,proposal_id,snapshot,snapshot_sha256,published_by,
      managed_link_id,managed_source_revision) VALUES($1,$2,NULL,$3::jsonb,$4,NULL,$5,$6)`,
    [entityId,version,canonicalJson(history),digest(history),linkId,sourceRevision]);
    await client.query(`INSERT INTO catalog.managed_entity_versions(link_id,entity_id,version,source_revision,operation,snapshot,snapshot_sha256)
      VALUES($1,$2,$3,$4,$5,$6::jsonb,$7)`,[linkId,entityId,version,sourceRevision,operation,canonicalJson(snapshot),digest(snapshot)]);}
  private async storeRequest(client:PoolClient,request:CatalogManagedRevisionRequest,requestSha:string,response:unknown){
    await client.query(`INSERT INTO catalog.managed_revision_requests(link_id,idempotency_key,source_revision,request_sha256,request_payload,response_payload)
      VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb)`,[request.linkId,request.idempotencyKey,request.sourceRevision,requestSha,
      canonicalJson(request),canonicalJson(response)]);}
}
