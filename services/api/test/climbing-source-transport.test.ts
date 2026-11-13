import {afterEach,describe,expect,it,vi} from 'vitest';
import {ClimbingSourceTransport} from '../src/climbing-source-transport.js';

afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();vi.useRealTimers();});
describe('source delivery forwarding',()=>{
  function delayedOwner(milliseconds:number){
    vi.useFakeTimers();
    vi.spyOn(AbortSignal,'timeout').mockImplementation(deadline=>{
      const controller=new AbortController();
      setTimeout(()=>controller.abort(new DOMException('Timed out','TimeoutError')),deadline);
      return controller.signal;
    });
    const fetch=vi.fn((_url:URL,options:RequestInit)=>new Promise<Response>((resolve,reject)=>{
      options.signal!.addEventListener('abort',()=>reject(options.signal!.reason),{once:true});
      setTimeout(()=>resolve(new Response(JSON.stringify({accepted:true}),{status:200})),milliseconds);
    }));
    vi.stubGlobal('fetch',fetch);return fetch;
  }
  it('returns the original receipt after an owner projection exceeds thirty seconds',async()=>{
    const fetch=delayedOwner(45000),body={payload:{idempotencyKey:'sealed-batch'}};
    const pending=new ClimbingSourceTransport('https://owner.example',{rockingest:'ingest-token',rockdev:'editor-token'})
      .deliver('rockingest','/v2/catalog/approved-deliveries',body);
    const outcome=expect(pending).resolves.toEqual({status:200,body:{accepted:true}});
    await vi.advanceTimersByTimeAsync(45000);await outcome;
    expect(fetch.mock.calls[0]![1]).toMatchObject({method:'POST',redirect:'error',body:JSON.stringify(body),
      headers:{authorization:'Bearer ingest-token','content-type':'application/json'}});
  });
  it('still aborts a stalled owner within the producer delivery budget',async()=>{
    delayedOwner(180000);
    const pending=new ClimbingSourceTransport('https://owner.example',{rockingest:'ingest-token',rockdev:'editor-token'})
      .deliver('rockingest','/v2/catalog/system-deliveries',{});
    const outcome=expect(pending).rejects.toMatchObject({name:'TimeoutError'});
    await vi.advanceTimersByTimeAsync(120000);await outcome;
  });
});
