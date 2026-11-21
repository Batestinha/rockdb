import {afterEach,describe,expect,it,vi} from 'vitest';
import {ClimbingSourceTransport} from '../src/climbing-source-transport.js';

afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();vi.useRealTimers();});
describe('source delivery forwarding',()=>{
  it('passes raw geographic evidence through the existing producer connection without changing it',async()=>{
    const payload={requestId:'22222222-2222-4222-8222-222222222222',point:[-8,40]},sourceId='33333333-3333-4333-8333-333333333333',body={contract:'rocksuite.approach-evidence.v1',proofSha256:'a'.repeat(64)};
    const fetch=vi.fn(async()=>Response.json(body));vi.stubGlobal('fetch',fetch);
    const result=await new ClimbingSourceTransport('https://owner.example',{rockingest:'ingest-token',rockdev:'editor-token'}).approachEvidence(sourceId,payload);
    expect(result).toEqual({status:200,body});
    expect(fetch).toHaveBeenCalledWith(new URL(`https://owner.example/v1/climbing/sources/${sourceId}/approach-evidence`),expect.objectContaining({method:'POST',redirect:'error',body:JSON.stringify(payload),headers:{authorization:'Bearer ingest-token','content-type':'application/json'}}));
    await expect(new ClimbingSourceTransport('https://owner.example',{rockingest:'ingest-token',rockdev:'editor-token'}).approachEvidence(sourceId,{...payload,point:[Infinity,40]})).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  describe('the tagged assembly snapshot (owner 2.8.3, 11-20)',()=>{
    const sourceId='33333333-3333-4333-8333-333333333333',tag='"'+'b'.repeat(64)+'"',transport=()=>new ClimbingSourceTransport('https://owner.example',{rockingest:'ingest-token',rockdev:'editor-token'});
    it('passes the owner\'s ETag back with the body',async()=>{
      const fetch=vi.fn(async()=>Response.json({records:[]},{headers:{etag:tag}}));vi.stubGlobal('fetch',fetch);
      expect(await transport().assemblySnapshot(sourceId)).toEqual({status:200,body:{records:[]},etag:tag});
      expect(fetch.mock.calls[0]![1]).toMatchObject({headers:{authorization:'Bearer ingest-token'}});
    });
    it('forwards a well-formed If-None-Match and relays a bodiless 304',async()=>{
      const fetch=vi.fn(async()=>new Response(null,{status:304,headers:{etag:'W/'+tag}}));vi.stubGlobal('fetch',fetch);
      expect(await transport().assemblySnapshot(sourceId,'W/'+tag)).toEqual({status:304,body:null,etag:'W/'+tag});
      expect(fetch.mock.calls[0]![1]).toMatchObject({headers:{authorization:'Bearer ingest-token','if-none-match':'W/'+tag}});
    });
    it('drops a malformed If-None-Match and a malformed owner tag',async()=>{
      const fetch=vi.fn(async()=>Response.json({records:[]},{headers:{etag:'"not-a-digest"'}}));vi.stubGlobal('fetch',fetch);
      for(const header of ['*','"abc"',tag+', '+tag,'"'+'B'.repeat(64)+'"','W/"'+'b'.repeat(65)+'"'])
        expect(await transport().assemblySnapshot(sourceId,header)).toEqual({status:200,body:{records:[]}});
      for(const [,options] of fetch.mock.calls)expect((options as RequestInit).headers).toEqual({authorization:'Bearer ingest-token'});
    });
    it('leaves the other owner calls unchanged',async()=>{
      vi.stubGlobal('fetch',vi.fn(async()=>Response.json({ok:true},{headers:{etag:tag}})));
      expect(await transport().facilitySnapshot()).toEqual({status:200,body:{ok:true}});
      expect(await transport().climbReceipt(sourceId,'a'.repeat(64))).toEqual({status:200,body:{ok:true}});
    });
  });
  it('fences Raw Fact delivery instead of forwarding it',async()=>{
    const transport=new ClimbingSourceTransport('https://owner.example',{rockingest:'ingest-token',rockdev:'editor-token'});
    await expect(transport.deliver('rockingest','/v2/catalog/approved-deliveries',{})).rejects.toThrow();
  });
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
      .deliver('rockingest','/v1/climbing/climb-deliveries',body);
    const outcome=expect(pending).resolves.toEqual({status:200,body:{accepted:true}});
    await vi.advanceTimersByTimeAsync(45000);await outcome;
    expect(fetch.mock.calls[0]![1]).toMatchObject({method:'POST',redirect:'error',body:JSON.stringify(body),
      headers:{authorization:'Bearer ingest-token','content-type':'application/json'}});
  });
  it('still aborts a stalled owner within the producer delivery budget',async()=>{
    delayedOwner(180000);
    const pending=new ClimbingSourceTransport('https://owner.example',{rockingest:'ingest-token',rockdev:'editor-token'})
      .deliver('rockingest','/v1/climbing/climb-deliveries',{});
    const outcome=expect(pending).rejects.toMatchObject({name:'TimeoutError'});
    await vi.advanceTimersByTimeAsync(120000);await outcome;
  });
});
