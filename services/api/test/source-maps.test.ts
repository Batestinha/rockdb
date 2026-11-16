import {createHash} from 'node:crypto';
import {describe,expect,it,vi} from 'vitest';
import {SourceMapSchema,SourceMapService,sourceMapAssetId,sourceMapPlaceKey,sourceMapSnapshotContent} from '../src/source-maps.js';
import {createServer} from '../src/server.js';
import {MediaSnapshotContentSchema,MediaSnapshotProofSchema} from '@topomare/rockexplorer/climbing/media';
import {ClimbingRecordSchema} from '@topomare/rockexplorer/climbing/model';
import {canonicalValue} from '@topomare/rockexplorer/climbing/record-state';
import {ExplorerProvider} from '../src/explorer-provider.js';

const jpeg=(text:string)=>Buffer.concat([Buffer.from([0xff,0xd8,0xff,0xe0]),Buffer.from(text)]);
const sha=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
const image=(bytes:Buffer,width=100,height=140)=>({imageSha256:sha(bytes),mimeType:'image/jpeg',width,height,imageBase64:bytes.toString('base64')});
const page=jpeg('page'),figure=jpeg('figure');
const delivery=()=>({schemaVersion:1,contract:'rockingest.source-map.v1',sourceId:'11111111-1111-4111-8111-111111111111',
  sourceDocumentId:'22222222-2222-4222-8222-222222222222',sourceSubjectId:'sector-7',subjectKind:'SECTOR',revision:2,
  maps:[{mapId:'map-a',page:12,citation:'Guide, p. 12 (original guide map)',crop:[0.1,0.2,0.5,0.4],markers:6,full:image(page),cropped:image(figure,50,56)}]});

/** A pool whose client answers each query in turn; `connect` hands out the same client. */
function pool(...answers:unknown[]){
  const query=vi.fn(async(text:string)=>{
    if(/^(BEGIN|COMMIT|ROLLBACK)|pg_advisory_xact_lock/u.test(text))return {rows:[],rowCount:0};
    return answers.length?answers.shift():{rows:[],rowCount:0};
  });
  const client={query,release:vi.fn()};
  return {query,client,pool:{query,connect:vi.fn(async()=>client)}};
}

