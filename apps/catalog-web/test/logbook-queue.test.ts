import {describe,expect,it} from 'vitest';
import type {LogbookEntry,LogbookEntryInput} from '@topomare/rockdb-contracts';
import {CatalogRequestError} from '../src/catalog-request.js';
import {LogbookQueue,isTransientError,mergeQueued,type QueueSender,type QueueStorage} from '../src/logbook-queue.js';

const ID='6f1d3c2e-8a4b-4c5d-9e6f-1a2b3c4d5e6f',ID2='7f1d3c2e-8a4b-4c5d-9e6f-1a2b3c4d5e6f';
const input=(patch:Partial<LogbookEntryInput>={}):LogbookEntryInput=>({climbId:'rockdev:s:p1',kind:'ATTEMPT',style:null,climbedOn:'2026-10-30',attempts:3,highPoint:null,suggestedGrade:null,
  gradeFeel:null,stars:null,comment:'',tags:[],visibility:'MEMBERS',countPrivateVote:false,...patch});
const saved=(id:string,entry:LogbookEntryInput,version:number):LogbookEntry=>({...entry,id,climbRef:entry.climbId,climbName:'Problem',climbPath:[],climbListed:true,
  owner:{id:ID,displayName:'Me'},mine:true,voteIgnored:false,version,createdAt:'2026-10-30T10:00:00.000Z',updatedAt:'2026-10-30T10:00:00.000Z',videos:[]});
function memory():QueueStorage&{data:Map<string,string>}{const data=new Map<string,string>();return {data,getItem:k=>data.get(k)??null,setItem:(k,v)=>void data.set(k,v),removeItem:k=>void data.delete(k)};}
/** In-memory API: version-checked like the server, with switchable network failure. */
function server(){
  const rows=new Map<string,{entry:LogbookEntryInput;version:number}>();const calls:string[]=[];let down=false;
  const sender:QueueSender={
    async put(id,entry,version){calls.push(`PUT ${id} v${version}`);if(down)throw new TypeError('Failed to fetch');const row=rows.get(id);
      if(version===0){if(row){if(row.version===1&&JSON.stringify(row.entry)===JSON.stringify(entry))return saved(id,entry,1);throw new CatalogRequestError('entry_changed',409);}
        rows.set(id,{entry,version:1});return saved(id,entry,1);}
      if(!row)throw new CatalogRequestError('entry_unavailable',404);if(row.version!==version)throw new CatalogRequestError('entry_changed',409);
      rows.set(id,{entry,version:version+1});return saved(id,entry,version+1);},
    async delete(id){calls.push(`DELETE ${id}`);if(down)throw new TypeError('Failed to fetch');if(!rows.delete(id))throw new CatalogRequestError('entry_unavailable',404);},
    async version(id){return rows.get(id)?.version??null;},
  };
  return {rows,calls,sender,setDown:(v:boolean)=>{down=v;}};
}

