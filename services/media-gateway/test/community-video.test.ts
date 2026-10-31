import {mkdtemp,readFile,rm,stat} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import Fastify from 'fastify';
import {afterEach,describe,expect,it} from 'vitest';
import {CHUNK_BYTES,CommunityStore,parseRange} from '../src/community-store.js';
import {registerCommunityUploadRoutes} from '../src/community-upload-routes.js';
import {processNext} from '../src/video-worker.js';
import {GatewayHttpError} from '../src/http-error.js';

const roots:string[]=[];
const root=async()=>{const r=await mkdtemp(join(tmpdir(),'rockdb-community-'));roots.push(r);return r;};
afterEach(async()=>{for(const r of roots.splice(0))await rm(r,{recursive:true,force:true});});
const hasFfmpeg=spawnSync('ffmpeg',['-version']).status===0;
const token='t'.repeat(48);

async function server(dataRoot:string){
  const s=Fastify({logger:false});
  s.addContentTypeParser('application/octet-stream',{parseAs:'buffer',bodyLimit:64*1024*1024},(_r,b,d)=>d(null,b));
  s.setErrorHandler((e,_r,reply)=>e instanceof GatewayHttpError?reply.code(e.statusCode).send({error:e.code}):reply.code((e as {statusCode?:number}).statusCode??500).send({error:String(e)}));
  const store=new CommunityStore(dataRoot,0);await registerCommunityUploadRoutes(s,{dataRoot,catalogCopyToken:token},store);return {s,store};
}
const auth={authorization:`Bearer ${token}`};

