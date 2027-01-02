import {z} from 'zod';
import {facets} from '@topomare/rockexplorer/climbing/explorer-filters';
import {VerificationSchema,fieldVerification} from '@topomare/rockexplorer/climbing/unverified';
import {ClimbingClient,ClimbingTransportError} from '@topomare/rockexplorer/climbing/client';
import type {ClimbingExplorerItem} from '@topomare/rockexplorer/climbing/explorer';
import {ExplorerQueryV1Schema,ExplorerItemV1Schema,ExplorerPageV1Schema,publicExplorerItems,type ExplorerItemV1} from '@topomare/rockdb-contracts';
import type {DatabasePool} from './database.js';
import {ProjectionError} from './rockdev-projection-service.js';

const hash=z.string().regex(/^[a-f0-9]{64}$/);
// A legacy covered-digest recipe cannot hide an exact current owner
// presentation. This only retains media already returned by the public owner.
const rendition=z.object({pageId:z.string(),assetId:z.string(),hash,crop:z.array(z.number()).length(4)});
const displayGroups=z.array(z.object({
  recordId:z.string(),revision:z.number().int().positive(),mapId:z.string(),finding:hash,
  references:z.array(z.object({id:z.string(),assetId:z.string(),hash})).min(1).max(64),
  display:z.object({preferredFigure:z.string().nullable(),rendition:rendition.nullable()}).optional()
}));
const bound=z.number().int().nonnegative();
const Panel=z.object({
  original:hash,box:z.tuple([bound,bound,bound,bound]),imageSize:z.tuple([bound,bound]),
  links:z.array(z.object({id:z.string(),number:z.number().int().positive()})).min(1).max(256),
  duplicates:z.array(hash).optional(),
});

// A role correction can keep the asset and digest while changing the reference
// and map. Digest-only catalogue recipes cannot distinguish those revisions.
function joinedMapHashes(place:ExplorerItemV1){
  const groups=new Set<string>(),hashes=new Set<string>();
  for(const m of place.media){
    if(m.kind==='SOURCE_MAP'&&m.status==='READY'&&m.source?.role==='FIGURE'&&m.source.joinedPages)
      groups.add(m.source.mapId);
  }
  if(groups.size)for(const m of place.media){
    if(m.kind==='SOURCE_MAP'&&m.source&&groups.has(m.source.mapId)&&m.sha256)hashes.add(m.sha256);
  }
  return hashes;
}

// A legacy recipe can only address a digest. It cannot safely replace,
// combine or suppress an owner-classified occurrence of those bytes.
function classifiedHashes(place:ExplorerItemV1){
  const refs=place.details.artworkPurposes
  return new Set<string>(Array.isArray(refs)?refs.flatMap(ref=>
    ref&&typeof ref.hash==='string'?[ref.hash]:[]):[])
}

export const DETAIL_ATTEMPTS=3,DETAIL_BACKOFF_MS=250;
/** Compatibility transport for the viewer. The owner resolves identities,
 * hierarchy, evidence and geometry; only community annotations live here. */