describe('offline logbook queue',()=>{
  it('persists writes made offline and flushes them once online',async()=>{
    const storage=memory(),api=server();api.setDown(true);
    const queue=new LogbookQueue('q',storage,api.sender);
    queue.enqueuePut(ID,input(),0,'Problem');
    expect((await queue.flush()).stoppedOffline).toBe(true);
    // A new page load reads the same storage.
    const reloaded=new LogbookQueue('q',storage,api.sender);
    expect(reloaded.list()).toHaveLength(1);
    api.setDown(false);
    const result=await reloaded.flush();
    expect(result.saved.map(e=>e.id)).toEqual([ID]);expect(reloaded.list()).toEqual([]);expect(storage.data.has('q')).toBe(false);
  });
  it('does not even try while the browser reports it is offline',async()=>{
    const api=server(),queue=new LogbookQueue('q',memory(),api.sender);queue.enqueuePut(ID,input(),0,'Problem');
    expect(await queue.flush(false)).toMatchObject({remaining:1,stoppedOffline:true});expect(api.calls).toEqual([]);
  });
  it('replays an identical create idempotently after a lost response',async()=>{
    const api=server(),queue=new LogbookQueue('q',memory(),api.sender);
    api.rows.set(ID,{entry:input(),version:1}); // the first send reached the server
    queue.enqueuePut(ID,input(),0,'Problem');
    expect((await queue.flush()).saved[0]?.version).toBe(1);expect(queue.list()).toEqual([]);
  });
  it('keeps one operation per entry: a later offline edit replaces the queued create and stays a create',async()=>{
    const api=server(),queue=new LogbookQueue('q',memory(),api.sender);
    queue.enqueuePut(ID,input(),0,'Problem');queue.enqueuePut(ID,input({kind:'ASCENT',style:'REDPOINT',attempts:null}),5,'Problem');
    expect(queue.list()).toHaveLength(1);expect(queue.list()[0]).toMatchObject({op:'PUT',version:0});
    await queue.flush();expect(api.rows.get(ID)).toMatchObject({version:1,entry:{kind:'ASCENT'}});
  });
  it('edits a create the server already received when the response was lost',async()=>{
    const api=server(),queue=new LogbookQueue('q',memory(),api.sender);
    api.rows.set(ID,{entry:input(),version:1});
    queue.enqueuePut(ID,input({kind:'ASCENT',style:'FLASH',attempts:null}),0,'Problem');
    await queue.flush();
    expect(api.rows.get(ID)).toMatchObject({version:2,entry:{style:'FLASH'}});expect(queue.list()).toEqual([]);
  });
  it('marks a stale update as a conflict that the person can resolve',async()=>{
    const api=server(),queue=new LogbookQueue('q',memory(),api.sender);
    api.rows.set(ID,{entry:input(),version:3});
    queue.enqueuePut(ID,input({comment:'mine'}),2,'Problem');
    await queue.flush();
    expect(queue.list()[0]).toMatchObject({conflict:true,error:'entry_changed'});
    await queue.flush();expect(api.calls.filter(c=>c.startsWith('PUT'))).toHaveLength(1); // waits for a decision
    await queue.keepMine(ID);
    expect(api.rows.get(ID)).toMatchObject({version:4,entry:{comment:'mine'}});expect(queue.list()).toEqual([]);
  });
  it('drops a delete of an entry the server never received, and treats an already-deleted entry as done',async()=>{
    const api=server(),queue=new LogbookQueue('q',memory(),api.sender);
    queue.enqueuePut(ID,input(),0,'Problem');queue.enqueueDelete(ID,'rockdev:s:p1','Problem');
    expect(queue.list()).toEqual([]);
    queue.enqueueDelete(ID2,'rockdev:s:p1','Problem');await queue.flush();
    expect(queue.list()).toEqual([]);expect(api.calls).toEqual([`DELETE ${ID2}`]);
  });
  it('stops at the first network failure and keeps order',async()=>{
    const api=server(),queue=new LogbookQueue('q',memory(),api.sender);
    queue.enqueuePut(ID,input(),0,'A');queue.enqueuePut(ID2,input(),0,'B');api.setDown(true);
    await queue.flush();expect(api.calls).toEqual([`PUT ${ID} v0`]);expect(queue.list().map(o=>o.id)).toEqual([ID,ID2]);
  });
  it('survives unusable storage by keeping the queue in memory',async()=>{
    const broken:QueueStorage={getItem:()=>{throw new Error('blocked');},setItem:()=>{throw new Error('blocked');},removeItem:()=>{throw new Error('blocked');}};
    const queue=new LogbookQueue('q',broken,server().sender);queue.enqueuePut(ID,input(),0,'Problem');expect(queue.list()).toHaveLength(1);
    expect(new LogbookQueue('q',{...memory(),getItem:()=>'{not json'},server().sender).list()).toEqual([]);
  });
  it('classifies transient errors',()=>{
    expect(isTransientError(new TypeError('Failed to fetch'))).toBe(true);
    expect(isTransientError(new CatalogRequestError('x',503))).toBe(true);
    expect(isTransientError(new CatalogRequestError('x',429))).toBe(true);
    expect(isTransientError(new CatalogRequestError('x',400))).toBe(false);
    expect(isTransientError(new CatalogRequestError('entry_changed',409))).toBe(false);
  });
  it('overlays unsynced writes on the server list with a waiting marker',()=>{
    const server=[saved(ID,input(),1),saved(ID2,input({climbedOn:'2026-10-01'}),1)];
    const merged=mergeQueued(server,[{op:'PUT',id:ID,entry:input({comment:'edited'}),version:1,climbName:'Problem',queuedAt:'2026-10-31T00:00:00.000Z'},
      {op:'DELETE',id:ID2,climbId:'rockdev:s:p1',climbName:'Problem',queuedAt:'2026-10-31T00:00:00.000Z'}],{id:ID,displayName:'Me'});
    expect(merged).toHaveLength(1);expect(merged[0]).toMatchObject({id:ID,comment:'edited',pending:{op:'PUT'}});
  });
});
