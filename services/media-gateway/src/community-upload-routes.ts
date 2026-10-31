import {timingSafeEqual} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {z} from 'zod';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import type {MediaGatewayConfig} from './config.js';
import {GatewayHttpError} from './http-error.js';
import {CHUNK_BYTES,CommunityStore,CommunityStoreError,parseRange} from './community-store.js';

/** API-only boundary (catalog copy credential); browsers reach these bytes through the API's authorization. */
export async function registerCommunityUploadRoutes(server:FastifyInstance,config:Pick<MediaGatewayConfig,'dataRoot'|'catalogCopyToken'>,store=new CommunityStore(config.dataRoot)){
  await store.initialize();
  const auth=async(request:FastifyRequest)=>{const actual=Buffer.from(request.headers.authorization??''),expected=Buffer.from(`Bearer ${config.catalogCopyToken}`);
    if(request.headers.cookie||actual.length!==expected.length||!timingSafeEqual(actual,expected))throw new GatewayHttpError(401,'community_media_authentication_required');};
  const id=(r:FastifyRequest)=>z.object({id:z.string().uuid()}).passthrough().parse(r.params).id;
  const wrap=async<T>(work:()=>Promise<T>)=>{try{return await work();}catch(e){if(e instanceof CommunityStoreError)throw new GatewayHttpError(e.statusCode,e.code);throw e;}};

  server.put('/v1/community-uploads/:id/chunks/:index',{onRequest:auth,bodyLimit:CHUNK_BYTES},async request=>{
    const index=z.coerce.number().int().min(0).max(1000).parse((request.params as {index:string}).index);
    if(!Buffer.isBuffer(request.body))throw new GatewayHttpError(415,'octet_stream_required');
    await wrap(()=>store.putChunk(id(request),index,request.body as Buffer));return {received:index};
  });
  server.post('/v1/community-uploads/:id/complete',{onRequest:auth},async request=>{await wrap(()=>store.complete(id(request),request.body));return {queued:true};});
  server.get('/v1/community-uploads/:id',{onRequest:auth},async(request,reply)=>{const s=await wrap(()=>store.status(id(request)));if(!s)return reply.code(404).send({error:'upload_missing'});return s;});
  server.delete('/v1/community-uploads/:id',{onRequest:auth},async request=>{await store.abort(id(request));return {aborted:true};});

  server.get('/v1/community-media/:sha256',{onRequest:auth},async(request,reply)=>{
    const sha=z.string().regex(/^[a-f0-9]{64}$/u).parse((request.params as {sha256:string}).sha256);
    const object=await wrap(()=>store.openObject(sha)),range=parseRange(request.headers.range,object.size);
    if(range==='invalid')return reply.code(416).header('content-range',`bytes */${object.size}`).send({error:'range_not_satisfiable'});
    reply.header('accept-ranges','bytes').header('x-content-sha256',sha).type('application/octet-stream');
    if(!range)return reply.header('content-length',object.size).send(createReadStream(object.path));
    return reply.code(206).header('content-range',`bytes ${range.start}-${range.end}/${object.size}`).header('content-length',range.end-range.start+1)
      .send(createReadStream(object.path,{start:range.start,end:range.end}));
  });
  server.delete('/v1/community-media/:sha256',{onRequest:auth},async request=>{
    await store.removeObject(z.string().regex(/^[a-f0-9]{64}$/u).parse((request.params as {sha256:string}).sha256));return {removed:true};
  });
  return store;
}