describe('source map deliveries',()=>{
  it('stores each image once and the set without its bytes',async()=>{
    const {query,pool:write}=pool({rows:[]},{rows:[{revision:null}]},{rowCount:1},{rowCount:1},{rows:[{sequence:'4'}]});
    const service=new SourceMapService(write as never,write as never);
    await expect(service.receive(delivery())).resolves.toEqual({sequence:4,replayed:false});
    const images=query.mock.calls.filter(([text])=>/INSERT INTO catalog\.source_map_images/u.test(text));
    expect(images.map(([,values])=>(values as unknown[])[0])).toEqual([sha(page),sha(figure)]);
    expect(images[0]![0]).toMatch(/ON CONFLICT\(sha256\) DO NOTHING/u);
    const stored=query.mock.calls.find(([text])=>/INSERT INTO catalog\.source_map_deliveries/u.test(text))![1] as unknown[];
    const maps=JSON.parse(stored[5] as string);
    expect(JSON.stringify(maps)).not.toContain(page.toString('base64'));
    const place=sourceMapPlaceKey(delivery().sourceId,'sector-7');
    expect(maps[0]).toMatchObject({mapId:'map-a',crop:[0.1,0.2,0.5,0.4],
      full:{sha256:sha(page),byteSize:page.length,assetId:sourceMapAssetId(place,'map-a','PAGE',sha(page))},
      cropped:{sha256:sha(figure),width:50,height:56,assetId:sourceMapAssetId(place,'map-a','FIGURE',sha(figure))}});
  });
  it('replays the same revision and refuses it with other maps, or a lower revision',async()=>{
    const first=pool({rows:[]},{rows:[{revision:null}]},{rowCount:1},{rowCount:1},{rows:[{sequence:'4'}]});
    await new SourceMapService(first.pool as never,first.pool as never).receive(delivery());
    const digest=(first.query.mock.calls.find(([text])=>/INSERT INTO catalog\.source_map_deliveries/u.test(text))![1] as unknown[])[6];
    const replay=pool({rows:[{sequence:'4',request_sha256:digest}]});
    await expect(new SourceMapService(replay.pool as never,replay.pool as never).receive(delivery())).resolves.toEqual({sequence:4,replayed:true});
    expect(replay.query.mock.calls.some(([text])=>/INSERT/u.test(text))).toBe(false);
    const changed=pool({rows:[{sequence:'4',request_sha256:digest}]});
    const other={...delivery(),maps:[{...delivery().maps[0]!,page:13}]};
    await expect(new SourceMapService(changed.pool as never,changed.pool as never).receive(other)).rejects.toMatchObject({code:'source_map_conflict',statusCode:409});
    const older=pool({rows:[]},{rows:[{revision:3}]});
    await expect(new SourceMapService(older.pool as never,older.pool as never).receive(delivery())).rejects.toMatchObject({code:'source_map_conflict'});
    expect(older.query.mock.calls.some(([text])=>/INSERT/u.test(text))).toBe(false);
  });
  it('refuses an image that is not its digest or not a JPEG, before touching the database',async()=>{
    const {query,pool:write}=pool();
    const service=new SourceMapService(write as never,write as never);
    const wrong={...delivery(),maps:[{...delivery().maps[0]!,full:{...image(page),imageBase64:jpeg('other').toString('base64')}}]};
    await expect(service.receive(wrong)).rejects.toMatchObject({statusCode:409});
    const png=Buffer.from('\x89PNG....');
    await expect(service.receive({...delivery(),maps:[{...delivery().maps[0]!,full:image(png)}]})).rejects.toMatchObject({statusCode:409});
    expect(query).not.toHaveBeenCalled();
  });
  it('keeps the agreed shape: at most three maps, a crop only with its image, crops on the page',()=>{
    const base=delivery(),map=base.maps[0]!;
    expect(SourceMapSchema.safeParse(base).success).toBe(true);
    expect(SourceMapSchema.safeParse({...base,maps:[]}).success).toBe(true);
    const four=['a','b','c','d'].map(mapId=>({...map,mapId}));
    expect(SourceMapSchema.safeParse({...base,maps:four}).success).toBe(false);
    expect(SourceMapSchema.safeParse({...base,maps:[map,map]}).success).toBe(false);
    expect(SourceMapSchema.safeParse({...base,maps:[{...map,cropped:null}]}).success).toBe(false);
    expect(SourceMapSchema.safeParse({...base,maps:[{...map,crop:null}]}).success).toBe(false);
    expect(SourceMapSchema.safeParse({...base,maps:[{...map,crop:null,cropped:null}]}).success).toBe(true);
    expect(SourceMapSchema.safeParse({...base,maps:[{...map,crop:[0.6,0,0.5,1]}]}).success).toBe(false);
    expect(SourceMapSchema.safeParse({...base,subjectKind:'BOULDER'}).success).toBe(false);
    expect(SourceMapSchema.safeParse({...base,revision:0}).success).toBe(false);
  });
});

