import {afterEach,describe,expect,it,vi} from 'vitest';
import {CatalogRequestError,catalogRequest} from '../src/catalog-request.js';
import {createExplorerNavigationProvider} from '../src/explorer-tools.js';
import {navigationAssetUrl,setNavigationPack} from '../src/offline-navigation.js';
import {navigationDigest} from '@topomare/rockexplorer/map/offline-navigation';
import {currentVault,vaultGet} from '../src/offline-vault.js';
import type {NavigationDataset} from '@topomare/rockdb-contracts';
vi.mock('../src/catalog-request.js',async original=>({...await original<object>(),catalogRequest:vi.fn()}));
vi.mock('../src/offline-vault.js',()=>({currentVault:vi.fn(),vaultGet:vi.fn()}));
const request={origin:[-9.1,38.4] as [number,number],destination:[-9.09,38.41] as [number,number],mode:'walking' as const,language:'pt-PT' as const};
const pack='11111111-1111-4111-8111-111111111111',bytes=new TextEncoder().encode('saved graph');
const dataset={coverage:{west:-10,south:38,east:-9,north:39},bundle:{sha256:'a'.repeat(64)},assets:[{path:'0/001.gph',byteSize:bytes.length,sha256:await navigationDigest(bytes)}]} as NavigationDataset;
const stored=new Uint8Array(4+bytes.length);stored.set(bytes,4);
const unlocked=()=>{setNavigationPack(pack);vi.mocked(currentVault).mockReturnValue({} as never);vi.mocked(vaultGet).mockResolvedValue(stored);};
afterEach(()=>{vi.resetAllMocks();setNavigationPack(undefined);});
describe('Catalog routing boundary',()=>{
 it.each([401,403,422,400])('does not hide HTTP %i behind saved data',async status=>{
  unlocked();vi.mocked(catalogRequest).mockRejectedValue(new CatalogRequestError('Rejected request',status));
  await expect(createExplorerNavigationProvider(()=>true,[dataset]).route(request,new AbortController().signal)).rejects.toThrow();
  expect(vaultGet).not.toHaveBeenCalled();
 });
 it('verifies saved data after a transport failure, and never after cancellation',async()=>{
  // A damaged asset proves the saved graph was consulted and checked before any engine started.
  setNavigationPack(pack);vi.mocked(currentVault).mockReturnValue({} as never);vi.mocked(vaultGet).mockResolvedValue(new Uint8Array(stored.length));
  vi.mocked(catalogRequest).mockRejectedValue(new TypeError('Disconnected'));
  await expect(createExplorerNavigationProvider(()=>true,[dataset]).route(request,new AbortController().signal)).rejects.toThrow('damaged');
  expect(vaultGet).toHaveBeenCalledWith({},'asset:'+pack+':'+navigationAssetUrl(dataset,0));
  const abort=new AbortController();abort.abort();
  await expect(createExplorerNavigationProvider(()=>true,[dataset]).route(request,abort.signal)).rejects.toMatchObject({name:'AbortError'});
  expect(vaultGet).toHaveBeenCalledTimes(1);
 });
 it('explains a transport failure plainly when nothing is downloaded',async()=>{
  vi.mocked(catalogRequest).mockRejectedValue(new TypeError('Disconnected'));
  await expect(createExplorerNavigationProvider(()=>true).route(request,new AbortController().signal)).rejects.toThrow(/not downloaded/);
  expect(vaultGet).not.toHaveBeenCalled();
 });
});
