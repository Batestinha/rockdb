import {afterEach,describe,expect,it,vi} from 'vitest';
import type {NavigationDataset} from '@topomare/rockdb-contracts';
import {navigationDigest,offlineNavigationRoute} from '@topomare/rockexplorer/map/offline-navigation';
import {routeOffline,setNavigationPack,navigationAssetUrl} from '../src/offline-navigation.js';
import {currentVault,vaultGet} from '../src/offline-vault.js';
vi.mock('../src/offline-vault.js',()=>({currentVault:vi.fn(),vaultGet:vi.fn()}));
vi.mock('@topomare/rockexplorer/map/offline-navigation',async original=>({...await original<object>(),offlineNavigationRoute:vi.fn()}));
const request={origin:[-9.1,38.4] as [number,number],destination:[-9.09,38.41] as [number,number],mode:'walking' as const,language:'pt-PT' as const};
const pack='11111111-1111-4111-8111-111111111111',bytes=new TextEncoder().encode('saved graph');
const dataset={coverage:{west:-10,south:38,east:-9,north:39},bundle:{sha256:'a'.repeat(64)},assets:[{path:'0/001.gph',byteSize:bytes.length,sha256:await navigationDigest(bytes)}]} as NavigationDataset;
const stored=new Uint8Array(4+bytes.length);stored.set(bytes,4);
afterEach(()=>{vi.resetAllMocks();setNavigationPack(undefined);});
describe('encrypted navigation inventory',()=>{
 it('verifies saved bytes before starting the routing engine',async()=>{
  setNavigationPack(pack);vi.mocked(currentVault).mockReturnValue({} as never);vi.mocked(vaultGet).mockResolvedValue(stored);
  vi.mocked(offlineNavigationRoute).mockResolvedValue(new Uint8Array([42]));
  await expect(routeOffline(request,new AbortController().signal,[dataset])).resolves.toEqual(new Uint8Array([42]));
  expect(vaultGet).toHaveBeenCalledWith({},'asset:'+pack+':'+navigationAssetUrl(dataset,0));
 });
 it('rejects a damaged asset before the worker can use it',async()=>{
  setNavigationPack(pack);vi.mocked(currentVault).mockReturnValue({} as never);vi.mocked(vaultGet).mockResolvedValue(new Uint8Array(stored.length));
  await expect(routeOffline(request,new AbortController().signal,[dataset])).rejects.toThrow('damaged');
  expect(offlineNavigationRoute).not.toHaveBeenCalled();
 });
 it('rejects expired vaults and routes outside the saved coverage',async()=>{
  setNavigationPack(pack);vi.mocked(currentVault).mockReturnValue(null);
  await expect(routeOffline(request,new AbortController().signal,[dataset])).rejects.toThrow('Unlock');
  await expect(routeOffline({...request,destination:[0,0]},new AbortController().signal,[dataset])).rejects.toThrow('covering both');
  expect(vaultGet).not.toHaveBeenCalled();expect(offlineNavigationRoute).not.toHaveBeenCalled();
 });
});
