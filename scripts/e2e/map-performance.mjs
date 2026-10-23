import assert from 'node:assert/strict';
import {join} from 'node:path';
import {ORIGIN,save} from './core.mjs';
import {poll,screenshot,verifyBuild} from './browser.mjs';

const percentile=(values,p)=>values.slice().sort((a,b)=>a-b)[Math.min(values.length-1,Math.floor(values.length*p))]??0;

/** Bounded, read-only benchmark through the real browser/auth/provider boundary.
 * The load generator runs off-host. Cache state is named, never assumed cold. */
export async function mapPerformance(ctx,{app='rockdb',origin=ORIGIN,query='?view=map&mode=FLAT&lng=-9.10&lat=38.44&zoom=12'}={}){
  const {page}=ctx;
  const startupOnly=['stack-startup','stack-parity'].includes(ctx.caseName),timings=[];
  const timed=request=>{const url=new URL(request.url());if(url.origin!==origin||timings.length>=500)return;const t=request.timing();timings.push({path:url.pathname,type:request.resourceType(),start:t.startTime,ms:t.responseEnd});};
  page.on('requestfinished',timed);
  const result={app,startedAt:new Date().toISOString(),loads:[],ramps:[],generator:'off-host browser',serverCache:'existing, not flushed',readinessMetric:'Visible map canvas: more than 50 colors, dominant color below 85%; retained snapshot is diagnostic only'};
  const persist=()=>save(join(ctx.output,app+'-performance.json'),result);
  const target=origin+'/'+query,reads=new Map();
  const collect=response=>{const url=new URL(response.url()),range=response.request().headers().range;
    if(url.origin!==origin)return;
    if(response.status()===200&&!url.pathname.includes('/ortofotos/')&&(url.pathname.includes('/tiles/')||url.pathname.includes('/map-tiles/')))reads.set(url.pathname,{path:url.pathname});
    else if(response.status()===206&&/\.pmtiles$/u.test(url.pathname)&&/^bytes=\d+-\d+$/u.test(range??'')){
      const [start,end]=range.slice(6).split('-').map(Number);if(end>=start&&end-start<4*1024**2)reads.set(url.pathname+'|'+range,{path:url.pathname,range});
    }
  };page.on('response',collect);
  await page.addInitScript(()=>{
    performance.setResourceTimingBufferSize(5000);
    const marks={canvasMs:null,compositionReadyMs:null};
    window.mapBenchmarkReadiness=marks;
    const observe=()=>{
      if(marks.canvasMs===null&&document.querySelector('canvas.maplibregl-canvas'))marks.canvasMs=performance.now();
      if(marks.compositionReadyMs===null&&document.querySelector('.rockexplorer-map-composition[hidden]')){
        marks.compositionReadyMs=performance.now();observer.disconnect();
      }
    };
    const observer=new MutationObserver(observe);
    observer.observe(document,{subtree:true,childList:true,attributes:true,attributeFilter:['hidden']});
  });
  if(ctx.project.browser==='chromium'){
    const cdp=await ctx.context.newCDPSession(page);await cdp.send('Network.clearBrowserCache');await cdp.detach();
  }
  // Finish the authentication navigation before starting another map. Otherwise
  // its worker startup, style loads and profiler setup contaminate the fresh run.
  await page.goto('about:blank');
  const ready=async()=>{
    // The retained composition snapshot is deliberately not refreshed for every
    // tile/viewport update. Measure the visible canvas, not that historical frame.
    await page.locator('.rockexplorer-map-composition[hidden]').waitFor({state:'attached',timeout:45000});
    const deadline=Date.now()+45000;
    while(Date.now()<deadline){
      const box=await page.locator('canvas.maplibregl-canvas').boundingBox();assert(box);
      const screenshot=await page.screenshot({type:'png',timeout:5000,clip:{x:box.x+box.width*.2,y:box.y+box.height*.3,width:box.width*.6,height:box.height*.5},
        style:'.maplibregl-marker{visibility:hidden!important}'});
      const pixels=await page.evaluate(async base64=>{
        const bytes=Uint8Array.from(atob(base64),c=>c.charCodeAt(0));
        const bitmap=await createImageBitmap(new Blob([bytes],{type:'image/png'}));
        const canvas=new OffscreenCanvas(64,64),context=canvas.getContext('2d',{willReadFrequently:true});
        context.drawImage(bitmap,0,0,64,64);bitmap.close();
        const data=context.getImageData(0,0,64,64).data,colors=new Map();
        for(let i=0;i<data.length;i+=4){const key=(data[i]<<16)|(data[i+1]<<8)|data[i+2];colors.set(key,(colors.get(key)??0)+1);}
        const snapshot=document.querySelector('.rockexplorer-map-composition-frame'),oldColors=new Set();
        if(snapshot?.width&&snapshot?.height){const old=snapshot.getContext('2d').getImageData(0,0,snapshot.width,snapshot.height).data;
          for(let i=0;i<old.length;i+=Math.max(4,Math.floor(old.length/1024/4)*4))oldColors.add((old[i]<<16)|(old[i+1]<<8)|old[i+2]);}
        return {colors:colors.size,largestColorFraction:Math.max(...colors.values())/4096,retainedSnapshotColors:oldColors.size};
      },screenshot.toString('base64'));
      if(pixels.colors>50&&pixels.largestColorFraction<.85)return pixels;
      await page.waitForTimeout(250);
    }
    throw new Error('Visible map pixels did not meet the readiness budget');
  };
  const measure=async(name,action)=>{
    // Profiling is diagnostic and opt-in: do not include its startup overhead in
    // navigation timing, or run it during ordinary performance qualification.
    const cdp=process.env.ROCKDB_E2E_PROFILE_STARTUP==='1'&&name==='fresh-document-new-viewport'&&ctx.project.browser==='chromium'?await ctx.context.newCDPSession(page):null;
    if(cdp){await cdp.send('Profiler.enable');await cdp.send('Profiler.start');}
    const start=Date.now(),networkStart=ctx.network.length,timingStart=timings.length;
    await action();let readyError,visiblePixels;try{visiblePixels=await ready();}catch(error){readyError=String(error.message);}
    const visibleMs=readyError?null:Date.now()-start;
    if(cdp){
      const {profile}=await cdp.send('Profiler.stop'),weights=new Map();
      for(let i=0;i<(profile.samples??[]).length;i++)weights.set(profile.samples[i],(weights.get(profile.samples[i])??0)+(profile.timeDeltas[i]??0));
      const cpu=profile.nodes.map(node=>({function:node.callFrame.functionName,url:node.callFrame.url.split('?')[0],line:node.callFrame.lineNumber,selfMs:(weights.get(node.id)??0)/1000})).sort((a,b)=>b.selfMs-a.selfMs).slice(0,60);
      await save(join(ctx.output,app+'-startup-cpu.json'),cpu);await cdp.detach();
    }
    await page.waitForTimeout(1500);
    const entries=await page.evaluate(()=>performance.getEntriesByType('resource').filter(e=>{const u=new URL(e.name);return u.origin===location.origin&&(u.pathname.startsWith('/api/')||u.pathname.endsWith('.pmtiles'));}).map(e=>({path:new URL(e.name).pathname,durationMs:Math.round(e.duration),bytes:e.transferSize})));
    const requests=ctx.network.slice(networkStart).filter(n=>n.origin===origin),tiles=entries.filter(e=>e.path.includes('/tiles/')||e.path.includes('/map-tiles/')||e.path.endsWith('.pmtiles'));
    const item={name,visibleMs,visiblePixels,readyError,elapsedMs:Date.now()-start,requests:requests.length,tileRequests:tiles.length,tileP50Ms:percentile(tiles.map(e=>e.durationMs),.5),tileP95Ms:percentile(tiles.map(e=>e.durationMs),.95),transferBytes:entries.reduce((sum,e)=>sum+e.bytes,0),errors:requests.filter(e=>e.status>=400),entries};
    item.requestTimings=timings.slice(timingStart).map(t=>({...t,startMs:Math.round(t.start-start)}));
    item.document=await page.evaluate(()=>({map:window.mapBenchmarkReadiness,navigation:performance.getEntriesByType('navigation').map(e=>({domMs:e.domContentLoadedEventEnd,loadMs:e.loadEventEnd})),paint:performance.getEntriesByType('paint').map(e=>({name:e.name,ms:e.startTime}))}));
    result.loads.push(item);await persist();console.log(JSON.stringify({app,benchmark:name,visibleMs,tileP95Ms:item.tileP95Ms,requests:item.requests}));
    await screenshot(ctx,app+'-performance-'+name);
  };
  await measure('fresh-document-new-viewport',()=>page.goto(target,{waitUntil:'domcontentloaded'}));
  await verifyBuild(page,app==='rockdev'?ctx.proof.rockdev:ctx.proof,origin);
  await measure('repeat-document',()=>page.reload({waitUntil:'domcontentloaded'}));
  if(!startupOnly)await measure('repeat-document-2',()=>page.reload({waitUntil:'domcontentloaded'}));
  const tilePaths=[...reads.values()].slice(-24);page.off('response',collect);
  assert(tilePaths.length>=4,'Not enough successful real tile paths for the load test');
  await page.evaluate(()=>performance.clearResourceTimings());
  await measure('pan',async()=>{
    await page.evaluate(()=>{const state={active:true,frames:[],input:[],last:performance.now()};window.mapBenchmarkFrames=state;
      const tick=now=>{if(!state.active)return;state.frames.push(now-state.last);state.last=now;requestAnimationFrame(tick);};requestAnimationFrame(tick);
      const move=()=>{const now=performance.now();requestAnimationFrame(t=>state.input.push(t-now));};window.addEventListener('pointermove',move);state.stop=()=>{state.active=false;window.removeEventListener('pointermove',move);};
    });
    const box=await page.locator('canvas.maplibregl-canvas').boundingBox();assert(box);
    await page.mouse.move(box.x+box.width*.45,box.y+box.height*.65);await page.mouse.down();
    for(let step=1;step<=30;step++){await page.mouse.move(box.x+box.width*(.45+.25*step/30),box.y+box.height*.65);await page.waitForTimeout(16);}await page.mouse.up();
    // Wait through the renderer's moveend before measuring its committed frame.
    await page.waitForTimeout(250);
    const frames=await page.evaluate(()=>{const s=window.mapBenchmarkFrames;s.stop();return {frames:s.frames,input:s.input};});
    result.panFrames={frames:frames.frames.length,p50FrameMs:percentile(frames.frames,.5),p95FrameMs:percentile(frames.frames,.95),longestFrameMs:Math.max(...frames.frames),p95EventToAnimationFrameMs:percentile(frames.input,.95)};
  });
  if(!startupOnly&&ctx.project.id==='chromium-desktop'){
    for(const concurrency of [1,4,8,16]){
      ctx.phase='tile-load-'+concurrency;
      const stage=await page.evaluate(async({paths,concurrency})=>{
        const started=performance.now(),deadline=started+15000,results=[];let issued=0;
        await Promise.all(Array.from({length:concurrency},async()=>{
          while(performance.now()<deadline&&issued<2000){
            const index=issued++,read=paths[index%paths.length],begin=performance.now();
            try{const response=await fetch(read.path,{headers:read.range?{range:read.range}:{},signal:AbortSignal.timeout(12000)});const body=await response.arrayBuffer();results.push({status:response.status,ms:performance.now()-begin,bytes:body.byteLength});}
            catch{results.push({status:0,ms:performance.now()-begin,bytes:0});}
          }
        }));return {concurrency,durationMs:performance.now()-started,results};
      },{paths:tilePaths,concurrency});
      const statuses={};for(const r of stage.results)statuses[r.status]=(statuses[r.status]??0)+1;
      result.ramps.push({concurrency,requests:stage.results.length,durationMs:Math.round(stage.durationMs),requestsPerSecond:stage.results.length/stage.durationMs*1000,p50Ms:percentile(stage.results.map(r=>r.ms),.5),p95Ms:percentile(stage.results.map(r=>r.ms),.95),statuses,bytes:stage.results.reduce((sum,r)=>sum+r.bytes,0)});
      await persist();console.log(JSON.stringify({app,load:result.ramps.at(-1)}));
      assert(stage.results.every(r=>[200,206].includes(r.status)),'Live tile load produced failed responses');
      await page.waitForTimeout(3000);
    }
    ctx.phase='load-recovery';await measure('after-load',()=>page.reload({waitUntil:'domcontentloaded'}));
  }
  result.loadingNoticeVisible=await page.locator('.rockexplorer-map-composition-status').isVisible();
  result.finishedAt=new Date().toISOString();result.passed=result.loads.every(load=>load.visibleMs!==null)&&!result.loadingNoticeVisible;await persist();
  page.off('requestfinished',timed);
  if(!result.passed)ctx.report.errors.push({case:ctx.caseName,type:'map-readiness',app,message:'Map readiness budget exceeded'});
  return {app,origin,target,reads:tilePaths};
}

