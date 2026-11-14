import type {LogbookEntry,LogbookEntryInput} from '@topomare/rockdb-contracts';
import {CatalogRequestError} from './catalog-request.js';

/**
 * Logbook writes made without signal. Each operation carries the client UUID of
 * its entry, so a replay after a lost response is idempotent: the API returns
 * the existing entry for an identical create. One operation per entry is kept;
 * a later edit replaces the queued payload and keeps the version it replaces.
 */
export type QueuedPut={op:'PUT';id:string;entry:LogbookEntryInput;version:number;climbName:string;queuedAt:string;error?:string;conflict?:boolean};
export type QueuedDelete={op:'DELETE';id:string;climbId:string;climbName:string;queuedAt:string;error?:string};
export type QueuedOp=QueuedPut|QueuedDelete;
export interface QueueStorage{getItem(key:string):string|null;setItem(key:string,value:string):void;removeItem(key:string):void}
export interface QueueSender{
  put(id:string,entry:LogbookEntryInput,version:number):Promise<LogbookEntry>;
  delete(id:string):Promise<void>;
  /** The server's current version of an entry, or null when it does not exist. */
  version(id:string,climbId:string):Promise<number|null>;
}
export type FlushResult={saved:LogbookEntry[];deleted:string[];remaining:number;stoppedOffline:boolean};

/** Network loss, timeouts, server errors and rate limits are retried later; validation and ownership errors are not. */
export function isTransientError(error:unknown):boolean{
  if(!(error instanceof CatalogRequestError))return true;
  return error.status>=500||[401,403,408,425,429].includes(error.status);
}

export class LogbookQueue{
  private listeners=new Set<()=>void>();
  private flushing:Promise<FlushResult>|undefined;
  private memory:QueuedOp[]|undefined;
  constructor(private readonly key:string,private readonly storage:QueueStorage|null,private readonly sender:QueueSender,private readonly now=()=>new Date()){}

  /** Storage can be unavailable (private window, blocked site data); the queue then lives in memory for this page. */
  list():QueuedOp[]{
    if(this.memory)return this.memory;
    try{const raw=this.storage?.getItem(this.key);const parsed:unknown=raw?JSON.parse(raw):[];this.memory=Array.isArray(parsed)?parsed.filter(isOp):[];}
    catch{this.memory=[];}
    return this.memory;
  }
  private save(ops:QueuedOp[]){
    this.memory=ops;
    try{if(ops.length)this.storage?.setItem(this.key,JSON.stringify(ops));else this.storage?.removeItem(this.key);}catch{/* kept in memory */}
    for(const listener of this.listeners)listener();
  }
  subscribe(listener:()=>void){this.listeners.add(listener);return ()=>{this.listeners.delete(listener);};}
  pending(id:string){return this.list().find(op=>op.id===id);}

  enqueuePut(id:string,entry:LogbookEntryInput,version:number,climbName:string){
    const ops=this.list(),existing=ops.find(op=>op.id===id);
    // An unsent create stays a create; an unsent update keeps the version it was based on.
    const base=existing?.op==='PUT'?existing.version:version;
    const next:QueuedPut={op:'PUT',id,entry,version:base,climbName,queuedAt:this.now().toISOString()};
    this.save([...ops.filter(op=>op.id!==id),next]);
  }
  enqueueDelete(id:string,climbId:string,climbName:string){
    const ops=this.list(),existing=ops.find(op=>op.id===id);
    // Deleting an entry the server never received needs no request.
    if(existing?.op==='PUT'&&existing.version===0){this.save(ops.filter(op=>op.id!==id));return;}
    this.save([...ops.filter(op=>op.id!==id),{op:'DELETE',id,climbId,climbName,queuedAt:this.now().toISOString()}]);
  }
  discard(id:string){this.save(this.list().filter(op=>op.id!==id));}
  /** Conflict resolution: resend my queued version over the server's current one. */
  async keepMine(id:string){
    const op=this.pending(id);if(op?.op!=='PUT')return;
    const version=await this.sender.version(id,op.entry.climbId);
    this.save(this.list().map(o=>o.id===id&&o.op==='PUT'?{op:'PUT',id,entry:o.entry,version:version??0,climbName:o.climbName,queuedAt:o.queuedAt}:o));
    await this.flush();
  }

