import {ProjectionError} from './rockdev-projection-service.js';

export type ExplorerTile={bytes:Buffer;sha:string;complete:boolean;type:string};
type Value=ExplorerTile|null;
type Job={key:string;read:(signal:AbortSignal)=>Promise<Value>;controller:AbortController;
  promise:Promise<Value>;resolve:(value:Value)=>void;reject:(error:unknown)=>void;
  clients:number;started:boolean;timer:ReturnType<typeof setTimeout>};
// A layered desktop viewport can need over 64 unique tiles at once. Waiting
// jobs hold no tile bytes; upstream concurrency and buffer budgets stay fixed.
export const TILE_LIMITS={active:4,pending:128,clients:256,bytes:32*1024**2,entries:256,ttlMs:300000,queueMs:10000,readMs:20000};

/** Verified immutable provider bytes only. Authorization stays at the request
 * boundary, including cache hits. Errors and partial imagery are never retained. */
export class ExplorerTileCache {
  private readonly cache=new Map<string,{value:Value;expires:number}>();
  private readonly pending=new Map<string,Job>();
  private queue:Job[]=[];
  private active=0;
  private clients=0;
  private bytes=0;
  private hits=0;
  private reads=0;
  constructor(private readonly limits=TILE_LIMITS){}
  stats(){return {active:this.active,pending:this.pending.size,clients:this.clients,bytes:this.bytes,entries:this.cache.size,hits:this.hits,reads:this.reads};}
  async get(key:string,read:(signal:AbortSignal)=>Promise<Value>,signal?:AbortSignal):Promise<Value>{
    signal?.throwIfAborted();
    const cached=this.cache.get(key);
    if(cached){
      this.cache.delete(key);
      if(cached.expires>Date.now()){this.cache.set(key,cached);this.hits++;return cached.value;}
      this.bytes-=cached.value?.bytes.length??0;
    }
    if(this.clients>=this.limits.clients)throw new ProjectionError('map_tile_busy',429);
    let job=this.pending.get(key);
    if(!job){
      if(this.pending.size>=this.limits.pending)throw new ProjectionError('map_tile_busy',429);
      let resolve!:(value:Value)=>void,reject!:(error:unknown)=>void;
      const promise=new Promise<Value>((ok,fail)=>{resolve=ok;reject=fail;});
      // All subscribers may leave while a provider is cancelling its read.
      void promise.catch(()=>{});
      job={key,read,promise,resolve,reject,controller:new AbortController(),clients:0,started:false,
        timer:setTimeout(()=>{if(job&&!job.started)this.cancel(job,new ProjectionError('map_tile_busy',429));},this.limits.queueMs)};
      this.pending.set(key,job);this.queue.push(job);queueMicrotask(()=>this.pump());
    }
    const current=job;this.clients++;current.clients++;
    let abort:(()=>void)|undefined;
    try{return await (signal?Promise.race([current.promise,new Promise<never>((_resolve,reject)=>{
      abort=()=>reject(signal.reason);signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
    })]):current.promise);}
    finally{
      if(abort)signal?.removeEventListener('abort',abort);
      this.clients--;current.clients--;
      if(!current.clients&&this.pending.get(key)===current)this.cancel(current,new ProjectionError('map_tile_cancelled',503));
    }
  }
  private cancel(job:Job,error:unknown){
    job.controller.abort(error);
    if(!job.started){this.queue=this.queue.filter(item=>item!==job);this.pending.delete(job.key);clearTimeout(job.timer);job.reject(error);}
  }
  private pump(){
    while(this.active<this.limits.active&&this.queue.length){
      const job=this.queue.shift()!;job.started=true;clearTimeout(job.timer);this.active++;this.reads++;
      job.timer=setTimeout(()=>job.controller.abort(new ProjectionError('map_tile_timeout',503)),this.limits.readMs);
      void this.run(job);
    }
  }
  private async run(job:Job){
    try{
      const value=await job.read(job.controller.signal);job.controller.signal.throwIfAborted();
      const size=value?.bytes.length??0;
      if((value===null||value.complete)&&size<=this.limits.bytes){
        while(this.cache.size&&(this.bytes+size>this.limits.bytes||this.cache.size>=this.limits.entries)){
          const oldest=this.cache.keys().next().value!;this.bytes-=this.cache.get(oldest)!.value?.bytes.length??0;this.cache.delete(oldest);
        }
        this.cache.set(job.key,{value,expires:Date.now()+(value===null?30000:this.limits.ttlMs)});this.bytes+=size;
      }
      job.resolve(value);
    }catch(error){job.reject(job.controller.signal.aborted?job.controller.signal.reason:error);}
    finally{clearTimeout(job.timer);this.pending.delete(job.key);this.active--;this.pump();}
  }
}
