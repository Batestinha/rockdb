import {VIDEO_CHUNK_BYTES,VIDEO_MAX_DURATION_SECONDS} from '@topomare/rockdb-contracts';
import {CatalogRequestError} from './catalog-request.js';

export const VIDEO_MAX_BYTES=1024**3;
export const VIDEOS_PER_ENTRY=6;

export type ChunkPart={index:number;start:number;end:number};
/** Every chunk is exactly `chunkBytes` except the last, matching the API's size check. */
export function chunkPlan(byteSize:number,chunkBytes=VIDEO_CHUNK_BYTES):ChunkPart[]{
  if(!Number.isInteger(byteSize)||byteSize<1)throw new Error('Video file is empty');
  if(!Number.isInteger(chunkBytes)||chunkBytes<1)throw new Error('Invalid chunk size');
  const count=Math.ceil(byteSize/chunkBytes);
  return Array.from({length:count},(_,index)=>({index,start:index*chunkBytes,end:Math.min(byteSize,(index+1)*chunkBytes)}));
}

/** Rejected before upload, so a person learns at once rather than after sending a gigabyte. */
export function videoFileProblem(file:{size:number;type:string},durationSeconds:number|null):string|null{
  if(!/^video\/[a-z0-9.+-]{1,60}$/u.test(file.type))return 'Choose a video file.';
  if(file.size<1)return 'This video file is empty.';
  if(file.size>VIDEO_MAX_BYTES)return 'Videos can be at most 1 GB.';
  if(durationSeconds!==null&&durationSeconds>VIDEO_MAX_DURATION_SECONDS)return 'Videos can be at most 3 minutes long.';
  return null;
}

export function retryableUploadError(error:unknown){
  if(error instanceof DOMException&&error.name==='AbortError')return false;
  if(!(error instanceof CatalogRequestError))return true;
  return error.status>=500||[408,425,429].includes(error.status);
}
const sleepFor=(ms:number,signal?:AbortSignal)=>new Promise<void>((resolve,reject)=>{
  if(signal?.aborted){reject(signal.reason);return;}
  const timer=setTimeout(()=>{signal?.removeEventListener('abort',stop);resolve();},ms);
  const stop=()=>{clearTimeout(timer);reject(signal!.reason);};
  signal?.addEventListener('abort',stop,{once:true});
});
export type RetryOptions={attempts?:number;baseMs?:number;maxMs?:number;signal?:AbortSignal|undefined;sleep?:(ms:number,signal?:AbortSignal)=>Promise<void>;retryable?:(error:unknown)=>boolean;onRetry?:(attempt:number,error:unknown)=>void};
/** Exponential backoff for idempotent requests (chunk PUTs, complete). */
export async function withRetry<T>(work:()=>Promise<T>,options:RetryOptions={}):Promise<T>{
  const attempts=options.attempts??6,base=options.baseMs??1000,max=options.maxMs??30_000,sleep=options.sleep??sleepFor;
  for(let attempt=1;;attempt++){
    options.signal?.throwIfAborted();
    try{return await work();}
    catch(error){
      if(attempt>=attempts||!(options.retryable??retryableUploadError)(error)||options.signal?.aborted)throw error;
      options.onRetry?.(attempt,error);
      await sleep(Math.min(max,base*2**(attempt-1)),options.signal);
    }
  }
}

export interface UploadApi{
  createUpload(entryId:string,body:{id:string;byteSize:number;mimeType:string;visibility:'PRIVATE'|'MEMBERS'|'PUBLIC';featurable:boolean}):Promise<{id:string;state:string;chunkBytes:number;chunkCount:number}>;
  putChunk(videoId:string,index:number,bytes:Blob,signal?:AbortSignal):Promise<void>;
  completeUpload(videoId:string):Promise<{state:string}>;
}
export type UploadRequest={videoId:string;entryId:string;file:Blob&{type:string;size:number};visibility:'PRIVATE'|'MEMBERS'|'PUBLIC';featurable:boolean};
/**
 * Creates (or resumes, with the same client video ID) an upload, sends its
 * chunks in order and completes it. The server then transcodes; callers poll
 * the video until READY or FAILED.
 */
export async function uploadVideo(api:UploadApi,request:UploadRequest,options:{onProgress?:(fraction:number)=>void;signal?:AbortSignal;retry?:RetryOptions}={}){
  const retry={...options.retry,signal:options.signal};
  // 429 on create is the per-account concurrent-upload limit, not congestion: report it at once.
  const view=await withRetry(()=>api.createUpload(request.entryId,{id:request.videoId,byteSize:request.file.size,mimeType:request.file.type,visibility:request.visibility,featurable:request.featurable}),
    {...retry,retryable:error=>retryableUploadError(error)&&!(error instanceof CatalogRequestError&&error.status===429)});
  if(view.state!=='UPLOADING')return view; // already completed by an earlier attempt
  const parts=chunkPlan(request.file.size,view.chunkBytes);
  if(parts.length!==view.chunkCount)throw new Error('The server expects a different number of upload parts');
  let sent=0;options.onProgress?.(0);
  for(const part of parts){
    await withRetry(()=>api.putChunk(view.id,part.index,request.file.slice(part.start,part.end),options.signal),retry);
    sent+=part.end-part.start;options.onProgress?.(sent/request.file.size);
  }
  return withRetry(()=>api.completeUpload(view.id),retry);
}

/** Reads duration from a hidden video element; null when the browser cannot tell (the server still enforces the limit). */
export function probeVideoDuration(file:Blob,timeoutMs=15_000):Promise<number|null>{
  return new Promise(resolve=>{
    const video=document.createElement('video'),url=URL.createObjectURL(file);
    const done=(value:number|null)=>{clearTimeout(timer);video.removeAttribute('src');video.load();URL.revokeObjectURL(url);resolve(value);};
    const timer=setTimeout(()=>done(null),timeoutMs);
    video.preload='metadata';video.muted=true;
    video.onloadedmetadata=()=>done(Number.isFinite(video.duration)?video.duration:null);
    video.onerror=()=>done(null);
    video.src=url;
  });
}
