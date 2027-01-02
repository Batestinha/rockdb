import {describe,it,expect,vi} from 'vitest';
import {ClimbingClient} from '@topomare/rockexplorer/climbing/client';
import {ClimbingRecordSchema} from '@topomare/rockexplorer/climbing/model';
import {ClimbingExplorerIndex} from '@topomare/rockexplorer/climbing/explorer';
import {ClimbingExplorer} from '../src/climbing-explorer.js';
import type {DatabasePool} from '../src/database.js';

const credential=Buffer.from(JSON.stringify({kind:'BEARER',authorization:'Bearer synthetic-human'})).toString('base64url');
const record=ClimbingRecordSchema.parse({id:'00000000-0000-4000-8000-000000000001',revision:2,kind:'PROBLEM',name:'One climb',parentId:null,
  description:'Owner description',visibility:'PUBLIC',stage:'DEVELOPMENT_ADVANCED',generated:false,
  spatial:{point:null,footprint:null,precision:'UNKNOWN',horizontalUncertaintyMetres:null,evidenceIds:[]},
  sources:[],characteristics:[{key:'HIGHBALL',valueSchemaVersion:1,value:{heightMetres:7}}],media:[],establishment:[],
  grade:{system:'FONT',value:'6A'},sectorIds:[],sectorId:null,parkingId:null,segmentIds:[],line:null});
const index=new ClimbingExplorerIndex([{record,updatedAt:'2026-11-05T00:00:00.000Z'}],new Map([['saved-climb',record.id]]),'snapshot');
function fixture(respond:(path:string)=>unknown,status=200){
  const fetcher=vi.fn<typeof fetch>().mockImplementation(async url=>new Response(JSON.stringify(respond(new URL(String(url)).pathname)),
    {status,headers:{'content-type':'application/json'}}));
  const pool={query:vi.fn(async()=>({rows:[]}))} as unknown as Pick<DatabasePool,'query'>;
  return {fetcher,pool,service:new ClimbingExplorer(new ClimbingClient('https://core.test','a'.repeat(43),fetcher),credential,pool)};
}
describe('viewer climbing owner transport',()=>{
  it('preserves the owner identity and grade when a legacy local grade disagrees',async()=>{
    const {service,pool,fetcher}=fixture(()=>index.page({}));
    vi.mocked(pool.query).mockResolvedValue({rows:[{climb_id:record.id,grade:'6B',source:'CONSENSUS',vote_count:5}]} as never);
    const page=await service.page({});
    expect(page.contract).toBe('rockdb.explorer-page.v1');
    expect(page.items[0]).toMatchObject({id:record.id,details:{gradeValue:'6A',characteristics:[{key:'HIGHBALL',value:{heightMetres:7}}]}});
    expect(fetcher.mock.calls[0]![1]?.headers).toMatchObject({'x-topomare-climbing-credential':credential});
    expect(pool.query).not.toHaveBeenCalled();
  });
  it('keeps visible marks and does not downgrade a missing, contradictory or hidden review projection',async()=>{
    const time='2026-11-05T00:00:00.000Z',id=record.id;
    const verification={unverified:[{field:'grade',reason:'DOUBTFUL',sourceIds:['fixture-guide'],since:time}]};
    const marked=ClimbingRecordSchema.parse({...record,review:'MARKED_PENDING',verification});
    const owner=new ClimbingExplorerIndex([{record:marked,updatedAt:time}],new Map(),'marked');
    const page=owner.page({}),item=owner.item(id)!;
    expect((await fixture(()=>page).service.page({})).items[0]?.details.verification).toEqual(verification);
    for(const details of [{...item.details,verification:undefined},{...item.details,review:'ACCEPTED'},
      {...item.details,verification:{unverified:[{...verification.unverified[0],reason:'SETTLED_UNREVIEWED'}]}},{...item.details,review:'PENDING'}]){
      const unsafe={...item,details};
      expect((await fixture(()=>({...page,items:[unsafe]})).service.page({})).items).toEqual([]);
      const service=fixture(path=>path.endsWith('/evidence')?{id,revision:record.revision,facts:[]}:unsafe).service;
      await expect(service.detail(id)).rejects.toMatchObject({statusCode:404,code:'climbing_unavailable'});
    }
    const service=fixture(()=>({revision:'marked',items:[{id,record:item}]})).service;
    expect((await service.resolveVisibleDetails([id])).get(id)).toMatchObject({grade:null,gradeSystem:null});
  });
  it('fails closed on owner failure instead of reading old application authority',async()=>{
    const {service,pool}=fixture(()=>({private:'database detail'}),503);
    await expect(service.page({})).rejects.toMatchObject({statusCode:503,code:'climbing_unavailable'});
    expect(pool.query).not.toHaveBeenCalled();
  });
  it('retries a changed detail before combining current evidence',async()=>{
    let reads=0;const {service,fetcher}=fixture(path=>path.endsWith('/evidence')?{id:record.id,revision:++reads===1?3:2,facts:[]}:index.item(record.id));
    const item=await service.detail('saved-climb');expect(item.id).toBe(record.id);expect(fetcher).toHaveBeenCalledTimes(4);
  });
  it('waits for a record being rewritten, and says it changed only after three tries (Dinossauros, 11-21)',async()=>{
    let reads=0;const settled=fixture(path=>path.endsWith('/evidence')?{id:record.id,revision:++reads<3?3:2,facts:[]}:index.item(record.id));
    expect((await settled.service.detail('saved-climb')).id).toBe(record.id);expect(settled.fetcher).toHaveBeenCalledTimes(6);
    const churning=fixture(path=>path.endsWith('/evidence')?{id:record.id,revision:9,facts:[]}:index.item(record.id));
    await expect(churning.service.detail('saved-climb')).rejects.toMatchObject({statusCode:409,code:'climbing_changed_during_read'});
    expect(churning.fetcher).toHaveBeenCalledTimes(6);
  });
});

