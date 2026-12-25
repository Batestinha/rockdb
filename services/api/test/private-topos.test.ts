import {describe,it,expect,vi} from 'vitest';
import Fastify from 'fastify';
import {topoLibrary} from '../src/private-topos.js';
const assetId='0e2d7660-0b66-4caf-9d07-dfe03ef652c9';
const sha256='a'.repeat(64);
const page={assetId,sha256,part:'North',number:1,title:'Wall',caption:'',terms:['A']};
const book={id:'book',title:'Edition',web:false,pages:[page]};
const input={contract:'rockdb.private-topos.v1',books:[book],links:{[assetId]:[{book:'book',page:1}]}};
describe('authenticated originals',()=>{
  it('scopes titles, references and bytes and accepts only exact published pages',async()=>{
    const app=Fastify();
    const read=vi.fn(async()=>({bytes:Buffer.from('jpeg'),type:'image/jpeg'}));
    const library=topoLibrary(input,read);
    const scope={catalogVisibilities:[] as string[]};
    library.register(app,async()=>scope);
    try{
      for(const path of ['/v1/topos','/v1/topos/book','/v1/topos/book/1'])
        expect((await app.inject(path)).statusCode).toBe(403);
      expect(library.links(assetId,scope)).toBeUndefined();
      scope.catalogVisibilities.push('PUBLIC');
      expect(library.links(assetId,scope)).toEqual([{book:'book',page:1,title:'Edition'}]);
      for(const part of ['unknown/1','book/01','book/0','book/2','book/1.5','book/'+assetId])
        expect((await app.inject('/v1/topos/'+part)).statusCode).toBe(404);
      expect(read).not.toHaveBeenCalled();
      expect((await app.inject('/v1/topos/book')).body).not.toContain(assetId);
      const response=await app.inject('/v1/topos/book/1');
      expect(response.headers['cache-control']).toBe('private, no-store');
      expect(response.body).toBe('jpeg');
      expect(read).toHaveBeenCalledWith(assetId,sha256);
    }finally{await app.close()}
  });
  it('rejects duplicate editions and out-of-range references',()=>{
    expect(()=>topoLibrary({...input,books:[book,book]},vi.fn())).toThrow();
    expect(()=>topoLibrary({...input,links:{[assetId]:[{book:'book',page:2}]}},vi.fn())).toThrow();
  });
});