export class ClimbingExplorer{
  constructor(private readonly client:ClimbingClient,private readonly credential:string|undefined,
    private readonly community:Pick<DatabasePool,'query'>){}
  private async read<T>(operation:(credential:string)=>Promise<T>):Promise<T>{
    if(!this.credential)throw new ProjectionError('climbing_authorization_required',401);
    try{return await operation(this.credential);}catch(error){
      if(error instanceof ClimbingTransportError)throw new ProjectionError(error.code,error.status);throw error;
    }
  }
  private async annotate(items:ClimbingExplorerItem[]):Promise<ExplorerItemV1[]>{
    const visible=publicExplorerItems(items.map(item=>ExplorerItemV1Schema.parse(item)));
    // Only the Catalog may supply crop recipes.
    for(const item of visible){
      delete item.details.guideVisuals;
      delete item.details.guidePanels;
    }
    // Fetch the reviewed panel bounds for authorized full sheets on direct
    // detail and offline reads too. This grants no additional media access.
    const guides=visible.filter(i=>i.view&&Array.isArray(i.details.guideLayers)&&i.details.guideLayers.length);
    const sectors=(i:ExplorerItemV1)=>i.view?.ancestors.filter(a=>a.kind==='SECTOR').map(a=>a.id)??[];
    const ids=[...new Set(guides.flatMap(sectors))];
    if(ids.length){
      const panels=await this.community.query(`SELECT place_id,originals,info FROM catalog.guide_visuals
        WHERE place_id=ANY($1::text[]) AND info->>'kind'='panel'`,[ids]);
      for(const guide of guides){
        const owners=sectors(guide);
        const matches=panels.rows.flatMap(row=>{
          if(!owners.includes(row.place_id)||row.originals.length!==1)return [];
          const source=guide.media.find(m=>m.status==='READY'&&m.sha256===row.originals[0]);
          const p=source&&'publication' in source&&source.publication;
          const panel=Panel.safeParse(row.info);
          if(!p||!panel.success||p.imageSha256!==source.sha256||
             ![p.photoSha256,p.originalSha256].includes(panel.data.original))return [];
          const {box,imageSize,links,duplicates}=panel.data;
          if(!links.every(l=>p.routes.some(r=>r.climbId===l.id&&r.number===l.number)))return [];
          return [{imageSha256:p.imageSha256,box,imageSize,links,duplicates}];
        });
        if(matches.length)guide.details={...guide.details,guidePanels:matches};
      }
    }
    const places=visible.filter(i=>['SECTOR','AREA','REGION'].includes(i.kind)&&i.media.length);
    if(!places.length)return visible;
    const joinedByPlace=new Map(places.map(place=>[place,joinedMapHashes(place)]));
    // The returned owner projection supplies the complete allow-list, even in an offline snapshot.
    const rows=await this.community.query(`SELECT v.place_id,v.originals,v.info,a.asset_id,a.sha256,octet_length(a.bytes) AS size
      FROM catalog.guide_visuals v JOIN catalog.climb_assets a USING(asset_id)
      WHERE v.place_id=ANY($1::text[]) ORDER BY v.place_id,v.asset_id`,[places.map(i=>i.id)]);
    for(const place of places){
      const classified=classifiedHashes(place);
      const originals=new Map(place.media.filter(m=>m.status==='READY').map(m=>[m.sha256,m]));
      const additions=[];
      const joined=joinedByPlace.get(place)!;
      for(const row of rows.rows){
        if(row.place_id!==place.id||!row.originals.every((h:string)=>originals.has(h)))continue;
        if(row.info.kind==='spread'&&(joined.has(row.sha256)||classified.has(row.sha256)||
          row.originals.some((h:string)=>joined.has(h)||classified.has(h))))continue;
        const source=originals.get(row.originals[0])!;
        const publication='publication' in source?source.publication:undefined;
        if(row.info.kind==='panel'&&(!publication||
          ![publication.originalSha256,publication.photoSha256].includes(row.info.original)||
          !row.info.links.every((l:{id:string;number:number})=>publication.routes.some(r=>r.climbId===l.id&&r.number===l.number))))continue;
        if(row.info.kind==='spread'&&!row.originals.every((h:string)=>originals.get(h)?.kind==='SOURCE_MAP'))continue;
        // The owner may trace a cleaned background to its earlier scan. Both
        // identities belong to the same exact, digest-bound publication.
        const info=row.info.kind==='panel'?{...row.info,original:publication!.originalSha256}:row.info;
        additions.push({sha:row.sha256,inputs:row.originals,...info});
        place.media.push({id:row.asset_id,kind:'PHOTO',sha256:row.sha256,status:'READY',byteSize:row.size,
          mimeType:'image/jpeg',revisionId:null,attribution:source.attribution});
      }
      if(additions.length)place.details={...place.details,guideVisuals:additions};
    }
    // Only owner records can hold guide maps; the older record shape has photos and topos.
    const mapPlaces=places.filter((p):p is ClimbingExplorerItem=>p.media.some(m=>m.kind==='SOURCE_MAP'));
    if(!mapPlaces.length)return visible;
    const views=await this.community.query(`SELECT v.place_id,v.source_sha256,v.covered,v.crop,
      a.asset_id,a.sha256,octet_length(a.bytes) AS size
      FROM catalog.guide_map_views v LEFT JOIN catalog.climb_assets a USING(asset_id)
      WHERE v.place_id=ANY($1::text[])`,[mapPlaces.map(p=>p.id)]);
    for(const place of mapPlaces){
      const classified=classifiedHashes(place);
      const suppressed=new Set<string>();
      const joined=joinedByPlace.get(place)!;
      const decisions=displayGroups.safeParse(place.details.mapPresentations);
      const retained=new Set<string>();
      const renditions=new Map<string,z.infer<typeof rendition>>();
      if(decisions.success)for(const d of decisions.data){
        if(d.recordId!==place.id||d.revision>place.revision)continue;
        const group=place.media.filter(m=>m.kind==='SOURCE_MAP'&&m.status==='READY'&&m.source?.mapId===d.mapId);
        if(group.length!==d.references.length||!d.references.every(ref=>
          group.some(m=>m.id===ref.id&&m.assetId===ref.assetId&&m.sha256===ref.hash)))continue;
        for(const ref of d.references)retained.add(ref.id);
        const crop=d.display?.rendition;
        if(crop&&group.some(m=>m.id===crop.pageId&&m.source?.role==='PAGE')&&
          group.some(m=>m.id===d.display?.preferredFigure&&m.source?.role==='FIGURE'&&!m.source.joinedPages))
          renditions.set(crop.pageId,crop);
      }
      const visuals=place.details.guideVisuals as {kind:string;sha:string}[]|undefined;
      for(const row of views.rows){
        if(row.place_id!==place.id)continue;
        if(joined.has(row.source_sha256)||joined.has(row.sha256))continue;
        const source=place.media.find(m=>m.kind==='SOURCE_MAP'&&m.status==='READY'&&m.sha256===row.source_sha256);
        // A signed alternate is still available, but a digest recipe cannot
        // suppress anything on behalf of a classified original.
        const artwork=classified.has(row.source_sha256);
        if(classified.has(row.sha256)||artwork&&!row.asset_id)continue;
        // Only a currently visible original or an authorized spread can replace another view.
        if(!source&&!visuals?.some(v=>v.kind==='spread'&&v.sha===row.source_sha256))continue;
        if(row.asset_id){
          if(!source||!('source' in source)||!source.source||source.source.role!=='PAGE')continue;
          // A different recipe can cover the output digest as well as the
          // originals. Protect only the exact rendition of this retained PAGE.
          const crop=renditions.get(source.id);
          if(crop&&retained.has(source.id)&&crop.assetId===row.asset_id&&crop.hash===row.sha256&&
            JSON.stringify(crop.crop)===JSON.stringify(row.crop))retained.add(crop.assetId);
          else if(artwork)continue;
          place.media.push({...source,id:row.asset_id,assetId:row.asset_id,provider:'CATALOG',revisionId:null,
            sha256:row.sha256,byteSize:row.size,mimeType:'image/jpeg',
            source:{...source.source,role:'FIGURE',crop:row.crop}});
        }
        if(!artwork)for(const h of row.covered)if(!classified.has(h))suppressed.add(h);
      }
      if(!suppressed.size)continue;
      // Only remove duplicate map references from this view, never other kinds
      // sharing the same bytes or independent maps with the same page number.
      for(let i=place.media.length-1;i>=0;i--){
        const m=place.media[i]!;
        if(m.sha256&&joined.has(m.sha256))continue;
        if(m.kind==='SOURCE_MAP'&&m.sha256&&suppressed.has(m.sha256)&&!retained.has(m.id))place.media.splice(i,1);
      }
    }
    return visible;
  }