describe('community video storage',()=>{
  it('parses single byte ranges',()=>{
    expect(parseRange(undefined,10)).toBeNull();
    expect(parseRange('bytes=0-3',10)).toEqual({start:0,end:3});
    expect(parseRange('bytes=5-',10)).toEqual({start:5,end:9});
    expect(parseRange('bytes=-4',10)).toEqual({start:6,end:9});
    expect(parseRange('bytes=0-99',10)).toEqual({start:0,end:9});
    expect(parseRange('bytes=10-',10)).toBe('invalid');
    expect(parseRange('bytes=0-1,3-4',10)).toBe('invalid');
  });
  it('requires the service credential and rejects browser cookies',async()=>{
    const {s}=await server(await root());
    expect((await s.inject({method:'GET',url:`/v1/community-uploads/${randomUUID()}`})).statusCode).toBe(401);
    expect((await s.inject({method:'GET',url:`/v1/community-uploads/${randomUUID()}`,headers:{...auth,cookie:'a=b'}})).statusCode).toBe(401);
  });
  it('assembles retried chunks in order, rejects gaps and closes the upload once queued',async()=>{
    const {s}=await server(await root()),id=randomUUID(),size=CHUNK_BYTES+5;
    const a=Buffer.alloc(CHUNK_BYTES,1),b=Buffer.from([1,2,3,4,5]);
    const put=(i:number,bytes:Buffer)=>s.inject({method:'PUT',url:`/v1/community-uploads/${id}/chunks/${i}`,headers:{...auth,'content-type':'application/octet-stream'},payload:bytes});
    expect((await put(1,b)).statusCode).toBe(200);
    const early=await s.inject({method:'POST',url:`/v1/community-uploads/${id}/complete`,headers:auth,payload:{chunkCount:2,byteSize:size}});
    expect(early.statusCode).toBe(409);expect(early.json().error).toBe('chunk_missing_0');
    expect((await put(0,a)).statusCode).toBe(200);expect((await put(0,a)).statusCode).toBe(200);
    expect((await s.inject({method:'GET',url:`/v1/community-uploads/${id}`,headers:auth})).json()).toEqual({state:'RECEIVING',chunks:2});
    expect((await s.inject({method:'POST',url:`/v1/community-uploads/${id}/complete`,headers:auth,payload:{chunkCount:2,byteSize:size}})).statusCode).toBe(200);
    expect((await s.inject({method:'GET',url:`/v1/community-uploads/${id}`,headers:auth})).json()).toEqual({state:'QUEUED'});
    expect((await put(1,b)).statusCode).toBe(409);
  });
  it('refuses uploads when the volume is nearly full',async()=>{
    const dataRoot=await root(),store=new CommunityStore(dataRoot,Number.MAX_SAFE_INTEGER);await store.initialize();
    await expect(store.putChunk(randomUUID(),0,Buffer.from('x'))).rejects.toMatchObject({statusCode:507});
  });
  it.skipIf(!hasFfmpeg)('re-encodes to a metadata-free MP4 with a poster, serves ranges and deletes the original',async()=>{
    const dataRoot=await root(),{s,store}=await server(dataRoot),id=randomUUID(),input=join(dataRoot,'in.mov');
    // A portrait phone-like clip carrying GPS and device metadata.
    expect(spawnSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc=size=1080x1920:rate=60:duration=2','-f','lavfi','-i','sine=frequency=440:duration=2',
      '-shortest','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-metadata','location=+38.4900-009.0200/','-metadata','com.apple.quicktime.make=TestPhone','-y',input]).status).toBe(0);
    const bytes=await readFile(input);
    for(let i=0;i*CHUNK_BYTES<bytes.length;i++)await store.putChunk(id,i,bytes.subarray(i*CHUNK_BYTES,(i+1)*CHUNK_BYTES));
    await store.complete(id,{chunkCount:Math.ceil(bytes.length/CHUNK_BYTES),byteSize:bytes.length});
    expect(await processNext(store,{threads:1})).toBe(true);
    const status=await store.status(id);
    expect(status).toMatchObject({state:'READY',video:{width:720,height:1280}});
    if(status?.state!=='READY')throw Error('not ready');
    expect(status.video.durationMs).toBeGreaterThan(1500);
    await expect(stat(join(store.dir(id),'source'))).rejects.toThrow();
    const object=join(dataRoot,'community','objects',status.video.sha256);
    const tags=spawnSync('ffprobe',['-v','error','-show_entries','format_tags:stream=avg_frame_rate','-of','json',object]).stdout.toString();
    expect(tags).not.toMatch(/location|TestPhone|38\.49/u);expect(tags).toContain('30/1');
    const ranged=await s.inject({method:'GET',url:`/v1/community-media/${status.video.sha256}`,headers:{...auth,range:'bytes=0-99'}});
    expect(ranged.statusCode).toBe(206);expect(ranged.rawPayload.length).toBe(100);expect(ranged.headers['content-range']).toMatch(/^bytes 0-99\//u);
    expect((await s.inject({method:'GET',url:`/v1/community-media/${status.poster.sha256}`,headers:auth})).rawPayload.subarray(0,2)).toEqual(Buffer.from([0xff,0xd8]));
    expect((await s.inject({method:'GET',url:`/v1/community-media/${status.video.sha256}`,headers:{...auth,range:'bytes=999999999-'}})).statusCode).toBe(416);
  },120000);
  it.skipIf(!hasFfmpeg)('fails clearly for non-video and over-long files',async()=>{
    const dataRoot=await root(),store=new CommunityStore(dataRoot,0);await store.initialize();
    const id=randomUUID(),junk=Buffer.from('not a video at all');
    await store.putChunk(id,0,junk);await store.complete(id,{chunkCount:1,byteSize:junk.length});
    await processNext(store,{threads:1});
    expect(await store.status(id)).toEqual({state:'FAILED',error:'This file is not a readable video'});
    const long=randomUUID(),input=join(dataRoot,'long.mp4');
    spawnSync('ffmpeg',['-v','error','-f','lavfi','-i','color=size=64x64:rate=1:duration=200','-c:v','libx264','-y',input]);
    const bytes=await readFile(input);await store.putChunk(long,0,bytes);await store.complete(long,{chunkCount:1,byteSize:bytes.length});
    await processNext(store,{threads:1});
    expect(await store.status(long)).toMatchObject({state:'FAILED',error:expect.stringContaining('at most 3 minutes')});
  },120000);
});
