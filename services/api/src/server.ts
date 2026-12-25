import {DeliveryPageSchema,DeliveryCommitSchema} from '@topomare/rockexplorer/climbing/delivery-pages';
import {CollectionService} from './collection-service.js';
import {registerCollectionRoutes} from './collection-routes.js';
import {registerLogbookRoutes} from './logbook-routes.js';
import {LogbookService} from './logbook-service.js';
import type {CommunityMediaClient} from './community-media-client.js';
import {CommunityMediaError} from './community-media-client.js';
import {registerExplorerAssets,type ExplorerProvider} from './explorer-provider.js';
import {GeographyProviderError} from '@topomare/geography-client';
import {RockdevProjectionService,ProjectionError} from './rockdev-projection-service.js';
import {ExplorerService} from './explorer-service.js';
import {privateTopos} from './private-topos.js';
import {ClimbingExplorer} from './climbing-explorer.js';
import type {ClimbingClient} from '@topomare/rockexplorer/climbing/client';
import {RockSuiteClimbDeliverySchema} from '@topomare/rockexplorer/climbing/climb-delivery';
import {ClimbObsoleteNoticeSchema} from '@topomare/rockexplorer/climbing/obsolete';
import {RockSuiteFacilityContributionSchema} from '@topomare/rockexplorer/climbing/facility-contribution';
import type {ClimbingSourceTransport} from './climbing-source-transport.js';
import {ReviewedFactDeliveryService,type ReviewedDeliveryVerifier} from './reviewed-fact-delivery.js';
import {
  ExplorerIdSchema,
  CatalogPlaceKindV2Schema,
  CatalogCapabilitiesV2Schema,
  CATALOG_PROPOSAL_V2_CONTRACT,
  CATALOG_V2_FAMILY_CONTRACTS,
  CatalogProposalDispositionRequestSchema,
  CatalogProposalEnvelopeV2Schema,
  CatalogClimbingIngestIntakeV1Schema,
  CatalogMediaPresentationAssetSchema,
  requireCatalogCapabilitiesV2,
  CatalogCapabilitiesV3Schema,
  CatalogProposalEnvelopeV3Schema,
  CATALOG_PROPOSAL_V3_CONTRACT,
  CATALOG_V3_FAMILY_CONTRACTS,
  CHARACTERISTIC_REGISTRY_CONTRACT,
  CHARACTERISTIC_REGISTRY_SHA256,
  CHARACTERISTIC_REGISTRY_VERSION,
  requireCatalogCapabilitiesV3,
  CatalogCapabilitiesV4Schema,
  CatalogCapabilitiesV5Schema,
  CatalogCapabilitiesV6Schema,
  CATALOG_V5_FAMILY_CONTRACTS,
  CATALOG_V6_FAMILY_CONTRACTS,
  CatalogProposalEnvelopeV4Schema,
  CatalogProposalEnvelopeV5Schema,
  CatalogProposalEnvelopeV6Schema,
  CATALOG_PROPOSAL_V4_CONTRACT,
  CATALOG_V4_FAMILY_CONTRACTS,
  requireCatalogCapabilitiesV4,
  requireCatalogCapabilitiesV5,
  requireCatalogCapabilitiesV6,
  CatalogProposalReviewSortSchema,
  CatalogProposalSourceSchema,
  CatalogProposalStateSchema,
  CatalogPublicationBodySchema,
  CatalogReadEntityKindSchema,
  CatalogRockdevMediaImportRequestV1Schema,
  CatalogSearchSortSchema,
  CatalogSortDirectionSchema,
  UuidSchema,
  CharacteristicFilterSchema,
  CatalogManagedLinkCreateRequestSchema,
  CatalogManagedRevisionRequestSchema,
  CatalogPhotoReplacementRequestSchema,
  CatalogManagedDisconnectRequestSchema,
} from "@topomare/rockdb-contracts";
import Fastify, { type FastifyRequest, type FastifyReply } from "fastify";
import { z, ZodError } from "zod";
import { recordActorSnapshot } from "./actor-snapshot.js";
import {
  CatalogMediaImportError,
  CatalogMediaImportService,
  type CatalogMediaObjectImporter,
} from "./catalog-media-import-service.js";
import {
  CatalogProposalReviewError,
  CatalogProposalReviewService,
} from "./catalog-proposal-review-service.js";
import { CatalogProposalService, ProposalConflictError } from "./catalog-proposal-service.js";
import {
  CatalogPublicationError,
  CatalogPublicationService,
} from "./catalog-publication-service.js";
import {readSectorApproachesV5} from "./catalog-shared-approach-read.js";
import {readSectorApproachesV4} from "./catalog-shared-approach-read-v4.js";
import {readPublicationReceipt,PublicationReceiptReadError} from './catalog-publication-receipt.js';
import { CatalogReadService } from "./catalog-read-service.js";
import type { DatabasePool } from "./database.js";
import {
  PlatformAuthorizationError,
  type CatalogAuthorization,
  type PlatformAuthorizationProvider,
  type PlatformCredential,
} from "./platform-authorization-provider.js";
import type { RockdevEvidenceProvider } from "./rockdev-evidence-provider.js";
import { RockingestEvidenceProviderError, type RockingestEvidenceProvider } from "./rockingest-evidence-provider.js";
import { CatalogSourceMediaError, CatalogSourceMediaService } from "./catalog-source-media-service.js";
import { CatalogSourceReadService } from "./catalog-source-read-service.js";
import { CatalogMediaReadError, type CatalogMediaReader, type CatalogReadableAsset } from "./catalog-media-reader.js";
import { SourceCopyError, type SourceCopyVerifier } from "./source-copy-verifier.js";
import {CatalogManagedPublicationError,CatalogManagedPublicationService} from "./managed-publication-service.js";
import {CatalogPhotoReplacementError,CatalogPhotoReplacementService} from "./photo-replacement-service.js";
import {ApprovedFactDeliveryService,ApprovedFactDeliveryError,deliveryServiceAuthenticated,type ApprovedDeliveryVerifier} from './approved-fact-delivery.js';
import {ApprovedSourceReviewService} from './approved-source-review.js';
import {ApprovedSourceFactDispositionSchema} from '@topomare/rockdb-contracts';
import {ClimbAssets,ClimbAssetConflict} from './climb-assets.js';
import {SourceTopoConflictError,SourceTopoService} from './source-topos.js';
import {SourceMapConflictError,SourceMapService,readSourceMapImage,registerSourceMapProvider} from './source-maps.js';
import {SourceLabelService} from './source-labels.js';
import {readSourcePlaces} from './source-place-tree.js';
import {ApprovedFactDeliveryV2Service,SystemFactDeliveryService,type ApprovedDeliveryV2Verifier,type ApprovedSourceV2Verifier} from './approved-fact-delivery-v2.js';
import {ReviewedFactLedger} from './reviewed-fact-ledger.js';

import { CatalogSearchQuerySchema, CatalogTreeQuerySchema } from "@topomare/rockdb-contracts";

const CatalogProposalParamsSchema = z.object({ proposalId: UuidSchema }).strict();
const CatalogProposalReviewQuerySchema = z
  .object({
    q: z.string().trim().max(240).default(""),
    sourceSystem: CatalogProposalSourceSchema.optional(),
    state: CatalogProposalStateSchema.optional(),
    entityKind: CatalogReadEntityKindSchema.optional(),
    sort: CatalogProposalReviewSortSchema.default("SUBMITTED"),
    direction: CatalogSortDirectionSchema.default("DESC"),
    limit: z.coerce.number().int().min(1).max(100).default(25),
    offset: z.coerce.number().int().min(0).max(100_000).default(0),
  })
  .strict();

function credentialFromRequest(request: FastifyRequest): PlatformCredential | undefined {
  const authorization = request.headers.authorization;
  if (authorization !== undefined) {
    return { kind: "BEARER", authorization };
  }
  const cookie = request.headers.cookie;
  const host = request.headers.host;
  if (!cookie || !host) return undefined;
  const origin = request.headers.origin;
  const csrf = request.headers["x-topomare-csrf"];
  return {
    kind: "BROWSER_SESSION",
    cookie,
    host,
    ...(typeof origin === "string" ? { origin } : {}),
    ...(typeof csrf === "string" ? { csrf } : {}),
  };
}

