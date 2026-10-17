// Image qualification only, never counted as live application evidence.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {chromium,firefox} from 'playwright-core';
const worker="self.addEventListener('install',e=>e.waitUntil(caches.open('runner-shell').then(c=>c.add('/')).then(()=>self.skipWaiting())));self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));self.addEventListener('fetch',e=>{if(e.request.mode==='navigate')e.respondWith(fetch(e.request).catch(()=>caches.match('/')));});";
const server=createServer((request,response)=>{response.setHeader('content-type',request.url==='/worker.js'?'application/javascript':'text/html');response.end(request.url==='/worker.js'?worker:'<canvas width="128" height="128"></canvas><h1>Cached runner shell</h1>');});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
try{
for(const [name,engine] of Object.entries({chromium,firefox})){
  const browser=await engine.launch({headless:false,...(name==='chromium'?{args:['--enable-unsafe-swiftshader']}:{firefoxUserPrefs:{'webgl.force-enabled':true,'gfx.webrender.all':true,'gfx.webrender.software':true}})});
  try{const page=await browser.newPage();await page.goto('http://127.0.0.1:'+server.address().port);const result=await page.evaluate(()=>{
    const c=document.querySelector('canvas'),gl=c.getContext('webgl2');if(!gl)return {webgl:false};gl.clearColor(0,.7,.3,1);gl.clear(gl.COLOR_BUFFER_BIT);const data=new Uint8Array(4);gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,data);return {webgl:true,pixel:Array.from(data)};
  });assert(result.webgl&&result.pixel[1]>100);const storage=await page.evaluate(()=>navigator.storage.estimate());
    assert(storage.quota-(storage.usage??0)>=300*1024**2,'Runner temporary filesystem gives '+name+' insufficient offline storage');
    await page.evaluate(async()=>{await navigator.serviceWorker.register('/worker.js');await navigator.serviceWorker.ready;});
    await page.waitForFunction(()=>navigator.serviceWorker.controller!==null);
    const context=page.context(),pattern='**/unrelated-enrollment';await context.route(pattern,r=>r.continue());await context.unroute(pattern);
    await context.setOffline(true);const offline=await page.reload();
    assert(offline.status()===200&&offline.fromServiceWorker());assert.equal(await page.locator('h1').textContent(),'Cached runner shell');
    assert.equal(await page.evaluate(()=>navigator.onLine),false);
    await page.evaluate(()=>{globalThis.reconnectEvent=false;window.addEventListener('online',()=>{globalThis.reconnectEvent=true;});});
    await context.setOffline(false);await page.waitForFunction(()=>navigator.onLine);
    const reconnect=await page.evaluate(async()=>({onlineEvent:globalThis.reconnectEvent,liveFetchStatus:(await fetch('/online-check',{cache:'no-store'})).status}));
    assert.equal(reconnect.liveFetchStatus,200);await page.reload();assert.equal(await page.locator('h1').textContent(),'Cached runner shell');
    console.log(JSON.stringify({browser:name,version:browser.version(),...result,storage,offlineShellAfterInterceptionRemoved:true,reconnect:{...reconnect,explicitReload:true}}));}finally{await browser.close();}
}
}finally{await new Promise(resolve=>server.close(resolve));}
