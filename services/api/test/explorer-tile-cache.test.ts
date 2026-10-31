import {describe,it,expect,vi} from 'vitest';
import {ExplorerTileCache,TILE_LIMITS,type ExplorerTile} from '../src/explorer-tile-cache.js';
const tile=(size=32,complete=true):ExplorerTile=>({bytes:Buffer.alloc(size),sha:'fixture',complete,type:'image/png'});
const pause=()=>new Promise(resolve=>setTimeout(resolve,0));
describe('bounded verified map tile delivery',()=>{
  it('admits a layered desktop viewport while keeping upstream concurrency bounded',async()=>{
    const cache=new ExplorerTileCache();let release!:()=>void,active=0,maximum=0;
    const held=new Promise<void>(resolve=>{release=resolve;});
    const read=async()=>{active++;maximum=Math.max(maximum,active);await held;active--;return tile();};
    // Seven by four tiles across four vector/terrain sources, as a desktop
    // viewport settles after zooming. Queued jobs do not retain tile buffers.
    const requests=Array.from({length:7*4*4},(_,i)=>cache.get('viewport/'+i,read));
    const result=Promise.allSettled(requests);await pause();
    expect(maximum).toBe(4);release();
    expect((await result).every(r=>r.status==='fulfilled')).toBe(true);
    expect(cache.stats()).toMatchObject({active:0,pending:0,clients:0});
  });
  it('coalesces concurrent reads and reuses only complete verified bytes',async()=>{
    const cache=new ExplorerTileCache();let finish!:(v:ExplorerTile)=>void;
    const read=vi.fn(()=>new Promise<ExplorerTile>(resolve=>{finish=resolve;}));
    const pending=Array.from({length:100},()=>cache.get('tile/revision/1',read));await pause();
    expect(read).toHaveBeenCalledTimes(1);finish(tile());await Promise.all(pending);
    await cache.get('tile/revision/1',read);expect(read).toHaveBeenCalledTimes(1);expect(cache.stats().clients).toBe(0);
    const partial=vi.fn(async()=>tile(32,false));await cache.get('partial',partial);await cache.get('partial',partial);expect(partial).toHaveBeenCalledTimes(2);
    const failure=vi.fn(async()=>{throw Error('upstream failure');});await expect(cache.get('failed',failure)).rejects.toThrow();await expect(cache.get('failed',failure)).rejects.toThrow();expect(failure).toHaveBeenCalledTimes(2);
  });
  it('bounds unique queued reads and active upstream work, then recovers',async()=>{
    const cache=new ExplorerTileCache({...TILE_LIMITS,active:2,pending:4});let finish!:()=>void;
    const held=new Promise<void>(resolve=>{finish=resolve;}),read=vi.fn(async()=>{await held;return tile();});
    const requests=Array.from({length:4},(_,i)=>cache.get('tile/'+i,read));await pause();
    expect(cache.stats()).toMatchObject({active:2,pending:4,clients:4});
    await expect(cache.get('overflow',read)).rejects.toMatchObject({statusCode:429});expect(read).toHaveBeenCalledTimes(2);
    finish();await Promise.all(requests);await expect(cache.get('recovered',read)).resolves.toMatchObject({complete:true});
    expect(cache.stats()).toMatchObject({active:0,pending:0,clients:0});
  });
  it('bounds duplicate subscribers and evicts by bytes and recency',async()=>{
    const cache=new ExplorerTileCache({...TILE_LIMITS,clients:2,bytes:64,entries:2});let finish!:(v:ExplorerTile)=>void;
    const read=()=>new Promise<ExplorerTile>(resolve=>{finish=resolve;});
    const a=cache.get('same',read),b=cache.get('same',read);await pause();
    await expect(cache.get('same',read)).rejects.toMatchObject({statusCode:429});finish(tile());await Promise.all([a,b]);
    await cache.get('second',async()=>tile());await cache.get('same',async()=>{throw Error('should be cached');});
    await cache.get('third',async()=>tile());const missed=vi.fn(async()=>tile());await cache.get('second',missed);
    expect(missed).toHaveBeenCalledOnce();expect(cache.stats()).toMatchObject({bytes:64,entries:2});
  });
  it('cancels abandoned work without aborting a remaining subscriber',async()=>{
    const cache=new ExplorerTileCache(),a=new AbortController(),b=new AbortController();let upstream:AbortSignal|undefined;
    const read=(signal:AbortSignal)=>new Promise<ExplorerTile>((_ok,fail)=>{upstream=signal;signal.addEventListener('abort',()=>fail(signal.reason),{once:true});});
    const first=cache.get('same',read,a.signal),second=cache.get('same',read,b.signal);await pause();
    a.abort();await expect(first).rejects.toThrow();expect(upstream?.aborted).toBe(false);
    b.abort();await expect(second).rejects.toThrow();await pause();expect(upstream?.aborted).toBe(true);
    expect(cache.stats()).toMatchObject({active:0,pending:0,clients:0});
  });
  it('times out queued and stalled reads and releases their capacity',async()=>{
    const cache=new ExplorerTileCache({...TILE_LIMITS,active:1,queueMs:10,readMs:30});
    const blocked=cache.get('blocked',signal=>new Promise((_ok,fail)=>signal.addEventListener('abort',()=>fail(signal.reason),{once:true})));
    const queued=cache.get('queued',async()=>tile());
    const results=await Promise.allSettled([blocked,queued]);expect(results.map(r=>r.status)).toEqual(['rejected','rejected']);
    expect(cache.stats()).toMatchObject({active:0,pending:0,clients:0});await expect(cache.get('ok',async()=>tile())).resolves.toMatchObject({complete:true});
  });
});
