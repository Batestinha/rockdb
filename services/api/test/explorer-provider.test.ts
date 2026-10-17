import {afterEach,describe,expect,it,vi} from 'vitest';
import {createHash} from 'node:crypto';
import {ExplorerProvider} from '../src/explorer-provider.js';
import {ProjectionError} from '../src/rockdev-projection-service.js';
import {createServer} from '../src/server.js';
afterEach(()=>vi.unstubAllGlobals());

describe('concurrent explorer photo reads',()=>{
  it.each([404,429,503])('preserves expected provider failures at the HTTP boundary: %s',async status=>{
    const never=vi.fn(async()=>{throw Error('Unexpected dependency call');}),pool={query:never,connect:never} as never;
    const provider=new ExplorerProvider('https://fixture.invalid','fixture',{origin:'https://media.invalid',token:'fixture'},pool);
    vi.spyOn(provider,'manifest').mockRejectedValue(new ProjectionError('fixture_provider_failure',status));
    const server=createServer({readPool:pool,writePool:pool,platformAuthorization:{authorize:vi.fn().mockResolvedValue({catalogVisibilities:['PUBLIC']})},rockdevEvidence:{load:never},catalogMediaObjectImporter:{copy:never},explorerProvider:provider});
    try{const response=await server.inject({method:'GET',url:'/v1/explorer/maps',headers:{authorization:'Bearer fixture'}});
      expect(response.statusCode).toBe(status);expect(response.json()).toEqual({error:'fixture_provider_failure'});
      if(status>=429)expect(response.headers['retry-after']).toBe('1');expect(never).not.toHaveBeenCalled();
    }finally{await server.close();}
  });
  it.each([false,true])('queues a full photo drawer behind the two-read gateway, including a failed read: %s',async(failFirst)=>{
    const bytes=Buffer.from('fixture photo'),sha=createHash('sha256').update(bytes).digest('hex');let active=0,maximum=0,calls=0;
    const query=vi.fn().mockResolvedValue({rows:[{m:{byteSize:bytes.length,mimeType:'image/png'}}]});
    vi.stubGlobal('fetch',vi.fn(async()=>{
      calls++;active++;maximum=Math.max(maximum,active);
      if(active>2){active--;return new Response(null,{status:429});}
      if(failFirst&&calls===1){active--;return new Response(null,{status:503});}
      return new Response(new ReadableStream({start(controller){setTimeout(()=>{controller.enqueue(bytes);controller.close();active--;},10);}}));
    }));
    const provider=new ExplorerProvider('https://fixture.invalid','fixture',{origin:'https://media.invalid',token:'fixture'}, {query} as never);
    const results=await Promise.allSettled(Array.from({length:8},()=>provider.mediaBytes(sha)));
    expect(maximum).toBe(2);expect(active).toBe(0);
    expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(failFirst?7:8);
    for(const r of results)if(r.status==='fulfilled')expect(r.value.bytes).toEqual(bytes);
    await expect(provider.mediaBytes(sha)).resolves.toMatchObject({bytes});
  });
});

describe('independent explorer media retries',()=>{
  it('backs off a missing photo while copying the other available photos',async()=>{
    const query=vi.fn().mockResolvedValueOnce({rows:[{sha:'missing'},{sha:'ready'}]}).mockResolvedValue({rows:[]});
    const provider=new ExplorerProvider('https://fixture.invalid','fixture',{origin:'https://media.invalid',token:'fixture'}, {query} as never);
    const copy=vi.spyOn(provider,'mediaBytes').mockRejectedValueOnce(new Error('source pending')).mockResolvedValueOnce({bytes:Buffer.from('ok'),type:'image/png'});
    await expect(provider.copyPending()).rejects.toThrow('retained for retry');
    expect(copy.mock.calls).toEqual([['missing'],['ready']]);
    expect(query.mock.calls[1]?.[1]).toEqual(['missing']);
  });
});