  async page(query:unknown){return this.read(async credential=>{
    const page=await this.client.explorerPage(credential,query);
    return ExplorerPageV1Schema.parse({...page,contract:'rockdb.explorer-page.v1',items:await this.annotate(page.items)});
  });}
  async map(query:unknown){
    const q=ExplorerQueryV1Schema.parse(query);
    if(!facets.some(key=>q[key])&&!q.discipline&&!q.protectionStyle&&!q.minimumGrade&&!q.maximumGrade&&!q.minimumPitches&&!q.maximumPitches&&!['ROUTE','PITCH'].includes(q.kind??''))return this.page(q);
    const snapshot=await this.snapshot(q);
    return ExplorerPageV1Schema.parse({schemaVersion:1,contract:'rockdb.explorer-page.v1',items:snapshot.items,total:snapshot.items.length,limit:10000,offset:0,revision:snapshot.revision,unlocated:0});
  }
  async detail(id:string){return this.read(async credential=>{
    // A record the producers are rewriting (11-21: Dinossauros, 36 revisions an hour) can change between the two reads;
    // a short backoff lets the owner settle before the panel is told it changed.
    for(let attempt=0;attempt<DETAIL_ATTEMPTS;attempt++){
      if(attempt)await new Promise(resolve=>setTimeout(resolve,DETAIL_BACKOFF_MS*attempt));
      const item=await this.client.explorerDetail(credential,id),evidence=await this.client.evidence(credential,item.id);
      if(item.revision!==evidence.revision)continue;
      const [visible]=await this.annotate([{...item,provenance:{...item.provenance,facts:evidence.facts.map(row=>({
        ...row.fact,sourceSystem:row.sourceSystem,sourceId:row.sourceId,sequence:row.sequence,receivedAt:row.receivedAt,
      }))}}]);
      if(!visible)throw new ProjectionError('climbing_unavailable',404);
      return visible;
    }
    throw new ProjectionError('climbing_changed_during_read',409);
  });}
  async snapshot(query:unknown){return this.read(async credential=>{
    const snapshot=await this.client.explorerSnapshot(credential,query);
    return {...snapshot,contract:'rockdb.offline-manifest.v1' as const,items:await this.annotate(snapshot.items)};
  });}
  async exportPage(query:unknown){return this.read(async credential=>{
    const page=await this.client.explorerExportPage(credential,query);return {...page,items:await this.annotate(page.items)};
  });}
  async aliases(id:string){return this.read(credential=>this.client.aliases(credential,id));}
  async media(sha:string){return this.read(async credential=>{
    // A derived image cannot outlive authorization to any source image. Check the
    // exact record as well as the content hashes, including both halves of a map.
    const result=await this.community.query(`SELECT v.place_id,v.originals,a.asset_id,octet_length(a.bytes) AS size
      FROM catalog.guide_visuals v JOIN catalog.climb_assets a USING(asset_id)
      WHERE a.sha256=$1
      UNION ALL
      SELECT v.place_id,ARRAY[v.source_sha256],a.asset_id,octet_length(a.bytes)
      FROM catalog.guide_map_views v JOIN catalog.climb_assets a USING(asset_id)
      WHERE a.sha256=$1`,[sha]);
    // The same overview can be shown at several places with different grants.
    for(const row of result.rows){
      const place=await this.client.explorerDetail(credential,row.place_id).catch((error:unknown)=>{
        if(error instanceof ClimbingTransportError&&(error.status===404||error.status===403))return null;
        throw error;
      });
      if(!place||place.id!==row.place_id||!publicExplorerItems([place]).length||
        !row.originals.every((h:string)=>place.media.some(m=>m.status==='READY'&&m.sha256===h)))continue;
      for(const h of row.originals){
        const original=await this.client.media(credential,h);
        if(original.sha256!==h)throw new ProjectionError('media_integrity',503);
      }
      return {provider:'CATALOG' as const,assetId:String(row.asset_id),versionId:null,sha256:sha,
        mimeType:'image/jpeg',byteSize:Number(row.size)};
    }
    if(result.rows.length)throw new ProjectionError('media_unavailable',404);
    const media=await this.client.media(credential,sha);
    if(media.sha256!==sha)throw new ProjectionError('media_integrity',503);return media;});}
  async resolveVisibleDetails(ids:string[]){
    const values=new Map<string,{canonical:string;grade:string|null;gradeSystem:string|null;kind:string}>();
    if(ids.length>1000)throw new ProjectionError('too_many_climb_references',413);
    const resolved=await this.read(credential=>this.client.resolve(credential,ids)),
      annotated=new Map((await this.annotate(resolved.flatMap(item=>item.record?[item.record]:[]))).map(item=>[item.id,item]));
    for(const {id,record:item} of resolved){if(!item)continue;const shown=annotated.get(item.id);if(!shown)continue;
      const verification=shown.view?.record.verification??VerificationSchema.safeParse(shown.details.verification).data;
      const marked=fieldVerification({verification},'grade');
      values.set(id,{canonical:item.id,kind:item.kind,grade:!marked&&typeof shown.details.gradeValue==='string'?shown.details.gradeValue:null,
        gradeSystem:!marked&&typeof shown.details.gradeSystem==='string'?shown.details.gradeSystem:null});}
    return values;
  }
  async resolveVisible(ids:string[]){return new Map([...(await this.resolveVisibleDetails(ids))].map(([id,value])=>[id,value.canonical]));}
}