function isMutation(method: string): boolean {
  return !["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase());
}

function statusForAuthorization(error: PlatformAuthorizationError): number {
  if (error.code === "denied") {
    return error.deniedReason === "UNAUTHENTICATED" ? 401 : 403;
  }
  return 503;
}

export function createServer(input: {
  readPool: DatabasePool;
  writePool: DatabasePool;
  platformAuthorization: PlatformAuthorizationProvider;
  rockdevEvidence: RockdevEvidenceProvider;
  catalogMediaObjectImporter: CatalogMediaObjectImporter;
  rockingestEvidence?: RockingestEvidenceProvider;
  catalogMediaReader?: CatalogMediaReader;
  sourceCopyVerifier?: SourceCopyVerifier;
  approvedDelivery?:{token:string;verifier:ApprovedDeliveryVerifier;sourceProof:import('./approved-fact-delivery.js').ApprovedSourceProofVerifier;sourceCopy:SourceCopyVerifier};
  projectionToken?:string;
  /** RockDB as the climbing owner's CATALOG media provider: the original guide maps of places. */
  catalogMediaProviderToken?:string;
  explorerProvider?:ExplorerProvider;
  climbing?:ClimbingClient;
  climbingSourceTransport?:Pick<ClimbingSourceTransport,'deliver'|'correctedPositions'|'assemblySnapshot'|'climbReceipt'|'approachEvidence'>&
    Partial<Pick<ClimbingSourceTransport,'facilityReceipt'|'facilitySnapshot'|'climbDeliveryCapabilities'|'climbDocumentaryCapability'>>;
  communityMedia?:CommunityMediaClient;
  reviewedDelivery?:{token:string;verifier:ReviewedDeliveryVerifier};
  approvedDeliveryV2?:{token:string;verifier:ApprovedDeliveryV2Verifier;sourceProof:ApprovedSourceV2Verifier;sourceCopy:SourceCopyVerifier};
  enabledSourceFamilies?: Array<"ROCKINGEST_TOPO" | "ACCESS_FEATURE" | "ACCESS_MAP" | "PLACE_CONTEXT">;
}) {
  const server = Fastify({ logger: true, trustProxy: false, bodyLimit: 2_097_152 });
  const ownerPending=(reply:FastifyReply)=>reply.code(503).header('retry-after','30').send({error:'climbing_owner_delivery_pending'});
  const publicationRetired=(reply:FastifyReply)=>reply.code(410).header('cache-control','no-store').send({
    error:'catalog_publication_retired',message:'Climbing records are shared directly through Rockexplorer. Edit them in Rockdev.'});
  const forwardSource=async(producer:'rockingest'|'rockdev',path:string,body:unknown,reply:FastifyReply)=>{
    if(!input.climbingSourceTransport)return ownerPending(reply);
    try{const result=await input.climbingSourceTransport.deliver(producer,path,body);return reply.code(result.status).send(result.body);}
    catch{return ownerPending(reply);}
  };
  if(input.climbing)server.addHook('onRequest',async(request,reply)=>{
    if(!['POST','PUT','PATCH','DELETE'].includes(request.method))return;
    const path=request.url.split('?')[0]!;
    if(/^\/v[1-6]\/catalog\/(?:proposals|managed-links|review\/)/u.test(path)||
      /^\/v[12]\/rockdev-projections(?:\/cutover)?$/u.test(path))return publicationRetired(reply);
  });
  if(input.projectionToken){
    const projection=new RockdevProjectionService(input.writePool);
    // Every projection route is machine-only: the dedicated bearer token, never a browser cookie.
    const authenticated=(request:FastifyRequest,reply:FastifyReply)=>{reply.header('cache-control','no-store');
      if(request.headers.cookie||!deliveryServiceAuthenticated(request.headers.authorization,input.projectionToken!)){void reply.code(401).send({error:'service_authentication_required'});return false;}
      return true;};
    server.post('/v1/rockdev-projections',{bodyLimit:32*1024*1024},async(request,reply)=>authenticated(request,reply)?projection.receive(request.body):reply);
    server.post('/v2/rockdev-projections',{bodyLimit:32*1024*1024},async(request,reply)=>authenticated(request,reply)?projection.receiveV2(request.body):reply);
    server.post('/v1/rockdev-projections/cutover',async(request,reply)=>authenticated(request,reply)?projection.cutover(request.body):reply);
    server.get('/v1/rockdev-projections/status',async(request,reply)=>authenticated(request,reply)?projection.status(request.query):reply);
    // Ordinary Rockdev imports share this explicitly scoped machine boundary.
    // Browser identity is never forwarded; private claims remain in Catalog.
    server.post('/v2/rockdev-projections/source-facts',{bodyLimit:8*1024**2},async(request,reply)=>{if(!authenticated(request,reply))return reply;return new ReviewedFactLedger(input.readPool).scopedFeed(request.body);});
    server.get('/v1/rockdev-projections/source-topos',async(request,reply)=>{
      if(!authenticated(request,reply))return reply;
      const query=z.object({after:z.coerce.number().int().nonnegative().safe().default(0),limit:z.coerce.number().int().min(1).max(5).default(1)}).strict().parse(request.query);
      return new SourceTopoService(input.writePool,input.readPool).feed(query.after,query.limit);
    });
    server.get('/v1/rockdev-projections/source-facts',async(request,reply)=>{
      if(!authenticated(request,reply))return reply;
      const query=z.object({after:z.coerce.number().int().nonnegative().safe().default(0),
        through:z.coerce.number().int().nonnegative().safe().optional(),
        limit:z.coerce.number().int().min(1).max(25).default(25)}).strict().parse(request.query);
      return new ReviewedFactLedger(input.readPool).feed({...query,sourceSystem:'CLIMBING_INGEST'},['PUBLIC','MEMBERS']);
    });
    // The one tree of places from sources, for an application to place its records on.
    server.get('/v1/rockdev-projections/source-places',async(request,reply)=>authenticated(request,reply)?readSourcePlaces(input.readPool):reply);
    // The bytes of an original guide map, for Rockdev to show the owner's SOURCE_MAP references.
    let sourceMapReads=0;
    server.get('/v1/rockdev-projections/source-maps/:assetId/:sha256',async(request,reply)=>{
      if(!authenticated(request,reply))return reply;
      const p=z.object({assetId:z.string().uuid(),sha256:z.string().regex(/^[a-f0-9]{64}$/u)}).strict().parse(request.params);
      if(sourceMapReads>=4)return reply.header('retry-after','1').code(429).send({error:'media_busy'});
      sourceMapReads++;
      try{
        const image=await readSourceMapImage(input.readPool,p.assetId,p.sha256)??await new ClimbAssets(input.readPool).read(p.assetId,p.sha256);
        if(!image)return reply.code(404).send({error:'media_unavailable'});
        return reply.header('x-content-sha256',p.sha256).header('content-length',image.bytes.length).type(image.type).send(image.bytes);
      }finally{sourceMapReads--;}
    });
  }
  if(input.catalogMediaProviderToken)server.post('/v1/climb-assets/receipts',{bodyLimit:8192},async(request,reply)=>{
    if(request.headers.cookie||!deliveryServiceAuthenticated(request.headers.authorization,input.catalogMediaProviderToken!))return reply.code(401).send({error:'provider_authentication_required'});
    const {ids}=z.object({ids:z.array(z.string().uuid()).min(1).max(128)}).strict().parse(request.body);
    return new ClimbAssets(input.readPool).receipts(ids);
  });
  if(input.catalogMediaProviderToken)server.get('/v1/climb-assets/:assetId/receipt',async(request,reply)=>{
    if(request.headers.cookie||!deliveryServiceAuthenticated(request.headers.authorization,input.catalogMediaProviderToken!))return reply.code(401).send({error:'provider_authentication_required'});
    const {assetId}=z.object({assetId:z.string().uuid()}).strict().parse(request.params);
    const receipt=await new ClimbAssets(input.readPool).receipt(assetId);return receipt??reply.code(404).send({error:'asset_unavailable'});
  });
  if(input.catalogMediaProviderToken)registerSourceMapProvider(server,new SourceMapService(input.writePool,input.readPool),input.readPool,input.catalogMediaProviderToken);
  const proposals = new CatalogProposalService(input.writePool);
  const sourceReviews=new ApprovedSourceReviewService(input.writePool);
  const reviewedFacts=new ReviewedFactLedger(input.readPool);
  if(input.reviewedDelivery){
    const service=new ReviewedFactDeliveryService(input.writePool,input.reviewedDelivery.verifier);
    server.post('/v1/catalog/reviewed-deliveries',{bodyLimit:8*1024*1024},async(request,reply)=>{
      reply.header('cache-control','no-store');
      if(request.headers.cookie||!deliveryServiceAuthenticated(request.headers.authorization,input.reviewedDelivery!.token))
        return reply.code(401).send({error:'service_authentication_required'});
      if(input.climbing)return forwardSource('rockdev','/v1/catalog/reviewed-deliveries',request.body,reply);
      return service.receive(request.body);
    });
  }
  if(input.approvedDeliveryV2){
    let stagingClimbAsset=false;
    server.get('/v1/climbing/climb-delivery-capabilities',async(request,reply)=>{
      reply.header('cache-control','no-store');
      if(request.headers.cookie||!deliveryServiceAuthenticated(request.headers.authorization,input.approvedDeliveryV2!.token))
        return reply.code(401).send({error:'delivery_service_required'});
      z.object({}).strict().parse(request.query);
      if(!input.climbingSourceTransport?.climbDeliveryCapabilities)return ownerPending(reply);
      const result=await input.climbingSourceTransport.climbDeliveryCapabilities();
      return reply.code(result.status).send(result.body);
    });
    server.get('/v1/climbing/climb-delivery-documentary-capability',async(request,reply)=>{
      reply.header('cache-control','no-store');
      if(request.headers.cookie||!deliveryServiceAuthenticated(request.headers.authorization,input.approvedDeliveryV2!.token))
        return reply.code(401).send({error:'delivery_service_required'});
      z.object({}).strict().parse(request.query);
      if(!input.climbingSourceTransport?.climbDocumentaryCapability)return ownerPending(reply);
      const result=await input.climbingSourceTransport.climbDocumentaryCapability();
      return reply.code(result.status).send(result.body);
    });
    server.post('/v1/climbing/climb-deliveries',{bodyLimit:8*1024*1024},async(request,reply)=>{
      if(request.headers.cookie||!deliveryServiceAuthenticated(request.headers.authorization,input.approvedDeliveryV2!.token))return reply.code(401).send({error:'delivery_service_required'});
      const body=RockSuiteClimbDeliverySchema.parse(request.body);
      return forwardSource('rockingest','/v1/climbing/climb-deliveries',body,reply);
    });
    for(const [path,schema,bodyLimit] of [['/v1/climbing/climb-delivery-pages',DeliveryPageSchema,384*1024],
        ['/v1/climbing/climb-delivery-commit',DeliveryCommitSchema,2048]] as const){
      server.post(path,{bodyLimit},async(request,reply)=>{
        if(request.headers.cookie||!deliveryServiceAuthenticated(request.headers.authorization,input.approvedDeliveryV2!.token))return reply.code(401).send({error:'delivery_service_required'});
        return forwardSource('rockingest',path,schema.parse(request.body),reply);
      });
    }
    server.get('/v1/climbing/climb-deliveries/:id/receipt',async(request,reply)=>{
      if(request.headers.cookie||!deliveryServiceAuthenticated(request.headers.authorization,input.approvedDeliveryV2!.token))return reply.code(401).send({error:'delivery_service_required'});
      const {id}=z.object({id:z.string().uuid()}).strict().parse(request.params);
      const {payloadSha256}=z.object({payloadSha256:z.string().regex(/^[a-f0-9]{64}$/u)}).strict().parse(request.query);
      if(!input.climbingSourceTransport)return ownerPending(reply);
      const result=await input.climbingSourceTransport.climbReceipt(id,payloadSha256);return reply.code(result.status).send(result.body);
    });
    // Producer announcements (rocksuite.climb-obsolete.v1): the climbs a Rockingest release changes stay shown, marked
    // obsolete, until delivered again. Checked here, relayed unchanged; the owner answers 503 while the feature is off.
    server.post('/v1/climbing/climb-obsolete-notices',{bodyLimit:256*1024},async(request,reply)=>{
      if(request.headers.cookie||!deliveryServiceAuthenticated(request.headers.authorization,input.approvedDeliveryV2!.token))return reply.code(401).send({error:'delivery_service_required'});
      ClimbObsoleteNoticeSchema.parse(request.body);
      return forwardSource('rockingest','/v1/climbing/climb-obsolete-notices',request.body,reply);
    });
    // Rockingest-fed climbing facilities (rocksuite.facility-contribution.v1). The owner checks the producer's seal over
    // the payload exactly as sent, so a valid body is relayed unchanged, never re-serialized from its parsed form.
    server.post('/v1/climbing/facility-deliveries',{bodyLimit:1024*1024},async(request,reply)=>{
      if(request.headers.cookie||!deliveryServiceAuthenticated(request.headers.authorization,input.approvedDeliveryV2!.token))return reply.code(401).send({error:'delivery_service_required'});
      RockSuiteFacilityContributionSchema.parse(request.body);
      return forwardSource('rockingest','/v1/climbing/facility-deliveries',request.body,reply);
    });
    server.get('/v1/climbing/facility-deliveries/:id/receipt',async(request,reply)=>{
      if(request.headers.cookie||!deliveryServiceAuthenticated(request.headers.authorization,input.approvedDeliveryV2!.token))return reply.code(401).send({error:'delivery_service_required'});
      const {id}=z.object({id:z.string().uuid()}).strict().parse(request.params);
      const {payloadSha256}=z.object({payloadSha256:z.string().regex(/^[a-f0-9]{64}$/u)}).strict().parse(request.query);
      if(!input.climbingSourceTransport?.facilityReceipt)return ownerPending(reply);
      const result=await input.climbingSourceTransport.facilityReceipt(id,payloadSha256);return reply.code(result.status).send(result.body);
    });
    server.get('/v1/climbing/facility-snapshot',async(request,reply)=>{
      if(request.headers.cookie||!deliveryServiceAuthenticated(request.headers.authorization,input.approvedDeliveryV2!.token))return reply.code(401).send({error:'delivery_service_required'});
      z.object({}).strict().parse(request.query);
      if(!input.climbingSourceTransport?.facilitySnapshot)return ownerPending(reply);
      const result=await input.climbingSourceTransport.facilitySnapshot();return reply.code(result.status).send(result.body);
    });
    server.get('/v1/climbing/sources/:sourceId/assembly-snapshot',async(request,reply)=>{
      if(request.headers.cookie||!deliveryServiceAuthenticated(request.headers.authorization,input.approvedDeliveryV2!.token))return reply.code(401).send({error:'delivery_service_required'});
      const {sourceId}=z.object({sourceId:z.string().uuid()}).strict().parse(request.params);
      if(!input.climbingSourceTransport)return ownerPending(reply);
      const header=request.headers['if-none-match'];
      const result=await input.climbingSourceTransport.assemblySnapshot(sourceId,typeof header==='string'?header:undefined);
      if(result.etag){reply.header('etag',result.etag);reply.header('cache-control','no-cache');}
      if(result.status===304)return reply.code(304).send();
      return reply.code(result.status).send(result.body);
    });
    server.post('/v1/climbing/sources/:sourceId/approach-evidence',{bodyLimit:32768},async(request,reply)=>{
      if(request.headers.cookie||!deliveryServiceAuthenticated(request.headers.authorization,input.approvedDeliveryV2!.token))return reply.code(401).send({error:'delivery_service_required'});
      const {sourceId}=z.object({sourceId:z.string().uuid()}).strict().parse(request.params);
      reply.header('cache-control','private, no-store');
      if(!input.climbingSourceTransport)return ownerPending(reply);
      const result=await input.climbingSourceTransport.approachEvidence(sourceId,request.body);return reply.code(result.status).send(result.body);
    });
    server.post('/v1/climbing/assets',{bodyLimit:48*1024*1024},async(request,reply)=>{
      if(request.headers.cookie||!deliveryServiceAuthenticated(request.headers.authorization,input.approvedDeliveryV2!.token))return reply.code(401).send({error:'delivery_service_required'});
      if(stagingClimbAsset)return reply.header('retry-after','2').code(429).send({error:'media_busy'});
      stagingClimbAsset=true;
      try{return await new ClimbAssets(input.writePool).stage(request.body);}catch(error){if(error instanceof ClimbAssetConflict)return reply.code(409).send({error:error.code});throw error;}
      finally{stagingClimbAsset=false;}
    });
    const delivery=new ApprovedFactDeliveryV2Service(input.writePool,input.approvedDeliveryV2.verifier,input.approvedDeliveryV2.sourceProof,input.approvedDeliveryV2.sourceCopy);
    const systemDelivery=new SystemFactDeliveryService(input.writePool);
    const sourceTopos=new SourceTopoService(input.writePool,input.readPool);
    server.post('/v2/catalog/source-topos',{bodyLimit:48*1024*1024},async(request,reply)=>{
      reply.header('cache-control','no-store');
      if(request.headers.cookie||!deliveryServiceAuthenticated(request.headers.authorization,input.approvedDeliveryV2!.token))
        return reply.code(401).send({error:'delivery_service_required'});
      return reply.code(410).send({error:'raw_fact_delivery_retired'});
    });
    // One place's complete set of original guide maps (rockingest.source-map.v1); up to six images.
    server.post('/v2/catalog/source-maps',{bodyLimit:64*1024*1024},async(request,reply)=>{
      reply.header('cache-control','no-store');
      if(request.headers.cookie||!deliveryServiceAuthenticated(request.headers.authorization,input.approvedDeliveryV2!.token))
        return reply.code(401).send({error:'delivery_service_required'});
      return reply.code(410).send({error:'raw_fact_delivery_retired'});
    });
    server.put('/v2/catalog/source-labels',{bodyLimit:4*1024*1024},async(request,reply)=>{
      reply.header('cache-control','no-store');
      if(request.headers.cookie||!deliveryServiceAuthenticated(request.headers.authorization,input.approvedDeliveryV2!.token))
        return reply.code(401).send({error:'delivery_service_required'});
      return reply.code(410).send({error:'raw_fact_delivery_retired'});
    });
    // The producer reads back the points people gave its records, so its next drawing fit is anchored on them.
    server.get('/v2/catalog/sources/:sourceId/corrected-positions',async(request,reply)=>{
      reply.header('cache-control','no-store');
      if(request.headers.cookie||!deliveryServiceAuthenticated(request.headers.authorization,input.approvedDeliveryV2!.token))
        return reply.code(401).send({error:'delivery_service_required'});
      const {sourceId}=z.object({sourceId:z.string().regex(/^[-_.:a-zA-Z0-9]{1,512}$/u)}).strict().parse(request.params);
      if(!input.climbing||!input.climbingSourceTransport)return ownerPending(reply);
      try{const result=await input.climbingSourceTransport.correctedPositions(sourceId);return reply.code(result.status).send(result.body);}
      catch{return ownerPending(reply);}
    });
    // Match the owner's bounded source intake; 500 cited facts can exceed the
    // ordinary 2 MiB command limit. The exact sealed envelope stays unchanged.
    server.post('/v2/catalog/system-deliveries',{bodyLimit:8*1024*1024},async(request,reply)=>{
      reply.header('cache-control','no-store');
      if(request.headers.cookie||!deliveryServiceAuthenticated(request.headers.authorization,input.approvedDeliveryV2!.token))
        return reply.code(401).send({error:'delivery_service_required'});
      return reply.code(410).send({error:'raw_fact_delivery_retired'});
    });
    server.post('/v2/catalog/approved-deliveries',{bodyLimit:8*1024*1024},async(request,reply)=>{
      reply.header('cache-control','no-store');
      if(request.headers.cookie||!deliveryServiceAuthenticated(request.headers.authorization,input.approvedDeliveryV2!.token))
        return reply.code(401).send({error:'delivery_service_required'});
      return reply.code(410).send({error:'raw_fact_delivery_retired'});
    });
  }
  if(input.approvedDelivery){
    const delivery=new ApprovedFactDeliveryService(input.writePool,input.approvedDelivery.verifier,input.approvedDelivery.sourceProof,input.approvedDelivery.sourceCopy);
    server.post('/v1/catalog/approved-deliveries',async(request,reply)=>{
      reply.header('cache-control','no-store');
      if(request.headers.cookie||!deliveryServiceAuthenticated(request.headers.authorization,input.approvedDelivery!.token))
        return reply.code(401).send({error:'delivery_service_required'});
      return reply.code(410).send({error:'raw_fact_delivery_retired'});
    });
  }
  const proposalReviews = new CatalogProposalReviewService(input.writePool);
  const sourceMedia = input.rockingestEvidence ? new CatalogSourceMediaService(input.writePool,
    input.rockingestEvidence, input.catalogMediaObjectImporter, () => new Date(), input.enabledSourceFamilies ?? []) : undefined;
  const publications = new CatalogPublicationService(input.writePool, sourceMedia);
  const managedPublications=new CatalogManagedPublicationService(input.writePool,input.catalogMediaObjectImporter);
  const photoReplacements=new CatalogPhotoReplacementService(input.writePool,
    input.catalogMediaObjectImporter,input.rockdevEvidence);
  const catalogRead = new CatalogReadService(input.readPool);
  const sourceRead = new CatalogSourceReadService(input.readPool);
  let activeRasterReads = 0;
  const sendSourceRaster = async (asset: CatalogReadableAsset, reply: FastifyReply) => {
    if (!input.catalogMediaReader) return reply.code(503).send({ error: "catalog_media_unavailable" });
    if (activeRasterReads >= 2) return reply.code(429).header("retry-after", "1").send({ error: "catalog_media_reader_busy" });
    activeRasterReads++;
    let released = false;
    const release = () => { if (!released) { activeRasterReads--; released = true; } };
    reply.raw.once("finish", release).once("close", release);
    try {
      const bytes = await input.catalogMediaReader.read(asset);
      return reply.type(asset.mimeType).header("content-length", bytes.length)
        .header("x-content-type-options", "nosniff").header("cross-origin-resource-policy", "same-origin")
        .header("content-security-policy", "default-src 'none'; sandbox").send(bytes);
    } catch (error) { release(); throw error; }
  };
  const capabilities = () => CatalogCapabilitiesV2Schema.parse({
    schemaVersion: 2, contract: "topomare.rockdb.catalog-capabilities.v2", proposalContract: CATALOG_PROPOSAL_V2_CONTRACT,
    families: [...(["PLACE", "PROBLEM", "ROUTE", "PITCH", "ROCKDEV_TOPO"] as const), ...(input.enabledSourceFamilies ?? [])]
      .map(family => ({ family, contract: CATALOG_V2_FAMILY_CONTRACTS[family] })),
  });
  const capabilitiesV3=()=>CatalogCapabilitiesV3Schema.parse({schemaVersion:3,
    contract:"topomare.rockdb.catalog-capabilities.v3",proposalContract:CATALOG_PROPOSAL_V3_CONTRACT,
    characteristicRegistry:{contract:CHARACTERISTIC_REGISTRY_CONTRACT,version:CHARACTERISTIC_REGISTRY_VERSION,
      sha256:CHARACTERISTIC_REGISTRY_SHA256},
    families:(["PLACE","PROBLEM","ROUTE","PITCH","ROCKDEV_TOPO","ACCESS_FEATURE"] as const)
      .map(family=>({family,contract:CATALOG_V3_FAMILY_CONTRACTS[family]})),
  });
  const capabilitiesV4=()=>CatalogCapabilitiesV4Schema.parse({schemaVersion:4,
    contract:"topomare.rockdb.catalog-capabilities.v4",proposalContract:CATALOG_PROPOSAL_V4_CONTRACT,
    characteristicRegistry:{contract:CHARACTERISTIC_REGISTRY_CONTRACT,version:CHARACTERISTIC_REGISTRY_VERSION,
      sha256:CHARACTERISTIC_REGISTRY_SHA256},
    families:(["PLACE","PROBLEM","ROUTE","PITCH","ROCKDEV_TOPO","ACCESS_FEATURE"] as const)
      .map(family=>({family,contract:CATALOG_V4_FAMILY_CONTRACTS[family]})),
  });
  const capabilitiesV5=()=>CatalogCapabilitiesV5Schema.parse({schemaVersion:5,
    contract:"topomare.rockdb.catalog-capabilities.v5",proposalContract:"topomare.rockdb.catalog-proposal.v5",
    characteristicRegistry:{contract:CHARACTERISTIC_REGISTRY_CONTRACT,version:CHARACTERISTIC_REGISTRY_VERSION,
      sha256:CHARACTERISTIC_REGISTRY_SHA256},
    families:(["PLACE","PROBLEM","ROUTE","PITCH","ROCKDEV_TOPO","ACCESS_FEATURE"] as const)
      .map(family=>({family,contract:CATALOG_V5_FAMILY_CONTRACTS[family]})),
  });
  const capabilitiesV6=()=>CatalogCapabilitiesV6Schema.parse({schemaVersion:6,
    contract:"topomare.rockdb.catalog-capabilities.v6",proposalContract:"topomare.rockdb.catalog-proposal.v6",
    characteristicRegistry:{contract:CHARACTERISTIC_REGISTRY_CONTRACT,version:CHARACTERISTIC_REGISTRY_VERSION,
      sha256:CHARACTERISTIC_REGISTRY_SHA256},
    families:(["PLACE","PROBLEM","ROUTE","PITCH","ROCKDEV_TOPO","ACCESS_FEATURE"] as const)
      .map(family=>({family,contract:CATALOG_V6_FAMILY_CONTRACTS[family]})),
  });
  if ((input.enabledSourceFamilies?.length ?? 0) > 0 && !input.rockingestEvidence) {
    throw new Error("source capabilities require the commissioned Rockingest provider");
  }
  const catalogMediaImports = new CatalogMediaImportService(
    input.writePool,
    input.catalogMediaObjectImporter,
    input.rockdevEvidence,
  );

  const authorize = async (
    request: FastifyRequest,
    permissionKey: string,
    options: {
      resourceId?: string;
      requestResourceScope?: boolean;
    } = {},
  ): Promise<CatalogAuthorization> => {
    const credential = credentialFromRequest(request);
    if (!credential) {
      throw new PlatformAuthorizationError(
        "denied",
        "catalog credential is required",
        "UNAUTHENTICATED",
      );
    }
    if (
      credential.kind === "BROWSER_SESSION" &&
      isMutation(request.method) &&
      (!credential.origin || !credential.csrf)
    ) {
      throw new PlatformAuthorizationError(
        "denied",
        "browser mutation requires platform CSRF evidence",
        "EXPLICIT_DENY",
      );
    }
    const authorization=await input.platformAuthorization.authorize({
      credential,
      method: request.method as "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
      path: request.url,
      permissionKey,
      ...(options.resourceId
        ? { resourceType: "catalog.proposal" as const, resourceId: options.resourceId }
        : {}),
      ...(options.requestResourceScope ? { requestResourceScope: true } : {}),
    });
    return {...authorization,...(input.climbing?{climbingCredential:Buffer.from(JSON.stringify(credential)).toString('base64url')}:{})};
  };

  const optionalReadVisibilities = async (
    request: FastifyRequest,
  ): Promise<Array<"PUBLIC" | "MEMBERS" | "PRIVATE">> => {
    if (!credentialFromRequest(request)) return ["PUBLIC"];
    const authorization = await authorize(request, "catalog.view");
    return authorization.catalogVisibilities;
  };

  if(input.explorerProvider)registerExplorerAssets(server,input.explorerProvider,request=>authorize(request,'catalog.view'),
    input.climbing?(request,sha)=>climbingExplorer(request)!.media(sha):undefined);
  registerCollectionRoutes(server,new CollectionService(input.writePool,input.explorerProvider,input.climbing),request=>authorize(request,'catalog.view'),input.explorerProvider);
  registerLogbookRoutes(server,new LogbookService(input.writePool,input.communityMedia,undefined,input.climbing),(request,permission)=>authorize(request,permission));
  const explorer=new ExplorerService(input.readPool);
  const climbingExplorer=(request:FastifyRequest)=>{
    const credential=credentialFromRequest(request);
    return input.climbing?new ClimbingExplorer(input.climbing,credential?Buffer.from(JSON.stringify(credential)).toString('base64url'):undefined,input.readPool):undefined;
  };
  for(const endpoint of ['items','map'] as const)server.get(`/v1/explorer/${endpoint}`,async(request,reply)=>{
    reply.header('cache-control','private, no-store');
    const authorization=await authorize(request,'catalog.view');
    if(input.climbing)return endpoint==='map'?climbingExplorer(request)!.map(request.query):climbingExplorer(request)!.page(request.query);
    return explorer.page(request.query,authorization.catalogVisibilities,endpoint==='items',endpoint==='map');
  });
  const topos=privateTopos(input.readPool);
  server.get('/v1/explorer/detail',async(request,reply)=>{
    reply.header('cache-control','private, no-store');
    const authorization=await authorize(request,'catalog.view');
    if(input.climbing){
      const item=await climbingExplorer(request)!.detail(ExplorerIdSchema.parse((request.query as {id?:unknown}).id));
      const originals=topos.links(item.id,authorization);
      return originals?{...item,details:{...item.details,originals}}:item;
    }
    return explorer.detail((request.query as {id?:unknown}).id,authorization.catalogVisibilities);
  });
  server.get('/v1/explorer/offline-manifest',async(request,reply)=>{
    reply.header('cache-control','private, no-store');
    const authorization=await authorize(request,'catalog.view');
    if(input.climbing)return climbingExplorer(request)!.snapshot(request.query);
    return explorer.snapshot(request.query,authorization.catalogVisibilities);
  });
  server.get('/v1/catalog/spatial-facts' ,async(request,reply)=>{
    reply.header('cache-control','no-store');
    const visible=await optionalReadVisibilities(request);
    return reviewedFacts.feed(request.query,visible);
  });

  server.setErrorHandler((error, _request, reply) => {
    if((error as {code?:string}).code==='FST_ERR_CTP_BODY_TOO_LARGE')return reply.code(413).send({error:'request_body_too_large'});
    if(error instanceof ProjectionError){
      if(error.statusCode===429||error.statusCode===503)reply.header('retry-after','1');
      return reply.header('cache-control','no-store').code(error.statusCode).send({error:error.code});
    }
    if(error instanceof GeographyProviderError){
      if(error.statusCode===429||error.statusCode===503)reply.header('retry-after','1');
      return reply.header('cache-control','no-store').code(error.statusCode).send({error:error.code});
    }
    if(error instanceof ApprovedFactDeliveryError)return reply.code(error.statusCode).send({error:error.code});
    if (error instanceof ZodError) {
      return reply.code(400).send({ error: "invalid_request", issues: error.issues });
    }
    if (error instanceof PlatformAuthorizationError) {
      return reply.code(statusForAuthorization(error)).send({
        error: error.code === "denied" ? "permission_denied" : error.code,
        ...(error.deniedReason ? { reason: error.deniedReason } : {}),
      });
    }
    if (error instanceof RockingestEvidenceProviderError || error instanceof CatalogSourceMediaError) {
      return reply.code(error.code === "proposal_not_found" ? 404 :
        ["unavailable", "source_media_unavailable"].includes(error.code) ? 503 : 409)
        .send({ error: error.code, message: error.message });
    }
    if(error instanceof SourceCopyError)return reply.code(error.code==="source_copy_required"?409:503).send({error:error.code});
    if(error instanceof SourceTopoConflictError)return reply.code(409).send({error:error.code,message:error.message});
    if(error instanceof SourceMapConflictError)return reply.code(409).send({error:error.code,message:error.message});
    if (error instanceof CatalogMediaReadError) return reply.code(503).send({ error: "catalog_media_unavailable" });
    server.log.error(error);
    return reply.code(500).send({ error: "internal_error" });
  });

  server.addHook("onSend", async (_request, reply, payload) => {
    reply.header("x-content-type-options", "nosniff");
    reply.header("referrer-policy", "no-referrer");
    return payload;
  });

  server.get("/health/live", async () => ({ status: "ok" }));
  server.get("/health/ready", async (_request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      const [read, write] = await Promise.all([
        input.readPool.query<{ ready: boolean }>(`
          SELECT current_schema() IS NOT NULL
             AND to_regclass('catalog.publication_proposals') IS NOT NULL
             AND to_regclass('catalog.actor_snapshots') IS NOT NULL
             AND has_table_privilege(
               current_user, 'catalog.entities', 'SELECT'
             )
             AND has_table_privilege(
               current_user, 'catalog.places', 'SELECT'
             )
             AND has_table_privilege(
               current_user, 'catalog.problems', 'SELECT'
             )
             AND has_table_privilege(
               current_user, 'catalog.topos', 'SELECT'
             )
             AND has_table_privilege(
               current_user, 'catalog.topo_lines', 'SELECT'
             )
             AND has_table_privilege(
               current_user, 'catalog.entity_versions', 'SELECT'
             )
             AND has_table_privilege(
               current_user, 'catalog.media_assets', 'SELECT'
             )
             AND NOT has_table_privilege(
               current_user, 'catalog.publication_proposals', 'INSERT'
             )
             AND NOT has_table_privilege(
               current_user, 'catalog.publication_proposals', 'UPDATE'
             )
             AND NOT EXISTS (
               SELECT 1 FROM pg_namespace WHERE nspname IN ('iam', 'rockdev')
             ) AS ready
        `),
        input.writePool.query<{ ready: boolean }>(`
          SELECT to_regclass('catalog.publication_proposals') IS NOT NULL
             AND has_table_privilege(
               current_user, 'catalog.publication_proposals', 'INSERT'
             )
             AND has_table_privilege(
               current_user, 'catalog.publication_proposals', 'UPDATE'
             )
             AND NOT has_table_privilege(
               current_user, 'catalog.publication_proposals', 'TRUNCATE'
             )
             AND NOT has_schema_privilege(current_user, 'catalog', 'CREATE') AS ready
        `),
      ]);
      if (!read.rows[0]?.ready || !write.rows[0]?.ready) {
        return reply.code(503).send({ status: "not_ready" });
      }
      return { status: "ready" };
    } catch {
      return reply.code(503).send({ status: "not_ready" });
    }
  });

  const catalogSearchHandler=async(request:FastifyRequest,reply:FastifyReply)=>{
    reply.header("cache-control", "no-store");
    const query = CatalogSearchQuerySchema.parse(request.query);
    let characteristicFilters:ReturnType<typeof CharacteristicFilterSchema.parse>[]=[];
    if(query.characteristics){
      let decoded:unknown;
      try{decoded=JSON.parse(query.characteristics);}catch{return reply.code(400).send({error:"invalid_characteristic_filters"});}
      const parsed=CharacteristicFilterSchema.array().max(16).safeParse(decoded);
      if(!parsed.success)return reply.code(400).send({error:"invalid_characteristic_filters"});
      characteristicFilters=parsed.data;
    }
    const visibilities = await optionalReadVisibilities(request);
    return catalogRead.search(
      {
        query: query.q,
        ...(query.entityKind ? { entityKind: query.entityKind } : {}),
        ...(query.placeKind ? { placeKind: query.placeKind } : {}),
        ...(query.gradeSystem ? { gradeSystem: query.gradeSystem } : {}),
        ...(query.ancestorId ? { ancestorId: query.ancestorId } : {}),
        sort: query.sort,
        direction: query.direction,
        limit: query.limit,
        offset: query.offset,
        characteristicFilters,
      },
      visibilities,
    );
  };
  server.get("/v2/catalog/search",catalogSearchHandler);
  server.get("/v3/catalog/search",catalogSearchHandler);
  server.get('/v5/catalog/sectors/:sectorId/access',async(request,reply)=>{
    reply.header('cache-control','no-store');
    const {sectorId}=z.object({sectorId:UuidSchema}).strict().parse(request.params);
    const visible=await optionalReadVisibilities(request);
    const result=await readSectorApproachesV4(input.readPool,sectorId,visible);
    return result??reply.code(404).send({error:'sector_not_found'});
  });
  server.get('/v6/catalog/sectors/:sectorId/access',async(request,reply)=>{
    reply.header('cache-control','no-store');
    const {sectorId}=z.object({sectorId:UuidSchema}).strict().parse(request.params);
    const visible=await optionalReadVisibilities(request);
    const result=await readSectorApproachesV5(input.readPool,sectorId,visible);
    return result??reply.code(404).send({error:'sector_not_found'});
  });

  const catalogTreeHandler=async(request:FastifyRequest,reply:FastifyReply)=>{
    reply.header("cache-control", "no-store");
    const query = CatalogTreeQuerySchema.parse(request.query);
    const visibilities = await optionalReadVisibilities(request);
    return catalogRead.tree({
      ...(query.parentId ? { parentId: query.parentId } : {}),
      sort: query.sort,
      direction: query.direction,
      limit: query.limit,
      offset: query.offset,
    }, visibilities);
  };
  server.get("/v2/catalog/tree",catalogTreeHandler);
  server.get("/v3/catalog/tree",catalogTreeHandler);

  server.get("/v2/catalog/capabilities", async (request, reply) => {
    reply.header("cache-control", "no-store");
    await authorize(request, "catalog.propose");
    return capabilities();
  });

  server.get("/v3/catalog/capabilities",async(request,reply)=>{
    reply.header("cache-control","no-store");
    await authorize(request,"catalog.propose");
    return capabilitiesV3();
  });
  server.get("/v4/catalog/capabilities",async(request,reply)=>{
    reply.header("cache-control","no-store");
    await authorize(request,"catalog.propose");
    return capabilitiesV4();
  });
  server.get("/v5/catalog/capabilities",async(request,reply)=>{
    reply.header("cache-control","no-store");
    await authorize(request,"catalog.propose");
    return capabilitiesV5();
  });
  server.get("/v6/catalog/capabilities",async(request,reply)=>{
    reply.header("cache-control","no-store");
    await authorize(request,"catalog.propose");
    return capabilitiesV6();
  });

  server.get("/v2/catalog/source-evidence", async (request, reply) => {
    reply.header("cache-control", "no-store");
    const authorization = await authorize(request, "catalog.view");
    if (!authorization.catalogVisibilities.includes("MEMBERS")) return reply.code(403).send({ error: "members_required" });
    if ((request.query as {collection?:string}).collection === 'original-topos')
      return topos.index(request.query,authorization,reply);
    const query = z.object({ placeId: UuidSchema.optional(), entityKind: z.enum(["TOPO", "ACCESS_FEATURE", "ACCESS_MAP", "PLACE_CONTEXT"]).optional(),
      q: z.string().trim().max(240).default(""), limit: z.coerce.number().int().min(1).max(100).default(25),
      offset: z.coerce.number().int().min(0).max(100_000).default(0) }).strict().parse(request.query);
    return sourceRead.list({ query: query.q, limit: query.limit, offset: query.offset,
      ...(query.placeId ? { placeId: query.placeId } : {}), ...(query.entityKind ? { entityKind: query.entityKind } : {}) }, authorization.catalogVisibilities);
  });

  server.get("/v2/catalog/source-evidence/:id/raster", async (request, reply) => {
    reply.header("cache-control", "no-store");
    const authorization = await authorize(request, "catalog.view");
    if (!authorization.catalogVisibilities.includes("MEMBERS")) return reply.code(403).send({ error: "members_required" });
    const { id } = z.object({ id: UuidSchema }).strict().parse(request.params);
    if ((request.query as {collection?:string}).collection === 'original-topos')
      return topos.raster(id,authorization,reply);
    const presentation = await sourceRead.get(id, authorization.catalogVisibilities);
    if (!presentation?.media) return reply.code(404).send({ error: "source_raster_not_found" });
    return sendSourceRaster(presentation.media, reply);
  });

  server.post("/v1/catalog/proposals", async (request, reply) => {
    reply.header("cache-control", "no-store");
    const envelope = CatalogClimbingIngestIntakeV1Schema.parse(request.body);
    const authorization = await authorize(request, "climbing_ingest.review");
    if (authorization.actor.topomareUserId !== envelope.submittedByUserId || authorization.actor.credentialKind !== "BROWSER_SESSION") {
      return reply.code(403).send({ error: "submitter_mismatch" });
    }
    await input.sourceCopyVerifier?.verify(envelope.provenance);
    await recordActorSnapshot(input.writePool, authorization.actor);
    try {
      const stored = await proposals.submitV1(envelope, authorization.actor.providerDecisionId);
      return reply.code(stored.created ? 201 : 200).send(stored);
    } catch (error) {
      if (error instanceof ProposalConflictError) return reply.code(409).send({ error: "idempotency_conflict" });
      throw error;
    }
  });

  server.post("/v2/catalog/proposals", async (request, reply) => {
    reply.header("cache-control", "no-store");
    const envelope = CatalogProposalEnvelopeV2Schema.parse(request.body);
    const authorization = await authorize(request, envelope.sourceSystem === "CLIMBING_INGEST" ? "climbing_ingest.review" : "catalog.propose");
    if (authorization.actor.topomareUserId !== envelope.submittedByUserId) {
      return reply.code(403).send({ error: "submitter_mismatch" });
    }
    if (envelope.sourceSystem === "CLIMBING_INGEST" && authorization.actor.credentialKind !== "BROWSER_SESSION") {
      return reply.code(403).send({ error: "human_browser_session_required" });
    }
    if(envelope.sourceSystem==="CLIMBING_INGEST")await input.sourceCopyVerifier?.verify(envelope.provenance);
    if(envelope.changes.some(change=>change.entityKind==="PROBLEM"&&change.safety!==undefined)){
      return reply.code(409).send({error:"problem_safety_retired"});
    }
    // Rockdev problem changes use its newer managed contract. Reviewed
    // Rockingest source facts remain valid V2 evidence, including unnamed
    // problems whose printed source has no canonical name.
    if(envelope.sourceSystem!=="CLIMBING_INGEST"&&envelope.changes.some(change=>change.entityKind==="PROBLEM")){
      return reply.code(426).send({error:"catalog_problem_contract_upgrade_required",minimumProposalVersion:3});
    }
    if (envelope.changes.some(change => "review" in change) &&
        (authorization.actor.credentialKind !== "BROWSER_SESSION" || !authorization.catalogVisibilities.includes("MEMBERS"))) {
      return reply.code(403).send({ error: "human_member_session_required" });
    }
    try { requireCatalogCapabilitiesV2(envelope, capabilities()); }
    catch { return reply.code(409).send({ error: "catalog_family_unavailable" }); }
    await recordActorSnapshot(input.writePool, authorization.actor);
    try {
      const stored = await proposals.submit(
        envelope,
        authorization.actor.providerDecisionId,
      );
      return reply.code(stored.created ? 201 : 200).send(stored);
    } catch (error) {
      if (error instanceof ProposalConflictError) {
        return reply.code(409).send({ error: "idempotency_conflict" });
      }
      throw error;
    }
  });

  server.post("/v3/catalog/proposals",async(request,reply)=>{
    reply.header("cache-control","no-store");
    const envelope=CatalogProposalEnvelopeV3Schema.parse(request.body);
    const authorization=await authorize(request,"catalog.propose");
    if(authorization.actor.topomareUserId!==envelope.submittedByUserId)return reply.code(403).send({error:"submitter_mismatch"});
    if(envelope.changes.some(change=>change.entityKind==="PROBLEM"))
      return reply.code(426).send({error:"catalog_problem_contract_upgrade_required",minimumProposalVersion:4});
    if(envelope.changes.some(change=>change.entityKind==="ACCESS_FEATURE")&&
      !authorization.catalogVisibilities.includes("MEMBERS"))return reply.code(403).send({error:"members_required"});
    try{requireCatalogCapabilitiesV3(envelope,capabilitiesV3());}
    catch{return reply.code(409).send({error:"catalog_family_unavailable"});}
    await recordActorSnapshot(input.writePool,authorization.actor);
    try{
      const stored=await proposals.submitV3(envelope,authorization.actor.providerDecisionId);
      return reply.code(stored.created?201:200).send(stored);
    }catch(error){
      if(error instanceof ProposalConflictError)return reply.code(409).send({error:"idempotency_conflict"});
      throw error;
    }
  });

  server.post("/v4/catalog/proposals",async(request,reply)=>{
    reply.header("cache-control","no-store");
    const envelope=CatalogProposalEnvelopeV4Schema.parse(request.body);
    const authorization=await authorize(request,"catalog.propose");
    if(authorization.actor.topomareUserId!==envelope.submittedByUserId)return reply.code(403).send({error:"submitter_mismatch"});
    if(envelope.changes.some(change=>change.entityKind==="ACCESS_FEATURE")&&
      !authorization.catalogVisibilities.includes("MEMBERS"))return reply.code(403).send({error:"members_required"});
    try{requireCatalogCapabilitiesV4(envelope,capabilitiesV4());}
    catch{return reply.code(409).send({error:"catalog_family_unavailable"});}
    await recordActorSnapshot(input.writePool,authorization.actor);
    try{
      const stored=await proposals.submitV4(envelope,authorization.actor.providerDecisionId);
      return reply.code(stored.created?201:200).send(stored);
    }catch(error){
      if(error instanceof ProposalConflictError)return reply.code(409).send({error:"idempotency_conflict"});
      throw error;
    }
  });

  server.post("/v5/catalog/proposals",async(request,reply)=>{
    reply.header("cache-control","no-store");
    const envelope=CatalogProposalEnvelopeV5Schema.parse(request.body);
    const authorization=await authorize(request,"catalog.propose");
    if(authorization.actor.topomareUserId!==envelope.submittedByUserId)return reply.code(403).send({error:"submitter_mismatch"});
    if(envelope.changes.some(change=>change.entityKind==="ACCESS_FEATURE")&&
      !authorization.catalogVisibilities.includes("MEMBERS"))return reply.code(403).send({error:"members_required"});
    try{requireCatalogCapabilitiesV5(envelope,capabilitiesV5());}
    catch{return reply.code(409).send({error:"catalog_family_unavailable"});}
    await recordActorSnapshot(input.writePool,authorization.actor);
    try{
      const stored=await proposals.submitV5(envelope,authorization.actor.providerDecisionId);
      return reply.code(stored.created?201:200).send(stored);
    }catch(error){
      if(error instanceof ProposalConflictError)return reply.code(409).send({error:"idempotency_conflict"});
      throw error;
    }
  });

  server.post("/v6/catalog/proposals",async(request,reply)=>{
    reply.header("cache-control","no-store");
    const envelope=CatalogProposalEnvelopeV6Schema.parse(request.body);
    const authorization=await authorize(request,"catalog.propose");
    if(authorization.actor.topomareUserId!==envelope.submittedByUserId)return reply.code(403).send({error:"submitter_mismatch"});
    if(envelope.changes.some(change=>change.entityKind==="ACCESS_FEATURE")&&
      !authorization.catalogVisibilities.includes("MEMBERS"))return reply.code(403).send({error:"members_required"});
    try{requireCatalogCapabilitiesV6(envelope,capabilitiesV6());}
    catch{return reply.code(409).send({error:"catalog_family_unavailable"});}
    await recordActorSnapshot(input.writePool,authorization.actor);
    try{
      const stored=await proposals.submitV6(envelope,authorization.actor.providerDecisionId);
      return reply.code(stored.created?201:200).send(stored);
    }catch(error){
      if(error instanceof ProposalConflictError)return reply.code(409).send({error:"idempotency_conflict"});
      throw error;
    }
  });

  server.get('/v5/catalog/proposals/:proposalId/publication',async(request,reply)=>{
    reply.header('cache-control','no-store');
    const {proposalId}=CatalogProposalParamsSchema.parse(request.params);
    const authorization=await authorize(request,'catalog.propose',{resourceId:proposalId});
    try {
      const receipt=await readPublicationReceipt(input.readPool,proposalId,authorization.actor.topomareUserId);
      return receipt??reply.code(404).send({error:'proposal_not_found'});
    }catch(error){
      if(error instanceof PublicationReceiptReadError)return reply.code(409).send({error:error.code});
      throw error;
    }
  });
  server.get('/v6/catalog/proposals/:proposalId/publication',async(request,reply)=>{
    reply.header('cache-control','no-store');
    const {proposalId}=CatalogProposalParamsSchema.parse(request.params);
    const authorization=await authorize(request,'catalog.propose',{resourceId:proposalId});
    try {
      const receipt=await readPublicationReceipt(input.readPool,proposalId,authorization.actor.topomareUserId);
      return receipt??reply.code(404).send({error:'proposal_not_found'});
    }catch(error){
      if(error instanceof PublicationReceiptReadError)return reply.code(409).send({error:error.code});
      throw error;
    }
  });

  server.get("/v2/catalog/review/proposals", async (request, reply) => {
    reply.header("cache-control", "no-store");
    const query = CatalogProposalReviewQuerySchema.parse(request.query);
    const authorization = await authorize(request, "catalog.review", {
      requestResourceScope: true,
    });
    return proposalReviews.list(
      {
        query: query.q,
        ...(query.sourceSystem ? { sourceSystem: query.sourceSystem } : {}),
        ...(query.state ? { state: query.state } : {}),
        ...(query.entityKind ? { entityKind: query.entityKind } : {}),
        sort: query.sort,
        direction: query.direction,
        limit: query.limit,
        offset: query.offset,
      },
      authorization.scope!,
    );
  });

  server.get('/v1/catalog/review/approved-sources',async(request,reply)=>{
    reply.header('cache-control','no-store');
    const query=z.object({q:z.string().trim().max(240).default(''),limit:z.coerce.number().int().min(1).max(100).default(25),
      offset:z.coerce.number().int().min(0).max(100000).default(0)}).strict().parse(request.query);
    const authorization=await authorize(request,'catalog.review',{requestResourceScope:true});
    return sourceReviews.list(query.q,query.limit,query.offset,authorization.scope!);
  });
  server.get('/v1/catalog/review/approved-sources/:deliveryId',async(request,reply)=>{
    reply.header('cache-control','no-store');
    const {deliveryId}=z.object({deliveryId:UuidSchema}).strict().parse(request.params);
    await authorize(request,'catalog.review',{resourceId:deliveryId});
    return sourceReviews.detail(deliveryId);
  });
  server.post('/v1/catalog/review/approved-sources/:deliveryId/decision',async(request,reply)=>{
    reply.header('cache-control','no-store');
    const {deliveryId}=z.object({deliveryId:UuidSchema}).strict().parse(request.params);
    const body=ApprovedSourceFactDispositionSchema.parse(request.body);
    const authorization=await authorize(request,'catalog.review',{resourceId:deliveryId});
    if(body.proposalId)await input.platformAuthorization.authorize({credential:credentialFromRequest(request)!,method:'GET',
      path:`/v2/catalog/review/proposals/${body.proposalId}`,permissionKey:'catalog.review',resourceType:'catalog.proposal',resourceId:body.proposalId});
    await recordActorSnapshot(input.writePool,authorization.actor);
    return sourceReviews.decide(deliveryId,body,authorization.actor.topomareUserId,authorization.actor.providerDecisionId);
  });

  server.get("/v2/catalog/review/proposals/:proposalId", async (request, reply) => {
    reply.header("cache-control", "no-store");
    const { proposalId } = CatalogProposalParamsSchema.parse(request.params);
    await authorize(request, "catalog.review", { resourceId: proposalId });
    try {
      return await proposalReviews.detail(proposalId);
    } catch (error) {
      if (!(error instanceof CatalogProposalReviewError)) throw error;
      return reply.code(error.code === "proposal_not_found" ? 404 : 409).send({
        error: error.code,
        message: error.message,
      });
    }
  });

  server.post("/v2/catalog/review/proposals/:proposalId/decision", async (request, reply) => {
    reply.header("cache-control", "no-store");
    const { proposalId } = CatalogProposalParamsSchema.parse(request.params);
    const body = CatalogProposalDispositionRequestSchema.parse(request.body);
    const authorization = await authorize(request, "catalog.review", { resourceId: proposalId });
    await recordActorSnapshot(input.writePool, authorization.actor);
    try {
      const result = await proposalReviews.decide(
        authorization.actor.topomareUserId,
        authorization.actor.providerDecisionId,
        proposalId,
        body,
      );
      return reply.code(result.created ? 201 : 200).send(result);
    } catch (error) {
      if (!(error instanceof CatalogProposalReviewError)) throw error;
      return reply.code(error.code === "proposal_not_found" ? 404 : 409).send({ error: error.code, message: error.message });
    }
  });

  server.post("/v2/catalog/review/proposals/:proposalId/media-import", async (request, reply) => {
    reply.header("cache-control", "no-store");
    const { proposalId } = CatalogProposalParamsSchema.parse(request.params);
    const body = CatalogRockdevMediaImportRequestV1Schema.parse(request.body);
    const authorization = await authorize(request, "catalog.media_import", { resourceId: proposalId });
    await recordActorSnapshot(input.writePool, authorization.actor);
    try {
      const result = await catalogMediaImports.importRockdevProposal(
        authorization.actor.topomareUserId,
        authorization.actor.providerDecisionId,
        proposalId,
        body,
      );
      return reply.code(result.created ? 201 : 200).send(result);
    } catch (error) {
      if (!(error instanceof CatalogMediaImportError)) throw error;
      const status = error.code === "proposal_not_found"
        ? 404
        : ["importer_unavailable", "media_copy_failed", "evidence_provider_unavailable"].includes(error.code)
          ? 503
          : 409;
      return reply.code(status).send({ error: error.code, message: error.message });
    }
  });

  server.post("/v2/catalog/review/proposals/:proposalId/source-evidence", async (request, reply) => {
    reply.header("cache-control", "no-store");
    const { proposalId } = CatalogProposalParamsSchema.parse(request.params);
    z.object({}).strict().parse(request.body ?? {});
    const authorization = await authorize(request, "catalog.review", { resourceId: proposalId });
    if (!authorization.catalogVisibilities.includes("MEMBERS")) return reply.code(403).send({ error: "members_required" });
    if (!sourceMedia) return reply.code(503).send({ error: "source_evidence_unavailable" });
    const prepared = await sourceMedia.prepare(proposalId);
    if (!prepared) return reply.code(409).send({ error: "source_evidence_not_required" });
    return { proposalId, sourceEvidenceSha256: prepared.evidence.evidenceSha256, expiresAt: prepared.evidence.expiresAt,
      ...(prepared.checkpoint ? { checkpointId: prepared.checkpoint.checkpointId } : {}) };
  });

  server.get("/v2/catalog/review/proposals/:proposalId/source-raster", async (request, reply) => {
    reply.header("cache-control", "no-store");
    const { proposalId } = CatalogProposalParamsSchema.parse(request.params);
    const authorization = await authorize(request, "catalog.review", { resourceId: proposalId });
    if (!authorization.catalogVisibilities.includes("MEMBERS")) return reply.code(403).send({ error: "members_required" });
    const row = (await input.writePool.query<{ asset: unknown }>(`SELECT jsonb_build_object('assetId',a.id,'objectKey',a.object_key,
      'sha256',a.sha256,'byteSize',a.byte_size,'mimeType',a.mime_type,'width',a.width,'height',a.height,
      'canonicalPixelSha256',a.canonical_pixel_sha256,'pixelDecoderSha256',a.pixel_decoder_sha256) AS asset
      FROM catalog.source_media_checkpoints cp JOIN catalog.media_assets a ON a.id=cp.asset_id WHERE cp.proposal_id=$1`, [proposalId])).rows[0];
    if (!row) return reply.code(404).send({ error: "source_raster_not_found" });
    const asset = CatalogMediaPresentationAssetSchema.parse(row.asset);
    return sendSourceRaster(asset, reply);
  });

  server.post("/v2/catalog/proposals/:proposalId/publish", async (request, reply) => {
    reply.header("cache-control", "no-store");
    const { proposalId } = CatalogProposalParamsSchema.parse(request.params);
    const body = CatalogPublicationBodySchema.parse(request.body);
    const authorization = await authorize(request, "catalog.publish", { resourceId: proposalId });
    await recordActorSnapshot(input.writePool, authorization.actor);
    try {
      const result = await publications.publish(
        { proposalId, ...body },
        authorization.actor.topomareUserId,
        authorization.actor.providerDecisionId,
      );
      return reply.code(result.created ? 201 : 200).send(result);
    } catch (error) {
      if (!(error instanceof CatalogPublicationError)) throw error;
      return reply.code(error.code === "proposal_not_found" ? 404 : 409).send({ error: error.code, message: error.message });
    }
  });

  server.post("/v1/catalog/managed-links",async(request,reply)=>{
    reply.header("cache-control","no-store");
    const body=CatalogManagedLinkCreateRequestSchema.parse(request.body);
    const authorization=await authorize(request,"catalog.publish",{resourceId:body.proposalId});
    await recordActorSnapshot(input.writePool,authorization.actor);
    try{const result=await managedPublications.admit(body,authorization.actor.topomareUserId,
      authorization.actor.providerDecisionId);return reply.code(result.replayed?200:201).send(result);}
    catch(error){if(!(error instanceof CatalogManagedPublicationError))throw error;
      return reply.code(error.code==="proposal_not_found"?404:409).send({error:error.code,message:error.message});}
  });

  server.post("/v1/catalog/managed-links/:linkId/revisions",async(request,reply)=>{
    reply.header("cache-control","no-store");
    const {linkId}=z.object({linkId:UuidSchema}).strict().parse(request.params);
    const body=CatalogManagedRevisionRequestSchema.parse(request.body);
    if(body.linkId!==linkId)return reply.code(409).send({error:"link_mismatch"});
    await authorize(request,"catalog.propose");
    try{const result=await managedPublications.apply(body);
      return reply.code(result.state==="PAUSED_CONFLICT"?409:result.replayed?200:201).send(result);}
    catch(error){if(!(error instanceof CatalogManagedPublicationError))throw error;
      return reply.code(error.code==="link_not_found"?404:error.code==="link_disconnected"?410:409)
        .send({error:error.code,message:error.message});}
  });

  server.post("/v4/catalog/managed-links/:linkId/photo-replacements",async(request,reply)=>{
    reply.header("cache-control","no-store");
    const {linkId}=z.object({linkId:UuidSchema}).strict().parse(request.params);
    const body=CatalogPhotoReplacementRequestSchema.parse(request.body);
    if(body.linkId!==linkId)return reply.code(409).send({error:"link_mismatch"});
    const authorization=await authorize(request,"rockdev.topo.draw");
    await recordActorSnapshot(input.writePool,authorization.actor);
    try{const receipt=await photoReplacements.replace(body,authorization.actor.topomareUserId,
      authorization.actor.providerDecisionId);
      return reply.code(receipt.replayed?200:201).send(receipt);}
    catch(error){if(!(error instanceof CatalogPhotoReplacementError))throw error;
      return reply.code(error.code==="link_not_found"?404:409).send({error:error.code,message:error.message});}
  });

  server.post("/v1/catalog/managed-links/:linkId/disconnect",async(request,reply)=>{
    reply.header("cache-control","no-store");
    const {linkId}=z.object({linkId:UuidSchema}).strict().parse(request.params);
    const body=CatalogManagedDisconnectRequestSchema.parse(request.body);
    const authorization=await authorize(request,"catalog.publish",{resourceId:linkId});
    await recordActorSnapshot(input.writePool,authorization.actor);
    try{return await managedPublications.disconnect(linkId,body,authorization.actor.topomareUserId,
      authorization.actor.providerDecisionId);}
    catch(error){if(!(error instanceof CatalogManagedPublicationError))throw error;
      return reply.code(error.code==="link_not_found"?404:409).send({error:error.code,message:error.message});}
  });

  return server;
}
