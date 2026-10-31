import {describe,expect,it,vi} from 'vitest';
import {VIDEO_CHUNK_BYTES} from '@topomare/rockdb-contracts';
import {CatalogRequestError} from '../src/catalog-request.js';
import {chunkPlan,uploadVideo,videoFileProblem,withRetry,type UploadApi} from '../src/video-upload.js';

const VIDEO='8f1d3c2e-8a4b-4c5d-9e6f-1a2b3c4d5e6f',ENTRY='9f1d3c2e-8a4b-4c5d-9e6f-1a2b3c4d5e6f';
const noSleep=async()=>undefined;
describe('chunk planning',()=>{
  it('sends full chunks and a shorter last chunk',()=>{
    const plan=chunkPlan(2*VIDEO_CHUNK_BYTES+5);
    expect(plan.map(p=>p.end-p.start)).toEqual([VIDEO_CHUNK_BYTES,VIDEO_CHUNK_BYTES,5]);
    expect(plan.map(p=>p.index)).toEqual([0,1,2]);expect(plan[2]!.end).toBe(2*VIDEO_CHUNK_BYTES+5);
    expect(chunkPlan(VIDEO_CHUNK_BYTES)).toEqual([{index:0,start:0,end:VIDEO_CHUNK_BYTES}]);
    expect(chunkPlan(10,4).map(p=>[p.start,p.end])).toEqual([[0,4],[4,8],[8,10]]);
    expect(()=>chunkPlan(0)).toThrow();
  });
  it('rejects non-videos, oversize and overlong files before upload',()=>{
    expect(videoFileProblem({size:10,type:'image/png'},null)).toMatch(/video file/u);
    expect(videoFileProblem({size:1024**3+1,type:'video/mp4'},10)).toMatch(/1 GB/u);
    expect(videoFileProblem({size:10,type:'video/mp4'},181)).toMatch(/3 minutes/u);
    expect(videoFileProblem({size:10,type:'video/mp4'},180)).toBeNull();
    expect(videoFileProblem({size:10,type:'video/quicktime'},null)).toBeNull();
  });
});
describe('retry',()=>{
  it('retries transient failures with exponential backoff',async()=>{
    const waits:number[]=[];let n=0;
    const value=await withRetry(async()=>{if(++n<4)throw n===1?new TypeError('Failed to fetch'):new CatalogRequestError('busy',503);return 'ok';},{baseMs:100,sleep:async ms=>{waits.push(ms);}});
    expect(value).toBe('ok');expect(waits).toEqual([100,200,400]);
  });
  it('does not retry client errors and gives up after the attempt limit',async()=>{
    const bad=vi.fn(async()=>{throw new CatalogRequestError('chunk_size_mismatch',400);});
    await expect(withRetry(bad,{sleep:noSleep})).rejects.toThrow('chunk_size_mismatch');expect(bad).toHaveBeenCalledTimes(1);
    const down=vi.fn(async()=>{throw new TypeError('Failed to fetch');});
    await expect(withRetry(down,{attempts:3,sleep:noSleep})).rejects.toThrow();expect(down).toHaveBeenCalledTimes(3);
  });
  it('stops when aborted',async()=>{
    const controller=new AbortController();controller.abort(new DOMException('stop','AbortError'));
    await expect(withRetry(async()=>1,{signal:controller.signal})).rejects.toThrow('stop');
  });
});
describe('uploadVideo',()=>{
  const api=(size:number,chunkBytes:number,fail:Map<number,number>=new Map())=>{
    const received=new Map<number,number>(),calls:string[]=[];
    const value:UploadApi={
      async createUpload(entryId,body){calls.push(`create ${entryId}`);expect(body).toMatchObject({id:VIDEO,byteSize:size,mimeType:'video/mp4',featurable:false});
        return {id:body.id,state:'UPLOADING',chunkBytes,chunkCount:Math.ceil(size/chunkBytes)};},
      async putChunk(_id,index,bytes){calls.push(`chunk ${index}`);const left=fail.get(index)??0;if(left>0){fail.set(index,left-1);throw new TypeError('Failed to fetch');}received.set(index,bytes.size);},
      async completeUpload(){calls.push('complete');return {state:'PROCESSING'};},
    };
    return {value,received,calls};
  };
  it('uploads every chunk in order with the exact sizes, retries a failed chunk, then completes',async()=>{
    const file=new Blob([new Uint8Array(10)],{type:'video/mp4'}),server=api(10,4,new Map([[1,2]])),progress:number[]=[];
    const done=await uploadVideo(server.value,{videoId:VIDEO,entryId:ENTRY,file,visibility:'MEMBERS',featurable:false},{onProgress:p=>progress.push(p),retry:{sleep:noSleep}});
    expect(done.state).toBe('PROCESSING');
    expect([...server.received]).toEqual([[0,4],[1,4],[2,2]]);
    expect(server.calls).toEqual([`create ${ENTRY}`,'chunk 0','chunk 1','chunk 1','chunk 1','chunk 2','complete']);
    expect(progress).toEqual([0,0.4,0.8,1]);
  });
  it('does not resend chunks for an upload that already completed',async()=>{
    const file=new Blob([new Uint8Array(10)],{type:'video/mp4'}),server=api(10,4);
    server.value.createUpload=async()=>({id:VIDEO,state:'PROCESSING',chunkBytes:4,chunkCount:3});
    expect((await uploadVideo(server.value,{videoId:VIDEO,entryId:ENTRY,file,visibility:'MEMBERS',featurable:false})).state).toBe('PROCESSING');
    expect(server.received.size).toBe(0);
  });
  it('reports the concurrent-upload limit at once instead of retrying',async()=>{
    const file=new Blob([new Uint8Array(10)],{type:'video/mp4'}),server=api(10,4);
    const create=vi.fn(async()=>{throw new CatalogRequestError('Finish your current uploads first',429);});server.value.createUpload=create;
    await expect(uploadVideo(server.value,{videoId:VIDEO,entryId:ENTRY,file,visibility:'MEMBERS',featurable:false},{retry:{sleep:noSleep}})).rejects.toThrow('Finish');
    expect(create).toHaveBeenCalledTimes(1);
  });
});
