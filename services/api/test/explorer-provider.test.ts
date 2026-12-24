import {GeographyProviderError} from '@topomare/geography-client';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {createHash} from 'node:crypto';
import {request as httpRequest} from 'node:http';
import {ExplorerProvider} from '../src/explorer-provider.js';
import {ProjectionError} from '../src/rockdev-projection-service.js';
import {createServer} from '../src/server.js';
import {ClimbingClient} from '@topomare/rockexplorer/climbing/client';
afterEach(()=>vi.unstubAllGlobals());

describe('climbing owner media authorization',()=>{
  it('authorizes every read before cached bytes and preserves the original request',async()=>{
    const never=vi.fn(async()=>{throw Error('Unexpected old catalog read');});
    // The one allowed Catalog read asks whether these bytes are a derived guide image. They are not.
    const derived=vi.fn(async(sql:string,_values:unknown[])=>sql.includes('catalog.guide_visuals')&&sql.includes('catalog.guide_map_views')?{rows:[]}:never());
    const pool={query:derived,connect:never} as never;
    const bytes=Buffer.from('owner-authorized photo'),sha=createHash('sha256').update(bytes).digest('hex');
    const reference={provider:'ROCKDEV',assetId:'00000000-0000-4000-8000-000000000001',versionId:null,sha256:sha,byteSize:bytes.length,mimeType:'image/jpeg'};
    let allowed=true;const owner=vi.fn<typeof fetch>(async()=>Response.json(allowed?reference:{error:'not_found'},{status:allowed?200:404}));
    const cached=vi.fn(async()=>new Response(bytes));vi.stubGlobal('fetch',cached);
    const provider=new ExplorerProvider('https://fixture.invalid','fixture',{origin:'https://media.invalid',token:'fixture'},pool);
    const server=createServer({readPool:pool,writePool:pool,platformAuthorization:{authorize:vi.fn().mockResolvedValue({catalogVisibilities:['PUBLIC']})},
      rockdevEvidence:{load:never},catalogMediaObjectImporter:{copy:never},explorerProvider:provider,
      climbing:new ClimbingClient('https://core.test','x'.repeat(43),owner)});
    try{
      const request={method:'GET' as const,url:'/v1/explorer/media/'+sha,headers:{authorization:'Bearer synthetic-human'}};
      const response=await server.inject(request);expect(response.statusCode).toBe(200);expect(response.rawPayload).toEqual(bytes);
      expect(owner.mock.calls[0]![1]?.headers).toMatchObject({'x-topomare-climbing-credential':Buffer.from(JSON.stringify({kind:'BEARER',authorization:'Bearer synthetic-human'})).toString('base64url')});
      allowed=false;expect((await server.inject(request)).statusCode).toBe(404);
      expect(cached).toHaveBeenCalledOnce();expect(never).not.toHaveBeenCalled();
      expect(derived.mock.calls.map(call=>call[1])).toEqual([[sha],[sha]]);
    }finally{await server.close();}
  });
  it('recovers a frozen exact native revision without consulting the legacy projection',async()=>{
    const bytes=Buffer.from('frozen revision'),sha=createHash('sha256').update(bytes).digest('hex'),assetId='00000000-0000-4000-8000-000000000001',versionId='00000000-0000-4000-8000-000000000002';
    const query=vi.fn().mockResolvedValue({rows:[]}),fetcher=vi.fn<typeof fetch>(async(raw,options)=>{
      const path=new URL(String(raw)).pathname;
      if(path.startsWith('/api/v1/providers/'))return new Response(bytes);
      return new Response(null,{status:options?.method==='PUT'?201:404});
    });vi.stubGlobal('fetch',fetcher);
    const provider=new ExplorerProvider('https://fixture.invalid','fixture',{origin:'https://media.invalid',token:'fixture'},{query} as never);
    await expect(provider.coreMediaBytes({provider:'ROCKDEV',assetId,versionId,sha256:sha,byteSize:bytes.length,mimeType:'image/png'})).resolves.toMatchObject({bytes});
    expect(String(fetcher.mock.calls[1]![0])).toContain('/media/climbing/'+assetId+'/'+versionId+'/'+sha);
    expect(query).toHaveBeenCalledOnce();expect(String(query.mock.calls[0]![0])).toContain('INSERT INTO catalog.explorer_media_copies');
  });
});