describe('source maps as the owner\'s CATALOG media',()=>{
  const place=sourceMapPlaceKey('11111111-1111-4111-8111-111111111111','sector-7');
  const stored=(mapId:string,cropped:boolean)=>({mapId,page:12,citation:'Guide, p. 12 (original guide map)',crop:cropped?[0.1,0.2,0.5,0.4]:null,markers:6,
    full:{sha256:sha(page),mimeType:'image/jpeg' as const,width:100,height:140,byteSize:page.length,assetId:sourceMapAssetId(place,mapId,'PAGE',sha(page))},
    cropped:cropped?{sha256:sha(figure),mimeType:'image/jpeg' as const,width:50,height:56,byteSize:figure.length,assetId:sourceMapAssetId(place,mapId,'FIGURE',sha(figure))}:null});
  it('offers a PAGE per map and a FIGURE when cropped, with the source, order and citation', ()=>{
    const content=sourceMapSnapshotContent({place_key:place,revision:'9',delivery_revision:2,source_id:'11111111-1111-4111-8111-111111111111',
      source_document_id:'22222222-2222-4222-8222-222222222222',maps:[stored('map-a',true),stored('map-b',false)] as never});
    expect(content).toMatchObject({provider:'CATALOG',placeId:place,revision:'9'});
    expect(content.assetIds).toEqual(content.media.map(item=>item.id));
    expect([...content.assetIds].sort()).toEqual(content.assetIds);
    const items=content.media as unknown as Array<Record<string,unknown>&{source:Record<string,unknown>}>;
    expect(items).toHaveLength(3);
    for(const item of items)expect(item).toMatchObject({kind:'SOURCE_MAP',provider:'CATALOG',status:'READY',versionId:null,problemIds:[],
      mimeType:'image/jpeg',revision:2,attribution:'Guide, p. 12 (original guide map)'});
    const byRole=(mapId:string,role:string)=>items.filter(item=>item.source.mapId===mapId&&item.source.role===role);
    expect(byRole('map-a','PAGE')[0]!.source).toEqual({sourceId:'11111111-1111-4111-8111-111111111111',sourceDocumentId:'22222222-2222-4222-8222-222222222222',
      mapId:'map-a',page:12,role:'PAGE',crop:null,order:0});
    expect(byRole('map-a','FIGURE')[0]!).toMatchObject({sha256:sha(figure),byteSize:figure.length,source:{crop:[0.1,0.2,0.5,0.4],order:0}});
    expect(byRole('map-b','PAGE')[0]!.source).toMatchObject({order:1,crop:null});
    expect(byRole('map-b','FIGURE')).toHaveLength(0);
    // A withdrawn place offers an empty set, so the owner drops its maps.
    expect(sourceMapSnapshotContent({place_key:place,revision:'10',delivery_revision:3,source_id:'11111111-1111-4111-8111-111111111111',
      source_document_id:'22222222-2222-4222-8222-222222222222',maps:[]})).toMatchObject({assetIds:[],media:[]});
  });
  it('proves a snapshot the owner accepts, and repeats it byte for byte',async()=>{
    const row={place_key:place,revision:'9',delivery_revision:2,source_id:'11111111-1111-4111-8111-111111111111',
      source_document_id:'22222222-2222-4222-8222-222222222222',maps:[stored('map-a',true),stored('map-b',false),stored('map-c',true)]};
    const {pool:read}=pool({rows:[row]},{rows:[row]},{rows:[]});
    const service=new SourceMapService(read as never,read as never),now=Date.parse('2026-11-10T15:00:00Z');
    const proof=(await service.snapshot('33333333-3333-4333-8333-333333333333',place,now))!;
    expect(MediaSnapshotProofSchema.parse(proof)).toEqual(proof);
    const {proofSha256,...unsigned}=proof;
    expect(createHash('sha256').update(canonicalValue(unsigned)).digest('hex')).toBe(proofSha256);
    expect(Date.parse(proof.expiresAt)-Date.parse(proof.issuedAt)).toBeLessThanOrEqual(120_000);
    // The owner re-reads the snapshot inside its write and compares the content hash.
    const again=(await service.snapshot('44444444-4444-4444-8444-444444444444',place,now+5000))!;
    expect(canonicalValue(again.content)).toBe(canonicalValue(proof.content));
    expect(await service.snapshot('55555555-5555-4555-8555-555555555555','unknown:place',now)).toBeUndefined();
    // On a public sector these references pass the owner's current record rules.
    const record={id:'66666666-6666-4666-8666-666666666666',revision:1,kind:'SECTOR',name:'Sector',description:'',parentId:null,visibility:'PUBLIC',
      stage:'DEVELOPMENT_ADVANCED',generated:false,spatial:{point:null,footprint:null,precision:'UNKNOWN',horizontalUncertaintyMetres:null,evidenceIds:[]},
      sources:[],characteristics:[],media:proof.content.media,establishment:[],grade:null,sectorIds:[],sectorId:null,parkingId:null,segmentIds:[],line:null};
    const parsed=ClimbingRecordSchema.safeParse(record);
    expect(parsed.success).toBe(true);
    const boulder=ClimbingRecordSchema.safeParse({...record,kind:'BOULDER'});
    expect(boulder.success?[]:boulder.error.issues.map(issue=>issue.message)).toContain('A guide map belongs to a region, area or sector');
    expect(MediaSnapshotContentSchema.safeParse({...proof.content,provider:'ROCKDEV'}).success).toBe(false);
  });
  it('gives a page shared by two places, or re-rendered, its own media identity',()=>{
    const other=sourceMapPlaceKey('11111111-1111-4111-8111-111111111111','area-1');
    expect(sourceMapAssetId(place,'m','PAGE',sha(page))).not.toBe(sourceMapAssetId(other,'m','PAGE',sha(page)));
    expect(sourceMapAssetId(place,'m','PAGE',sha(page))).not.toBe(sourceMapAssetId(place,'m','PAGE',sha(figure)));
    expect(sourceMapAssetId(place,'m','PAGE',sha(page))).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/u);
  });
  it('reads changes in revision order, offering due places first',async()=>{
    const {query,pool:write}=pool({rowCount:1},{rows:[{sequence:'7',place_key:place},{sequence:'8',place_key:'x:y'}]});
    const page1=await new SourceMapService(write as never,write as never).changes('6',1);
    expect(page1).toEqual({entries:[{sequence:'7',placeId:place}],through:'7',hasMore:true});
    const texts=query.mock.calls.map(([text])=>text as string);
    expect(texts.findIndex(text=>/INSERT INTO catalog\.source_map_media_places/u.test(text))).toBeLessThan(texts.findIndex(text=>/WHERE revision>\$1/u.test(text)));
    const empty=pool({rowCount:0},{rows:[]});
    expect(await new SourceMapService(empty.pool as never,empty.pool as never).changes('9',20)).toEqual({entries:[],through:'9',hasMore:false});
  });
});

