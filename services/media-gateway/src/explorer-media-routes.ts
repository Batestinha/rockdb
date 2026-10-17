import {createHash,randomUUID,timingSafeEqual} from 'node:crypto';
import {constants} from 'node:fs';
import {link,mkdir,open,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {z} from 'zod';
import type {FastifyInstance,FastifyRequest,FastifyReply} from 'fastify';
import type {MediaGatewayConfig} from './config.js';
import {GatewayHttpError} from './http-error.js';
const Hash=z.string().regex(/^[a-f0-9]{64}$/u),maximum=64*1024*1024;
export async function registerExplorerMediaRoutes(server:FastifyInstance,config:Pick<MediaGatewayConfig,'dataRoot'|'catalogCopyToken'>){
  const root=join(config.dataRoot,'explorer-objects');await mkdir(root,{recursive:true,mode:0o700});
  let inFlight=0;
  const auth=async(request:FastifyRequest,reply:FastifyReply)=>{const actual=Buffer.from(request.headers.authorization??''),expected=Buffer.from(`Bearer ${config.catalogCopyToken}`);
    if(request.headers.cookie||actual.length!==expected.length||!timingSafeEqual(actual,expected))throw new GatewayHttpError(401,'explorer_media_authentication_required');
    if(inFlight>=2)throw new GatewayHttpError(429,'explorer_media_busy');inFlight++;let released=false;const release=()=>{if(!released){released=true;inFlight--;}};reply.raw.once('finish',release).once('close',release);};
  const read=async(sha:string)=>{const h=await open(join(root,sha),constants.O_RDONLY|constants.O_NOFOLLOW);try{const s=await h.stat();
    if(!s.isFile()||s.size>maximum)throw new Error('invalid_explorer_media');const bytes=await h.readFile();
    if(createHash('sha256').update(bytes).digest('hex')!==sha)throw new Error('explorer_media_integrity');return bytes;
  }finally{await h.close();}};
  server.put('/v1/explorer-media/:sha256',{onRequest:auth,bodyLimit:maximum},async request=>{
    const sha=Hash.parse((request.params as {sha256:string}).sha256),bytes=request.body;
    if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>maximum||createHash('sha256').update(bytes).digest('hex')!==sha)throw new GatewayHttpError(400,'explorer_media_hash_mismatch');
    const temporary=join(root,`${sha}.${randomUUID()}.part`);const h=await open(temporary,'wx',0o400);
    try{try{await h.writeFile(bytes);await h.sync();}finally{await h.close();}
      try{await link(temporary,join(root,sha));}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;await read(sha);}
    }finally{await unlink(temporary).catch(error=>{if(error.code!=='ENOENT')throw error;});}
    return {sha256:sha,byteSize:bytes.length};
  });
  server.get('/v1/explorer-media/:sha256',{onRequest:auth},async(request,reply)=>{
    const sha=Hash.parse((request.params as {sha256:string}).sha256);
    try{const bytes=await read(sha);return reply.type('application/octet-stream').header('content-length',bytes.length).header('x-content-sha256',sha).send(bytes);}
    catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return reply.code(404).send({error:'explorer_media_pending'});throw error;}
  });
}
