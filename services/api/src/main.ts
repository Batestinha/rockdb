import {listenForWork} from './durable-pass.js';
import {GuidebookService,startGuidebooks} from './guidebook-service.js';
import {CollectionService,startCollectionSnapshots} from './collection-service.js';
import {GeographyClient} from '@topomare/geography-client';
import {GeographyService,loadGeographyProfile} from './geography-service.js';
import {ExplorerProvider,startExplorerMediaCopies} from './explorer-provider.js';
import {ExplorerService} from './explorer-service.js';
import {ClimbingClient} from '@topomare/rockexplorer/climbing/client';
import {ClimbingSourceTransport} from './climbing-source-transport.js';
import {ClimbingCommunityCache,startClimbingCommunityCache} from './climbing-community-cache.js';
import {IMAGERY_WARM_CHECK_MS,claimImageryWarm,startImageryWarm} from './imagery-warm.js';
import {startSourcePlaceTree} from './source-place-tree.js';
import {HttpCommunityMediaClient} from './community-media-client.js';
import { startWorkspaceAscents } from './workspace-ascent-delivery.js';
import {LogbookService,startLogbookWork} from './logbook-service.js';
import {HttpReviewedDeliveryVerifier} from './reviewed-fact-delivery.js';
import { HttpCatalogMediaObjectImporter } from "./catalog-media-object-importer.js";
import { loadConfig } from "./config.js";
import { createDatabasePool } from "./database.js";
import { OidcClientCredentialsTokenProvider } from "./oidc-client-credentials-token-provider.js";
import { HttpPlatformAuthorizationProvider } from "./platform-authorization-provider.js";
import { HttpRockdevEvidenceProvider } from "./rockdev-evidence-provider.js";
import { createServer } from "./server.js";
import { HttpRockingestEvidenceProvider } from "./rockingest-evidence-provider.js";
import { HttpCatalogMediaReader } from "./catalog-media-reader.js";
import { HttpSourceCopyVerifier } from "./source-copy-verifier.js";
import {HttpApprovedDeliveryVerifier,HttpApprovedSourceProofVerifier} from './approved-fact-delivery.js';
import {HttpApprovedSourceV2Verifier} from './approved-fact-delivery-v2.js';

const config = await loadConfig();
const readPool = createDatabasePool(config.databaseUrl);
const writePool = createDatabasePool(config.publisherDatabaseUrl);
const platformAccessToken = new OidcClientCredentialsTokenProvider({
  issuer: config.platformProvider.oidcIssuer,
  audience: config.platformProvider.oidcAudience,
  clientId: config.platformProvider.oidcClientId,
  clientSecret: config.platformProvider.oidcClientSecret,
  timeoutMs: config.providerTimeoutMs,
});
const platformAuthorization = new HttpPlatformAuthorizationProvider(
  config.platformProvider.origin,
  platformAccessToken,
  config.providerTimeoutMs,
);
const rockdevEvidence = new HttpRockdevEvidenceProvider(
  config.rockdevEvidenceProvider.origin,
  config.rockdevEvidenceProvider.token,
  config.providerTimeoutMs,
);
const catalogMediaObjectImporter = new HttpCatalogMediaObjectImporter(
  config.media.origin,
  config.media.token,
  config.media.timeoutMs,
);
const sharedGeography=config.sharedGeography?new GeographyClient(config.sharedGeography.origin,config.sharedGeography.token):undefined;
if(config.nodeEnv==='production'&&!sharedGeography)throw Error('Production geography requires the Rockexplorer service');
const geography=!sharedGeography&&config.geographyProfileFile?new GeographyService(await loadGeographyProfile(config.geographyProfileFile),config.geographyMapRoot??'',config.geoapifyKey,writePool):undefined;
if(geography)await geography.verify();
const explorerProvider=new ExplorerProvider(config.explorerProviderOrigin??config.rockdevEvidenceProvider.origin,config.rockdevEvidenceProvider.token,config.media,writePool,geography,sharedGeography);
const communityMedia=new HttpCommunityMediaClient(config.media.origin,config.media.token,config.media.timeoutMs);
const climbing=config.sharedClimbing?new ClimbingClient(config.sharedClimbing.origin,config.sharedClimbing.token):undefined;
const climbingCache=config.sharedClimbing?new ClimbingCommunityCache(writePool,
  new ClimbingClient(config.sharedClimbing.origin,config.sharedClimbing.cacheToken)):undefined;