describe('source map routes',()=>{
  const provider='owner-catalog-media-credential-'+'x'.repeat(16),transport='rockingest-delivery-credential-'+'y'.repeat(16);
  const projection='rockdev-projection-credential-'+'z'.repeat(16);
  const serve=(catalogMediaProviderToken?:string,answers:unknown[]=[{rowCount:0},{rows:[]}])=>{
    const {pool:database,query}=pool(...answers);
    const never=vi.fn(async()=>{throw new Error('Must not reach application state');});
    const server=createServer({readPool:database as never,writePool:database as never,platformAuthorization:{authorize:never} as never,
      rockdevEvidence:{load:never} as never,catalogMediaObjectImporter:{copy:never} as never,
      approvedDeliveryV2:{token:transport,verifier:{verify:never},sourceProof:{verify:never},sourceCopy:{verify:never}} as never,
      projectionToken:projection,...(catalogMediaProviderToken?{catalogMediaProviderToken}:{})});
    return {server,query};
  };
  const changes='/v1/providers/rockdb-explorer/climbing-media-changes?after=5';
  it('answers the owner only with its own credential, never a browser cookie',async()=>{
    const {server,query}=serve(provider);
    try{
      for(const headers of [{},{authorization:'Bearer '+transport},{authorization:'Bearer '+provider,cookie:'session=1'}])
        expect((await server.inject({method:'GET',url:changes,headers})).statusCode).toBe(401);
      expect(query).not.toHaveBeenCalled();
      const response=await server.inject({method:'GET',url:changes,headers:{authorization:'Bearer '+provider}});
      expect(response.statusCode).toBe(200);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.json()).toEqual({entries:[],through:'5',hasMore:false});
      const headers={authorization:'Bearer '+provider};
      expect((await server.inject({method:'POST',url:'/v1/providers/rockdb-explorer/climbing-media-snapshot',headers,
        payload:{requestId:'33333333-3333-4333-8333-333333333333',placeId:'unknown:place'}})).statusCode).toBe(404);
      const sha256='a'.repeat(64),asset='44444444-4444-4444-8444-444444444444';
      expect((await server.inject({method:'GET',url:`/v1/providers/rockdb-explorer/media/climbing/${asset}/v1/${sha256}`,headers})).statusCode).toBe(400);
      expect((await server.inject({method:'GET',url:`/v1/providers/rockdb-explorer/media/climbing/${asset}/photo/${sha256}`,headers})).statusCode).toBe(404);
    }finally{await server.close();}
  });
  it('takes deliveries only from the producer, and offers no provider without its credential',async()=>{
    const {server,query}=serve();
    try{
      for(const headers of [{},{authorization:'Bearer '+provider}])
        expect((await server.inject({method:'POST',url:'/v2/catalog/source-maps',headers,payload:delivery()})).statusCode).toBe(401);
      expect((await server.inject({method:'GET',url:changes,headers:{authorization:'Bearer '+provider}})).statusCode).toBe(404);
      expect(query).not.toHaveBeenCalled();
      const refused=await server.inject({method:'POST',url:'/v2/catalog/source-maps',headers:{authorization:'Bearer '+transport},
        payload:{...delivery(),maps:[{...delivery().maps[0]!,crop:null}]}});
      expect(refused.statusCode).toBe(410);
    }finally{await server.close();}
  });
});

