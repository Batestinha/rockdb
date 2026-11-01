import {z} from 'zod';
import {Readable} from 'node:stream';

/** Private media-service boundary for community video uploads and playback. */
export const CommunityUploadStatusSchema=z.discriminatedUnion('state',[
  z.object({state:z.literal('RECEIVING'),chunks:z.number().int().nonnegative()}),
  z.object({state:z.literal('QUEUED')}),
  z.object({state:z.literal('PROCESSING')}),
  z.object({state:z.literal('READY'),video:z.object({sha256:z.string().regex(/^[a-f0-9]{64}$/u),byteSize:z.number().int().positive(),
    width:z.number().int().positive(),height:z.number().int().positive(),durationMs:z.number().int().positive()}),
    poster:z.object({sha256:z.string().regex(/^[a-f0-9]{64}$/u),byteSize:z.number().int().positive()})}),
  z.object({state:z.literal('FAILED'),error:z.string().max(300)}),
  z.object({state:z.literal('MISSING')}),
]);
export type CommunityUploadStatus=z.infer<typeof CommunityUploadStatusSchema>;

export interface CommunityMediaClient{
  putChunk(uploadId:string,index:number,bytes:Buffer):Promise<void>;
  complete(uploadId:string,input:{chunkCount:number;byteSize:number}):Promise<void>;
  status(uploadId:string):Promise<CommunityUploadStatus>;
  abort(uploadId:string):Promise<void>;
  open(sha256:string,range?:string):Promise<{status:number;headers:Record<string,string>;body:Readable}>;
  remove(sha256:string):Promise<void>;
}

export class CommunityMediaError extends Error{constructor(readonly code:string,readonly statusCode=503){super(code);}}

export class HttpCommunityMediaClient implements CommunityMediaClient{
  constructor(private readonly origin:string,private readonly token:string,private readonly timeoutMs=30_000,private readonly fetcher:typeof fetch=fetch){}
  private async call(method:string,path:string,init:{body?:Buffer|string;headers?:Record<string,string>;timeoutMs?:number}={}){
    const response=await this.fetcher(new URL(path,this.origin),{method,redirect:'error',signal:AbortSignal.timeout(init.timeoutMs??this.timeoutMs),
      headers:{authorization:`Bearer ${this.token}`,...init.headers},...(init.body!==undefined?{body:typeof init.body==="string"?init.body:new Uint8Array(init.body)}:{})}).catch(()=>{throw new CommunityMediaError('community_media_unavailable');});
    return response;
  }
  private async expectOk(response:Response){
    if(response.ok)return;
    const body=await response.json().catch(()=>({})) as {error?:string};
    throw new CommunityMediaError(body.error??'community_media_unavailable',response.status>=500?503:response.status===429?429:response.status===404?404:409);
  }
  async putChunk(uploadId:string,index:number,bytes:Buffer){await this.expectOk(await this.call('PUT',`/v1/community-uploads/${uploadId}/chunks/${index}`,{body:bytes,headers:{'content-type':'application/octet-stream'},timeoutMs:120_000}));}
  async complete(uploadId:string,input:{chunkCount:number;byteSize:number}){await this.expectOk(await this.call('POST',`/v1/community-uploads/${uploadId}/complete`,{body:JSON.stringify(input),headers:{'content-type':'application/json'},timeoutMs:120_000}));}
  async status(uploadId:string){const r=await this.call('GET',`/v1/community-uploads/${uploadId}`);if(r.status===404)return {state:'MISSING'} as const;await this.expectOk(r);return CommunityUploadStatusSchema.parse(await r.json());}
  async abort(uploadId:string){const r=await this.call('DELETE',`/v1/community-uploads/${uploadId}`);if(r.status!==404)await this.expectOk(r);}
  async open(sha256:string,range?:string){
    const r=await this.call('GET',`/v1/community-media/${sha256}`,{...(range?{headers:{range}}:{}),timeoutMs:15*60_000});
    if(r.status!==200&&r.status!==206)await this.expectOk(r.status===416?new Response(JSON.stringify({error:'range_not_satisfiable'}),{status:416}):r);
    if(r.status===416)throw new CommunityMediaError('range_not_satisfiable',416);
    const headers:Record<string,string>={};
    for(const name of ['content-type','content-length','content-range','accept-ranges','x-content-sha256'])if(r.headers.get(name))headers[name]=r.headers.get(name)!;
    return {status:r.status,headers,body:Readable.fromWeb(r.body as import('node:stream/web').ReadableStream)};
  }
  async remove(sha256:string){const r=await this.call('DELETE',`/v1/community-media/${sha256}`);if(r.status!==404)await this.expectOk(r);}
}
