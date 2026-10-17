// Image qualification only, never counted as live application evidence.
import assert from 'node:assert/strict';
import {chromium,firefox} from 'playwright-core';
for(const [name,engine] of Object.entries({chromium,firefox})){
  const browser=await engine.launch({headless:false,...(name==='chromium'?{args:['--enable-unsafe-swiftshader']}:{firefoxUserPrefs:{'webgl.force-enabled':true,'gfx.webrender.all':true,'gfx.webrender.software':true}})});
  try{const page=await browser.newPage();await page.setContent('<canvas width="128" height="128"></canvas>');const result=await page.evaluate(()=>{
    const c=document.querySelector('canvas'),gl=c.getContext('webgl2');if(!gl)return {webgl:false};gl.clearColor(0,.7,.3,1);gl.clear(gl.COLOR_BUFFER_BIT);const data=new Uint8Array(4);gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,data);return {webgl:true,pixel:Array.from(data)};
  });assert(result.webgl&&result.pixel[1]>100);console.log(JSON.stringify({browser:name,version:browser.version(),...result}));}finally{await browser.close();}
}
