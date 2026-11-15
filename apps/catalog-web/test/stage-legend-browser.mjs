import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';
const root=fileURLToPath(new URL('./fixtures/stage-legend/',import.meta.url));
const server=await createServer({root,configFile:false,cacheDir:process.env.VITE_CACHE_DIR??'/tmp/rockdb-stage-legend-vite',
  esbuild:{jsx:'automatic'},server:{host:'127.0.0.1',port:0,fs:{allow:[fileURLToPath(new URL('../../../..',import.meta.url))]}}});
// Inspect the mounted map from the test, without exposing a production debug hook.
function mountedMap(){
  const canvas=document.querySelector('canvas.maplibregl-canvas');
  for(let element=canvas,parents=0;element&&parents<32;element=element.parentElement,parents++){
    const key=Object.keys(element).find(k=>k.startsWith('__reactFiber$'));
    for(let fiber=element[key],depth=0;fiber&&depth<128;fiber=fiber.return,depth++){
      for(let hook=fiber.memoizedState,count=0;hook&&count<128;hook=hook.next,count++){
        const map=hook.memoizedState?.current;
        if(typeof map?.getSource==='function'&&map.getCanvas?.()===canvas&&map.getSource('rockdev-places'))return map;
      }
    }
  }
  throw Error('Mounted map is not ready');
}
let browser;
try{
  await server.listen();browser=await chromium.launch({headless:true,args:['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  for(const language of ['en','pt'])for(const width of [1440,390]){
    const page=await browser.newPage({viewport:{width,height:1000}}),errors=[];
    page.setDefaultTimeout(10_000);page.on('pageerror',error=>{errors.push(error.message);console.error(error.message);});
    await page.goto(`${server.resolvedUrls.local[0]}?language=${language}`,{waitUntil:'domcontentloaded',timeout:30_000});
    const legend=page.locator('details.rockdev-map-key > summary');
    await legend.click();
    const section=page.locator('[data-legend-section="lifecycle"]');
    const early=section.getByRole('switch',{name:language==='pt'?'Mostrar Inicial':'Show Early',exact:true});
    const advanced=section.getByRole('switch',{name:language==='pt'?'Mostrar Avançado':'Show Advanced',exact:true});
    const all=section.locator('summary').getByRole('switch');
    await early.waitFor();assert.equal(await section.getByRole('switch').count(),3);
    await page.waitForFunction(()=>!!document.querySelector('canvas.maplibregl-canvas'));
    let map;
    for(let attempt=0;attempt<60&&!map;attempt++){
      try{map=await page.evaluateHandle(mountedMap);}catch{await page.waitForTimeout(250);}
    }
    assert(map,'Map source should be ready');
    const expectMarkers=async expected=>{
      let actual;
      for(let attempt=0;attempt<40;attempt++){
        actual=await map.evaluate(async map=>(await map.getSource('rockdev-places').getData()).features.map(f=>f.properties.id).sort());
        if(JSON.stringify(actual)===JSON.stringify([...expected].sort()))return;
        await page.waitForTimeout(100);
      }
      assert.deepEqual(actual,[...expected].sort());
    };
    await expectMarkers(['early','advanced','gym']);
    await early.click();await expectMarkers(['advanced','gym']);
    assert.equal(await advanced.getAttribute('aria-checked'),'true');
    await advanced.click();await expectMarkers(['gym']);assert.equal(await all.getAttribute('aria-checked'),'false');
    await all.click();await expectMarkers(['early','advanced','gym']);
    await all.click();await expectMarkers(['gym']);
    await early.click();await expectMarkers(['early','gym']);
    assert.equal(await advanced.getAttribute('aria-checked'),'false');
    console.log(`${language}/${width}: actual map marker switches passed`);
    await page.reload({waitUntil:'domcontentloaded',timeout:30_000});await legend.click();await early.waitFor();
    assert.equal(await early.getAttribute('aria-checked'),'true');assert.equal(await advanced.getAttribute('aria-checked'),'false');
    assert.deepEqual(await page.evaluate(()=>JSON.parse(localStorage.getItem('rockdb-map-presentation-v1')).hiddenStages),['DEVELOPMENT_ADVANCED']);
    if(process.env.PARITY_EVIDENCE){await mkdir(process.env.PARITY_EVIDENCE,{recursive:true});await section.screenshot({path:`${process.env.PARITY_EVIDENCE}/stages-${language}-${width}.png`});}
    assert.deepEqual(errors,[]);console.log(`${language}/${width}: stage controls and saved preferences passed`);await page.close();
  }
  console.log('RockDB stage switches hide/restore actual map markers, combine correctly, and persist across reload in English/Portuguese at desktop/phone widths.');
}finally{await browser?.close();await server.close();}
