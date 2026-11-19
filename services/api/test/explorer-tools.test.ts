import Fastify from 'fastify';
import {describe,it,expect,vi} from 'vitest';
import {z} from 'zod';
import {registerExplorerTools} from '../src/explorer-tools.js';
describe('catalog geographic tool boundary',()=>{
 it('authorizes before parsing or forwarding every tool and immutable download',async()=>{
  const server=Fastify(),tool=vi.fn(),navigationDatasets=vi.fn(),navigationAsset=vi.fn(),authorize=vi.fn(async()=>{throw Object.assign(Error('denied'),{statusCode:403});});
  registerExplorerTools(server,{tool,navigationDatasets,navigationAsset},authorize);
  try{
   for(const [method,url] of [['GET','tools'],['GET','trails'],['GET','search?q=beach'],['GET','search-region'],['GET','navigation'],['GET','navigation/bad/0'],['POST','route'],['POST','inspect/icnf']] as const)
    expect((await server.inject({method,url:'/v1/explorer/'+url,...(method==='POST'?{payload:{}}:{})})).statusCode).toBe(403);
   expect(authorize).toHaveBeenCalledTimes(8);expect(tool).not.toHaveBeenCalled();expect(navigationDatasets).not.toHaveBeenCalled();expect(navigationAsset).not.toHaveBeenCalled();
  }finally{await server.close();}
 });
 it('allows only bounded geographic inputs and validates producer responses',async()=>{
  const server=Fastify(),tool=vi.fn().mockResolvedValue({state:'READY',entries:[],nextCursor:null,snapshot:null,message:null,coverage:'PORTUGAL'});
  server.setErrorHandler((e,_r,reply)=>reply.code(e instanceof z.ZodError?400:e.statusCode??500).send({error:'rejected'}));
  registerExplorerTools(server,{tool,navigationDatasets:vi.fn(),navigationAsset:vi.fn()},async()=>({}));
  try{
   const ok=await server.inject({url:'/v1/explorer/search?q=beach&limit=10'});expect(ok.statusCode).toBe(200);expect(ok.headers['cache-control']).toBe('private, no-store');
   expect(tool).toHaveBeenCalledWith('search?q=beach&limit=10');tool.mockClear();
   for(const q of ['q=x&scope=ROCKDEV','q=x&limit=101','q=x&longitude=1','q='+('a'.repeat(241))])expect((await server.inject({url:'/v1/explorer/search?'+q})).statusCode).toBe(400);
   expect((await server.inject({method:'POST',url:'/v1/explorer/inspect/private',payload:{coordinate:[-9,38]}})).statusCode).toBe(400);expect(tool).not.toHaveBeenCalled();
   tool.mockResolvedValue({state:'READY',entries:[{origin:'ROCKDEV',place:{name:'private'}}],nextCursor:null,snapshot:null,message:null,coverage:'PORTUGAL'});
   expect((await server.inject({url:'/v1/explorer/search?q=x'})).statusCode).toBe(400);
  }finally{await server.close();}
 });
});

it('bounds access feeds and rejects private producer fields',async()=>{
 const server=Fastify(),tool=vi.fn();
 server.setErrorHandler((e,_r,reply)=>reply.code(e instanceof z.ZodError?400:e.statusCode??500).send({error:'rejected'}));
 registerExplorerTools(server,{tool,navigationDatasets:vi.fn(),navigationAsset:vi.fn()},async()=>({}));
 try{
  for(const kind of ['trails']){
   tool.mockResolvedValue({schemaVersion:1,contract:'topomare.explorer-'+kind+'.v1',records:[],nextCursor:null});
   expect((await server.inject({url:'/v1/explorer/'+kind+'?bbox=-10,37,-8,39&limit=100'})).statusCode).toBe(200);
   tool.mockClear();
   for(const query of ['bbox=-8,37,-10,39','limit=201','scope=private'])expect((await server.inject({url:'/v1/explorer/'+kind+'?'+query})).statusCode).toBe(400);
   expect(tool).not.toHaveBeenCalled();
   tool.mockResolvedValue({schemaVersion:1,contract:'topomare.explorer-'+kind+'.v1',records:[],nextCursor:null,workingPlaceIds:['private']});
   expect((await server.inject({url:'/v1/explorer/'+kind})).statusCode).toBe(400);
  }
  // Parkings are owner PARKING records in explorer items and offline snapshots, never a Rockdev table feed.
  expect((await server.inject({url:'/v1/explorer/parkings?bbox=-10,37,-8,39'})).statusCode).toBe(404);
  expect(tool).not.toHaveBeenCalledWith(expect.stringMatching(/^parkings/u));
 }finally{await server.close();}
});
