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
 for(const language of ['en','pt'])for(const width of [1440,390]){
  const page=await browser.newPage({viewport:{width,height:1000}}),errors=[];
  page.setDefaultTimeout(15_000);page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/api/**',route=>route.fulfill({status:200,contentType:'application/json',body:'[]'}));
  await page.goto(`${server.resolvedUrls.local[0]}?language=${language}&view=list&selected=climb&tab=media`,{waitUntil:'domcontentloaded',timeout:45_000});
  const routePanel=page.locator('.explorer-detail-panel[aria-label="Cinc segons"]');
  await routePanel.locator('img').waitFor();
  assert.equal(await routePanel.locator('polyline').count(),1);
  assert.equal(await routePanel.locator('.rockexplorer-breadcrumb').getByText('Cinc segons').count(),0);
  assert.equal(await routePanel.locator('[aria-label="'+(language==='pt'?'Secções do local':'Place sections')+'"]').count(),0);
  assert.equal(await routePanel.getByText(language==='pt'?'Desenvolvimento avançado':'Advanced development',{exact:true}).count(),0);
  assert.equal(await routePanel.getByText(language==='pt'?'Sequência de largos incompleta':'Pitch sequence incomplete',{exact:true}).count(),0);
  assert.match(await routePanel.innerText(),/6b/);
  if(width===390&&language==='en'&&process.env.CLIMB_VIEW_SCREENSHOT)await routePanel.screenshot({path:process.env.CLIMB_VIEW_SCREENSHOT});
  const row=page.locator('[data-node-id="climb"]').first();
  assert.equal(await row.locator('button[aria-expanded]').count(),0);
  await routePanel.getByRole('button',{name:'Penedo do Boi',exact:true}).click();
  const rockPanel=page.locator('.explorer-detail-panel[aria-label="Penedo do Boi"]');
  await rockPanel.getByText(language==='pt'?'Fotografias e topos':'Photos & Topos',{exact:true}).click();
  await rockPanel.locator('img').waitFor();assert.equal(await rockPanel.locator('polyline').count(),1);
  await rockPanel.getByRole('button',{name:'Cinc segons',exact:true}).click();
  await routePanel.locator('img').waitFor();assert.equal(await routePanel.locator('[aria-label="'+(language==='pt'?'Secções do local':'Place sections')+'"]').count(),0);
  assert.deepEqual(errors,[]);console.log(`${language}/${width}: route is a climb; cliff owns topo navigation; accepted line is visible`);
  await page.close();
 }
}finally{await browser?.close();await server.close();}
