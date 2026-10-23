import {afterEach,describe,expect,it,vi} from 'vitest';
import {CatalogRequestError,catalogRequest} from '../src/catalog-request.js';
import {createExplorerNavigationProvider} from '../src/explorer-tools.js';
import {routeOffline} from '../src/offline-navigation.js';
import type {NavigationDataset} from '@topomare/rockdb-contracts';
vi.mock('../src/catalog-request.js',async original=>({...await original<object>(),catalogRequest:vi.fn()}));
vi.mock('../src/offline-navigation.js',()=>({routeOffline:vi.fn()}));
const request={origin:[-9.1,38.4] as [number,number],destination:[-9.09,38.41] as [number,number],mode:'walking' as const,language:'pt-PT' as const};
const saved=[{} as NavigationDataset];
afterEach(()=>vi.resetAllMocks());
describe('Catalog routing boundary',()=>{
 it.each([401,403,422,400])('does not hide HTTP %i behind offline data',async status=>{
  vi.mocked(catalogRequest).mockRejectedValue(new CatalogRequestError('Rejected request',status));
  await expect(createExplorerNavigationProvider(()=>true,saved).route(request,new AbortController().signal)).rejects.toThrow();
  expect(routeOffline).not.toHaveBeenCalled();
 });
 it('uses verified saved data for a transport failure, and never retries cancelled work',async()=>{
  vi.mocked(catalogRequest).mockRejectedValue(new TypeError('Disconnected'));
  vi.mocked(routeOffline).mockResolvedValue(new Uint8Array([1]));
  await expect(createExplorerNavigationProvider(()=>true,saved).route(request,new AbortController().signal)).resolves.toEqual(new Uint8Array([1]));
  expect(routeOffline).toHaveBeenCalledTimes(1);
  const abort=new AbortController();abort.abort();
  await expect(createExplorerNavigationProvider(()=>true,saved).route(request,abort.signal)).rejects.toMatchObject({name:'AbortError'});
  expect(routeOffline).toHaveBeenCalledTimes(1);
 });
});