describe('shared container appearance',()=>{
  const appearance={schemaVersion:1,revision:3,containerColors:{REGION:'#7c3aed',AREA:'#06B6D4',SECTOR:'#E11D48'},updatedAt:'2026-10-24T12:00:00Z',updatedBy:null};
  it('checks Catalog permission before reading the authenticated Rockdev palette',async()=>{
    const never=vi.fn(async()=>{throw Error('Unexpected database access');}),pool={query:never,connect:never} as never;
    const fetcher=vi.fn(async(_input:URL,_init?:RequestInit)=>Response.json(appearance));vi.stubGlobal('fetch',fetcher);
    const provider=new ExplorerProvider('https://fixture.invalid','fixture',{origin:'https://media.invalid',token:'fixture'},pool);
    let allowed=false;
    const server=createServer({readPool:pool,writePool:pool,platformAuthorization:{authorize:async()=>{if(!allowed)throw new ProjectionError('denied',403);return {catalogVisibilities:['PUBLIC']} as never;}},rockdevEvidence:{load:never},catalogMediaObjectImporter:{copy:never},explorerProvider:provider});
    try{
      const request={method:'GET' as const,url:'/v1/explorer/map-appearance',headers:{authorization:'Bearer fixture'}};
      expect((await server.inject(request)).statusCode).toBe(403);expect(fetcher).not.toHaveBeenCalled();
      allowed=true;const response=await server.inject(request);
      expect(response.statusCode).toBe(200);expect(response.headers['cache-control']).toBe('private, no-store');
      expect(response.json()).toEqual({...appearance,containerColors:{...appearance.containerColors,REGION:'#7C3AED'}});
      expect(fetcher.mock.calls[0]?.[0]).toEqual(new URL('https://fixture.invalid/api/v1/providers/rockdb-explorer/map-appearance'));
    }finally{await server.close();expect(never).not.toHaveBeenCalled();}
  });
  it('rejects malformed upstream palettes instead of presenting inconsistent colors',async()=>{
    vi.stubGlobal('fetch',vi.fn(async()=>Response.json({...appearance,containerColors:{...appearance.containerColors,AREA:'red'}})));
    const provider=new ExplorerProvider('https://fixture.invalid','fixture',{origin:'https://media.invalid',token:'fixture'},{} as never);
    await expect(provider.mapAppearance()).rejects.toMatchObject({code:'map_appearance_invalid'});
  });
});

