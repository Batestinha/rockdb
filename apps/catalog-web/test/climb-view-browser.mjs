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
  assert.equal(await routePanel.locator('polyline').count(),1);
  assert.equal(await routePanel.locator('.rockexplorer-breadcrumb').count(),0);
  assert.equal(await routePanel.locator('[aria-label="'+(language==='pt'?'Secções do local':'Place sections')+'"]').count(),0);
  assert.equal(await routePanel.getByText(language==='pt'?'Desenvolvimento avançado':'Advanced development',{exact:true}).count(),0);
  assert.equal(await routePanel.getByText(language==='pt'?'Sequência de largos incompleta':'Pitch sequence incomplete',{exact:true}).count(),0);
  assert.match(await routePanel.innerText(),/6b/);
  assert.equal(await routePanel.locator('.rockdb-climb-detail > .rockexplorer-problem').count(),1);
  for(const place of ['Cabo da Roca','Farol Sul','Arribas Direitas','Synthetic region whereabouts'])assert(!(await routePanel.innerText()).includes(place));
  await routePanel.locator('.rockdb-climb-evidence > summary').click();
  assert((await routePanel.innerText()).includes('Synthetic region whereabouts'));
  await routePanel.locator('.rockdb-climb-evidence > summary').click();
  if(kind==='ROUTE'&&width===390&&language==='en'&&process.env.CLIMB_VIEW_SCREENSHOT){
   await page.locator('#workspace-context').evaluate(panel=>{panel.scrollTop=0;});
   await page.screenshot({path:process.env.CLIMB_VIEW_SCREENSHOT});console.log('Saved climb-card visual evidence');
  }
  const row=page.locator('[data-node-id="climb"]').first();
  assert.equal(await row.locator('button[aria-expanded]').count(),0);
  assert.equal(await row.getByRole('button',{name:language==='pt'?'Mostrar no mapa':'Show on map',exact:true}).count(),0);
  await routePanel.getByRole('button',{name:hostName,exact:true}).click();
  const rockPanel=page.locator('.explorer-detail-panel[aria-label="'+hostName+'"]');
  await rockPanel.getByText(language==='pt'?'Fotografias e topos':'Photos & Topos',{exact:true}).click();
  await rockPanel.locator('img').waitFor();assert.equal(await rockPanel.locator('polyline').count(),1);
  await rockPanel.getByRole('button',{name:climbName,exact:true}).click();
  await routePanel.locator('img').waitFor();assert.equal(await routePanel.locator('[aria-label="'+(language==='pt'?'Secções do local':'Place sections')+'"]').count(),0);
  assert.deepEqual(errors,[]);console.log(`${kind}/${language}/${width}: dedicated climb card; no geographic trail or position; host topo and source evidence remain available`);
  await page.close();
 }
}finally{await browser?.close();await server.close();}
