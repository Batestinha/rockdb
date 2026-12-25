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
    const prefix='/v2/catalog/source-evidence';
    const query='?collection=original-topos';
    const url=prefix+query;
    const raster=(id:string)=>prefix+'/'+id+'/raster'+query;
    app.get(prefix,(req,reply)=>library.index(req.query,scope,reply));
    app.get(prefix+'/:id/raster',(req,reply)=>library.raster((req.params as {id:string}).id,scope,reply));
    try{
      scope.catalogVisibilities.push('PUBLIC');
      for(const path of [url,url+'&book=book',raster(assetId)])
        expect((await app.inject(path)).statusCode).toBe(403);
      expect(library.links(assetId,scope)).toBeUndefined();
      scope.catalogVisibilities.push('MEMBERS');
      expect(library.links(assetId,scope)).toEqual([{book:'book',page:1,title:'Edition'}]);
      expect((await app.inject(url+'&book=unknown')).statusCode).toBe(404);
      expect((await app.inject(raster(assetId))).statusCode).toBe(404);
      expect(read).not.toHaveBeenCalled();
      const edition=await app.inject(url+'&book=book');
      expect(edition.body).not.toContain(assetId);
      const response=await app.inject(raster(edition.json().pages[0].raster));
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