describe('Rockdev reads of map bytes',()=>{
  it('serves a named map image to Rockdev under its projection credential only',async()=>{
    const projection='rockdev-projection-credential-'+'z'.repeat(16),{pool:database,query}=pool({rows:[{bytes:page,mime_type:'image/jpeg'}]},{rows:[]});
    const never=vi.fn(async()=>{throw new Error('Must not reach application state');});
    const server=createServer({readPool:database as never,writePool:database as never,platformAuthorization:{authorize:never} as never,
      rockdevEvidence:{load:never} as never,catalogMediaObjectImporter:{copy:never} as never,projectionToken:projection});
    const url=`/v1/rockdev-projections/source-maps/55555555-5555-4555-8555-555555555555/${sha(page)}`;
    try{
      for(const headers of [{},{authorization:'Bearer other-credential-'+'q'.repeat(20)},{authorization:'Bearer '+projection,cookie:'s=1'}])
        expect((await server.inject({method:'GET',url,headers})).statusCode).toBe(401);
      expect(query).not.toHaveBeenCalled();
      const response=await server.inject({method:'GET',url,headers:{authorization:'Bearer '+projection}});
      expect(response.statusCode).toBe(200);
      expect(response.rawPayload.equals(page)).toBe(true);
      expect(response.headers).toMatchObject({'content-type':'image/jpeg','x-content-sha256':sha(page),'cache-control':'no-store'});
      expect((await server.inject({method:'GET',url,headers:{authorization:'Bearer '+projection}})).statusCode).toBe(404);
    }finally{await server.close();}
  });
});

describe('RockDB\'s own reads of the maps it provides',()=>{
  it('reads CATALOG maps and climb photographs from its own store',async()=>{
    const fetcher=vi.fn();vi.stubGlobal('fetch',fetcher);
    try{
      const assetId='55555555-5555-4555-8555-555555555555';
      const query=vi.fn().mockResolvedValue({rows:[]}).mockResolvedValueOnce({rows:[{bytes:page,mime_type:'image/jpeg'}]});
      const provider=new ExplorerProvider('https://fixture.invalid','fixture',{origin:'https://media.invalid',token:'fixture'},{query} as never);
      const reference={provider:'CATALOG' as const,assetId,versionId:null,sha256:sha(page),byteSize:page.length,mimeType:'image/jpeg'};
      await expect(provider.coreMediaBytes(reference)).resolves.toEqual({bytes:page,type:'image/jpeg'});
      expect(query.mock.calls[0]![1]).toEqual([assetId,sha(page)]);
      await expect(provider.coreMediaBytes(reference)).rejects.toMatchObject({statusCode:404});
      query.mockResolvedValueOnce({rows:[]}).mockResolvedValueOnce({rows:[{bytes:page,mime_type:'image/jpeg'}]});
      await expect(provider.coreMediaBytes(reference)).resolves.toEqual({bytes:page,type:'image/jpeg'});
      expect(query.mock.calls.at(-1)![0]).toContain('catalog.climb_assets');
      expect(fetcher).not.toHaveBeenCalled();
    }finally{vi.unstubAllGlobals();}
  });
});
