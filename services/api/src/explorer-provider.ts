import {GeographyClient} from '@topomare/geography-client';
import type {GeographyService} from './geography-service.js';
import {GlobalGeographicResultSchema,ExplorerGeographicResultSchema,ExplorerGeographicQuerySchema} from '@topomare/rockdb-contracts';
import {registerExplorerTools} from './explorer-tools.js';
import {createHash} from 'node:crypto';
import {z} from 'zod';
import {ExplorerOverlaySchema,NavigationDatasetSchema,ExplorerMapAppearanceV1Schema} from '@topomare/rockdb-contracts';
import type {DatabasePool} from './database.js';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import {ProjectionError} from './rockdev-projection-service.js';
import {readBoundedResponseBytes} from './bounded-response.js';
import {ExplorerTileCache,TILE_LIMITS} from './explorer-tile-cache.js';
import {TileResponseBudget} from './tile-response-budget.js';
import {ClimbingMediaDownloadSchema,type ClimbingMediaDownload} from '@topomare/rockexplorer/climbing/media';
import {PHOTO_TONE,photoPipeline} from './photo-tone.js';
import {ClimbAssets} from './climb-assets.js';
import {readSourceMapImage} from './source-maps.js';
const Hash=z.string().regex(/^[a-f0-9]{64}$/u),Key=z.string().regex(/^[A-Za-z0-9._-]{1,240}$/u);
export const MapProviderManifest=z.object({schemaVersion:z.literal(1),contract:z.literal('topomare.maps-2d-provider.v1'),revision:z.union([z.string(),z.number()]),
  sources:z.array(z.object({id:Key,title:z.string().max(1000),revision:Key,kind:z.enum(['vector','raster','dem']),role:z.string(),minzoom:z.number().min(0).max(22),maxzoom:z.number().min(0).max(24),
    tileSize:z.number(),encoding:z.string().optional(),resolutionClass:z.enum(['BASE','DETAIL','RENDER']).optional(),nativeResolutionMetres:z.number().positive().optional(),terrainPurpose:z.enum(['ANALYSIS','VISUALIZATION','BOTH']).optional(),sourceLayer:z.string().optional(),vectorSchema:z.string().max(200).optional(),outdoorContract:z.string().max(200).optional(),labelSchema:z.string().max(200).optional(),labelMetadata:z.object({name:z.string().max(200),description:z.string().max(100),vector_layers:z.array(z.object({id:z.enum(['label_points','label_lines'])}).strict()).max(2)}).strict().optional(),attribution:z.string().max(2000),coverage:z.unknown(),offlineAllowed:z.boolean(),rights:z.unknown().optional(),overlay:ExplorerOverlaySchema.optional()}).strict()).max(300)}).strict();
