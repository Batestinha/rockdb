import {useCallback,useEffect,useState,useSyncExternalStore} from 'react';
import {LogbookEntrySchema,type LogbookEntry} from '@topomare/rockdb-contracts';
import {logbookApi} from './logbook-api.js';
import {browserStorage,LogbookQueue,type QueuedOp} from './logbook-queue.js';

/** One queue per signed-in account; entries never cross accounts on a shared device. */
const queues=new Map<string,LogbookQueue>();
export function logbookQueue(userId:string){
  let queue=queues.get(userId);
  if(!queue){
    queue=new LogbookQueue(`rockdb-logbook-queue-v1:${userId}`,browserStorage(),{
      put:(id,entry,version)=>logbookApi.putEntry(id,entry,version),
      delete:id=>logbookApi.deleteEntry(id),
      version:async(id,climbId)=>(await logbookApi.listMine(climbId)).find(e=>e.id===id)?.version??null,
    });
    queues.set(userId,queue);
  }
  return queue;
}
const isOnline=()=>typeof navigator==='undefined'||navigator.onLine!==false;
const savedListeners=new Set<(entries:LogbookEntry[],deleted:string[])=>void>();
export function onLogbookSynced(listener:(entries:LogbookEntry[],deleted:string[])=>void){savedListeners.add(listener);return ()=>{savedListeners.delete(listener);};}
export async function flushLogbook(userId:string){
  const result=await logbookQueue(userId).flush(isOnline());
  if(result.saved.length||result.deleted.length)for(const listener of savedListeners)listener(result.saved,result.deleted);
  return result;
}

/** Pending operations for the account, re-rendered on every queue change. */
export function useLogbookQueue(userId:string):QueuedOp[]{
  const queue=logbookQueue(userId);
  return useSyncExternalStore(useCallback(listener=>queue.subscribe(listener),[queue]),()=>queue.list());
}
/** Flush on app start and whenever the browser regains a connection. */
export function useLogbookSync(userId:string){
  useEffect(()=>{
    const run=()=>void flushLogbook(userId).catch(()=>undefined);
    run();window.addEventListener('online',run);
    const timer=setInterval(()=>{if(logbookQueue(userId).list().some(op=>!op.error))run();},60_000);
    return ()=>{window.removeEventListener('online',run);clearInterval(timer);};
  },[userId]);
}

/** Last list read online, shown when offline. Account-scoped and best effort. */
const cacheKey=(userId:string)=>`rockdb-logbook-cache-v1:${userId}`;
function readCache(userId:string):LogbookEntry[]{
  try{const raw=localStorage.getItem(cacheKey(userId));const parsed=LogbookEntrySchema.array().safeParse(raw?JSON.parse(raw):[]);return parsed.success?parsed.data:[];}catch{return [];}
}
function writeCache(userId:string,entries:LogbookEntry[]){try{localStorage.setItem(cacheKey(userId),JSON.stringify(entries));}catch{/* optional */}}
export function useMyEntries(userId:string,climbId?:string,refresh=0){
  const [entries,setEntries]=useState<LogbookEntry[]>(()=>readCache(userId).filter(e=>!climbId||e.climbId===climbId||e.climbRef===climbId)),[loading,setLoading]=useState(false),[error,setError]=useState(''),[tick,setTick]=useState(0);
  useEffect(()=>onLogbookSynced(()=>setTick(n=>n+1)),[]);
  useEffect(()=>{
    const controller=new AbortController();setLoading(true);setError('');
    logbookApi.listMine(climbId,controller.signal).then(list=>{if(controller.signal.aborted)return;setEntries(list);if(!climbId)writeCache(userId,list);})
      .catch(e=>{if(controller.signal.aborted)return;setError(e instanceof Error?e.message:String(e));
        setEntries(readCache(userId).filter(entry=>!climbId||entry.climbId===climbId||entry.climbRef===climbId));})
      .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return ()=>controller.abort();
  },[userId,climbId,refresh,tick]);
  return {entries,loading,error,reload:()=>setTick(n=>n+1)};
}
