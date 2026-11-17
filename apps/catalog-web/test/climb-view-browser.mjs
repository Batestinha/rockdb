import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';

const server=await createServer({root:fileURLToPath(new URL('./fixtures/climb-view/',import.meta.url)),configFile:false,
 cacheDir:process.env.VITE_CACHE_DIR??'/tmp/rockdb-climb-view-vite',esbuild:{jsx:'automatic'},
 server:{host:'127.0.0.1',port:0,fs:{allow:[fileURLToPath(new URL('../../../..',import.meta.url))]}}});
let browser;
try{
 await server.listen();browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH,
  args:['--no-sandbox','--disable-dev-shm-usage','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
 for(const kind of ['ROUTE','PROBLEM'])for(const language of ['en','pt'])for(const width of [1440,390]){
  const hostName=kind==='PROBLEM'?'Boulder fixture':'Penedo do Boi',climbName=kind==='PROBLEM'?'Problem fixture':'Cinc segons';
  const page=await browser.newPage({viewport:{width,height:1000}}),errors=[];
  page.setDefaultTimeout(15_000);page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/api/**',route=>route.fulfill({status:200,contentType:'application/json',body:'[]'}));
  await page.goto(`${server.resolvedUrls.local[0]}?kind=${kind}&language=${language}&view=list&selected=climb&tab=media`,{waitUntil:'domcontentloaded',timeout:45_000});
  const routePanel=page.locator('.rockdb-climb-panel');
  await routePanel.locator('img').waitFor();
  await routePanel.getByText('Cabo da Roca',{exact:true}).first().waitFor();
  assert.equal(await routePanel.getByText('RockDev',{exact:true}).count(),kind==='ROUTE'?1:0);
  assert.equal(await routePanel.getByText('RockIngest',{exact:true}).count(),0);
  assert.equal(await routePanel.locator('polyline').count(),1);
  assert.equal(await routePanel.locator('.rockexplorer-breadcrumb').count(),0);
  const choose=(panel,key)=>panel.locator('.rockexplorer-place-section-buttons button').nth(['overview','climbing','access','history','sources'].indexOf(key)).click();
  assert.deepEqual(await routePanel.locator('.rockexplorer-place-section-buttons button').allTextContents(),language==='pt'?['Visão geral','Croquis','Estacionamento e Aproximação','Histórico','Fontes']:['Overview','Topos','Parking and Approach','History','Sources']);
  assert.equal(await routePanel.getByText(language==='pt'?'Desenvolvimento avançado':'Advanced development',{exact:true}).count(),0);
  assert.equal(await routePanel.getByText(language==='pt'?'Sequência de largos incompleta':'Pitch sequence incomplete',{exact:true}).count(),0);
  assert.match(await routePanel.innerText(),/6b/);
  assert.equal(await routePanel.locator('.explorer-panel-title h4').innerText(),climbName);
  assert((await routePanel.innerText()).includes('Downclimb the slab on the right.'));
  await choose(routePanel,'access');
  assert(!(await routePanel.innerText()).includes('Downclimb the slab on the right.'));
  assert((await routePanel.innerText()).includes('Keep the gate closed.'));
  await routePanel.getByText('Park beside the old wall.',{exact:true}).waitFor();
  assert((await routePanel.innerText()).includes('Follow the signed path to the sector.'));
  assert.equal(await routePanel.locator('.explorer-panel-title h4').innerText(),climbName);
  assert.equal(await routePanel.getByRole('button',{name:/^(Parking and Approach|Estacionamento e Aproximação) ·/}).count(),0);
  assert.equal(await routePanel.getByRole('button',{name:language==='pt'?'Ver topo':'View topo',exact:true}).count(),0);
  await choose(routePanel,'history');
  assert((await routePanel.innerText()).includes('First climbed by Ana.'));
  assert((await routePanel.innerText()).includes('about 1998'));
  await choose(routePanel,'climbing');
  for(const place of ['Farol Sul','Arribas Direitas','Synthetic region whereabouts'])assert(!(await routePanel.innerText()).includes(place));
  await choose(routePanel,'sources');
  assert((await routePanel.innerText()).includes('Synthetic region whereabouts'));
  await choose(routePanel,'climbing');
  if(kind==='ROUTE'&&width===390&&language==='en'&&process.env.CLIMB_VIEW_SCREENSHOT){
   await page.locator('#workspace-context').evaluate(panel=>{panel.scrollTop=0;});
   await page.screenshot({path:process.env.CLIMB_VIEW_SCREENSHOT});console.log('Saved climb-card visual evidence');
  }
  const row=page.locator('[data-node-id="climb"]').first();
  assert.equal(await row.locator('button[aria-expanded]').count(),0);
  assert.equal(await row.getByRole('button',{name:language==='pt'?'Mostrar no mapa':'Show on map',exact:true}).count(),0);
  await routePanel.getByRole('button',{name:hostName,exact:true}).click();
  const rockPanel=page.locator('.explorer-detail-panel[aria-label="'+hostName+'"]');
  await choose(rockPanel,'access');
  assert((await rockPanel.innerText()).includes('Two or three days after rain.'));
  await rockPanel.getByText('Park beside the old wall.',{exact:true}).waitFor();
  assert((await rockPanel.innerText()).includes('Follow the signed path to the sector.'));
  assert.equal(await rockPanel.locator('.explorer-panel-title h4').innerText(),hostName);
  await choose(rockPanel,'climbing');
  await rockPanel.locator('img').waitFor();assert.equal(await rockPanel.locator('polyline').count(),1);
  await rockPanel.getByRole('button',{name:climbName,exact:true}).first().click();
  await routePanel.locator('img').waitFor();assert.equal(await routePanel.locator('.rockexplorer-place-section-buttons button').nth(1).getAttribute('aria-current'),'page');
  if(language==='en'&&width===390)for(const preparation of ['ORIGINAL_PRESERVED','MISSING','STALE']){
   await page.goto(`${server.resolvedUrls.local[0]}?kind=${kind}&language=en&preparation=${preparation}&view=list&selected=climb&tab=climbing`,{waitUntil:'domcontentloaded'});
   await routePanel.locator('img').waitFor();
   assert.equal(await routePanel.locator('polyline').count(),0,preparation+' must not add lines over the source photo');
   await routePanel.getByText('Source photo · cleanup not verified',{exact:true}).waitFor();
   await routePanel.getByRole('button',{name:hostName,exact:true}).click();
   await choose(rockPanel,'climbing');await rockPanel.locator('img').waitFor();
   assert.equal(await rockPanel.locator('polyline').count(),0,'Cliff/boulder view must use the same cleanup rule');
  }
  assert.deepEqual(errors,[]);console.log(`${kind}/${language}/${width}: dedicated climb card; no geographic trail or position; host topo and source evidence remain available`);
  await page.close();
 }
}finally{await browser?.close();await server.close();}