  flush(online=true):Promise<FlushResult>{
    if(!online)return Promise.resolve({saved:[],deleted:[],remaining:this.list().length,stoppedOffline:true});
    return this.flushing??=this.run().finally(()=>{this.flushing=undefined;});
  }
  private async run():Promise<FlushResult>{
    const result:FlushResult={saved:[],deleted:[],remaining:0,stoppedOffline:false};
    for(const op of [...this.list()]){
      if(op.error)continue; // waits for the person to keep or discard it
      try{
        if(op.op==='PUT'){const saved=await this.sendPut(op);result.saved.push(saved);
          // An edit queued while this one was in flight now replaces the version just saved.
          this.save(this.list().filter(o=>!(o.id===op.id&&o.queuedAt===op.queuedAt)).map(o=>o.id===op.id&&o.op==='PUT'?{...o,version:saved.version}:o));}
        else{await this.sender.delete(op.id).catch(error=>{if(error instanceof CatalogRequestError&&error.status===404)return;throw error;});result.deleted.push(op.id);
          this.save(this.list().filter(o=>!(o.id===op.id&&o.queuedAt===op.queuedAt)));}
      }catch(error){
        if(isTransientError(error)){result.stoppedOffline=true;break;}
        const conflict=error instanceof CatalogRequestError&&error.status===409;
        this.save(this.list().map(o=>o.id===op.id&&o.queuedAt===op.queuedAt?{...o,error:error instanceof Error?error.message:String(error),...(o.op==='PUT'?{conflict}:{})}:o));
      }
    }
    result.remaining=this.list().length;
    return result;
  }
  private async sendPut(op:QueuedPut):Promise<LogbookEntry>{
    try{return await this.sender.put(op.id,op.entry,op.version);}
    catch(error){
      // A create whose response was lost and that was edited again offline: the server
      // already holds version 1 from this device, so the newer local edit replaces it.
      if(op.version===0&&error instanceof CatalogRequestError&&error.status===409){
        const version=await this.sender.version(op.id,op.entry.climbId);
        if(version===1)return this.sender.put(op.id,op.entry,version);
      }
      throw error;
    }
  }
}
function isOp(value:unknown):value is QueuedOp{
  if(!value||typeof value!=='object')return false;
  const v=value as Record<string,unknown>;
  return typeof v.id==='string'&&typeof v.queuedAt==='string'&&(v.op==='PUT'&&typeof v.version==='number'&&typeof v.entry==='object'||v.op==='DELETE'&&typeof v.climbId==='string');
}

export function browserStorage():QueueStorage|null{try{return typeof localStorage==='undefined'?null:localStorage;}catch{return null;}}

export type DisplayEntry=LogbookEntry&{pending?:QueuedOp};
/** Server entries overlaid with this device's unsynced writes, newest climb date first. */
export function mergeQueued(entries:readonly LogbookEntry[],ops:readonly QueuedOp[],owner:{id:string;displayName:string},climbId?:string):DisplayEntry[]{
  const byId=new Map<string,DisplayEntry>(entries.map(e=>[e.id,e]));
  for(const op of ops){
    if(op.op==='DELETE'){byId.delete(op.id);continue;}
    if(climbId&&op.entry.climbId!==climbId&&byId.get(op.id)?.climbId!==climbId)continue;
    const base=byId.get(op.id),e=op.entry;
    byId.set(op.id,{id:op.id,climbId:base?.climbId??e.climbId,climbRef:base?.climbRef??e.climbId,climbName:base?.climbName??op.climbName,climbPath:base?.climbPath??[],climbListed:base?.climbListed??true,climbGrade:base?.climbGrade??null,climbGradeScale:base?.climbGradeScale??null,
      completion:e.completion??'COMPLETE',role:e.role??null,pitches:e.pitches??[],kind:e.kind,style:e.style,climbedOn:e.climbedOn,attempts:e.attempts,highPoint:e.highPoint,suggestedGrade:e.suggestedGrade,gradeFeel:e.gradeFeel,stars:e.stars,comment:e.comment,
      tags:e.tags,visibility:e.visibility,countPrivateVote:e.countPrivateVote,countPrivateQualityVote:e.countPrivateQualityVote??false,owner:base?.owner??owner,mine:true,voteIgnored:base?.voteIgnored??false,
      version:base?.version??Math.max(1,op.version),createdAt:base?.createdAt??op.queuedAt,updatedAt:op.queuedAt,videos:base?.videos??[],pending:op});
  }
  return [...byId.values()].sort((a,b)=>b.climbedOn.localeCompare(a.climbedOn)||b.createdAt.localeCompare(a.createdAt));
}
