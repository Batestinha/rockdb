import {createHash,randomUUID} from 'node:crypto';
import {constants,createReadStream} from 'node:fs';
import {link,mkdir,open,readFile,readdir,rename,rm,stat,statfs,unlink,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {z} from 'zod';

/**
 * Community video storage. Uploads are staged per upload ID; only processed
 * outputs (re-encoded, metadata stripped) enter the content-addressed area.
 * Original uploads are deleted after processing and never served.
 *
 * <root>/community/uploads/<id>/chunks/<n>   received chunks
 * <root>/community/uploads/<id>/source        assembled original (worker input)
 * <root>/community/uploads/<id>/queued|processing|result.json
 * <root>/community/objects/<sha256>          served outputs
 */
export const CHUNK_BYTES=8*1024*1024;
export const MAX_UPLOAD_BYTES=1024**3;
export const MIN_FREE_BYTES=10*1024**3;
const Id=z.string().uuid(),Hash=z.string().regex(/^[a-f0-9]{64}$/u);

export const ResultSchema=z.discriminatedUnion('state',[
  z.object({state:z.literal('READY'),video:z.object({sha256:Hash,byteSize:z.number().int().positive(),width:z.number().int().positive(),height:z.number().int().positive(),durationMs:z.number().int().positive()}),
    poster:z.object({sha256:Hash,byteSize:z.number().int().positive()})}),
  z.object({state:z.literal('FAILED'),error:z.string().max(300)}),
]);
export type ProcessingResult=z.infer<typeof ResultSchema>;
const MetaSchema=z.object({chunkCount:z.number().int().positive(),byteSize:z.number().int().positive().max(MAX_UPLOAD_BYTES),attempts:z.number().int().nonnegative().default(0)});

export class CommunityStoreError extends Error{constructor(readonly statusCode:number,readonly code:string){super(code);}}

export class CommunityStore{
  readonly uploads:string;readonly objects:string;
  constructor(readonly dataRoot:string,private readonly minFreeBytes=MIN_FREE_BYTES){this.uploads=join(dataRoot,'community','uploads');this.objects=join(dataRoot,'community','objects');}
  async initialize(){await mkdir(this.uploads,{recursive:true,mode:0o700});await mkdir(this.objects,{recursive:true,mode:0o700});}
  dir(id:string){return join(this.uploads,Id.parse(id));}
  private async exists(path:string){try{await stat(path);return true;}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return false;throw e;}}

  async assertSpace(extra:number){
    const s=await statfs(this.dataRoot);
    if(Number(s.bavail)*Number(s.bsize)-extra<this.minFreeBytes)throw new CommunityStoreError(507,'community_media_storage_full');
  }
  async putChunk(id:string,index:number,bytes:Buffer){
    if(!Number.isInteger(index)||index<0||index>1000)throw new CommunityStoreError(400,'chunk_out_of_range');
    if(!bytes.length||bytes.length>CHUNK_BYTES)throw new CommunityStoreError(400,'chunk_size_invalid');
    const dir=this.dir(id);
    if(await this.exists(join(dir,'queued'))||await this.exists(join(dir,'result.json')))throw new CommunityStoreError(409,'upload_closed');
    await this.assertSpace(bytes.length);
    await mkdir(join(dir,'chunks'),{recursive:true,mode:0o700});
    const temporary=join(dir,'chunks',`${index}.${randomUUID()}.part`);
    const h=await open(temporary,'wx',0o600);try{await h.writeFile(bytes);await h.sync();}finally{await h.close();}
    await rename(temporary,join(dir,'chunks',String(index))); // Idempotent: a retried chunk replaces the same index.
  }
  async complete(id:string,input:unknown){
    const meta=MetaSchema.parse(input),dir=this.dir(id);
    if(await this.exists(join(dir,'queued'))||await this.exists(join(dir,'processing'))||await this.exists(join(dir,'result.json')))return;
    if(meta.chunkCount!==Math.ceil(meta.byteSize/CHUNK_BYTES))throw new CommunityStoreError(400,'chunk_count_mismatch');
    let total=0;
    for(let i=0;i<meta.chunkCount;i++){
      const s=await stat(join(dir,'chunks',String(i))).catch(()=>null);
      if(!s)throw new CommunityStoreError(409,`chunk_missing_${i}`);
      if(i<meta.chunkCount-1&&s.size!==CHUNK_BYTES)throw new CommunityStoreError(409,`chunk_size_mismatch_${i}`);
      total+=s.size;
    }
    if(total!==meta.byteSize)throw new CommunityStoreError(409,'upload_size_mismatch');
    await this.assertSpace(meta.byteSize);
    const temporary=join(dir,`source.${randomUUID()}.part`),out=await open(temporary,'wx',0o600);
    try{for(let i=0;i<meta.chunkCount;i++)await out.writeFile(await readFile(join(dir,'chunks',String(i))));await out.sync();}finally{await out.close();}
    await rename(temporary,join(dir,'source'));
    await rm(join(dir,'chunks'),{recursive:true,force:true});
    await writeFile(join(dir,'meta.json'),JSON.stringify(meta),{mode:0o600});
    await writeFile(join(dir,'queued'),'',{mode:0o600});
  }
  async status(id:string){
    const dir=this.dir(id);
    if(!await this.exists(dir))return null;
    if(await this.exists(join(dir,'result.json')))return ResultSchema.parse(JSON.parse(await readFile(join(dir,'result.json'),'utf8')));
    if(await this.exists(join(dir,'processing')))return {state:'PROCESSING' as const};
    if(await this.exists(join(dir,'queued')))return {state:'QUEUED' as const};
    const chunks=await readdir(join(dir,'chunks')).catch(()=>[] as string[]);
    return {state:'RECEIVING' as const,chunks:chunks.filter(n=>/^\d+$/u.test(n)).length};
  }
  async abort(id:string){await rm(this.dir(id),{recursive:true,force:true});}

  /** Worker: claim the oldest queued upload. A rename makes the claim exclusive. */
  async claim():Promise<{id:string;source:string;meta:z.infer<typeof MetaSchema>}|null>{
    const ids=await readdir(this.uploads).catch(()=>[] as string[]);
    const queued:{id:string;at:number}[]=[];
    for(const id of ids){if(!Id.safeParse(id).success)continue;
      const s=await stat(join(this.uploads,id,'queued')).catch(()=>null);if(s)queued.push({id,at:s.mtimeMs});
      // A worker that died mid-transcode leaves a stale claim; requeue it once.
      const p=await stat(join(this.uploads,id,'processing')).catch(()=>null);
      if(p&&Date.now()-p.mtimeMs>45*60_000)await rename(join(this.uploads,id,'processing'),join(this.uploads,id,'queued')).catch(()=>undefined);
    }
    for(const {id} of queued.sort((a,b)=>a.at-b.at)){
      try{await rename(join(this.uploads,id,'queued'),join(this.uploads,id,'processing'));}catch{continue;}
      const meta=MetaSchema.parse(JSON.parse(await readFile(join(this.uploads,id,'meta.json'),'utf8')));
      meta.attempts++;await writeFile(join(this.uploads,id,'meta.json'),JSON.stringify(meta),{mode:0o600});
      if(meta.attempts>2){await this.finish(id,{state:'FAILED',error:'Processing failed repeatedly'});continue;}
      return {id,source:join(this.uploads,id,'source'),meta};
    }
    return null;
  }
  /** Moves a processed output into the content-addressed area; returns its hash and size. */
  async adopt(path:string){
    const hash=createHash('sha256');
    await new Promise<void>((resolve,reject)=>createReadStream(path).on('data',c=>hash.update(c)).on('end',resolve).on('error',reject));
    const sha=hash.digest('hex'),target=join(this.objects,sha),size=(await stat(path)).size;
    try{await link(path,target);}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}
    await unlink(path).catch(()=>undefined);
    return {sha256:sha,byteSize:size};
  }
  async finish(id:string,result:ProcessingResult){
    const dir=this.dir(id);
    await writeFile(join(dir,'result.json'),JSON.stringify(ResultSchema.parse(result)),{mode:0o600});
    // The original is never retained or served: only re-encoded, metadata-free outputs remain.
    await rm(join(dir,'source'),{force:true});await rm(join(dir,'processing'),{force:true});await rm(join(dir,'queued'),{force:true});
  }
  async openObject(sha:string){
    const path=join(this.objects,Hash.parse(sha));
    const h=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW).catch(e=>{if(e.code==='ENOENT')throw new CommunityStoreError(404,'community_media_missing');throw e;});
    const s=await h.stat();await h.close();
    if(!s.isFile())throw new CommunityStoreError(404,'community_media_missing');
    return {path,size:s.size};
  }
  async removeObject(sha:string){await unlink(join(this.objects,Hash.parse(sha))).catch(e=>{if(e.code!=='ENOENT')throw e;});}
  /** Upload directories with a result older than seven days are no longer needed. */
  async sweep(){
    for(const id of await readdir(this.uploads).catch(()=>[] as string[])){
      if(!Id.safeParse(id).success)continue;
      const r=await stat(join(this.uploads,id,'result.json')).catch(()=>null),d=await stat(join(this.uploads,id)).catch(()=>null);
      if((r&&Date.now()-r.mtimeMs>7*86_400_000)||(!r&&d&&Date.now()-d.mtimeMs>3*86_400_000&&!await this.exists(join(this.uploads,id,'queued'))&&!await this.exists(join(this.uploads,id,'processing'))))
        await rm(join(this.uploads,id),{recursive:true,force:true});
    }
  }
}

/** Parses a single-range `bytes=` header against a known size. */
export function parseRange(header:string|undefined,size:number):{start:number;end:number}|null|'invalid'{
  if(!header)return null;
  const m=/^bytes=(\d*)-(\d*)$/u.exec(header);if(!m||(!m[1]&&!m[2]))return 'invalid';
  let start:number,end:number;
  if(!m[1]){const suffix=Number(m[2]);if(suffix===0)return 'invalid';start=Math.max(0,size-suffix);end=size-1;}
  else{start=Number(m[1]);end=m[2]?Math.min(Number(m[2]),size-1):size-1;}
  if(start>end||start>=size)return 'invalid';
  return {start,end};
}
