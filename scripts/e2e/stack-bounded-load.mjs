import assert from 'node:assert/strict';
import {join} from 'node:path';
import {save} from './core.mjs';

/** One short shared-host check using only successful, bounded map reads already
 * observed in the UI journey. No full archive downloads or artificial writes. */
export async function boundedStackLoad(ctx,observed){
  const started=Date.now(),apps=await Promise.all(['rockdb','rockdev'].map(async app=>{
    const reads=[...observed.values()].filter(r=>r.app===app).slice(0,8);assert(reads.length,app+' had no successful map reads');
    const results=[];let issued=0;
    await Promise.all(Array.from({length:4},async()=>{
      while(Date.now()-started<10000&&issued<256){
        const read=reads[issued++%reads.length],begin=Date.now();
        const response=await ctx.context.request.get(read.url,{headers:read.range?{range:read.range}:{},timeout:12000});
        results.push({status:response.status(),ms:Date.now()-begin,bytes:(await response.body()).length});await response.dispose();
        await new Promise(resolve=>setTimeout(resolve,100));
      }
    }));
    const times=results.map(r=>r.ms).sort((a,b)=>a-b),statuses={};for(const r of results)statuses[r.status]=(statuses[r.status]??0)+1;
    return {app,concurrency:4,requests:results.length,p50Ms:times[Math.floor(times.length*.5)],p95Ms:times[Math.floor(times.length*.95)],statuses,bytes:results.reduce((n,r)=>n+r.bytes,0)};
  }));
  const result={startedAt:new Date(started).toISOString(),durationMs:Date.now()-started,apps};await save(join(ctx.output,'combined-load.json'),result);
  assert(apps.every(app=>Object.keys(app.statuses).every(s=>['200','206'].includes(s))),'Bounded combined map load returned failures');
}
