import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {isAbsolute,join} from 'node:path';
import {createHash} from 'node:crypto';
import {PMTiles} from 'pmtiles';
import {z} from 'zod';
import {GeographyProfileSchema,GlobalGeographicResultSchema,geographyContains,publicGeography,type GeographyProfile,type GlobalGeographicResult} from '@topomare/rockdb-contracts';
import {ProjectionError} from './rockdev-projection-service.js';
import {readBoundedResponseBytes} from './bounded-response.js';
import {ExplorerTileCache} from './explorer-tile-cache.js';
import type {DatabasePool} from './database.js';

export async function loadGeographyProfile(path:string):Promise<GeographyProfile>{
  if(!isAbsolute(path))throw Error('Geography profile path must be absolute');
  const h=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{const s=await h.stat();if(!s.isFile()||s.size<2||s.size>8*1024**2)throw Error('Invalid geography profile file');
    return GeographyProfileSchema.parse(JSON.parse(await h.readFile('utf8')));
  }finally{await h.close();}
}
export const WORLD_MAP_AREA={type:'MultiPolygon' as const,coordinates:[[[[-180,-85.05112878],[180,-85.05112878],[180,85.05112878],[-180,85.05112878],[-180,-85.05112878]]]]};
const RemoteResult=z.object({features:z.array(z.object({geometry:z.object({type:z.literal('Point'),coordinates:z.tuple([z.number().min(-180).max(180),z.number().min(-90).max(90)])}),
  properties:z.object({place_id:z.string().max(500),name:z.string().max(500).optional(),formatted:z.string().max(500),result_type:z.string().max(100).optional(),country_code:z.string().max(3).optional(),country:z.string().max(240).optional(),state:z.string().max(240).optional(),city:z.string().max(240).optional()}).passthrough(),
}).passthrough()).max(100)});
export class GeographyService{
  readonly profile:GeographyProfile;
  private readonly archives=new Map<string,PMTiles>();
  private readonly tiles=new ExplorerTileCache();
  private readonly searches=new Map<string,{expires:number;result:GlobalGeographicResult}>();
  private readonly pendingSearches=new Map<string,Promise<GlobalGeographicResult>>();
  private recent:number[]=[];
  constructor(profile:GeographyProfile,private readonly mapRoot:string,private readonly key:string|undefined,private readonly database:Pick<DatabasePool,'query'>,private readonly request:typeof fetch=fetch){
    this.profile=GeographyProfileSchema.parse(profile);
    if(profile.maps.length&&!isAbsolute(mapRoot))throw Error('Geography map root must be absolute');
    if(profile.search.provider==='GEOAPIFY'&&!key)throw Error('Geoapify requires its own secret file');
    for(const source of profile.maps){
      this.archives.set(source.id,new PMTiles({getKey:()=>source.sha256,getBytes:async(offset,length)=>{
        if(!Number.isSafeInteger(offset)||!Number.isSafeInteger(length)||offset<0||length<1||length>8*1024**2||offset+length>source.byteSize)throw Error('Invalid archive range');
        const h=await open(join(mapRoot,source.file),constants.O_RDONLY|constants.O_NOFOLLOW);
        try{const stat=await h.stat();if(!stat.isFile()||stat.size!==source.byteSize)throw Error('Map archive differs from manifest');
          const bytes=Buffer.alloc(length);if((await h.read(bytes,0,length,offset)).bytesRead!==length)throw Error('Incomplete archive read');return {data:bytes.buffer};
        }finally{await h.close();}
      }}));
    }
  }
  async verify(){for(const source of this.profile.maps){const h=await this.archives.get(source.id)!.getHeader();if(h.minZoom!==source.minzoom||h.maxZoom!==source.maxzoom||h.tileType!==1)throw Error('Map archive header differs from manifest');}}
  manifest(){return {schemaVersion:2 as const,contract:'topomare.maps-2d-provider.v2' as const,revision:this.profile.revision,geography:publicGeography(this.profile),sources:this.profile.maps.map(s=>({
    id:s.id,title:s.title,revision:s.sha256,kind:'vector' as const,role:'VECTOR_BASEMAP',minzoom:s.minzoom,maxzoom:s.maxzoom,tileSize:256,vectorSchema:s.vectorSchema,attribution:s.attribution,coverage:s.coverage==='WORLD'?WORLD_MAP_AREA:s.coverage,offlineAllowed:s.offlineAllowed,
  }))};}
  owns(id:string){return this.archives.has(id);}
  tile(path:string,signal?:AbortSignal){return this.tiles.get(path,async abort=>{
    const [id,revision,z,x,y]=path.split('/'),source=this.profile.maps.find(s=>s.id===id);
    if(!source||revision!==source.sha256)throw new ProjectionError('map_revision_unavailable',404);
    const numbers=[z,x,y].map(Number);if(!numbers.every(Number.isInteger)||numbers[0]!<0||numbers[0]!>22||numbers.slice(1).some(v=>v<0||v>=2**numbers[0]!))throw new ProjectionError('invalid_tile',400);
    abort.throwIfAborted();const tile=await this.archives.get(id!)!.getZxy(numbers[0]!,numbers[1]!,numbers[2]!);abort.throwIfAborted();if(!tile)return null;
    const bytes=Buffer.from(tile.data);if(bytes.length>8*1024**2)throw new ProjectionError('map_tile_invalid',503);
    return {bytes,sha:createHash('sha256').update(bytes).digest('hex'),complete:true,type:'application/x-protobuf'};
  },signal);}
  regionalAt(point:readonly [number,number]){return Boolean(this.profile.regional&&geographyContains(this.profile.regional.coverage,point));}
  async search(query:{q:string;limit?:number|undefined;longitude?:number|undefined;latitude?:number|undefined},signal?:AbortSignal):Promise<GlobalGeographicResult>{
    if(this.profile.search.provider!=='GEOAPIFY')throw new ProjectionError('geographic_provider_not_configured',503);
    const q=query.q.trim(),attribution='Powered by Geoapify · © OpenStreetMap contributors',now=new Date().toISOString();
    const base={schemaVersion:2 as const,contract:'topomare.geographic-search.v2' as const,state:'READY' as const,entries:[],nextCursor:null,message:null,snapshot:null,
      provider:{id:'geoapify',attribution,observedAt:now,kind:'LIVE' as const},coverage:this.profile.search.coverage};
    if(!q)return base;
    const limit=Math.min(query.limit??10,20),cacheKey=JSON.stringify([this.profile.revision,q.toLocaleLowerCase(),limit,query.longitude,query.latitude]);
    const cached=this.searches.get(cacheKey);if(cached&&cached.expires>Date.now())return cached.result;
    // Independent callers share work; cancelling one browser must not cancel another.
    const active=this.pendingSearches.get(cacheKey);if(active)return active;
    if(this.pendingSearches.size>=4)throw new ProjectionError('geographic_search_busy',429);
    const work=(async()=>{
      this.recent=this.recent.filter(t=>t>Date.now()-1000);if(this.recent.length>=this.profile.search.requestsPerSecond)throw new ProjectionError('geographic_search_busy',429);
      this.recent.push(Date.now());
      const quota=await this.database.query(`INSERT INTO catalog.geographic_search_usage(provider,day,requests) VALUES('geoapify',timezone('UTC',clock_timestamp())::date,1)
        ON CONFLICT(provider,day) DO UPDATE SET requests=geographic_search_usage.requests+1 WHERE geographic_search_usage.requests<$1 RETURNING requests`,[this.profile.search.dailyLimit]);
      if(!quota.rowCount)throw new ProjectionError('geographic_search_quota_exhausted',429);
      const url=new URL('https://api.geoapify.com/v1/geocode/autocomplete');url.search=new URLSearchParams({text:q,limit:String(limit),format:'geojson',apiKey:this.key!}).toString();
      if(query.longitude!==undefined&&query.latitude!==undefined)url.searchParams.set('bias',`proximity:${query.longitude},${query.latitude}`);
      let response:Response;
      try{signal?.throwIfAborted();response=await this.request(url,{redirect:'error',signal:AbortSignal.timeout(8000)});}catch{throw new ProjectionError('geographic_search_unavailable',503);}
      if(!response.ok){await response.body?.cancel();throw new ProjectionError(response.status===429?'geographic_search_busy':'geographic_search_unavailable',response.status===429?429:503);}
      let remote:z.infer<typeof RemoteResult>;
      try{remote=RemoteResult.parse(JSON.parse(Buffer.from(await readBoundedResponseBytes(response,1024**2)).toString('utf8')));}catch{throw new ProjectionError('geographic_search_invalid_response',502);}
      const result=GlobalGeographicResultSchema.parse({...base,entries:remote.features.filter(f=>geographyContains(this.profile.search.coverage,f.geometry.coordinates)).map(f=>({
        origin:'GEOGRAPHIC',featureId:'geoapify:'+f.properties.place_id,name:f.properties.name??f.properties.formatted,category:f.properties.result_type??'place',
        locality:f.properties.city??null,localityRelation:'WITHIN',...(f.properties.state?{regionLabel:f.properties.state}:f.properties.country?{regionLabel:f.properties.country}:{}),
        ...(f.properties.country_code?{countryCode:f.properties.country_code.toUpperCase()}:{}),location:f.geometry,bounds:null,
      }))});
      if(this.searches.size>=128)this.searches.delete(this.searches.keys().next().value!);this.searches.set(cacheKey,{expires:Date.now()+3600000,result});return result;
    })();
    this.pendingSearches.set(cacheKey,work);try{return await work;}finally{this.pendingSearches.delete(cacheKey);}
  }
}
