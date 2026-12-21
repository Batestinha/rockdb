import assert from 'node:assert/strict';
import {join} from 'node:path';
import {ORIGIN,BASELINE,save} from './core.mjs';
import {api,poll,screenshot,verifyBuild} from './browser.mjs';
import {boundedStackLoad} from './stack-bounded-load.mjs';
/** Read-only real records in both production applications; no API substitutes. */
export async function stackParity(ctx){
 const observed=new Map();
 const read=response=>{const request=response.request(),url=new URL(request.url()),app=url.hostname==='rockdb.topomare.de'?'rockdb':url.hostname==='rockdev.topomare.de'?'rockdev':null;
  if(!app||url.pathname.includes('/ortofotos/')||[...observed.values()].filter(r=>r.app===app).length>=8)return;
  const range=request.headers().range;
  if(response.status()===200&&(/\/(tiles|map-tiles)\//u.test(url.pathname)))observed.set(request.url(),{app,url:request.url()});
  else if(response.status()===206&&url.pathname.endsWith('.pmtiles')&&/^bytes=\d+-\d+$/u.test(range??'')){
   const [start,end]=range.slice(6).split('-').map(Number);if(end>=start&&end-start<4*1024**2)observed.set(request.url()+':'+range,{app,url:request.url(),range});
  }
 };ctx.page.on('response',read);
 const {page}=ctx,baseline=await api(page,'/api/v1/explorer/detail?'+new URLSearchParams({id:BASELINE}));
 const [lng,lat]=baseline.geometry.coordinates;let sector=baseline;
 for(let n=0;sector.kind!=='SECTOR'&&sector.parentId&&n<34;n++)sector=await api(page,'/api/v1/explorer/detail?'+new URLSearchParams({id:sector.parentId}));
 assert.equal(sector.kind,'SECTOR','Baseline sector is required');
 const report={apps:[]};
 try{for(const app of ['rockdb','rockdev']){
  ctx.phase=app+'-parity';const origin=app==='rockdb'?ORIGIN:'https://rockdev.topomare.de';
  const target=(item,tab='overview',zoom=15)=>app==='rockdb'?origin+'/?'+new URLSearchParams({view:'map',...(item?{selected:item.id}:{}),tab,lng:String(lng),lat:String(lat),zoom:String(zoom)}):origin+'/?'+new URLSearchParams({view:'map',...(item?{place:item.subjectId}:{}),tab,map:[lng,lat,zoom,0].join(',')});
  await page.goto(target(null,'overview',6),{waitUntil:'domcontentloaded'});
  await poll(async()=>{if(await page.locator('canvas.maplibregl-canvas').count())return true;const link=page.locator('a[href*="/platform-api/v1/auth/login"]').first();if(await link.isVisible())await link.click();return false;},'Application shared session unavailable',{timeout:60000});
  await verifyBuild(page,app==='rockdev'?ctx.proof.rockdev:ctx.proof,origin);
  await page.waitForTimeout(1200);assert.equal(await page.locator('.rockexplorer-parking-marker').count(),0,'Collapsed containers leaked parking');
  await screenshot(ctx,app+'-parity-country');
  await page.goto(target(sector),{waitUntil:'domcontentloaded'});
  await page.locator('.rockexplorer-parking-marker').first().waitFor();
  const parkingCount=await page.locator('.rockexplorer-parking-marker').count();assert(parkingCount>0);
  await screenshot(ctx,app+'-parity-sector');
  await page.goto(target(baseline,'media',17),{waitUntil:'domcontentloaded'});
  const cards=page.locator('.rockexplorer-topo-card');await cards.first().waitFor();
  await poll(()=>page.locator('.rockexplorer-topo img').evaluateAll(images=>images.length>0&&images.every(i=>i.complete&&i.naturalWidth>0)),'Annotated photos did not decode',{timeout:45000});
  await poll(()=>page.locator('.rockexplorer-problem').count().then(n=>n>0),'Topo problems missing from shared cards');
  const host=page.locator('.explorer-panel-host:visible');
  const overflow=await host.evaluate(e=>[...e.querySelectorAll('.rockexplorer-topo-card,.rockexplorer-problem,.rockexplorer-topo-card [data-ui=button],.rockexplorer-topo-card [data-ui=tag]')].filter(n=>n.getBoundingClientRect().width&&n.scrollWidth>n.clientWidth+2).map(n=>({class:n.className,width:n.clientWidth,scroll:n.scrollWidth})));
  assert.deepEqual(overflow,[],'Shared media layout overflowed its panel');
  const panel=await host.evaluate(e=>({width:e.clientWidth,scroll:e.scrollWidth,children:[...e.querySelectorAll('*')].filter(n=>n.clientWidth&&n.scrollWidth>n.clientWidth+2).map(n=>({tag:n.tagName,class:String(n.className),text:n.textContent?.slice(0,100),width:n.clientWidth,scroll:n.scrollWidth}))}));
  await save(join(ctx.output,app+'-panel-layout.json'),panel);
  assert(panel.scroll<=panel.width+2,'Entire panel overflows: '+JSON.stringify(panel));
  const sections=await page.getByRole('navigation',{name:'Place sections',exact:true}).getByRole('button').allTextContents();
  assert(sections.includes('Overview')&&sections.includes('Photos & Topos'));
  await page.locator('.rockexplorer-topo img').first().scrollIntoViewIfNeeded();await screenshot(ctx,app+'-parity-topo');
  await host.evaluate(e=>e.scrollTop=e.scrollHeight);await screenshot(ctx,app+'-parity-problems');
  if(ctx.project.mobile){const handle=host.locator('.explorer-panel-resize-handle');await handle.focus();await handle.press('ArrowUp');await poll(()=>host.getAttribute('data-sheet-detent').then(v=>v==='near-full'),'Mobile sheet failed to expand');}
  else await host.getByRole('button',{name:'Expand workspace',exact:true}).click();
  await host.evaluate(e=>e.scrollTop=0);await screenshot(ctx,app+'-parity-expanded');
  const cardCount=await cards.count(),problems=await page.locator('.rockexplorer-problem').count();
  await host.getByRole('button',{name:'Close selection',exact:true}).click();await host.waitFor({state:'hidden'});
  // Closing a selected boulder at detail zoom retains automatically opened
  // sector access. Zooming out closes it; zooming back in reveals it again.
  await poll(()=>page.locator('.rockexplorer-parking-marker').count().then(n=>n>0),'Detail zoom lost automatic sector parking');
  for(let step=0;step<2;step++)await page.getByRole('button',{name:'Zoom out',exact:true}).click();
  await poll(()=>page.locator('.rockexplorer-parking-marker').count().then(n=>n===0),'Zoomed-out sectors leaked parking');
  for(let step=0;step<2;step++)await page.getByRole('button',{name:'Zoom in',exact:true}).click();
  await poll(()=>page.locator('.rockexplorer-parking-marker').count().then(n=>n>0),'Zooming back in did not restore sector parking');
  await page.locator('.rockexplorer-views-nav:visible').getByRole('button',{name:'List',exact:true}).click();
  const list=page.getByRole('region',{name:'List places, photos, problems and candidates',exact:true}).first();await list.waitFor();
  for(const mode of ['Tree','Flat']){await list.getByText(mode,{exact:true}).click();await poll(()=>list.locator('[data-node-id],.explorer-inventory-mobile-card,.explorer-inventory-desktop-table').count().then(n=>n>0),'List did not render');await screenshot(ctx,app+'-parity-list-'+mode.toLowerCase());}
  report.apps.push({app,parkingCount,cardCount,problems,sections,overflow,passed:true});
 }
  if(ctx.project.id==='chromium-desktop')await boundedStackLoad(ctx,observed);
 }finally{ctx.page.off('response',read);await save(join(ctx.output,'stack-parity.json'),report);await page.goto(ORIGIN,{waitUntil:'domcontentloaded'});await page.locator('canvas.maplibregl-canvas').waitFor();}
}
