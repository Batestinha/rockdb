import {describe,it,expect,vi} from 'vitest';
import {createServer} from '../src/server.js';
import {ReviewedFactLedger} from '../src/reviewed-fact-ledger.js';
describe('machine source import boundary',()=>{
 it('requires its dedicated service token, excludes cookies/private/own projections and bounds pages',async()=>{
  const never=vi.fn(async()=>{throw Error('Unexpected dependency call');}),pool={query:never,connect:never} as never;
  const feed=vi.spyOn(ReviewedFactLedger.prototype,'feed').mockResolvedValue({schemaVersion:1,contract:'catalog.spatial-facts.v1',through:0,nextAfter:0,hasMore:false,items:[]});
  const server=createServer({readPool:pool,writePool:pool,projectionToken:'fixture-token',platformAuthorization:{authorize:never},rockdevEvidence:{load:never},catalogMediaObjectImporter:{copy:never}});
  try{
   for(const headers of [{},{authorization:'Bearer wrong'},{authorization:'Bearer fixture-token',cookie:'session=x'}])expect((await server.inject({url:'/v1/rockdev-projections/source-facts',headers})).statusCode).toBe(401);
   const response=await server.inject({url:'/v1/rockdev-projections/source-facts?after=2&through=9&limit=25',headers:{authorization:'Bearer fixture-token'}});
   expect(response.statusCode).toBe(200);expect(response.headers['cache-control']).toBe('no-store');
   expect(feed).toHaveBeenCalledWith({after:2,through:9,limit:25,sourceSystem:'CLIMBING_INGEST'},['PUBLIC','MEMBERS']);
   expect((await server.inject({url:'/v1/rockdev-projections/source-facts?limit=26',headers:{authorization:'Bearer fixture-token'}})).statusCode).toBe(400);
   expect(never).not.toHaveBeenCalled();
  }finally{await server.close();feed.mockRestore();}
 });
});