describe('map manifest provider boundary',()=>{
  const manifest=(acquiredAt:string)=>({schemaVersion:1,contract:'topomare.maps-2d-provider.v1',revision:1,sources:[
    {id:'portugal-vector',title:'Topographic',revision:'20261023',kind:'vector',role:'BASEMAP',minzoom:0,maxzoom:14,tileSize:512,attribution:'OSM',coverage:null,offlineAllowed:true},
    {id:'geology',title:'Rock types',revision:'20261023',kind:'vector',role:'THEMATIC',minzoom:0,maxzoom:14,tileSize:512,attribution:'LNEG',coverage:null,offlineAllowed:false,
      overlay:{key:'geology.rock-types',color:'#527348',status:'READY',snapshotId:'10000000-0000-4000-8000-000000000001',featureCount:1,sourceUrl:null,metadataUrl:null,license:'Fixture',acquiredAt,sourceDate:null}},
  ]});
  async function request(value:unknown){
    const never=vi.fn(async()=>{throw Error('Unexpected database access');}),pool={query:never,connect:never} as never;
    vi.stubGlobal('fetch',vi.fn(async()=>Response.json(value)));
    const provider=new ExplorerProvider('https://fixture.invalid','fixture',{origin:'https://media.invalid',token:'fixture'},pool);
    const server=createServer({readPool:pool,writePool:pool,platformAuthorization:{authorize:vi.fn().mockResolvedValue({catalogVisibilities:['PUBLIC']})},rockdevEvidence:{load:never},catalogMediaObjectImporter:{copy:never},explorerProvider:provider});
    try{return await server.inject({method:'GET',url:'/v1/explorer/maps',headers:{authorization:'Bearer fixture'}});}
    finally{await server.close();expect(never).not.toHaveBeenCalled();}
  }
  it.each(['2026-09-29T10:31:22.617440+00:00','2026-10-12T14:46:44.096989+00:00','2026-10-12T15:03:34+01:00','2026-10-12T15:03:34.010Z'])('serves basemap and thematic sources with an ISO timestamp: %s',async date=>{
    const expected=manifest(date),response=await request(expected);
    expect(response.statusCode).toBe(200);expect(response.json()).toEqual(expected);
  });
  it.each(['2026-10-12T15:03:34','not-a-date','2026-13-12T15:03:34Z'])('classifies malformed upstream metadata as a retryable provider failure: %s',async date=>{
    const response=await request(manifest(date));
    expect(response.statusCode).toBe(503);expect(response.headers['retry-after']).toBe('1');
    expect(response.json()).toEqual({error:'map_manifest_invalid'});
  });
});