export async function stackPerformance(ctx){
  const targets=[],failures=[];
  try{
    for(const app of ['rockdb','rockdev']){
      try{
        ctx.phase=app+'-performance';
        if(app==='rockdev'){
          await ctx.page.goto('https://rockdev.topomare.de',{waitUntil:'domcontentloaded'});
          await poll(async()=>{if(await ctx.page.locator('canvas.maplibregl-canvas').count())return true;
            const link=ctx.page.locator('a[href*="/platform-api/v1/auth/login"]').first();if(await link.isVisible())await link.click();return false;},'RockDev shared session unavailable',{timeout:60000});
        }
        targets.push(await mapPerformance(ctx,app==='rockdev'?{app,origin:'https://rockdev.topomare.de',query:'?view=map&map=-9.10,38.44,12,0'}:{}));
      }catch(error){failures.push({app,message:String(error.message)});await save(join(ctx.output,app+'-performance-failure.json'),failures.at(-1));}
    }
    if(!['stack-startup','stack-parity'].includes(ctx.caseName)&&ctx.project.id==='chromium-desktop'&&targets.length===2){
      // Real protected tile/range requests from both apps share the same host.
      // Eight workers per app, bounded duration and bytes; no archive downloads.
      const started=Date.now(),measurements=await Promise.all(targets.map(async target=>{
        const results=[];let issued=0;
        await Promise.all(Array.from({length:8},async()=>{while(Date.now()-started<30000&&issued<2000){
          const read=target.reads[issued++%target.reads.length],begin=Date.now();
          const response=await ctx.context.request.get(target.origin+read.path,{headers:read.range?{range:read.range}:{},timeout:12000});
          results.push({status:response.status(),ms:Date.now()-begin,bytes:(await response.body()).length});await response.dispose();
        }}));
        const statuses={};for(const r of results)statuses[r.status]=(statuses[r.status]??0)+1;
        return {app:target.app,concurrency:8,requests:results.length,p50Ms:percentile(results.map(r=>r.ms),.5),p95Ms:percentile(results.map(r=>r.ms),.95),statuses,bytes:results.reduce((sum,r)=>sum+r.bytes,0)};
      }));
      await save(join(ctx.output,'combined-load.json'),{startedAt:new Date(started).toISOString(),durationMs:Date.now()-started,measurements});
      assert(measurements.every(m=>Object.keys(m.statuses).every(s=>['200','206'].includes(s))),'Combined load produced failed responses');
    }
    assert.deepEqual(failures,[],'Both apps must complete the performance scenario');
  }finally{await ctx.page.goto(ORIGIN,{waitUntil:'domcontentloaded'});await ctx.page.locator('canvas.maplibregl-canvas').waitFor();}
}
