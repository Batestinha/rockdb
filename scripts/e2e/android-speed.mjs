import {androidUi} from './android-ui.mjs';
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {save} from './core.mjs';
import {poll} from './browser.mjs';
import {targets,readinessObserver,documentTiming} from './stack-speed.mjs';

const driver='http://127.0.0.1:4447';
async function command(path,body,method=body===undefined?'GET':'POST'){
  const response=await fetch(driver+path,{method,...(body===undefined?{}:{headers:{'content-type':'application/json'},body:JSON.stringify(body)}),signal:AbortSignal.timeout(60000)});
  const json=await response.json();if(!response.ok)throw Error('Android WebDriver '+(json.value?.error??response.status)+': '+(json.value?.message??'').slice(0,500));return json.value;
}
async function bidi(url){
  const ws=new WebSocket(url);await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject;});let id=0;
  return {close:()=>ws.close(),send:(method,params)=>new Promise((resolve,reject)=>{
    const request=++id;const timer=setTimeout(()=>{ws.removeEventListener('message',onmessage);reject(Error('Android BiDi timeout'));},30000);
    const onmessage=e=>{const v=JSON.parse(e.data);if(v.id!==request)return;clearTimeout(timer);ws.removeEventListener('message',onmessage);v.type==='error'?reject(Error(v.message)):resolve(v.result);};
    ws.addEventListener('message',onmessage);ws.send(JSON.stringify({id:request,method,params}));
  })};
}
const percentile=(xs,p)=>xs.slice().sort((a,b)=>a-b)[Math.min(xs.length-1,Math.floor(xs.length*p))]??0;
export async function androidSpeed(ctx){
  await ctx.page.goto('https://rockdev.topomare.de');
  await poll(async()=>{if(await ctx.page.locator('canvas.maplibregl-canvas').count())return true;
    const link=ctx.page.locator('a[href*="/platform-api/v1/auth/login"]').first();if(await link.isVisible())await link.click();return false;
  },'RockDev session unavailable',{timeout:60000});
  const cookies=await ctx.context.cookies();await ctx.page.goto('about:blank');
  const result={method:'Native Android Firefox in Waydroid. Three independent geckodriver automation profiles per app; leased session cookies only, followed by one warm reload each. No profile clear or change to the user profile.',apps:{}};
  try{for(const target of targets){
    const app=result.apps[target.app]={samples:[]};
    for(let sample=0;sample<3;sample++){
      let session,connection;
      try{
        const value=await command('/session',{capabilities:{alwaysMatch:{browserName:'firefox',webSocketUrl:true,pageLoadStrategy:'eager','moz:firefoxOptions':{
          androidPackage:'org.mozilla.firefox',androidDeviceSerial:'192.168.240.112:5555',androidIntentArguments:['-a','android.intent.action.VIEW','-d','about:blank','--ez','automationtest','true']}}}});
        session=value.sessionId;const path='/session/'+session;
        app.browserVersion=value.capabilities.browserVersion;app.platform=value.capabilities.platformName;
        connection=await bidi(value.capabilities.webSocketUrl);
        await connection.send('script.addPreloadScript',{functionDeclaration:readinessObserver.toString()});
        // A static document establishes the cookie origin without running the app.
        await command(path+'/url',{url:target.origin+'/robots.txt'});
        for(const c of cookies){
          if(!new URL(target.origin).hostname.endsWith(c.domain.replace(/^\./u,'')))continue;
          const cookie={name:c.name,value:c.value,domain:c.domain,path:c.path,secure:c.secure,httpOnly:c.httpOnly,sameSite:c.sameSite};
          if(c.expires>0)cookie.expiry=Math.floor(c.expires);
          await command(path+'/cookie',{cookie});
        }
        const execute=(fn,args=[])=>command(path+'/execute/sync',{script:'return ('+fn.toString()+')(...arguments)',args});
        for(const cache of ['fresh','warm']){
          await command(path+'/url',{url:target.origin+'/'+target.query});
          await poll(()=>execute(()=>!!document.querySelector('.rockexplorer-map-composition[hidden]')),'Android map did not become ready',{timeout:60000});
          const timing=await execute(documentTiming);assert(timing.map?.compositionReadyMs>0);
          app.samples.push({sample,cache,...timing});console.log(JSON.stringify({android:target.app,sample,cache,readyMs:timing.map.compositionReadyMs}));
          if(sample===0&&cache==='fresh')await writeFile(join(ctx.output,'android-'+target.app+'-fresh.png'),Buffer.from(await command(path+'/screenshot'),'base64'));
          await new Promise(resolve=>setTimeout(resolve,1500));
        }
        if(sample===2){
          const box=await execute(()=>{const c=document.querySelector('canvas.maplibregl-canvas'),r=c.getBoundingClientRect();const state=window.speedFrames={active:true,last:null,values:[]};const tick=t=>{if(!state.active)return;if(state.last!==null)state.values.push(t-state.last);state.last=t;requestAnimationFrame(tick);};requestAnimationFrame(tick);return {x:r.x,y:r.y,width:r.width,height:r.height,dpr:devicePixelRatio};});
          app.viewport=box;
          const x=Math.round(box.x+box.width*.3),y=Math.round(box.y+box.height*.55);
          const actions=[{type:'pointerMove',duration:0,x,y},{type:'pointerDown',button:0}];
          for(let step=1;step<=60;step++)actions.push({type:'pointerMove',duration:16,x:Math.round(x+box.width*.35*step/60),y});
          actions.push({type:'pointerUp',button:0});
          await command(path+'/actions',{actions:[{type:'pointer',id:'finger',parameters:{pointerType:'touch'},actions}]});
          const frames=await execute(()=>{window.speedFrames.active=false;return window.speedFrames.values;});
          app.pan={frames:frames.length,p50Ms:percentile(frames,.5),p95Ms:percentile(frames,.95),maxMs:Math.max(...frames),values:frames};
          await writeFile(join(ctx.output,'android-'+target.app+'-pan.png'),Buffer.from(await command(path+'/screenshot'),'base64'));
          app.ui=await androidUi({command,path,execute,target,output:ctx.output});
        }
      }finally{connection?.close();if(session)await command('/session/'+session,undefined,'DELETE');}
      await save(join(ctx.output,'android-speed.json'),result);
    }
    app.medianFreshMs=percentile(app.samples.filter(s=>s.cache==='fresh').map(s=>s.map.compositionReadyMs),.5);
    app.medianWarmMs=percentile(app.samples.filter(s=>s.cache==='warm').map(s=>s.map.compositionReadyMs),.5);
  }}finally{await save(join(ctx.output,'android-speed.json'),result);await ctx.page.goto('https://rockdb.topomare.de');}
}