it('requires both originals in the same readable place and reauthorizes each source when fetching a spread',async()=>{
  const originals=['a'.repeat(64),'b'.repeat(64)],sha='c'.repeat(64);
  const place={...index.item(record.id)!,kind:'SECTOR',media:originals.map(sha256=>({sha256,status:'READY'}))};
  const media=vi.fn(async(_credential:string,sha256:string)=>({sha256}));
  const client={explorerDetail:vi.fn(async()=>place),media} as unknown as ClimbingClient;
  const pool={query:vi.fn(async()=>({rows:[{place_id:place.id,asset_id:'joined',originals,size:123}]}))} as unknown as Pick<DatabasePool,'query'>;
  const service=new ClimbingExplorer(client,credential,pool);
  await expect(service.media(sha)).resolves.toMatchObject({assetId:'joined',provider:'CATALOG',sha256:sha});
  expect(media.mock.calls).toEqual(originals.map(h=>[credential,h]));
  place.media.pop();
  await expect(service.media(sha)).rejects.toMatchObject({statusCode:404});
  expect(media).toHaveBeenCalledTimes(2);
});

it('presents a crop and keeps distinct maps even when their PDF page numbers coincide',async()=>{
  const page=index.page({}),id=record.id;
  const map=(letter:string)=>({id:letter,kind:'SOURCE_MAP',sha256:letter.repeat(64),byteSize:120,
    mimeType:'image/jpeg',status:'READY',revisionId:null,attribution:'Guide',source:{
      sourceId:id,sourceDocumentId:id,mapId:letter,page:5,role:'PAGE',crop:null,order:1}});
  const media=[map('a'),map('b'),map('c')];
  const {service,pool}=fixture(()=>({...page,items:[{...page.items[0],kind:'SECTOR',media}]}));
  const rule={place_id:id,source_sha256:'a'.repeat(64),covered:['b'.repeat(64)],asset_id:id,
    sha256:'d'.repeat(64),size:70,crop:[0,0.5,1,0.5]};
  vi.mocked(pool.query).mockResolvedValueOnce({rows:[]} as never).mockResolvedValueOnce({rows:[rule]} as never);
  const out=(await service.page({})).items[0]!;
  expect(out.media.map(m=>m.id)).toEqual(['a','c',id]);
  expect(out.media[2]).toMatchObject({source:{mapId:'a',role:'FIGURE',crop:rule.crop}});
  const artworkPurposes=[{mapId:'b',id:'b',hash:'b'.repeat(64),purpose:'ROUTE_DIAGRAM'}];
  const classified=fixture(()=>({...page,items:[{...page.items[0],kind:'SECTOR',media,details:{artworkPurposes}}]}));
  const recipe={place_id:id,originals:media.slice(0,2).map(m=>m.sha256),info:{kind:'spread'}};
  vi.mocked(classified.pool.query).mockResolvedValueOnce({rows:[recipe]} as never)
    .mockResolvedValueOnce({rows:[rule,{...rule,source_sha256:artworkPurposes[0]!.hash,covered:[media[2]!.sha256]}]} as never);
  const kept=(await classified.service.page({})).items[0]!;
  expect(kept.media.map(m=>m.id)).toEqual(['a','b','c',id]);
  expect(kept.details.artworkPurposes).toEqual(artworkPurposes);
  expect(kept.details.guideVisuals).toBeUndefined();
  media.shift();
  vi.mocked(pool.query).mockResolvedValueOnce({rows:[]} as never).mockResolvedValueOnce({rows:[rule]} as never);
  expect((await service.page({})).items[0]!.media.map(m=>m.id)).toEqual(['b','c']);
});

