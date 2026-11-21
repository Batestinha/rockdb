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