export class ExplorerProvider {
  // A desktop viewport asks for about 40 vector tiles at once. The geography
  // service answers 32 parallel reads in ~70 ms, so four slots only queued them.
  private readonly tiles=new ExplorerTileCache({...TILE_LIMITS,active:16,bytes:24*1024**2});
  // A stalled photographic provider must not occupy the basemap's read slots.
  // Cached photographs return in ~0.1 s; uncached ones wait on the national
  // provider. Eight slots match the geography service's render limit, so a
  // cold tile cannot hold back cached ones for long, and basemap reads keep
  // their own slots.
  private readonly imageryTiles=new ExplorerTileCache({...TILE_LIMITS,active:8,pending:96,clients:160,bytes:12*1024**2,entries:96,queueMs:30000,readMs:55000});
  private mediaReads=0;
  private readonly mediaWaiters:Array<()=>void>=[];
  constructor(private readonly origin:string,private readonly token:string,private readonly media:{origin:string;token:string},private readonly pool:DatabasePool,readonly geography?:GeographyService,readonly sharedGeography?:GeographyClient){}
  private async withMediaSlot<T>(read:()=>Promise<T>):Promise<T>{
    if(this.mediaReads>=2){
      if(this.mediaWaiters.length>=32)throw new ProjectionError('explorer_media_busy',429);
      await new Promise<void>((resolve,reject)=>{
        const ready=()=>{clearTimeout(timer);resolve();};
        const timer=setTimeout(()=>{const index=this.mediaWaiters.indexOf(ready);if(index>=0)this.mediaWaiters.splice(index,1);reject(new ProjectionError('explorer_media_busy',503));},30000);
        this.mediaWaiters.push(ready);
      });
    }else this.mediaReads++;
    try{return await read();}finally{const next=this.mediaWaiters.shift();if(next)next();else this.mediaReads--;}
  }
  private async source(path:string,body?:unknown,signal?:AbortSignal){if(this.sharedGeography&&!path.startsWith('media/')&&!/^tools\/(trails|parkings)(?:\?|$)/u.test(path))return this.sharedGeography.response('/v1/'+path,body,signal);const timeout=AbortSignal.timeout(60000);const response=await fetch(new URL('/api/v1/providers/rockdb-explorer/'+path,this.origin),{...(body===undefined?{}:{method:'POST',body:JSON.stringify(body)}),headers:{authorization:`Bearer ${this.token}`,...(body===undefined?{}:{'content-type':'application/json'})},redirect:'error',signal:signal?AbortSignal.any([signal,timeout]):timeout});
    if(!response.ok){await response.body?.cancel();throw new ProjectionError('explorer_provider_unavailable',[400,401,403,404,422,429].includes(response.status)?response.status:503);}return response;}
  async tool(path:string,body?:unknown){
    const regional=this.geography?.profile.regional;
    if(this.geography){
      const input=body as {origin?:[number,number];destination?:[number,number];coordinate?:[number,number]}|undefined;
      if(path==='route'&&(!regional?.routing||!input?.origin||!input.destination||!this.geography.regionalAt(input.origin)||!this.geography.regionalAt(input.destination)))throw new ProjectionError('routing_outside_coverage',422);
      if(path.startsWith('inspect/')&&(!regional?.inspection||!input?.coordinate||!this.geography.regionalAt(input.coordinate)))throw new ProjectionError('inspection_outside_coverage',422);
      if(path.startsWith('search-region?')&&!regional?.searchDownloads)throw new ProjectionError('offline_search_unavailable',422);
    }
    const response=await this.source('tools/'+path,body);return JSON.parse(Buffer.from(await readBoundedResponseBytes(response,path.startsWith('search-region?')?32*1024**2:path.startsWith('trails?')?8*1024**2:4*1024**2)).toString('utf8')) as unknown;}
  async navigationDatasets(){const response=await this.source('navigation');return NavigationDatasetSchema.array().max(128).parse(JSON.parse(Buffer.from(await readBoundedResponseBytes(response,4*1024**2)).toString('utf8')));}
  async navigationAsset(sha:string,index:number){
    const dataset=(await this.navigationDatasets()).find(d=>d.bundle.sha256===sha),asset=dataset?.assets[index];
    if(!asset)throw new ProjectionError('navigation_asset_unavailable',404);
    const response=await this.source('navigation/'+sha+'/'+index),bytes=Buffer.from(await readBoundedResponseBytes(response,asset.byteSize));
    if(bytes.length!==asset.byteSize||createHash('sha256').update(bytes).digest('hex')!==asset.sha256)throw new ProjectionError('navigation_asset_integrity',503);
    return {bytes,sha:asset.sha256};
  }
  async manifest(signal?:AbortSignal){
    const response=await this.source('manifest',undefined,signal);
    try{return MapProviderManifest.parse(JSON.parse(Buffer.from(await readBoundedResponseBytes(response,1024*1024)).toString('utf8')));}
    catch{throw new ProjectionError('map_manifest_invalid',503);}
  }
  async mapAppearance(){
    const response=await this.source('map-appearance');
    try{return ExplorerMapAppearanceV1Schema.parse(JSON.parse(Buffer.from(await readBoundedResponseBytes(response,4096)).toString('utf8')));}
    catch{throw new ProjectionError('map_appearance_invalid',503);}
  }
  async manifestV2(){
    if(this.sharedGeography)return this.sharedGeography.json('/v2/manifest');
    if(!this.geography)return this.manifest();
    const local=this.geography.manifest();
    if(!this.geography.profile.regional?.maps)return local;
    try{const regional=await this.manifest(AbortSignal.timeout(2000));return {...local,sources:[...local.sources,...regional.sources.filter(s=>(s.role!=='VECTOR_BASEMAP'||Boolean(s.outdoorContract))&&!this.geography!.owns(s.id))]};}
    catch{return local;}
  }
  async searchV2(query:ReturnType<typeof ExplorerGeographicQuerySchema.parse>,signal?:AbortSignal){
    if(this.sharedGeography){const params=new URLSearchParams();for(const [key,value] of Object.entries(query))if(value!==undefined)params.set(key,String(value));return GlobalGeographicResultSchema.parse(await this.sharedGeography.json('/v2/search?'+params,undefined,signal));}
    if(this.geography?.profile.search.provider==='GEOAPIFY')return this.geography.search(query,signal);
    const q=new URLSearchParams();for(const [key,value] of Object.entries(query))if(value!==undefined)q.set(key,String(value));
    const result=ExplorerGeographicResultSchema.parse(await this.tool('search?'+q));
    return GlobalGeographicResultSchema.parse({...result,schemaVersion:2,contract:'topomare.geographic-search.v2',coverage:this.geography?.profile.search.coverage??'WORLD',
      snapshot:result.snapshot?{attribution:result.snapshot.attribution,snapshotAt:result.snapshot.snapshotAt}:null,
      provider:{id:'local',attribution:result.snapshot?.attribution??'',observedAt:new Date().toISOString(),kind:'SNAPSHOT'},
      entries:result.entries.map(({aliases,importance,sourceSnapshotId,...e})=>({...e,regionLabel:this.geography?.profile.regions.find(r=>r.id===e.territory)?.label??e.territory}))});
  }
  async tile(path:string,signal?:AbortSignal){if(this.geography?.owns(path.split('/')[0]!))return this.geography.tile(path,signal);return (path.startsWith('ortofotos/')?this.imageryTiles:this.tiles).get(path,async upstreamSignal=>{
    const response=await this.source('tiles/'+path,undefined,upstreamSignal);if(response.status===204)return null;
    let body:Uint8Array;try{body=await readBoundedResponseBytes(response,8*1024*1024);}catch{
      upstreamSignal.throwIfAborted();throw new ProjectionError('map_tile_invalid',503);
    }
    const bytes=Buffer.from(body.buffer,body.byteOffset,body.byteLength),sha=createHash('sha256').update(bytes).digest('hex');
    if(response.headers.get('x-content-sha256')!==sha)throw new ProjectionError('map_tile_integrity',503);
    return {bytes,sha,complete:response.headers.get('x-rockdev-imagery')!=='partial',type:response.headers.get('content-type')?.startsWith('application/x-protobuf')?'application/x-protobuf':'image/png'};
  },signal);}
  async mediaBytes(sha:string){return this.withMediaSlot(()=>this.readMediaBytes(sha));}
  async coreMediaBytes(raw:ClimbingMediaDownload){const reference=ClimbingMediaDownloadSchema.parse(raw);
    return this.frozenMediaBytes(reference.sha256,{...reference,reference});}
  async frozenMediaBytes(sha:string,expected:{byteSize:number;mimeType:string;reference?:ClimbingMediaDownload}){return this.withMediaSlot(()=>this.readMediaBytes(sha,expected));}
  private async readMediaBytes(sha:string,expected?:{byteSize:number;mimeType:string;reference?:ClimbingMediaDownload}){
    const reference=expected?.reference?ClimbingMediaDownloadSchema.parse(expected.reference):undefined;
    if(reference&&(reference.sha256!==sha||reference.byteSize!==expected!.byteSize||reference.mimeType!==expected!.mimeType))throw new ProjectionError('media_integrity',503);
    // RockDB holds the bytes of the media it provides itself (original guide maps).
    if(reference?.provider==='CATALOG'){const image=await readSourceMapImage(this.pool,reference.assetId,sha)??await new ClimbAssets(this.pool).read(reference.assetId,sha);
      if(!image||image.bytes.length!==reference.byteSize||image.type!==reference.mimeType)throw new ProjectionError('media_unavailable',404);
      return image;}
    const row=expected??(await this.pool.query(`SELECT m FROM catalog.rockdev_explorer_nodes n,LATERAL jsonb_array_elements(body->'media') m WHERE m->>'sha256'=$1 AND m->>'status'='READY' LIMIT 1`,[sha])).rows[0]?.m;
    if(!row)throw new ProjectionError('media_unavailable',404);
    const target=new URL('/v1/explorer-media/'+sha,this.media.origin),headers={authorization:`Bearer ${this.media.token}`};
    let response=await fetch(target,{headers,redirect:'error',signal:AbortSignal.timeout(60000)});
    if(response.status===404){await response.body?.cancel();
      if(reference&&reference.provider!=='ROCKDEV')throw new ProjectionError('media_provider_unavailable',503);
      const source=await this.source(reference?'media/climbing/'+encodeURIComponent(reference.assetId)+'/'+encodeURIComponent(reference.versionId??'photo')+'/'+sha:'media/'+sha);
      const bytes=Buffer.from(await readBoundedResponseBytes(source,row.byteSize));
      if(bytes.length!==row.byteSize||createHash('sha256').update(bytes).digest('hex')!==sha)throw new ProjectionError('media_integrity',503);
      const copied=await fetch(target,{method:'PUT',headers:{...headers,'content-type':'application/octet-stream'},body:bytes,redirect:'error',signal:AbortSignal.timeout(60000)});
      if(!copied.ok){await copied.body?.cancel();throw new ProjectionError('media_copy_pending',503);}await copied.body?.cancel();
      await this.pool.query(`INSERT INTO catalog.explorer_media_copies(sha256,byte_size,mime_type) VALUES($1,$2,$3) ON CONFLICT DO NOTHING`,[sha,row.byteSize,row.mimeType]);
      return {bytes,type:row.mimeType};
    }
    if(!response.ok){await response.body?.cancel();throw new ProjectionError('media_copy_pending',503);}
    const bytes=Buffer.from(await readBoundedResponseBytes(response,row.byteSize));
    if(bytes.length!==row.byteSize||createHash('sha256').update(bytes).digest('hex')!==sha)throw new ProjectionError('media_integrity',503);
    return {bytes,type:row.mimeType};
  }
  async copyPending(){const rows=(await this.pool.query(`SELECT DISTINCT m->>'sha256' sha FROM catalog.rockdev_explorer_nodes n,
    LATERAL jsonb_array_elements(body->'media') m WHERE m->>'status'='READY' AND NOT EXISTS(
      SELECT 1 FROM catalog.explorer_media_copies c WHERE c.sha256=m->>'sha256') AND NOT EXISTS(
      SELECT 1 FROM catalog.explorer_media_copy_attempts a WHERE a.sha256=m->>'sha256' AND a.next_attempt_at>clock_timestamp()) LIMIT 5`)).rows;
    const errors:unknown[]=[];
    for(const row of rows)try{await this.mediaBytes(row.sha);}catch(error){
      await this.pool.query(`INSERT INTO catalog.explorer_media_copy_attempts(sha256) VALUES($1)
        ON CONFLICT(sha256) DO UPDATE SET attempts=catalog.explorer_media_copy_attempts.attempts+1,
        next_attempt_at=clock_timestamp()+make_interval(secs=>least(3600,30*power(2,least(catalog.explorer_media_copy_attempts.attempts,7)))::int)`,[row.sha]);
      errors.push(error);
    }
    if(errors.length)throw new AggregateError(errors,'Explorer media copies retained for retry');
  }
}
export function registerExplorerAssets(server:FastifyInstance,provider:ExplorerProvider,authorize:(request:FastifyRequest)=>Promise<unknown>,
  ownedMedia?:(request:FastifyRequest,sha:string)=>Promise<ClimbingMediaDownload>){
  const tileResponses=new TileResponseBudget();
  registerExplorerTools(server,provider,authorize);
  server.get('/v1/explorer/map-appearance',async(request,reply)=>{await authorize(request);return reply.header('cache-control','private, no-store').send(await provider.mapAppearance());});
  server.get('/v2/explorer/maps',async(request,reply)=>{await authorize(request);return reply.header('cache-control','private, no-store').send(await provider.manifestV2());});
  server.get('/v2/explorer/search',async(request,reply)=>{await authorize(request);return reply.header('cache-control','private, no-store').send(await provider.searchV2(ExplorerGeographicQuerySchema.parse(request.query)));});
  server.get('/v2/explorer/tools',async(request,reply)=>{await authorize(request);const p=provider.geography?.profile;
    if(!p)return reply.header('cache-control','private, no-store').send(await provider.tool('capabilities'));
    return reply.header('cache-control','private, no-store').send({schemaVersion:1,contract:'topomare.explorer-tools.v1',search:true,route:Boolean(p.regional?.routing),inspect:Boolean(p.regional?.inspection)});});
  server.get('/v1/explorer/maps',async(request,reply)=>{await authorize(request);return reply.header('cache-control','private, no-store').send(await provider.manifest());});
  server.get('/v1/explorer/tiles/:id/:revision/:z/:x/:y',async(request,reply)=>{
    const controller=new AbortController(),closed=()=>{if(!reply.raw.writableFinished)controller.abort();};reply.raw.on('close',closed);
    // A zoom can cancel the browser request while Platform is authorizing it.
    // Listen before that await so obsolete tiles never consume queue capacity.
    if(reply.raw.destroyed)closed();
    try{
      await authorize(request);controller.signal.throwIfAborted();
      const p=z.object({id:Key,revision:Key,z:z.coerce.number().int().min(0).max(22),x:z.coerce.number().int().nonnegative(),y:z.coerce.number().int().nonnegative()}).strict().parse(request.params);
      if(p.x>=2**p.z||p.y>=2**p.z)throw new ProjectionError('invalid_tile',400);
      const tile=await provider.tile(`${p.id}/${p.revision}/${p.z}/${p.x}/${p.y}`,controller.signal);
      if(!tile)return reply.header('cache-control','private, no-store').code(204).send();
      const release=tileResponses.retain(reply.raw,tile.bytes.length);
      // Tile URLs carry the source revision, so complete bytes never change: let the
      // browser keep them, as Rockdev does. Partial imagery must be retried.
      try{return reply.header('cache-control',tile.complete?'private, max-age=86400':'private, no-store').header('x-rockdev-imagery',tile.complete?'complete':'partial').header('x-content-sha256',tile.sha).type(tile.type).send(tile.bytes);}
      catch(error){release();throw error;}
    }catch(error){if(controller.signal.aborted)return reply;throw error;}
    finally{reply.raw.off('close',closed);}
  });
  server.get('/v1/explorer/media/:sha256',async(request,reply)=>{
    await authorize(request);
    const sha=Hash.parse((request.params as {sha256:string}).sha256);
    const read=async(hash:string)=>ownedMedia?provider.coreMediaBytes(await ownedMedia(request,hash)):provider.mediaBytes(hash);
    const media=await read(sha);
    reply.header('cache-control','private, no-store');
    // The bare digest URL is an immutable source used by evidence, authoring
    // and offline verification. Only an explicit presentation request opts in.
    const options=z.object({tone:z.literal(PHOTO_TONE),background:Hash.optional()}).strict().safeParse(request.query);
    if(options.success&&ownedMedia){
      const base=options.data.background;
      // Recheck both grants on every read, including hits. Without the
      // authorized background never guess which pixels are route ink.
      const background=base&&base!==sha?await read(base).catch(()=>undefined):undefined;
      if(!base||background){
        const adjusted=await photoPipeline.prepare(media,background);
        if(adjusted)return reply.header('x-photo-tone',PHOTO_TONE).header('x-source-sha256',sha)
          .header('x-content-sha256',adjusted.sha256).header('content-length',adjusted.bytes.length)
          .type(adjusted.type).send(adjusted.bytes);
      }
    }
    return reply.header('x-content-sha256',sha).header('content-length',media.bytes.length).type(media.type).send(media.bytes);
  });
}
export function startExplorerMediaCopies(provider:ExplorerProvider,onError:(e:unknown)=>void){let pending:Promise<void>|undefined;
  const timer=setInterval(()=>{if(!pending)pending=provider.copyPending().catch(onError).finally(()=>{pending=undefined;});},20000);timer.unref();
  return async()=>{clearInterval(timer);await pending;};}
