import {describe,it,expect,vi} from 'vitest';
import {GeographyProfileSchema} from '@topomare/rockdb-contracts';
import {GeographyService} from '../src/geography-service.js';
import {ExplorerProvider} from '../src/explorer-provider.js';
import type {DatabasePool} from '../src/database.js';
const profile=GeographyProfileSchema.parse({schemaVersion:1,id:'test-world',revision:'v1',title:'World',workingArea:'WORLD',initialCamera:{center:[0,20],zoom:2},regions:[],search:{provider:'GEOAPIFY',coverage:'WORLD',dailyLimit:3},maps:[]});
const result={features:[{geometry:{type:'Point',coordinates:[139.7,35.7]},properties:{place_id:'tokyo',formatted:'Tokyo, Japan',country_code:'jp'}}]};
const db=()=>({query:vi.fn(async()=>({rowCount:1,rows:[{requests:1}]}))}) as unknown as DatabasePool;
describe('independent worldwide search',()=>{
 it('converts a regional snapshot without exposing version-one snapshot fields',async()=>{
  const provider=new ExplorerProvider('https://optional.invalid','token',{origin:'https://media.invalid',token:'media'},db());
  vi.spyOn(provider,'tool').mockResolvedValue({state:'READY',entries:[],nextCursor:null,message:null,coverage:'PORTUGAL',
   snapshot:{snapshotId:'test',sourceUrl:'https://example.test/osm',sourceSha256:'a'.repeat(64),snapshotAt:'2026-10-24T00:00:00Z',license:'ODbL',attribution:'OpenStreetMap',territories:['MAINLAND']}});
  expect((await provider.searchV2({q:'Lisbon'})).snapshot).toEqual({attribution:'OpenStreetMap',snapshotAt:'2026-10-24T00:00:00Z'});
 });
 it('returns live provider attribution, non-Portuguese locations and caches duplicate queries',async()=>{
  const database=db(),fetcher=vi.fn(async()=>new Response(JSON.stringify(result))),service=new GeographyService(profile,'','private-test-key',database,fetcher);
  const found=await service.search({q:'Tokyo'});expect(found.entries[0]).toMatchObject({name:'Tokyo, Japan',countryCode:'JP',featureId:'geoapify:tokyo'});
  expect(found.snapshot).toBeNull();expect(found.provider.kind).toBe('LIVE');expect(found.provider.attribution).toContain('Geoapify');
  await service.search({q:'Tokyo'});expect(fetcher).toHaveBeenCalledTimes(1);expect(database.query).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(found)).not.toContain('private-test-key');
 });
 it('enforces persistent daily quota before calling the provider',async()=>{
  const database={query:vi.fn(async()=>({rowCount:0,rows:[]}))} as unknown as DatabasePool,fetcher=vi.fn();
  const service=new GeographyService(profile,'','private-test-key',database,fetcher);
  await expect(service.search({q:'Tokyo'})).rejects.toMatchObject({code:'geographic_search_quota_exhausted',statusCode:429});expect(fetcher).not.toHaveBeenCalled();
 });
 it('redacts provider errors and rejects malformed responses',async()=>{
  const service=new GeographyService(profile,'','private-test-key',db(),async()=>{throw Error('private-test-key');});
  await expect(service.search({q:'Paris'})).rejects.toThrow('geographic_search_unavailable');
  const malformed=new GeographyService(profile,'','private-test-key',db(),async()=>new Response('{"features":[{}]}'));
  await expect(malformed.search({q:'Paris'})).rejects.toThrow('geographic_search_invalid_response');
 });
 it('serves its local manifest while the optional regional provider is down',async()=>{
  const service=new GeographyService({...profile,regional:{coverage:'WORLD',maps:true,searchDownloads:false,routing:false,inspection:false,access:false}},'', 'test',db());
  const provider=new ExplorerProvider('https://optional.invalid','token',{origin:'https://media.invalid',token:'media'},db(),service);
  vi.spyOn(provider,'manifest').mockRejectedValue(Error('offline'));
  expect((await provider.manifestV2()).geography.workingArea).toBe('WORLD');
  await expect(provider.tool('route',{origin:[0,0],destination:[1,1]})).rejects.toThrow('routing_outside_coverage');
 });
});