it('keeps a reclassified joined asset and both exact originals through list, detail and saved reads',async()=>{
  const id=record.id;
  const sheet=(letter:string,page:number,mapId='assembly')=>({
    id:letter,assetId:letter,sha256:letter.repeat(64),kind:'SOURCE_MAP',provider:'CATALOG',status:'READY',
    revision:1,problemIds:[],byteSize:120,mimeType:'image/jpeg',attribution:'Guide',
    source:{sourceId:id,sourceDocumentId:id,mapId,page,printedPage:page+10,role:'PAGE',crop:null,order:0}
  });
  const left=sheet('a',4),right=sheet('b',5),prior=sheet('c',4,'retired');
  const figure={...prior,id:'guide-figure:'+prior.sha256,source:{...left.source,role:'FIGURE',joinedPages:[4,5],
    joins:[{pages:[4,5],reason:'One drawing',evidence:'Fixture seam'}]}};
  const other=sheet('d',4,'other');
  const sector=ClimbingRecordSchema.parse({...record,kind:'SECTOR',grade:null,characteristics:[],
    media:[right,figure,left,other]});
  const owner=new ClimbingExplorerIndex([{record:sector,updatedAt:'2026-11-05T00:00:00.000Z'}],new Map(),'joined');
  const item=owner.item(id)!;
  const page={...owner.page({}),items:[item]};
  const client={explorerPage:async()=>page,explorerDetail:async()=>item,evidence:async()=>({revision:item.revision,facts:[]}),
    explorerSnapshot:async()=>page,explorerExportPage:async()=>page} as unknown as ClimbingClient;
  const spread={place_id:id,originals:[left.sha256,right.sha256],asset_id:'auto',sha256:'f'.repeat(64),size:80,
    info:{kind:'spread',maps:['retired','other'],pages:[4,5]}};
  const crop={place_id:id,source_sha256:left.sha256,asset_id:'crop',sha256:'e'.repeat(64),size:60,
    covered:[right.sha256],crop:[0,0,.5,1]};
  // An unrelated map on the same PDF page can retain its crop. Neither
  // its legacy coverage list nor an old recipe output owns the assembly.
  const independent={...crop,source_sha256:other.sha256,asset_id:'independent',sha256:'1'.repeat(64),
    covered:[figure.sha256,left.sha256,right.sha256]};
  const duplicate={...independent,asset_id:'duplicate',sha256:prior.sha256,covered:[]};
  const pool={query:vi.fn(async(sql:string)=>({rows:sql.includes('guide_visuals')?[spread]:[crop,independent,duplicate]}))};
  const service=new ClimbingExplorer(client,credential,pool as unknown as Pick<DatabasePool,'query'>);
  for(const out of [await service.detail(id),(await service.page({})).items[0]!,
    (await service.snapshot({})).items[0]!,(await service.exportPage({})).items[0]!]){
    expect(out.media.slice(0,item.media.length)).toEqual(item.media);
    expect(out.media.slice(item.media.length)).toMatchObject([
      {id:independent.asset_id,sha256:independent.sha256,source:{role:'FIGURE',mapId:'other'}}
    ]);
    expect(out.details.guideVisuals).toBeUndefined();
  }
});

