import {describe,it,expect,vi} from 'vitest';
import {createHash} from 'node:crypto';
import {GeographyClient} from '@topomare/geography-client';
import {ExplorerProvider} from '../src/explorer-provider.js';
const sha=(value:Buffer)=>createHash('sha256').update(value).digest('hex');
describe('Rockexplorer geographic provider',()=>{
  it('serves maps, colors and verified tiles independently of Rockdev',async()=>{
    const bytes=Buffer.from('verified vector tile'),calls:string[]=[],token='g'.repeat(48);
    const fetcher=vi.fn(async(url:URL|RequestInfo,options?:RequestInit)=>{
      calls.push(String(url));expect((options?.headers as Record<string,string>).authorization).toBe('Bearer '+token);
      const path=new URL(String(url)).pathname;
      if(path==='/v1/map-appearance')return Response.json({schemaVersion:1,revision:12,containerColors:{REGION:'#0F55F9',AREA:'#2BFE05',SECTOR:'#FF1515'},updatedAt:'2026-10-24T00:00:00Z',updatedBy:null});
      if(path==='/v2/manifest')return Response.json({schemaVersion:2,contract:'topomare.maps-2d-provider.v2',sources:[]});
      return new Response(bytes,{headers:{'x-content-sha256':sha(bytes),'content-type':'application/x-protobuf'}});
    });
    const shared=new GeographyClient('https://geography.example.test',token,fetcher as typeof fetch),provider=new ExplorerProvider('https://rockdev-not-running.example.test','producer-token',{origin:'https://media.example.test',token:'media'},{} as never,undefined,shared);
    expect((await provider.mapAppearance()).revision).toBe(12);expect(await provider.manifestV2()).toMatchObject({schemaVersion:2});
    expect((await provider.tile('world/hash/0/0/0'))?.bytes).toEqual(bytes);
    expect(calls).toEqual(['https://geography.example.test/v1/map-appearance','https://geography.example.test/v2/manifest','https://geography.example.test/v1/tiles/world/hash/0/0/0']);
  });
  it('does not reuse the climbing producer token when geographic service authentication fails',async()=>{
    const fetcher=vi.fn(async()=>new Response('',{status:401})),shared=new GeographyClient('https://geography.example.test','g'.repeat(48),fetcher),provider=new ExplorerProvider('https://rockdev-not-running.example.test','producer-token',{origin:'https://media.example.test',token:'media'},{} as never,undefined,shared);
    await expect(provider.mapAppearance()).rejects.toMatchObject({statusCode:401});expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
