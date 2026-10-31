import {GuidebookService} from './guidebook-service.js';
import type {ExplorerProvider} from './explorer-provider.js';
import {z} from 'zod';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import type {CatalogAuthorization} from './platform-authorization-provider.js';
import {CollectionService} from './collection-service.js';
const id=(r:FastifyRequest)=>z.object({id:z.string().uuid()}).passthrough().parse(r.params).id;
export function registerCollectionRoutes(server:FastifyInstance,service:CollectionService,authorize:(r:FastifyRequest)=>Promise<CatalogAuthorization>,provider?:ExplorerProvider){
 const guidebooks=new GuidebookService(service,provider);
 const auth=async(r:FastifyRequest,reply:{header:(k:string,v:string)=>unknown})=>{reply.header('cache-control','private, no-store');return authorize(r);};
 server.get('/v1/collections',async(r,p)=>service.list(await auth(r,p)));
 server.post('/v1/collections',async(r,p)=>service.save(r.body,await auth(r,p)));
 server.put('/v1/collections/:id',async(r,p)=>{const a=await auth(r,p),body=z.object({definition:z.unknown(),version:z.number().int().positive()}).strict().parse(r.body);return service.save(body.definition,a,id(r),body.version);});
 server.delete('/v1/collections/:id',async(r,p)=>service.remove(id(r),await auth(r,p)));
 server.get('/v1/collections/:id/editions',async(r,p)=>service.editions(id(r),await auth(r,p)));
 server.post('/v1/collections/:id/editions',async(r,p)=>{const a=await auth(r,p);p.code(202);return service.freeze(id(r),a);});
 server.get('/v1/collection-editions/:id',async(r,p)=>service.getEdition(id(r),await auth(r,p)));
 server.delete('/v1/collection-editions/:id',async(r,p)=>service.cancel(id(r),await auth(r,p),true));
 server.post('/v1/collection-editions/:id/cancel',async(r,p)=>service.cancel(id(r),await auth(r,p)));
 server.get('/v1/collection-editions/:id/chunks/:ordinal',async(r,p)=>{const a=await auth(r,p),ordinal=z.coerce.number().int().min(0).max(100000).parse((r.params as {ordinal:string}).ordinal),chunk=await service.chunk(id(r),ordinal,a);return p.header('x-content-sha256',chunk.sha256).type('application/json').send(chunk.bytes);});
 server.get('/v1/collection-editions/:id/media/:sha256',async(r,p)=>{const a=await auth(r,p),hash=z.string().regex(/^[a-f0-9]{64}$/u).parse((r.params as {sha256:string}).sha256),m=await service.asset(id(r),hash,a);return p.header('x-content-sha256',hash).type(m.type).send(m.bytes);});
 server.get('/v1/collection-editions/:id/guidebooks',async(r,p)=>guidebooks.list(id(r),await auth(r,p)));
 server.post('/v1/collection-editions/:id/guidebooks',async(r,p)=>{const a=await auth(r,p);p.code(202);return guidebooks.create(id(r),r.body,a);});
 server.post('/v1/guidebooks/:id/cancel',async(r,p)=>guidebooks.cancel(id(r),await auth(r,p)));
 server.delete('/v1/guidebooks/:id',async(r,p)=>guidebooks.cancel(id(r),await auth(r,p),true));
 server.get('/v1/guidebooks/:id/files/:format',async(r,p)=>{const a=await auth(r,p),format=z.enum(['A4','A5']).parse((r.params as {format:string}).format),f=await guidebooks.file(id(r),format,a);return p.header('x-content-sha256',f.sha256).header('content-disposition',`attachment; filename="RockDB-${id(r)}-${format}.pdf"`).type('application/pdf').send(f.bytes);});

}
