import Fastify from 'fastify';
import {createHash} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {registerExplorerMediaRoutes} from '../src/explorer-media-routes.js';
it('requires service authority and preserves verified immutable bytes across retries',async()=>{
  const root=await mkdtemp(join(tmpdir(),'rockdb-explorer-media-test-')),server=Fastify(),token='fixture-only-explorer-media-token-0001';
  try{server.addContentTypeParser('application/octet-stream',{parseAs:'buffer'},(_r,b,d)=>d(null,b));
    await registerExplorerMediaRoutes(server,{dataRoot:root,catalogCopyToken:token});
    const bytes=Buffer.from('verified-photo-fixture'),sha=createHash('sha256').update(bytes).digest('hex'),url='/v1/explorer-media/'+sha,headers={authorization:'Bearer '+token,'content-type':'application/octet-stream'};
    expect((await server.inject({method:'PUT',url,payload:bytes})).statusCode).toBe(401);
    expect((await server.inject({method:'PUT',url,headers,payload:bytes})).statusCode).toBe(200);
    expect((await server.inject({method:'PUT',url,headers,payload:bytes})).statusCode).toBe(200);
    expect((await server.inject({method:'PUT',url,headers,payload:Buffer.from('changed')})).statusCode).toBe(400);
    const read=await server.inject({method:'GET',url,headers:{authorization:'Bearer '+token}});expect(read.rawPayload).toEqual(bytes);expect(read.headers['x-content-sha256']).toBe(sha);
  }finally{await server.close();await rm(root,{recursive:true,force:true});}
});
