import {rm} from 'node:fs/promises';
import {join} from 'node:path';
import {CommunityStore} from './community-store.js';
import {TranscodeError,transcode} from './video-transcode.js';

/**
 * Community video worker. Runs as its own container from the media image with
 * the same media volume; processes one upload at a time. It needs no network
 * or database access: state lives in the upload directory and the API reads it
 * back through the media service.
 */
export async function processNext(store:CommunityStore,options:{threads?:number;log?:(m:string,d?:unknown)=>void}={}){
  const job=await store.claim();if(!job)return false;
  const dir=store.dir(job.id),videoOut=join(dir,'out.mp4'),posterOut=join(dir,'poster.jpg');
  try{
    const meta=await transcode(job.source,videoOut,posterOut,{threads:options.threads??2});
    const video=await store.adopt(videoOut),poster=await store.adopt(posterOut);
    await store.finish(job.id,{state:'READY',video:{...video,...meta},poster});
    options.log?.('community video ready',{id:job.id,bytes:video.byteSize,durationMs:meta.durationMs});
  }catch(e){
    const error=e instanceof TranscodeError?e.message:'Processing failed';
    await rm(videoOut,{force:true});await rm(posterOut,{force:true});
    await store.finish(job.id,{state:'FAILED',error:error.slice(0,300)});
    options.log?.('community video failed',{id:job.id,error:e instanceof Error?e.message:String(e)});
  }
  return true;
}

async function main(){
  const root=process.env.ROCKDB_MEDIA_DATA_ROOT;if(!root)throw new Error('ROCKDB_MEDIA_DATA_ROOT is required');
  const threads=Number(process.env.ROCKDB_VIDEO_WORKER_THREADS??'2');
  const store=new CommunityStore(root);await store.initialize();
  const log=(m:string,d?:unknown)=>process.stdout.write(JSON.stringify({time:new Date().toISOString(),msg:m,...(d as object)})+'\n');
  let stopping=false,lastSweep=0;
  process.once('SIGTERM',()=>{stopping=true;});process.once('SIGINT',()=>{stopping=true;});
  log('community video worker started',{threads});
  while(!stopping){
    if(Date.now()-lastSweep>3600_000){await store.sweep().catch(e=>log('sweep failed',{error:String(e)}));lastSweep=Date.now();}
    const worked=await processNext(store,{threads,log}).catch(e=>{log('worker error',{error:String(e)});return false;});
    if(!worked)await new Promise(r=>setTimeout(r,5000));
  }
}
if(import.meta.url===`file://${process.argv[1]}`)await main();
