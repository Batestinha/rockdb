import {describe,it,expect,vi} from 'vitest';
const {request}=vi.hoisted(()=>({request:vi.fn()}));
vi.mock('../src/catalog-request.js',()=>({catalogRequest:request}));
import {loadExplorerAccess} from '../src/explorer-access.js';
import {ExplorerTrailsQuerySchema} from '@topomare/rockdb-contracts';
const empty={schemaVersion:1,contract:'topomare.explorer-trails.v1',records:[],nextCursor:null};
describe('access queries from world and wrapped map views',()=>{
 it('normalizes repeated worlds to one admitted bounding box',async()=>{
  request.mockReset().mockResolvedValue(empty);
  await loadExplorerAccess('trails','-224,-86,216,86');
  expect(request).toHaveBeenCalledTimes(1);
  const query=Object.fromEntries(new URL(request.mock.calls[0]![0],'https://example.test').searchParams);
  expect(ExplorerTrailsQuerySchema.parse(query).bbox).toBe('-180,-85,180,85');
 });
 it('requests both sides of the dateline and deduplicates the same trail',async()=>{
  const trail={id:'00000000-0000-4000-8000-000000000001',name:'Coastal trail',notes:'',revision:1,parts:[{coordinates:[[179,0],[-179,0]],difficulty:null}]};
  request.mockReset().mockResolvedValue({...empty,records:[trail]});
  expect((await loadExplorerAccess('trails','170,-20,190,20')).records).toEqual([trail]);
  expect(request.mock.calls.map(c=>new URL(c[0],'https://example.test').searchParams.get('bbox'))).toEqual(['170,-20,180,20','-180,-20,-170,20']);
 });
});
