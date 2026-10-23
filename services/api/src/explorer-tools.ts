import {z} from 'zod';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import {ExplorerParkingsSchema,ExplorerTrailsSchema,ExplorerTrailsQuerySchema,GeographicOfflineRequestSchema,GeographicOfflineRegionSchema,ExplorerToolCapabilitiesSchema,ExplorerGeographicQuerySchema,ExplorerGeographicResultSchema,ExplorerRouteRequestSchema,
  LnegContextResponseSchema,CoordinateContextRequestSchema,IcnfIdentifyRequestSchema,IcnfIdentifyResponseSchema,LandContextResponseSchema,CadastralContextSchema} from '@topomare/rockdb-contracts';
import type {ExplorerProvider} from './explorer-provider.js';
/** Catalog permission is checked before forwarding to the machine-only geographic provider. */
export function registerExplorerTools(server:FastifyInstance,provider:Pick<ExplorerProvider,'tool'|'navigationDatasets'|'navigationAsset'>,authorize:(request:FastifyRequest)=>Promise<unknown>){
  server.get('/v1/explorer/tools',async(request,reply)=>{await authorize(request);return reply.header('cache-control','private, no-store').send(ExplorerToolCapabilitiesSchema.parse(await provider.tool('capabilities')));});
  server.get('/v1/explorer/trails',async(request,reply)=>{await authorize(request);const query=ExplorerTrailsQuerySchema.parse(request.query),params=new URLSearchParams();
    for(const [key,value] of Object.entries(query))if(value!==undefined)params.set(key,String(value));
    return reply.header('cache-control','private, no-store').send(ExplorerTrailsSchema.parse(await provider.tool('trails?'+params)));});
  server.get('/v1/explorer/parkings',async(request,reply)=>{await authorize(request);const query=ExplorerTrailsQuerySchema.parse(request.query),params=new URLSearchParams();
    for(const [key,value] of Object.entries(query))if(value!==undefined)params.set(key,String(value));
    return reply.header('cache-control','private, no-store').send(ExplorerParkingsSchema.parse(await provider.tool('parkings?'+params)));});
  server.get('/v1/explorer/search',async(request,reply)=>{
    await authorize(request);const q=ExplorerGeographicQuerySchema.parse(request.query),params=new URLSearchParams();
    for(const [key,value] of Object.entries(q))if(value!==undefined)params.set(key,String(value));
    return reply.header('cache-control','private, no-store').send(ExplorerGeographicResultSchema.parse(await provider.tool('search?'+params)));
  });
  server.get('/v1/explorer/search-region',async(request,reply)=>{
    await authorize(request);const bounds=GeographicOfflineRequestSchema.parse(request.query),q=new URLSearchParams(Object.entries(bounds).map(([k,v])=>[k,String(v)] as [string,string]));
    return reply.header('cache-control','private, no-store').send(GeographicOfflineRegionSchema.parse(await provider.tool('search-region?'+q)));
  });
  server.get('/v1/explorer/navigation',async(request,reply)=>{await authorize(request);return reply.header('cache-control','private, no-store').send(await provider.navigationDatasets());});
  server.get('/v1/explorer/navigation/:sha/:index',async(request,reply)=>{
    await authorize(request);const {sha,index}=z.object({sha:z.string().regex(/^[a-f0-9]{64}$/u),index:z.coerce.number().int().min(0).max(8191)}).strict().parse(request.params);
    const asset=await provider.navigationAsset(sha,index);return reply.header('cache-control','private, no-store').header('x-content-sha256',asset.sha).type('application/octet-stream').send(asset.bytes);
  });
  server.post('/v1/explorer/route',{bodyLimit:4096},async(request,reply)=>{
    await authorize(request);const body=ExplorerRouteRequestSchema.parse(request.body);
    const value=await provider.tool('route',body);
    // Valhalla is validated by its owning provider; retain the full bounded route for Ferrostar.
    z.object({code:z.literal('Ok'),routes:z.array(z.object({geometry:z.string().max(2*1024**2),distance:z.number().nonnegative(),duration:z.number().nonnegative(),legs:z.array(z.unknown()).max(1024)}).passthrough()).min(1).max(4)}).passthrough().parse(value);
    return reply.header('cache-control','private, no-store').send(value);
  });
  server.post('/v1/explorer/inspect/:section',{bodyLimit:8192},async(request,reply)=>{
    await authorize(request);const section=z.enum(['icnf','classification','ownership','cadastral','geology']).parse((request.params as {section:string}).section);
    const body=section==='icnf'?IcnfIdentifyRequestSchema.parse(request.body):CoordinateContextRequestSchema.parse(request.body),value=await provider.tool('inspect/'+section,body);
    const result=section==='icnf'?IcnfIdentifyResponseSchema.parse(value):section==='cadastral'?CadastralContextSchema.parse(value):
      section==='classification'||section==='ownership'?LandContextResponseSchema.parse(value):LnegContextResponseSchema.parse(value);
    return reply.header('cache-control','private, no-store').send(result);
  });
}