describe('concurrent explorer photo reads',()=>{
  it('does not queue obsolete tiles when the client leaves during authorization',async()=>{
    const never=vi.fn(async()=>{throw Error('Unexpected dependency call');}),pool={query:never,connect:never} as never;
    const provider=new ExplorerProvider('https://fixture.invalid','fixture',{origin:'https://media.invalid',token:'fixture'},pool);
    const tileRead=vi.spyOn(provider,'tile').mockResolvedValue(null);
    let authorize!:()=>void,entered!:()=>void,closed!:()=>void;
    const waiting=new Promise<void>(resolve=>{entered=resolve;});
    const disconnected=new Promise<void>(resolve=>{closed=resolve;});
    const permission=new Promise<void>(resolve=>{authorize=resolve;});
    const server=createServer({readPool:pool,writePool:pool,platformAuthorization:{authorize:async()=>{entered();await permission;return {catalogVisibilities:['PUBLIC']} as never;}},rockdevEvidence:{load:never},catalogMediaObjectImporter:{copy:never},explorerProvider:provider});
    server.addHook('onRequest',async(_request,reply)=>{reply.raw.once('close',closed);});
    const address=await server.listen({port:0,host:'127.0.0.1'});
    const request=httpRequest(address+'/v1/explorer/tiles/base/revision/1/0/0',{headers:{authorization:'Bearer fixture'}});
    request.on('error',()=>{});request.end();
    try{
      await waiting;request.destroy();await disconnected;authorize();
      await new Promise(resolve=>setTimeout(resolve,20));
      expect(tileRead).not.toHaveBeenCalled();
    }finally{authorize();request.destroy();await server.close();}
  });
  it('keeps basemap reads available while the photographic provider is stalled',async()=>{
    const bytes=Buffer.from('tile'),sha=createHash('sha256').update(bytes).digest('hex');let release!:()=>void;
    const held=new Promise<void>(resolve=>{release=resolve;}),calls:string[]=[];
    vi.stubGlobal('fetch',vi.fn(async(input:URL)=>{calls.push(input.pathname);if(input.pathname.includes('/ortofotos/'))await held;
      return new Response(bytes,{headers:{'x-content-sha256':sha,'content-type':'image/png'}});
    }));
    const provider=new ExplorerProvider('https://fixture.invalid','fixture',{origin:'https://media.invalid',token:'fixture'},{} as never);
    const photos=Array.from({length:10},(_,i)=>provider.tile('ortofotos/revision/12/'+i+'/1'));
    await expect(provider.tile('portugal-vector/revision/12/1/1')).resolves.toMatchObject({bytes});
    expect(calls.filter(path=>path.includes('/ortofotos/'))).toHaveLength(8);release();await Promise.all(photos);
  });
  it('authorizes every cached tile request and never returns cached bytes after access is denied',async()=>{
    const never=vi.fn(async()=>{throw Error('Unexpected dependency call');}),pool={query:never,connect:never} as never;
    const bytes=Buffer.from('verified tile'),sha=createHash('sha256').update(bytes).digest('hex');
    const fetcher=vi.fn(async()=>new Response(bytes,{headers:{'x-content-sha256':sha,'content-type':'image/png'}}));vi.stubGlobal('fetch',fetcher);
    const provider=new ExplorerProvider('https://fixture.invalid','fixture',{origin:'https://media.invalid',token:'fixture'},pool);
    const authorize=vi.fn().mockResolvedValue({catalogVisibilities:['PUBLIC']});
    const server=createServer({readPool:pool,writePool:pool,platformAuthorization:{authorize},rockdevEvidence:{load:never},catalogMediaObjectImporter:{copy:never},explorerProvider:provider});
    try{
      const request={method:'GET' as const,url:'/v1/explorer/tiles/base/revision/1/0/0',headers:{authorization:'Bearer fixture'}};
      const first=await server.inject(request);expect(first.statusCode).toBe(200);
      // Revision-bound complete tiles may stay in the viewer's private browser cache.
      expect(first.headers['cache-control']).toBe('private, max-age=86400');
      expect((await server.inject(request)).statusCode).toBe(200);expect(fetcher).toHaveBeenCalledOnce();
      authorize.mockRejectedValueOnce(new ProjectionError('access_denied',403));const denied=await server.inject(request);
      expect(denied.statusCode).toBe(403);expect(denied.body).not.toContain('verified tile');expect(authorize).toHaveBeenCalledTimes(3);expect(fetcher).toHaveBeenCalledOnce();
    }finally{await server.close();}
  });
  it('never lets the browser keep partial photographic tiles',async()=>{
    const never=vi.fn(async()=>{throw Error('Unexpected dependency call');}),pool={query:never,connect:never} as never;
    const bytes=Buffer.from('partial tile'),sha=createHash('sha256').update(bytes).digest('hex');
    vi.stubGlobal('fetch',vi.fn(async()=>new Response(bytes,{headers:{'x-content-sha256':sha,'content-type':'image/png','x-rockdev-imagery':'partial'}})));
    const provider=new ExplorerProvider('https://fixture.invalid','fixture',{origin:'https://media.invalid',token:'fixture'},pool);
    const server=createServer({readPool:pool,writePool:pool,platformAuthorization:{authorize:vi.fn().mockResolvedValue({catalogVisibilities:['PUBLIC']})},rockdevEvidence:{load:never},catalogMediaObjectImporter:{copy:never},explorerProvider:provider});
    try{
      const response=await server.inject({method:'GET',url:'/v1/explorer/tiles/ortofotos/revision/16/1/1',headers:{authorization:'Bearer fixture'}});
      expect(response.statusCode).toBe(200);expect(response.headers['x-rockdev-imagery']).toBe('partial');expect(response.headers['cache-control']).toBe('private, no-store');
    }finally{await server.close();}
  });
  it.each([429,503])('answers geography service failures as retryable, not as a server error: %s',async status=>{
    const never=vi.fn(async()=>{throw Error('Unexpected dependency call');}),pool={query:never,connect:never} as never;
    const provider=new ExplorerProvider('https://fixture.invalid','fixture',{origin:'https://media.invalid',token:'fixture'},pool);
    vi.spyOn(provider,'manifest').mockRejectedValue(new GeographyProviderError('geography_provider_unavailable',status));
    const server=createServer({readPool:pool,writePool:pool,platformAuthorization:{authorize:vi.fn().mockResolvedValue({catalogVisibilities:['PUBLIC']})},rockdevEvidence:{load:never},catalogMediaObjectImporter:{copy:never},explorerProvider:provider});
    try{const response=await server.inject({method:'GET',url:'/v1/explorer/maps',headers:{authorization:'Bearer fixture'}});
      expect(response.statusCode).toBe(status);expect(response.json()).toEqual({error:'geography_provider_unavailable'});
      expect(response.headers['retry-after']).toBe('1');expect(response.headers['cache-control']).toBe('no-store');
    }finally{await server.close();}
  });
  it.each([404,429,503])('preserves expected provider failures at the HTTP boundary: %s',async status=>{
    const never=vi.fn(async()=>{throw Error('Unexpected dependency call');}),pool={query:never,connect:never} as never;
    const provider=new ExplorerProvider('https://fixture.invalid','fixture',{origin:'https://media.invalid',token:'fixture'},pool);
    vi.spyOn(provider,'manifest').mockRejectedValue(new ProjectionError('fixture_provider_failure',status));
    const server=createServer({readPool:pool,writePool:pool,platformAuthorization:{authorize:vi.fn().mockResolvedValue({catalogVisibilities:['PUBLIC']})},rockdevEvidence:{load:never},catalogMediaObjectImporter:{copy:never},explorerProvider:provider});
    try{const response=await server.inject({method:'GET',url:'/v1/explorer/maps',headers:{authorization:'Bearer fixture'}});
      expect(response.statusCode).toBe(status);expect(response.json()).toEqual({error:'fixture_provider_failure'});
      if(status>=429)expect(response.headers['retry-after']).toBe('1');expect(never).not.toHaveBeenCalled();
    }finally{await server.close();}
  });
  it.each([false,true])('queues a full photo drawer behind the two-read gateway, including a failed read: %s',async(failFirst)=>{
    const bytes=Buffer.from('fixture photo'),sha=createHash('sha256').update(bytes).digest('hex');let active=0,maximum=0,calls=0;
    const query=vi.fn().mockResolvedValue({rows:[{m:{byteSize:bytes.length,mimeType:'image/png'}}]});
    vi.stubGlobal('fetch',vi.fn(async()=>{
      calls++;active++;maximum=Math.max(maximum,active);
      if(active>2){active--;return new Response(null,{status:429});}
      if(failFirst&&calls===1){active--;return new Response(null,{status:503});}
      return new Response(new ReadableStream({start(controller){setTimeout(()=>{controller.enqueue(bytes);controller.close();active--;},10);}}));
    }));
    const provider=new ExplorerProvider('https://fixture.invalid','fixture',{origin:'https://media.invalid',token:'fixture'}, {query} as never);
    const results=await Promise.allSettled(Array.from({length:8},()=>provider.mediaBytes(sha)));
    expect(maximum).toBe(2);expect(active).toBe(0);
    expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(failFirst?7:8);
    for(const r of results)if(r.status==='fulfilled')expect(r.value.bytes).toEqual(bytes);
    await expect(provider.mediaBytes(sha)).resolves.toMatchObject({bytes});
  });
});

describe('independent explorer media retries',()=>{
  it('backs off a missing photo while copying the other available photos',async()=>{
    const query=vi.fn().mockResolvedValueOnce({rows:[{sha:'missing'},{sha:'ready'}]}).mockResolvedValue({rows:[]});
    const provider=new ExplorerProvider('https://fixture.invalid','fixture',{origin:'https://media.invalid',token:'fixture'}, {query} as never);
    const copy=vi.spyOn(provider,'mediaBytes').mockRejectedValueOnce(new Error('source pending')).mockResolvedValueOnce({bytes:Buffer.from('ok'),type:'image/png'});
    await expect(provider.copyPending()).rejects.toThrow('retained for retry');
    expect(copy.mock.calls).toEqual([['missing'],['ready']]);
    expect(query.mock.calls[1]?.[1]).toEqual(['missing']);
  });
});
