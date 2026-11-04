import {afterEach,describe,expect,it,vi} from 'vitest';
import type {NavigationDataset} from '@topomare/rockdb-contracts';
import {navigationDigest} from '@topomare/rockexplorer/map/offline-navigation';
import {navigationStore,setNavigationPack,navigationAssetUrl} from '../src/offline-navigation.js';
import {currentVault,vaultGet} from '../src/offline-vault.js';
vi.mock('../src/offline-vault.js',()=>({currentVault:vi.fn(),vaultGet:vi.fn()}));
const pack='11111111-1111-4111-8111-111111111111',bytes=new TextEncoder().encode('saved graph');
const dataset={coverage:{west:-10,south:38,east:-9,north:39},bundle:{sha256:'a'.repeat(64)},assets:[{path:'0/001.gph',byteSize:bytes.length,sha256:await navigationDigest(bytes)}]} as NavigationDataset;
const stored=new Uint8Array(4+bytes.length);stored.set(bytes,4);
const signal=()=>new AbortController().signal;
afterEach(()=>{vi.resetAllMocks();setNavigationPack(undefined);});
describe('encrypted navigation inventory',()=>{
 it('offers saved areas only while a pack is active',async()=>{
  const store=navigationStore([dataset]);
  await expect(store.areas()).resolves.toEqual([]);
  setNavigationPack(pack);await expect(store.areas()).resolves.toEqual([{id:pack,dataset}]);
 });
 it('verifies saved bytes from the vault before the routing engine may start',async()=>{
  setNavigationPack(pack);vi.mocked(currentVault).mockReturnValue({} as never);vi.mocked(vaultGet).mockResolvedValue(stored);
  await expect(navigationStore([dataset]).verify({id:pack,dataset},signal())).resolves.toBeUndefined();
  expect(vaultGet).toHaveBeenCalledWith({},'asset:'+pack+':'+navigationAssetUrl(dataset,0));
 });
 it('rejects a damaged asset',async()=>{
  setNavigationPack(pack);vi.mocked(currentVault).mockReturnValue({} as never);vi.mocked(vaultGet).mockResolvedValue(new Uint8Array(stored.length));
  await expect(navigationStore([dataset]).verify({id:pack,dataset},signal())).rejects.toThrow('damaged');
 });
 it('rejects an expired vault and a pack that is no longer active',async()=>{
  setNavigationPack(pack);vi.mocked(currentVault).mockReturnValue(null);
  await expect(navigationStore([dataset]).verify({id:pack,dataset},signal())).rejects.toThrow('Unlock');
  vi.mocked(currentVault).mockReturnValue({} as never);setNavigationPack('22222222-2222-4222-8222-222222222222');
  await expect(navigationStore([dataset]).verify({id:pack,dataset},signal())).rejects.toThrow('Unlock');
  expect(vaultGet).not.toHaveBeenCalled();
 });
});
