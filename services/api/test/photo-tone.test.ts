import {createHash} from 'node:crypto';
import {describe,expect,it,vi} from 'vitest';
import sharp from 'sharp';
import Fastify from 'fastify';
import {PhotoPipeline,photoCurve,PHOTO_TONE} from '../src/photo-tone.js';
import {registerExplorerAssets} from '../src/explorer-provider.js';

const digest=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
const raw={width:160,height:90,channels:3 as const};
const pixels=Buffer.from(Array.from({length:160*90*3},(_,i)=>10+Math.floor(i/3)%160%80));
const asset=async(d:Buffer)=>({type:'image/png',bytes:await sharp(d,{raw}).png().toBuffer()});

describe('automatic photo pipeline',()=>{
  it('uses the preview thresholds and never forces a flat or compliant image through the curve',async()=>{
    expect(photoCurve(20,50,80)).toBeUndefined();
    expect(photoCurve(10,55,90)).toBeUndefined();
    expect(photoCurve(30,31,32)).toBeUndefined();
    expect(photoCurve(1,8,50)?.stops).toBe(1.5);
    expect(photoCurve(55,94,99)?.stops).toBe(-1.5);
    const balanced=Buffer.from(pixels.map(x=>Math.round(34+(x-10)*2.3)));
    expect(await new PhotoPipeline().prepare(await asset(balanced))).toBeUndefined();
  });
  it('deduplicates work and keeps the original unmodified and separately addressable',async()=>{
    const source=await asset(pixels),before=digest(source.bytes),pipeline=new PhotoPipeline();
    const [a,b]=await Promise.all([pipeline.prepare(source),pipeline.prepare(source)]);
    expect(a).toBeDefined();expect(b).toBe(a);expect(await pipeline.prepare(source)).toBe(a);
    expect(digest(source.bytes)).toBe(before);expect(a!.sha256).toBe(digest(a!.bytes));
    expect(a!.sha256).not.toBe(before);
    const output=await sharp(a!.bytes).raw().toBuffer();
    expect(output.length).toBe(pixels.length);
    expect(output[120]!).toBeGreaterThan(pixels[120]!);
    expect(await new PhotoPipeline(1).prepare(source)).toBeUndefined();
    expect(await pipeline.prepare({bytes:Buffer.from('bad'),type:'image/jpeg'})).toBeUndefined();
  });
  it('darkens a bright photograph without destroying highlight or shadow detail',async()=>{
    const bright=Buffer.from(pixels.map(x=>Math.min(255,x+164)));
    const source=await asset(bright),result=await new PhotoPipeline().prepare(source);
    expect(result).toBeDefined();
    const out=await sharp(result!.bytes).raw().toBuffer();
    expect(out[120]!).toBeLessThan(bright[120]!);
    expect(out[1]!).toBeGreaterThan(0);
    expect(out[237]!).toBeGreaterThan(out[120]!);
  });
  it('skips images with transparency and leaves their bytes unchanged',async()=>{
    const bytes=await sharp({create:{...raw,channels:4,background:{r:120,g:120,b:120,alpha:.5}}}).png().toBuffer();
    expect(await new PhotoPipeline().prepare({type:'image/png',bytes})).toBeUndefined();
  });
  it('preserves arbitrary ink and antialiasing and skips a mismatched background',async()=>{
    const original=await asset(pixels),drawn=Buffer.from(pixels);
    drawn.set([255,0,227,144,82,61,240,240,240,10,9,8],120);
    const pipeline=new PhotoPipeline(),result=await pipeline.prepare(await asset(drawn),original);
    expect(result?.type).toBe('image/png');
    const data=await sharp(result!.bytes).raw().toBuffer();
    expect(data.subarray(120,132)).toEqual(drawn.subarray(120,132));
    expect(data[132]!).toBeGreaterThan(drawn[132]!);
    expect(await pipeline.prepare(await asset(Buffer.alloc(pixels.length,150)),original)).toBeUndefined();
  });
  it('reauthorizes both inputs on cache hits, falls back on missing background and denies revoked photos',async()=>{
    const base=await asset(pixels),ink=Buffer.from(pixels);ink[42]=255;
    const original=await asset(ink),sha=digest(original.bytes),bg=digest(base.bytes);
    const server=Fastify();
    const assets=new Map([[sha,original],[bg,base]]);
    const authorize=vi.fn(async()=>true);
    registerExplorerAssets(server,{coreMediaBytes:async(ref:{sha256:string})=>assets.get(ref.sha256)} as never,authorize,
      async(_request,hash)=>{
        if(!assets.has(hash))throw Object.assign(Error('no access'),{statusCode:403});
        return {provider:'CATALOG',assetId:hash,versionId:null,sha256:hash,mimeType:'image/png',byteSize:assets.get(hash)!.bytes.length};
      });
    try{
      const path='/v1/explorer/media/'+sha,variant=path+'?tone='+PHOTO_TONE+'&background='+bg;
      for(const pathWithQuery of [path,path+'?tone=unknown',path+'?tone=photo-v1&background=bad']){
        const result=await server.inject(pathWithQuery);
        expect(result.rawPayload.equals(original.bytes)).toBe(true);
        expect(result.headers['x-content-sha256']).toBe(sha);
      }
      const displayed=await server.inject('/v1/explorer/media/'+bg+'?tone=photo-v1');
      expect(displayed.headers['x-source-sha256']).toBe(bg);
      expect(displayed.headers['x-content-sha256']).toBe(digest(displayed.rawPayload));
      expect(displayed.headers['content-type']).toBe('image/jpeg');
      const result=await server.inject(variant);
      expect(result.headers['cache-control']).toBe('private, no-store');
      expect(result.headers['x-source-sha256']).toBe(sha);
      expect(result.headers['x-content-sha256']).toBe(digest(result.rawPayload));
      expect(result.headers['x-photo-tone']).toBe(PHOTO_TONE);
      assets.delete(bg);
      expect((await server.inject(variant)).rawPayload.equals(original.bytes)).toBe(true);
      assets.delete(sha);
      expect((await server.inject(variant)).statusCode).toBe(403);
      expect(authorize).toHaveBeenCalledTimes(7);
    }finally{await server.close();}
  });
});
