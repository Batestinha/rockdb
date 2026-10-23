import assert from 'node:assert/strict';
import {profileSlowPan} from './pan-profile.mjs';
import {join} from 'node:path';
import {save} from './core.mjs';
import {poll,verifyBuild} from './browser.mjs';

const percentile=(xs,p)=>xs.slice().sort((a,b)=>a-b)[Math.min(xs.length-1,Math.floor(xs.length*p))]??0;
export function readinessObserver(){
  performance.setResourceTimingBufferSize(5000);
  const marks={canvasMs:null,compositionReadyMs:null};window.mapBenchmarkReadiness=marks;
  const observer=new MutationObserver(()=>{
    if(marks.canvasMs===null&&document.querySelector('canvas.maplibregl-canvas'))marks.canvasMs=performance.now();
    if(marks.compositionReadyMs===null&&document.querySelector('.rockexplorer-map-composition[hidden]')){
      marks.compositionReadyMs=performance.now();observer.disconnect();
    }
  });observer.observe(document,{subtree:true,childList:true,attributes:true,attributeFilter:['hidden']});
}
export function documentTiming(){
  return {map:window.mapBenchmarkReadiness,marks:performance.getEntriesByType('mark').filter(e=>e.name.startsWith('rockexplorer:')).map(e=>({name:e.name,ms:e.startTime})),
    navigation:performance.getEntriesByType('navigation').map(e=>({domMs:e.domContentLoadedEventEnd,loadMs:e.loadEventEnd})),
    resources:performance.getEntriesByType('resource').filter(e=>new URL(e.name).origin===location.origin).map(e=>({path:new URL(e.name).pathname,type:e.initiatorType,startMs:e.startTime,durationMs:e.duration,firstByteMs:e.responseStart-e.startTime,bytes:e.transferSize,decodedBytes:e.decodedBodySize})),
    serviceWorker:!!navigator.serviceWorker?.controller};
}
export const targets=[
  {app:'rockdb',origin:'https://rockdb.topomare.de',query:'?view=map&mode=TREE&lng=-9.10&lat=38.44&zoom=12'},
  {app:'rockdev',origin:'https://rockdev.topomare.de',query:'?view=map&map=-9.10,38.44,12,0'},
];
export async function stackSpeed(ctx){
  // Only cookies cross into the fresh contexts; no SW, CacheStorage or IDB.
  await ctx.page.goto('https://rockdev.topomare.de');
  await poll(async()=>{if(await ctx.page.locator('canvas.maplibregl-canvas').count())return true;
    const link=ctx.page.locator('a[href*="/platform-api/v1/auth/login"]').first();if(await link.isVisible())await link.click();return false;
  },'RockDev session unavailable',{timeout:60000});
  const cookies=await ctx.context.cookies();await ctx.page.goto('about:blank');
  const result={method:'Three independent cookie-only contexts with cleared HTTP cache, each followed by one warm reload. Server caches retained. No profiler or screenshots in timed interval.',apps:{}};
  try{for(const target of targets){
    const app=result.apps[target.app]={samples:[],pan:null,errors:[]};
    for(let sample=0;sample<3;sample++){
      const context=await ctx.browser.newContext({viewport:{width:1440,height:1000},locale:'en-US',serviceWorkers:'allow'});
      try{
        await context.addCookies(cookies);await context.addInitScript(readinessObserver);
        const page=await context.newPage();page.setDefaultTimeout(45000);
        page.on('pageerror',error=>app.errors.push({type:'pageerror',message:error.message.slice(0,500)}));
        page.on('response',response=>{const u=new URL(response.url());if(u.origin===target.origin&&response.status()>=400)app.errors.push({type:'http',path:u.pathname,status:response.status()});});
        const cdp=await context.newCDPSession(page);await cdp.send('Network.clearBrowserCache');await cdp.detach();
        for(const cache of ['fresh','warm']){
          await page.goto(target.origin+'/'+target.query,{waitUntil:'domcontentloaded'});
          await page.locator('.rockexplorer-map-composition[hidden]').waitFor({state:'attached'});
          const timing=await page.evaluate(documentTiming);assert(timing.map?.compositionReadyMs>0);
          app.samples.push({sample,cache,...timing});
          console.log(JSON.stringify({app:target.app,sample,cache,readyMs:timing.map.compositionReadyMs}));
          await verifyBuild(page,target.app==='rockdev'?ctx.proof.rockdev:ctx.proof,target.origin);
          if(sample===0&&cache==='fresh')await page.screenshot({path:join(ctx.output,target.app+'-fresh.png')});
          await page.waitForTimeout(1500);
        }
        if(sample===2){
          await page.evaluate(()=>{window.speedFrames={active:true,last:null,values:[]};const tick=t=>{const s=window.speedFrames;if(!s.active)return;if(s.last!==null)s.values.push(t-s.last);s.last=t;requestAnimationFrame(tick);};requestAnimationFrame(tick);});
          const box=await page.locator('canvas.maplibregl-canvas').boundingBox();assert(box);
          await page.mouse.move(box.x+box.width*.4,box.y+box.height*.65);await page.mouse.down();
          for(let step=1;step<=60;step++){await page.mouse.move(box.x+box.width*(.4+.3*step/60),box.y+box.height*.65);await page.waitForTimeout(16);}
          await page.mouse.up();
          const frames=await page.evaluate(()=>{window.speedFrames.active=false;return window.speedFrames.values;});
          app.pan={frames:frames.length,p50Ms:percentile(frames,.5),p95Ms:percentile(frames,.95),maxMs:Math.max(...frames),values:frames};
          await page.screenshot({path:join(ctx.output,target.app+'-pan.png')});
          if(app.pan.p95Ms>33.5||app.pan.maxMs>100)await profileSlowPan(context,page,ctx.output,target.app);
        }
      }finally{await context.close();}
      await save(join(ctx.output,'stack-speed.json'),result);
    }
    app.medianFreshMs=percentile(app.samples.filter(s=>s.cache==='fresh').map(s=>s.map.compositionReadyMs),.5);
    app.medianWarmMs=percentile(app.samples.filter(s=>s.cache==='warm').map(s=>s.map.compositionReadyMs),.5);
    app.withinBudgets=app.medianFreshMs<=4000&&app.medianWarmMs<=2500&&app.pan.p95Ms<=33.5&&app.pan.maxMs<=100;
    assert.deepEqual(app.errors,[],'Unexpected application errors');
  }}finally{await save(join(ctx.output,'stack-speed.json'),result);await ctx.page.goto('https://rockdb.topomare.de');}
}