it('keeps the signed original beside a legacy coverage recipe only on its exact record and asset',async()=>{
  const page=index.page({}),id=record.id;
  const media=['a','b'].map(letter=>({id:letter,assetId:letter,provider:'CATALOG',kind:'SOURCE_MAP',
    sha256:letter.repeat(64),byteSize:120,mimeType:'image/jpeg',status:'READY',revisionId:null,attribution:'Guide',
    source:{sourceId:id,sourceDocumentId:id,mapId:letter,page:5,role:'PAGE',crop:null,order:1}}));
  const rule={place_id:id,source_sha256:'a'.repeat(64),covered:['b'.repeat(64)]};
  const reference={id:'b',assetId:'b',hash:'b'.repeat(64)};
  const decision={recordId:id,revision:1,mapId:'b',finding:'f'.repeat(64),references:[reference]};
  for(const d of [decision,{...decision,recordId:'other'},{...decision,mapId:'a'},
    {...decision,references:[{...reference,hash:'c'.repeat(64)}]}]){
    const details={mapPresentations:[d]};
    const {service,pool}=fixture(()=>({...page,items:[{...page.items[0],kind:'SECTOR',media,details}]}));
    vi.mocked(pool.query).mockResolvedValueOnce({rows:[]} as never).mockResolvedValueOnce({rows:[rule]} as never);
    expect((await service.page({})).items[0]!.media.map(m=>m.id)).toEqual(d===decision?['a','b']:['a']);
  }
});

it('retains the exact signed catalogue rendition beside both originals across legacy coverage on every read',async()=>{
  const id=record.id;
  const sheet=(letter:string,mapId:string)=>({
    id:letter,assetId:letter,sha256:letter.repeat(64),kind:'SOURCE_MAP',provider:'CATALOG',status:'READY',
    revision:1,problemIds:[],byteSize:120,mimeType:'image/jpeg',attribution:'Page credit',
    source:{sourceId:id,sourceDocumentId:id,mapId,page:4,role:'PAGE',crop:null,order:0}
  });
  const page=sheet('a','single'),separate=sheet('b','other');
  const figure={...sheet('c','single'),attribution:'Figure credit',source:{...page.source,role:'FIGURE',crop:[0,0,1,.5]}};
  const sector=ClimbingRecordSchema.parse({...record,kind:'SECTOR',grade:null,characteristics:[],media:[figure,page,separate]});
  const item=new ClimbingExplorerIndex([{record:sector,updatedAt:'2026-11-05T00:00:00.000Z'}],new Map(),'maps').item(id)!;
  const references=[figure,page].map(m=>({id:m.id,assetId:m.assetId,hash:m.sha256,revision:1,source:m.source}));
  const rendition={pageId:page.id,assetId:'alternate',hash:'d'.repeat(64),crop:[0,0,1,.6]};
  const display={preferredFigure:figure.id,rendition,folios:[{pageId:page.id,printedPage:9}]};
  item.details.mapPresentations=[{recordId:id,revision:2,mapId:'single',finding:'f'.repeat(64),references,display}];
  const list={...index.page({}),items:[item]};
  const client={explorerPage:async()=>list,explorerDetail:async()=>item,evidence:async()=>({revision:item.revision,facts:[]}),
    explorerSnapshot:async()=>list,explorerExportPage:async()=>list} as unknown as ClimbingClient;
  const crop={place_id:id,source_sha256:page.sha256,asset_id:rendition.assetId,sha256:rendition.hash,size:80,
    crop:rendition.crop,covered:[]};
  const old={place_id:id,source_sha256:separate.sha256,covered:[page.sha256,figure.sha256,rendition.hash]};
  const pool={query:vi.fn(async(sql:string)=>({rows:sql.includes('guide_visuals')?[]:[old,crop]}))};
  const service=new ClimbingExplorer(client,credential,pool as unknown as Pick<DatabasePool,'query'>);
  for(const out of [await service.detail(id),(await service.page({})).items[0]!,
    (await service.snapshot({})).items[0]!,(await service.exportPage({})).items[0]!]){
    expect(out.media.slice(0,3)).toEqual(item.media);
    expect(out.media.slice(3)).toMatchObject([{id:rendition.assetId,sha256:rendition.hash,attribution:page.attribution}]);
    expect(out.details.mapPresentations).toEqual(item.details.mapPresentations);
  }
  item.details.artworkPurposes=references.map(({id,hash})=>({id,hash,mapId:'single',purpose:'ROUTE_DIAGRAM'}));
  const classified=await service.exportPage({});
  expect(classified.items[0]!.media.map(m=>m.id)).toEqual([figure.id,page.id,separate.id,rendition.assetId]);
  expect(classified.items[0]!.details.artworkPurposes).toEqual(item.details.artworkPurposes);
  crop.crop=[0,0,1,.7];
  expect((await service.detail(id)).media).toEqual(item.media);
  delete item.details.artworkPurposes;
  expect((await service.detail(id)).media).toEqual(item.media);
});

