// Isolated, read-only HTTP saturation harness for a digest-pinned API image.
// Run with --network none --memory 256m --memory-swap 256m --cpus 1.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
const appRoot=process.env.API_ROOT??'/app',require=createRequire(appRoot+'/package.json');
const Fastify=require('fastify');
const {ExplorerProvider,registerExplorerAssets}=await import(appRoot+'/services/api/dist/explorer-provider.js');
const body=Buffer.alloc(8*1024**2,71),sha=createHash('sha256').update(body).digest('hex');
const nativeFetch=globalThis.fetch;let active=0,maximum=0,reads=0,cancelled=0,mode='large';
globalThis.fetch=async(input,options={})=>{
  if(new URL(input).hostname!=='provider.invalid')return nativeFetch(input,options);
  active++;maximum=Math.max(maximum,active);reads++;let finished=false;
  const finish=()=>{if(!finished){finished=true;active--;}};
  try{await new Promise((resolve,reject)=>{const done=()=>{options.signal?.removeEventListener('abort',abort);resolve();};const timer=setTimeout(done,mode==='large'?500:25);
    const abort=()=>{clearTimeout(timer);reject(options.signal.reason);};options.signal?.addEventListener('abort',abort,{once:true});if(options.signal?.aborted)abort();});}
  catch(error){finish();throw error;}
  const oversized=mode==='oversized';
  return new Response(new ReadableStream({...(oversized?{}:{pull(controller){controller.enqueue(body);controller.close();finish();}}),cancel(){cancelled++;finish();}}),
    {headers:{'content-length':String(body.length+(oversized?1:0)),'content-type':'image/png','x-content-sha256':sha}});
};
const never=()=>{throw Error('Unexpected database access');};
const provider=new ExplorerProvider('https://provider.invalid','fixture',{origin:'https://media.invalid',token:'fixture'},{query:never,connect:never});
const server=Fastify({logger:false});let authorizations=0;
server.setErrorHandler((e,_request,reply)=>reply.code(e.statusCode??503).send({error:e.code??'bounded_failure'}));
registerExplorerAssets(server,provider,async request=>{authorizations++;if(request.headers.authorization!=='Bearer isolated'){const error=Error('denied');error.statusCode=403;throw error;}});
const origin=await server.listen({host:'127.0.0.1',port:0});
const report={kind:'rockdb-api-resource-exhaustion',memoryLimitMiB:256,cpuLimit:1,phases:[],startedAt:new Date().toISOString()};
const events=()=>readFile('/sys/fs/cgroup/memory.events','utf8');
let peakRss=0;const sampler=setInterval(()=>{peakRss=Math.max(peakRss,process.memoryUsage().rss);},10);
const request=async(path,signal)=>{const begin=performance.now();try{const r=await nativeFetch(origin+path,{headers:{authorization:'Bearer isolated'},signal});let bytes=0;for await(const chunk of r.body??[])bytes+=chunk.length;return {status:r.status,bytes,ms:performance.now()-begin};}catch{return {status:0,bytes:0,ms:performance.now()-begin};}};
const summarize=(name,results)=>{const statuses={};for(const r of results)statuses[r.status]=(statuses[r.status]??0)+1;const value={name,requests:results.length,statuses,peakRss,upstreamMaximum:maximum,upstreamReads:reads,cache:provider.tiles?.stats?.()};report.phases.push(value);console.log(JSON.stringify(value));return value;};
try{
  const flood=await Promise.all(Array.from({length:384},(_,i)=>request('/v1/explorer/tiles/base/flood/12/'+i+'/1')));
  const first=summarize('384 distinct simultaneous maximum-size tiles',flood);
  assert(first.statuses[429]>0,'Saturation must be rejected before unbounded work starts');assert(maximum<=4,'Upstream concurrency exceeded four');
  assert(flood.every(r=>[200,429].includes(r.status)));assert(provider.tiles.stats().bytes<=32*1024**2);
  const before=reads;
  const shared=await Promise.all(Array.from({length:384},()=>request('/v1/explorer/tiles/base/coalesced/12/1/1')));
  summarize('384 subscribers for one tile',shared);assert.equal(reads-before,1,'Duplicate tile work was not coalesced');assert(shared.every(r=>[200,429].includes(r.status)));
  mode='oversized';const invalid=await Promise.all(Array.from({length:96},(_,i)=>request('/v1/explorer/tiles/base/oversized/12/'+i+'/1')));
  summarize('oversized upstream bodies',invalid);assert(invalid.every(r=>[429,503].includes(r.status)));assert(cancelled>0,'Oversized bodies were not cancelled');
  mode='large';const abort=new AbortController();const abandoned=Array.from({length:64},(_,i)=>request('/v1/explorer/tiles/base/abandoned/12/'+i+'/1',abort.signal));setTimeout(()=>abort.abort(),60);await Promise.all(abandoned);
  await new Promise(resolve=>setTimeout(resolve,750));assert.equal(provider.tiles.stats().pending,0,'Abandoned work retained capacity');
  mode='recovery';const recovery=await request('/v1/explorer/tiles/base/recovered/12/1/1');summarize('recovery', [recovery]);assert.equal(recovery.status,200);assert(recovery.ms<1000);
  const denied=await nativeFetch(origin+'/v1/explorer/tiles/base/recovered/12/1/1');assert.equal(denied.status,403);await denied.arrayBuffer();
  assert.equal(active,0);assert.equal(provider.tiles.stats().clients,0);assert.equal(provider.tiles.stats().pending,0);
  report.passed=true;report.peakRss=peakRss;report.authorizations=authorizations;report.upstreamMaximum=maximum;report.cancelledBodies=cancelled;
  report.cgroupMemoryPeak=Number(await readFile('/sys/fs/cgroup/memory.peak','utf8'));report.memoryEvents=await events();assert(!/^oom(?:_kill)? [1-9]/mu.test(report.memoryEvents));
}finally{clearInterval(sampler);await server.close();globalThis.fetch=nativeFetch;report.finishedAt=new Date().toISOString();console.log(JSON.stringify(report));}