if(climbingCache){
  while(await climbingCache.poll()){ /* Finish the bounded owner bootstrap before admitting reads. */ }
  const community=new LogbookService(writePool,communityMedia,undefined,climbing);
  while((await writePool.query('SELECT 1 FROM community.climbing_recompute_queue LIMIT 1')).rowCount){
    while(await climbingCache.poll()){ /* Keep the bootstrap current during grade reconciliation. */ }
    await community.recomputeDue();
  }
}
const server = createServer({
  ...(climbing?{climbing}:{}),
  ...(config.sharedClimbing&&config.climbingSourceTokens?{climbingSourceTransport:new ClimbingSourceTransport(config.sharedClimbing.origin,config.climbingSourceTokens)}:{}),
  explorerProvider,
  communityMedia,
  readPool,
  ...(config.projectionToken?{projectionToken:config.projectionToken}:{}),
  ...(config.catalogMediaProviderToken?{catalogMediaProviderToken:config.catalogMediaProviderToken}:{}),
  writePool,
  platformAuthorization,
  ...(config.approvedDeliveryToken?{approvedDelivery:{token:config.approvedDeliveryToken,
    verifier:new HttpApprovedDeliveryVerifier(config.platformProvider.origin,platformAccessToken,config.providerTimeoutMs),
    sourceProof:new HttpApprovedSourceProofVerifier(config.rockingestEvidenceProvider!.origin,config.rockingestEvidenceProvider!.token,config.providerTimeoutMs),
    sourceCopy:new HttpSourceCopyVerifier(config.media.origin,config.media.token)}}:{}),
  ...(config.approvedDeliveryToken?{approvedDeliveryV2:{token:config.approvedDeliveryToken,
    verifier:new HttpApprovedDeliveryVerifier(config.platformProvider.origin,platformAccessToken,config.providerTimeoutMs),
    sourceProof:new HttpApprovedSourceV2Verifier(config.rockingestEvidenceProvider!.origin,config.rockingestEvidenceProvider!.token,config.providerTimeoutMs),
    sourceCopy:new HttpSourceCopyVerifier(config.media.origin,config.media.token)}}:{}),
  ...(config.reviewedDeliveryToken?{reviewedDelivery:{token:config.reviewedDeliveryToken,
    verifier:new HttpReviewedDeliveryVerifier(config.platformProvider.origin,platformAccessToken,config.rockdevEvidenceProvider.origin,config.rockdevEvidenceProvider.token,config.providerTimeoutMs)}}:{}),
  rockdevEvidence,
  catalogMediaObjectImporter,
  catalogMediaReader: new HttpCatalogMediaReader(config.media.origin, config.media.token),
  ...(config.requireSourceCopy?{sourceCopyVerifier:new HttpSourceCopyVerifier(config.media.origin,config.media.token)}:{}),
  enabledSourceFamilies: config.enabledSourceFamilies,
  ...(config.rockingestEvidenceProvider ? { rockingestEvidence: new HttpRockingestEvidenceProvider(
    config.rockingestEvidenceProvider.origin, config.rockingestEvidenceProvider.token, config.providerTimeoutMs) } : {}),
});

const stopClimbingCache=climbingCache?startClimbingCommunityCache(climbingCache,error=>server.log.warn({err:error},'Climbing community cache retained for retry')):async()=>{};
const stopGuidebooks=startGuidebooks(new GuidebookService(new CollectionService(writePool,explorerProvider,climbing),explorerProvider),error=>server.log.warn({err:error},'Guidebook job retained for retry'));
const stopCollectionSnapshots=startCollectionSnapshots(new CollectionService(writePool,explorerProvider,climbing),error=>server.log.warn({err:error},'Collection snapshot retained for retry'));
const stopWorkspaceAscents = startWorkspaceAscents(writePool, config.platformProvider.ascentOrigin, platformAccessToken,
  error => server.log.warn({err:error}, 'Workspace ascent delivery retained for retry'));
const stopLogbookWork=startLogbookWork(new LogbookService(writePool,communityMedia,undefined,climbing),error=>server.log.warn({err:error},'Logbook background work retained for retry'));
const stopExplorerMediaCopies=climbing?async()=>{}:startExplorerMediaCopies(explorerProvider,error=>server.log.warn({err:error},'RockDB media copy retained for retry'));
const sourcePlaceTree=climbing?{ready:Promise.resolve(),stop:async()=>{}}:startSourcePlaceTree(writePool,error=>server.log.error({err:error},'Source place tree rebuild failed'),sharedGeography);
const stopImageryWarm=sharedGeography?startImageryWarm({extents:()=>new ExplorerService(readPool).imageryExtents(),geography:sharedGeography,
  onError:error=>server.log.warn({err:error},'Imagery warm request retained for the next daily run'),
  onRequested:summary=>server.log.info(summary,'Requested shared imagery warming'),intervalMs:IMAGERY_WARM_CHECK_MS,claim:()=>claimImageryWarm(writePool)}):async()=>{};
let shuttingDown = false;
const shutdown = async (): Promise<void> => {
  if (shuttingDown) return;
  shuttingDown = true;
  await stopGuidebooks();
  await stopCollectionSnapshots();
  await stopWorkspaceAscents();
  await stopLogbookWork();
  await stopClimbingCache();
  await stopExplorerMediaCopies();
  await stopImageryWarm();
  await sourcePlaceTree.stop();
  await server.close();
  await Promise.all([readPool.end(), writePool.end()]);
};

process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());

await sourcePlaceTree.ready;
listenForWork();
await server.listen({ host: config.httpHost, port: config.httpPort });