it('binds guide panels only to a visible sheet in the selected ancestry and its approved line numbers',async()=>{
  const id=record.id,sha='a'.repeat(64),photo='b'.repeat(64),sector='sector'
  const publication={contract:'rocksuite.topo-publication.v2',renderer:'rocksuite.topo-renderer.v2',viewId:'view',
    imageSha256:sha,photoSha256:photo,originalSha256:photo,revisionId:'r',preparationEvidenceId:'checked',
    verificationEvidenceId:'verified',expectedClimbIds:[id],routes:[
      {climbId:id,number:1,kind:'PROBLEM',color:'#ff00ee',start:[35,80],labelDrawn:true,inkPixels:14}]}
  const owner=index.item(id)!
  const item={...owner,view:{...owner.view,ancestors:[{id:sector,name:'Granite',kind:'SECTOR'}]},
    details:{...owner.details,guideLayers:[{imageSha256:sha}],guidePanels:[{imageSha256:'stale'}]},
    media:[{id:'topo',kind:'TOPO',status:'READY',sha256:sha,byteSize:90,mimeType:'image/jpeg',revisionId:'r',attribution:'',publication}]}
  const row={place_id:sector,originals:[sha],info:{original:photo,box:[10,20,110,120],imageSize:[120,240],links:[{id,number:1,x:25,y:60}]}}
  const {service,pool}=fixture(path=>path.endsWith('/evidence')?{id,revision:item.revision,facts:[]}:item)
  vi.mocked(pool.query).mockResolvedValue({rows:[row,{...row,place_id:'elsewhere'},{...row,originals:[photo]},
    {...row,info:{...row.info,links:[{id,number:3}]}},{...row,info:{...row.info,original:sha}}]} as never)
  expect((await service.detail(id)).details.guidePanels).toEqual([
    {imageSha256:sha,box:row.info.box,imageSize:row.info.imageSize,links:[{id,number:1}]}])
})

it('retains the original illustration and independent source readings on ungraded unnamed routes across detail, list and export',async()=>{
  const id=record.id,sha256='a'.repeat(64);
  const plate={id:'guide-plate:'+sha256,assetId:'aaaaaaaa-aaaa-5aaa-aaaa-aaaaaaaaaaaa',
    provider:'CATALOG',kind:'PHOTO',status:'READY',revision:1,problemIds:[id],sha256,byteSize:120,
    mimeType:'image/jpeg',attribution:'Fixture'};
  const route=ClimbingRecordSchema.parse({...record,kind:'ROUTE',name:'',printedLabel:'4',grade:null,
    characteristics:[],media:[plate]});
  const owner=new ClimbingExplorerIndex([{record:route,updatedAt:'2026-11-05T00:00:00.000Z'}],new Map(),'fixture');
  const item=owner.item(id)!;
  const readings=['TABLE','SCHEMATIC','PHOTO_CAPTION','HIGHLIGHT'].map((kind,i)=>({
    id:'source-'+i,kind,sourceId:'guide',evidenceIds:['entry-'+i],text:'Reading '+i}));
  const wire=(gradeReadings:unknown[])=>({...item,view:{...item.view,record:{...item.view!.record,
    information:{schemaVersion:1,gradeReadings}}}});
  const value=wire(readings);
  const {service}=fixture(path=>path.endsWith('/evidence')?{id,revision:route.revision,facts:[]}:
    path.endsWith('/snapshot')?{...owner.snapshot({}),items:[value]}:
    path.endsWith('/explorer')?{...owner.page({}),items:[value]}:value);
  for(const row of [await service.detail(id),...(await service.page({})).items,...(await service.snapshot({})).items]){
    expect(row.view?.record).toMatchObject({name:'',printedLabel:'4',grade:null,information:{gradeReadings:readings}});
    expect(row.view?.media).toMatchObject([plate]);
  }
  for(const invalid of [[{...readings[0],kind:'UNKNOWN'}],[readings[0],readings[0]],[{...readings[0],text:''}]]){
    await expect(fixture(()=>wire(invalid)).service.detail(id)).rejects.toMatchObject({statusCode:503});
  }
});
