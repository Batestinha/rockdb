import assert from 'node:assert/strict';
import {join} from 'node:path';
import {ORIGIN,save} from './core.mjs';
import {screenshot} from './browser.mjs';

const percentile=(values,p)=>values.slice().sort((a,b)=>a-b)[Math.min(values.length-1,Math.floor(values.length*p))]??0;

/** Bounded, read-only benchmark through the real browser/auth/provider boundary.
 * The load generator runs off-host. Cache state is named, never assumed cold. */
export async function mapPerformance(ctx){
  const {page}=ctx;
  const result={startedAt:new Date().toISOString(),loads:[],ramps:[],generator:'off-host browser',serverCache:'existing, not flushed'};
  const persist=()=>save(join(ctx.output,'performance.json'),result);
  const target=ORIGIN+'/?view=map&mode=FLAT&lng=-9.10&lat=38.44&zoom=12';
  await page.addInitScript(()=>{performance.setResourceTimingBufferSize(5000);});
  if(ctx.project.browser==='chromium'){
    const cdp=await ctx.context.newCDPSession(page);await cdp.send('Network.clearBrowserCache');await cdp.detach();
  }
  const ready=async()=>{
    await page.waitForFunction(()=>{
      const cover=document.querySelector('.rockexplorer-map-composition');
      const canvas=document.querySelector('.rockexplorer-map-composition-frame');
      if(!cover?.hidden||!canvas?.width||!canvas?.height)return false;
      const pixels=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data,colors=new Set();
      for(let i=0;i<pixels.length;i+=Math.max(4,Math.floor(pixels.length/1024/4)*4))colors.add((pixels[i]<<16)|(pixels[i+1]<<8)|pixels[i+2]);
      return colors.size>50;
    },undefined,{timeout:120000,polling:100});
  };
  const measure=async(name,action)=>{
    const start=Date.now(),networkStart=ctx.network.length;
    await action();await ready();const visibleMs=Date.now()-start;
    await page.waitForTimeout(1500);
    const entries=await page.evaluate(()=>performance.getEntriesByType('resource').filter(e=>new URL(e.name).pathname.startsWith('/api/')).map(e=>({path:new URL(e.name).pathname,durationMs:Math.round(e.duration),bytes:e.transferSize})));
    const requests=ctx.network.slice(networkStart),tiles=entries.filter(e=>e.path.includes('/tiles/'));
    const item={name,visibleMs,requests:requests.length,tileRequests:tiles.length,tileP50Ms:percentile(tiles.map(e=>e.durationMs),.5),tileP95Ms:percentile(tiles.map(e=>e.durationMs),.95),transferBytes:entries.reduce((sum,e)=>sum+e.bytes,0),errors:requests.filter(e=>e.status>=400),entries};
    result.loads.push(item);await persist();console.log(JSON.stringify({benchmark:name,visibleMs,tileP95Ms:item.tileP95Ms,requests:item.requests}));
    await screenshot(ctx,'performance-'+name);
  };
  await measure('fresh-document-new-viewport',()=>page.goto(target,{waitUntil:'domcontentloaded'}));
  await measure('repeat-document',()=>page.reload({waitUntil:'domcontentloaded'}));
  await measure('repeat-document-2',()=>page.reload({waitUntil:'domcontentloaded'}));
  const tilePaths=[...new Set(ctx.network.filter(n=>n.status===200&&n.path.includes('/api/v1/explorer/tiles/')).map(n=>n.path))].slice(-24);
  assert(tilePaths.length>=4,'Not enough successful real tile paths for the load test');
  await page.evaluate(()=>performance.clearResourceTimings());
  await measure('pan',async()=>{
    const box=await page.locator('canvas.maplibregl-canvas').boundingBox();assert(box);
    await page.mouse.move(box.x+box.width*.45,box.y+box.height*.65);await page.mouse.down();
    await page.mouse.move(box.x+box.width*.7,box.y+box.height*.65,{steps:20});await page.mouse.up();
    // Wait through the renderer's moveend before measuring its committed frame.
    await page.waitForTimeout(250);
  });
  if(ctx.project.id==='chromium-desktop'){
    for(const concurrency of [1,4,8,16]){
      ctx.phase='tile-load-'+concurrency;
      const stage=await page.evaluate(async({paths,concurrency})=>{
        const started=performance.now(),deadline=started+15000,results=[];let issued=0;
        await Promise.all(Array.from({length:concurrency},async()=>{
          while(performance.now()<deadline&&issued<400){
            const index=issued++,path=paths[index%paths.length],begin=performance.now();
            try{const response=await fetch(path,{signal:AbortSignal.timeout(12000)});const body=await response.arrayBuffer();results.push({status:response.status(),ms:performance.now()-begin,bytes:body.byteLength});}
            catch{results.push({status:0,ms:performance.now()-begin,bytes:0});}
          }
        }));return {concurrency,durationMs:performance.now()-started,results};
      },{paths:tilePaths,concurrency});
      const statuses={};for(const r of stage.results)statuses[r.status]=(statuses[r.status]??0)+1;
      result.ramps.push({concurrency,requests:stage.results.length,durationMs:Math.round(stage.durationMs),requestsPerSecond:stage.results.length/stage.durationMs*1000,p50Ms:percentile(stage.results.map(r=>r.ms),.5),p95Ms:percentile(stage.results.map(r=>r.ms),.95),statuses,bytes:stage.results.reduce((sum,r)=>sum+r.bytes,0)});
      await persist();console.log(JSON.stringify({load:result.ramps.at(-1)}));
      assert(stage.results.every(r=>r.status===200),'Live tile load produced failed responses');
      await page.waitForTimeout(3000);
    }
    ctx.phase='load-recovery';await measure('after-load',()=>page.reload({waitUntil:'domcontentloaded'}));
  }
  assert.equal(await page.locator('.rockexplorer-map-composition-status').isVisible(),false);
  result.finishedAt=new Date().toISOString();result.passed=true;await persist();
}
