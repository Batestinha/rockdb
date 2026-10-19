import {describe,expect,it,vi} from 'vitest';
import {createServer} from '../src/server.js';
import type {DatabasePool} from '../src/database.js';
const routes=[{method:'POST',url:'/v1/rockdev-projections'},{method:'POST',url:'/v2/rockdev-projections'},{method:'POST',url:'/v1/rockdev-projections/cutover'},
  {method:'GET',url:'/v1/rockdev-projections/status?sourceId=10000000-0000-4000-8000-000000000001'}] as const;
describe('Rockdev projection machine routes',()=>{
  const never=vi.fn(async()=>{throw new Error('Unexpected dependency call');}),pool={query:never,connect:never} as unknown as DatabasePool;
  const server=()=>createServer({readPool:pool,writePool:pool,platformAuthorization:{authorize:never},rockdevEvidence:{load:never},catalogMediaObjectImporter:{copy:never},projectionToken:'projection-token'});
  it('rejects unauthenticated and browser requests before any dependency is called',async()=>{
    const app=server();
    try{
      for(const route of routes)for(const headers of [{},{authorization:'Bearer incorrect'},{authorization:'Bearer projection-token',cookie:'session=browser'}]){
        const result=await app.inject({...route,headers,...(route.method==='POST'?{payload:{}}:{})});
        expect(result.statusCode).toBe(401);expect(result.json()).toEqual({error:'service_authentication_required'});expect(result.headers['cache-control']).toBe('no-store');
      }
      expect(never).not.toHaveBeenCalled();
    }finally{await app.close();}
  });
  it('validates bodies and queries at the boundary',async()=>{
    const app=server(),headers={authorization:'Bearer projection-token'};
    try{
      for(const request of [{method:'POST',url:'/v2/rockdev-projections',payload:{schemaVersion:1}},{method:'POST',url:'/v1/rockdev-projections/cutover',payload:{schemaVersion:1,contract:'rockdb.projection-cutover.v1'}},
        {method:'GET',url:'/v1/rockdev-projections/status?sourceId=not-a-uuid'},{method:'GET',url:'/v1/rockdev-projections/status'}] as const){
        const result=await app.inject({...request,headers});expect(result.statusCode).toBe(400);expect(result.json().error).toBe('invalid_request');
      }
      expect(never).not.toHaveBeenCalled();
    }finally{await app.close();}
  });
});
