import {androidSpeed} from './android-speed.mjs';
import {stackSpeed} from './stack-speed.mjs';
import {stackParity} from './stack-parity.mjs';
import assert from 'node:assert/strict';
import {randomInt} from 'node:crypto';
import {ORIGIN,BASELINE,sha256} from './core.mjs';
import {api,poll,navigate,search,pick,select,closeDrawer,settled,mobileView,screenshot,photos,records,login,signOut} from './browser.mjs';
import {mapStartup} from './map-startup.mjs';
import {mapPerformance,stackPerformance} from './map-performance.mjs';

async function queryChange(ctx,action,key,value){
  const done=ctx.page.waitForResponse(r=>{const u=new URL(r.url());return u.pathname==='/api/v1/explorer/items'&&u.searchParams.get(key)===value&&u.searchParams.has('limit');});
  await action();assert.equal((await done).status(),200);await settled(ctx.page);
}
export async function preflight(ctx){
  const {page}=ctx;ctx.fixture=await api(page,'/api/v1/explorer/items?limit=5000');
  ctx.maps=await api(page,'/api/v1/explorer/maps');ctx.baseline=await api(page,'/api/v1/explorer/detail?'+new URLSearchParams({id:BASELINE}));
  assert.equal(ctx.baseline.name,'Bloco dos Amores');assert.equal(ctx.baseline.kind,'BOULDER');assert.equal(ctx.baseline.context,false);
  assert.deepEqual(ctx.baseline.geometry?.type,'Point');assert(ctx.baseline.media.some(m=>m.status==='READY'));
  ctx.unlocated=ctx.fixture.items.find(i=>i.kind==='PROBLEM'&&!i.geometry);
  assert(ctx.unlocated,'An unpositioned problem is required');
  const ingest=await api(page,'/api/v1/explorer/items?source=CLIMBING_INGEST&limit=50');ctx.ingest=ingest;
  if(!ingest.total)ctx.report.coverageGaps.push('Populated Rockingest source evidence: live source is empty');
  if(ctx.fixture.total<=50)ctx.report.coverageGaps.push('Pagination: live dataset does not exceed one page');
  if(!ctx.fixture.items.some(i=>i.media.some(m=>m.kind==='TOPO'&&m.status==='READY')))ctx.report.coverageGaps.push('Ready topo media: unavailable in current live data');
  ctx.report.dataset={revision:ctx.fixture.revision,total:ctx.fixture.total,unlocated:ctx.fixture.unlocated,baseline:BASELINE,readyPhotos:ctx.baseline.media.filter(m=>m.status==='READY').length,rockingest:ingest.total};
  await page.locator('.explorer-count > span').filter({hasText:new RegExp('^'+ctx.fixture.total+' results$','u')}).waitFor({state:'attached'});
}
export async function explorer(ctx){
  const {page,baseline,unlocated}=ctx;await navigate(page);await mobileView(page,'List');
  assert.equal(await page.title(),'RockDB');assert.equal(await page.getByText('Catalog',{exact:true}).count(),0);
  assert.equal(await page.getByRole('button',{name:/accept|publish|final stamp/iu}).count(),0);
  await search(page,'Bloco dos Amores');await select(page,baseline);await photos(page,baseline);await screenshot(ctx,'place-photos');
  await page.getByRole('button',{name:'View parent place',exact:true}).click();
  await poll(()=>new URL(page.url()).searchParams.get('selected')===baseline.parentId,'Parent selection failed');
  await closeDrawer(page);await search(page,'rockdb-no-result-'+ctx.runId);
  await page.getByText('No places match these filters.',{exact:true}).waitFor();await search(page,'');
  await queryChange(ctx,()=>pick(page,'Content type','Problem'),'kind','PROBLEM');
  assert((await page.locator('.explorer-result').allTextContents()).every(t=>t.includes('Problem')));
  await select(page,unlocated);await page.getByText('This item has no recorded position. Its parent location is not used as its own.',{exact:true}).waitFor();await closeDrawer(page);
  await queryChange(ctx,()=>pick(page,'Content type','All types'),'kind',null);
  await queryChange(ctx,()=>pick(page,'Source','Rockingest'),'source','CLIMBING_INGEST');
  if(!ctx.ingest.total)await page.getByText('No places match these filters.',{exact:true}).waitFor();
  else{const item=ctx.ingest.items[0];await select(page,item);await page.getByText('Source evidence',{exact:true}).waitFor();await screenshot(ctx,'source-evidence');await closeDrawer(page);}
  await queryChange(ctx,()=>pick(page,'Source','Rockdev'),'source','ROCKDEV');
  await queryChange(ctx,()=>pick(page,'Sort','Recently updated'),'sort','UPDATED');
  assert.equal(new URL(page.url()).searchParams.get('sort'),'UPDATED');
  await page.locator('.explorer-list-heading').getByText('Hierarchy',{exact:true}).click();await settled(page);
  const root=ctx.fixture.items.find(i=>!i.parentId&&i.kind==='REGION');assert(root,'Root region is required');
  await page.getByRole('button',{name:'Explore children of '+root.name,exact:true}).click();
  await poll(()=>new URL(page.url()).searchParams.get('parent')===root.id,'Hierarchy navigation failed');await settled(page);
  await page.locator('.place-breadcrumb').getByRole('button',{name:root.name,exact:true}).waitFor();
  await page.locator('.place-breadcrumb').getByRole('button',{name:'RockDB',exact:true}).click();await settled(page);
  const q=new URLSearchParams({q:baseline.name,source:'ROCKDEV',kind:'BOULDER',sort:'UPDATED',selected:baseline.id,lng:String(baseline.geometry.coordinates[0]),lat:String(baseline.geometry.coordinates[1]),zoom:'15'});
  await navigate(page,String(q));await page.locator('[data-ui=drawer-title]').filter({hasText:baseline.name}).waitFor();
  await page.reload();await page.locator('[data-ui=drawer-title]').filter({hasText:baseline.name}).waitFor();assert.equal(new URL(page.url()).searchParams.get('source'),'ROCKDEV');
  await navigate(page,'q=rockdb-no-result');await page.goBack();await page.locator('[data-ui=drawer-title]').filter({hasText:baseline.name}).waitFor();
  await page.goForward();await mobileView(page,'List');await page.getByText('No places match these filters.',{exact:true}).waitFor();
  if(ctx.fixture.total>50){await navigate(page);await mobileView(page,'List');await page.locator('[data-ui=pagination-next]').click();await settled(page);assert.equal(new URL(page.url()).searchParams.get('offset'),'50');}
}
export async function geography(ctx){
  const {page,baseline}=ctx;await navigate(page,'q='+encodeURIComponent(baseline.name));await select(page,baseline);
  const [lng,lat]=baseline.geometry.coordinates;
  await poll(()=>{const q=new URL(page.url()).searchParams;return Math.abs(Number(q.get('lng'))-lng)<.00002&&Math.abs(Number(q.get('lat'))-lat)<.00002&&Number(q.get('zoom'))>=14;},'Selected map location did not match actual coordinates');
  await closeDrawer(page);await mobileView(page,'Map');
  const map=page.locator('.explorer-map');const box=await map.boundingBox();assert(box);
  await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
  await page.locator('[data-ui=drawer-title]').filter({hasText:baseline.name}).waitFor();assert.equal(new URL(page.url()).searchParams.get('selected'),baseline.id);
  await closeDrawer(page);const before=new URL(page.url()).searchParams.get('lng');
  await page.mouse.move(box.x+box.width*.55,box.y+box.height*.55);await page.mouse.down();await page.mouse.move(box.x+box.width*.35,box.y+box.height*.55,{steps:12});await page.mouse.up();
  await poll(()=>new URL(page.url()).searchParams.get('lng')!==before,'Map pan did not update URL');
  const zoom=Number(new URL(page.url()).searchParams.get('zoom'));await page.getByRole('button',{name:'Zoom in',exact:true}).click();await poll(()=>Number(new URL(page.url()).searchParams.get('zoom'))>zoom,'Zoom did not change');
  await page.getByRole('button',{name:'Show all places',exact:true}).click();await mobileView(page,'List');
  await page.getByRole('checkbox',{name:'In map view',exact:true}).check();await page.getByRole('button',{name:'Search this map',exact:true}).waitFor();
  await page.getByRole('button',{name:'Search this map',exact:true}).click();await settled(page);assert.equal(new URL(page.url()).searchParams.get('bounds')?.split(',').length,4);
  await page.getByRole('checkbox',{name:'In map view',exact:true}).uncheck();await settled(page);await mobileView(page,'Map');
  const position={longitude:lng+.002,latitude:lat+.002};
  await ctx.context.grantPermissions(['geolocation'],{origin:ORIGIN});await ctx.context.setGeolocation(position);
  await page.getByRole('button',{name:'My location',exact:true}).click();await page.locator('.maplibregl-marker').waitFor();
  await poll(()=>{const q=new URL(page.url()).searchParams;return Math.abs(Number(q.get('lng'))-position.longitude)<.00002&&Math.abs(Number(q.get('lat'))-position.latitude)<.00002&&Number(q.get('zoom'))>=15.9;},'Geolocation did not centre map on the supplied position');
  assert.equal(await page.getByText('Location is unavailable. Allow location access and try again.',{exact:true}).count(),0);
  await ctx.context.clearPermissions();await screenshot(ctx,'geographic-map');
}
export async function layers(ctx){
  const {page,baseline}=ctx;const start=ctx.network.length;
  await navigate(page,new URLSearchParams({lng:String(baseline.geometry.coordinates[0]),lat:String(baseline.geometry.coordinates[1]),zoom:'14'}).toString());await mobileView(page,'Map');
  const canvas=page.locator('.explorer-map canvas');await poll(async()=>ctx.network.slice(start).some(n=>n.path.startsWith('/api/v1/explorer/tiles/')&&n.status===200),'No real map tile loaded');
  const layerButton=page.getByRole('button',{name:'Layers',exact:true}),box=await canvas.boundingBox();assert(box);
  const insetX=Math.min(80,box.width*.18),insetY=Math.min(80,box.height*.18),clip={x:box.x+insetX,y:box.y+insetY,width:box.width-2*insetX,height:box.height-2*insetY};
  // Attribution can expand well beyond an edge inset. Suppress controls only
  // while capturing comparison pixels; normal evidence keeps the actual UI.
  const pixels=async()=>{assert.equal(await page.locator('[data-ui=popover]').filter({visible:true}).count(),0,'Layer menu must be closed during pixel comparisons');let previous='',same=0,result='';await poll(async()=>{result=sha256(await page.screenshot({clip,animations:'disabled',style:'.maplibregl-control-container, .map-tools { visibility: hidden !important; }'}));same=result===previous?same+1:0;previous=result;return same>=2;},'Map pixels did not settle',{interval:500});return result;};
  const initial=await pixels();await layerButton.click();
  await poll(()=>page.locator('[data-ui=popover]').filter({visible:true}).evaluate(p=>getComputedStyle(p).opacity==='1'&&p.getAnimations({subtree:true}).every(a=>a.playState!=='running')),'Layer controls did not finish opening');
  await poll(async()=>{const panel=await page.locator('[data-ui=popover]').boundingBox(),viewport=page.viewportSize();return panel&&viewport&&panel.x>=0&&panel.y>=0&&panel.x+panel.width<=viewport.width+1&&panel.y+panel.height<=viewport.height+1;},'Layers panel does not fit the viewport');
  await screenshot(ctx,'layer-controls');
  await page.getByRole('radio',{name:'Plain',exact:true}).check();await layerButton.click();await page.locator('[data-ui=popover]').filter({visible:true}).waitFor({state:'hidden'});assert.notEqual(await pixels(),initial,'Basemap pixels did not change');
  await layerButton.click();await page.getByRole('radio',{name:'Topographic',exact:true}).check();await layerButton.click();await page.locator('[data-ui=popover]').filter({visible:true}).waitFor({state:'hidden'});await pixels();ctx.report.layers=[];
  for(const name of ['Imagery','Geology','Roads','Trails','Points of interest','Parking and approaches']){
    const before=await pixels(),networkStart=ctx.network.length;await layerButton.click();
    const checkbox=page.getByRole('checkbox',{name,exact:true}),previous=await checkbox.isChecked();
    await checkbox.setChecked(!previous);assert.equal(await checkbox.isChecked(),!previous);await layerButton.click();await page.locator('[data-ui=popover]').filter({visible:true}).waitFor({state:'hidden'});const after=await pixels();
    const role={Imagery:'IMAGERY_BASEMAP',Geology:'GEOLOGY_OVERLAY'}[name],sources=ctx.maps.sources.filter(s=>s.role===role);
    const loaded=sources.filter(s=>ctx.network.slice(networkStart).some(n=>n.path.startsWith('/api/v1/explorer/tiles/'+s.id+'/')&&n.status===200));
    if(role){assert(sources.length,'Expected map source missing: '+name);assert(loaded.length,'Enabled layer returned no real tiles: '+name);assert.notEqual(before,after,name+' tiles did not change rendered pixels');}
    else if(before===after)ctx.report.coverageGaps.push(name+': no visible feature difference in the live baseline viewport');
    ctx.report.layers.push({name,pixelsChanged:before!==after,loadedSources:loaded.map(s=>s.id),comparison:'Map interior with menu closed and controls/attribution suppressed only during capture',pixelRegion:clip});
    await screenshot(ctx,'layer-'+name.toLowerCase().replaceAll(' ','-'));await layerButton.click();await checkbox.setChecked(previous);await layerButton.click();await page.locator('[data-ui=popover]').filter({visible:true}).waitFor({state:'hidden'});await pixels();
  }
  await layerButton.click();const attribution=await page.locator('[data-ui=popover]').innerText();assert(attribution.length>100,'Map attribution missing');
  await layerButton.click();await screenshot(ctx,'layers');
}
export async function preferences(ctx){
  const {page}=ctx;await navigate(page);if(ctx.project.mobile)await page.getByRole('button',{name:'Preferences',exact:true}).click();
  await pick(page,'Theme','Dark');await poll(()=>page.evaluate(()=>document.documentElement.dataset.theme==='dark'||document.body.dataset.theme==='dark'||document.documentElement.classList.contains('dark')),'Dark theme did not apply');
  await pick(page,'Language','Português');await page.getByRole('textbox',{name:'Pesquisar locais',exact:true}).waitFor();
  await pick(page,'Idioma','English');await pick(page,'Theme','Light');
  if(ctx.project.mobile)await page.getByRole('button',{name:'Preferences',exact:true}).click();
  await mobileView(page,'List');assert(await page.locator('.explorer-list').isVisible());
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,'Page overflows horizontally');
  await screenshot(ctx,'list-layout');await mobileView(page,'Map');assert(await page.locator('.explorer-map').isVisible());await screenshot(ctx,'map-layout');
}
export async function recovery(ctx){
  const {page,context,baseline}=ctx;await navigate(page);await mobileView(page,'List');
  ctx.expectedFault='/api/v1/explorer/items';const matcher='**/api/v1/explorer/items?*';
  await context.route(matcher,route=>route.abort('internetdisconnected'));
  try{await page.getByRole('textbox',{name:'Search places',exact:true}).fill('Bloco dos Amores');await page.locator('.explorer-workspace').locator('..').getByRole('button',{name:'Retry',exact:true}).waitFor();}
  finally{await context.unroute(matcher);}
  ctx.expectedFault=null;
  const retry=page.waitForResponse(r=>{const u=new URL(r.url());return u.pathname==='/api/v1/explorer/items'&&u.searchParams.get('q')===baseline.name&&u.searchParams.has('limit');});
  await page.getByRole('button',{name:'Retry',exact:true}).click();assert.equal((await retry).status(),200);await settled(page);
  const media='/api/v1/explorer/media/'+baseline.media.find(m=>m.status==='READY').sha256;ctx.expectedFault=media;
  await context.route('**'+media,route=>route.abort('internetdisconnected'));
  try{await select(page,baseline);await page.getByText('Photo is temporarily unavailable.',{exact:true}).first().waitFor();}
  finally{await context.unroute('**'+media);}
  ctx.expectedFault=null;await page.getByRole('button',{name:'Retry',exact:true}).click();await photos(page,baseline);await closeDrawer(page);
}
export async function offline(ctx){
  const {page,context,baseline}=ctx;ctx.phase='storage-preflight';await navigate(page,'q='+encodeURIComponent(baseline.name));
  const storage=await page.evaluate(()=>navigator.storage.estimate());ctx.report.storage=storage;
  assert(storage.quota-(storage.usage??0)>=250*1024**2,'Browser storage quota cannot cover the live suite download budget');
  ctx.phase='enrollment';await select(page,baseline);
  await page.getByRole('button',{name:'Download this place',exact:true}).click();const pin=String(randomInt(10000000,100000000));
  await page.getByLabel('Device PIN',{exact:true}).fill(pin);await page.getByRole('button',{name:'Enable offline access',exact:true}).click();await page.getByText('Offline access until',{exact:false}).waitFor();await ctx.flush();
  const device=(await records(page,'device:')).map(r=>r.value).find(d=>d.userId===ctx.userId&&!d.revoked);assert(device&&ctx.devices.some(d=>d.id===device.id),'Device missing from durable ledger');
  // An installed route breaks Firefox's offline service-worker navigation.
  // The enrollment barrier has fulfilled its purpose once recorded.
  await ctx.stopEnrollmentInterception();
  await pick(page,'Download area',baseline.name);await pick(page,'Map detail','Map detail 12');await page.getByRole('button',{name:'Estimate size',exact:true}).click();
  const estimate=page.getByText(/\d+ files · ~/u);await estimate.waitFor();
  const estimatedMb=Number((await estimate.innerText()).match(/~([\d.]+) MB/u)?.[1]);assert(Number.isFinite(estimatedMb)&&estimatedMb<=250,'Estimated download exceeds the live suite budget');
  ctx.phase='interrupted-download';let assetCount=0;const abort='**/api/v1/explorer/tiles/**';ctx.expectedFault='/api/v1/explorer/tiles/';
  await context.route(abort,route=>{assetCount++;return assetCount>=8?route.abort('internetdisconnected'):route.continue();});
  try{await page.getByRole('button',{name:'Download / resume',exact:true}).click();await page.getByText('Incomplete · resume download',{exact:false}).waitFor({timeout:90000});}
  finally{await context.unroute(abort);}
  ctx.expectedFault=null;assert(assetCount>=8,'Download stopped before the intentional interruption was reached');
  const partial=await records(page,'pack:');assert.equal(partial.length,1);assert.equal(partial[0].value.complete,false);
  assert(partial[0].value.done>0,'Interrupted download did not save partial progress');
  const partialAssets=await records(page,ctx.userId+':'+device.id+':asset:');assert(partialAssets.length>0,'No downloaded assets to resume');
  ctx.phase='resume-download';await page.getByRole('button',{name:'Download / resume',exact:true}).click();await page.getByText('Ready offline',{exact:false}).waitFor({timeout:300000});ctx.expectedFault=null;
  const packs=await records(page,'pack:');assert.equal(packs.length,1);assert.equal(packs[0].value.id,partial[0].value.id);assert(packs[0].value.bytes<=250*1024**2,'Live download exceeded 250 MiB budget');
  assert(packs[0].value.done>partial[0].value.done);ctx.report.offlineDownload={partialFiles:partialAssets.length,completedFiles:packs[0].value.done,bytes:packs[0].value.bytes,resumedSamePack:true};
  const protectedRecords=await records(page,ctx.userId+':'+device.id+':');
  assert(protectedRecords.length>8&&protectedRecords.every(r=>r.cipher),'Offline content is not stored as ciphertext');
  assert(!JSON.stringify(protectedRecords).includes(baseline.name));
  ctx.phase='pin-lock';await page.getByRole('button',{name:'Lock downloads',exact:true}).click();await page.getByLabel('Device PIN',{exact:true}).fill('00000000');await page.getByRole('button',{name:'Unlock downloads',exact:true}).click();await page.getByText('Incorrect device PIN',{exact:true}).waitFor();
  await page.getByLabel('Device PIN',{exact:true}).fill(pin);await page.getByRole('button',{name:'Unlock downloads',exact:true}).click();await page.getByText('Offline access until',{exact:false}).waitFor();await closeDrawer(page,'RockDB downloads');
  ctx.phase='offline-worker-preflight';ctx.report.offlineWorker=await page.evaluate(async()=>({controlled:!!navigator.serviceWorker.controller,shellCached:!!await caches.match('/')}));
  assert(ctx.report.offlineWorker.controlled&&ctx.report.offlineWorker.shellCached,'Offline shell must be cached and controlling the page');
  ctx.phase='offline-reload';ctx.expectedFault='offline';const offlineStart=ctx.network.length;await context.setOffline(true);await page.reload();await page.getByText('Unlock a saved area to explore offline.',{exact:true}).waitFor();
  await page.getByLabel('Device PIN',{exact:true}).fill(pin);await page.getByRole('button',{name:'Unlock downloads',exact:true}).click();await page.locator('.explorer-map canvas').waitFor();
  await select(page,baseline);await photos(page,baseline);await screenshot(ctx,'offline-place');await closeDrawer(page);await mobileView(page,'Map');
  const box=await page.locator('.explorer-map').boundingBox();assert(box);
  await poll(async()=>{await page.mouse.click(box.x+box.width/2,box.y+box.height/2);return await page.locator('[data-ui=drawer-title]').filter({hasText:baseline.name}).isVisible();},'Saved place marker could not be selected offline');
  assert.equal(new URL(page.url()).searchParams.get('selected'),baseline.id);await closeDrawer(page);await screenshot(ctx,'offline-map');
  const offlineTiles=ctx.network.slice(offlineStart).filter(n=>n.path.startsWith('/api/v1/explorer/tiles/'));
  assert(offlineTiles.some(n=>n.status===200&&n.serviceWorker),'No offline tile was served by the saved-data worker');
  assert(!offlineTiles.some(n=>[401,403,500,503].includes(n.status)),'Saved map access failed');
  ctx.phase='reconnect';ctx.expectedFault=null;
  if(ctx.project.browser==='firefox'){
    // This runtime restores real networking without emitting window.online.
    // Exercise an actual user reload instead of manufacturing that event.
    ctx.report.reconnect={method:'browser-reload'};await context.setOffline(false);await page.reload({waitUntil:'domcontentloaded'});
  }else{
    ctx.report.reconnect={method:'online-event'};const onlinePage=page.waitForEvent('framenavigated',{predicate:f=>f===page.mainFrame()&&new URL(f.url()).origin===ORIGIN});
    await context.setOffline(false);await onlinePage;await page.waitForLoadState('domcontentloaded');
  }
  await page.locator('.explorer-map canvas').waitFor();await settled(page);await page.getByText('Offline · saved places and map coverage',{exact:true}).waitFor({state:'hidden'});
  assert.equal((await api(page,'/platform-api/v1/auth/session')).user.id,ctx.userId);
  ctx.phase='viewer-sign-out';ctx.authenticated=false;await signOut(page);
  ctx.phase='contributor-sign-in';
  const second=await login(page,ctx.credentials,'contributor_a');ctx.authenticated=true;assert.notEqual(second.user.id,ctx.userId);
  await page.getByRole('button',{name:'Downloads',exact:true}).click();await page.getByText('No saved areas yet.',{exact:true}).waitFor();assert.equal(await page.getByRole('button',{name:'Unlock downloads',exact:true}).count(),0);
  assert.equal((await records(page,'pack:')).length,1,'Account isolation must be tested while the first account pack exists');await screenshot(ctx,'account-isolation');await closeDrawer(page,'RockDB downloads');
  ctx.phase='contributor-sign-out';ctx.authenticated=false;await signOut(page);ctx.phase='viewer-sign-in';
  assert.equal((await login(page,ctx.credentials,'viewer')).user.id,ctx.userId);ctx.authenticated=true;
  await page.getByRole('button',{name:'Downloads',exact:true}).click();await page.getByLabel('Device PIN',{exact:true}).fill(pin);await page.getByRole('button',{name:'Unlock downloads',exact:true}).click();await page.getByText('Offline access until',{exact:false}).waitFor();
  ctx.phase='delete-pack';await page.getByRole('button',{name:/^Delete download /u}).click();await poll(async()=>(await records(page,'pack:')).length===0,'Download deletion failed');
  assert.equal((await records(page,ctx.userId+':'+device.id+':asset:')).length,0);
  ctx.phase='revoke-device';await page.getByRole('button',{name:'Revoke this device',exact:true}).click();await poll(async()=>(await records(page,'device:')).some(r=>r.value.id===device.id&&r.value.revoked),'Device was not revoked');
  const status=await api(page,`/platform-api/v1/rockdb/offline/devices/${device.id}/status`);assert.equal(status.revoked,true);await ctx.markRevoked(device.id);await closeDrawer(page,'RockDB downloads');
}
export const JOURNEYS={'android-speed':androidSpeed,'stack-speed':stackSpeed,'stack-parity':stackParity,'stack-panels':stackParity,offline,explorer,geography,layers,preferences,recovery,'map-startup':mapStartup,'map-performance':mapPerformance,'stack-performance':stackPerformance,'stack-startup':stackPerformance};
