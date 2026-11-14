import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import react from '@vitejs/plugin-react';
import {chromium} from 'playwright-core';
const root=fileURLToPath(new URL('./fixtures/quality',import.meta.url));
const server=await createServer({configFile:false,root,plugins:[react()],server:{host:'127.0.0.1',port:0,fs:{allow:[fileURLToPath(new URL('../../../..',import.meta.url))]}}});
let browser,page;const errors=[];
try{
  await server.listen();const address=server.httpServer.address();assert.equal(typeof address,'object');
  browser=await chromium.launch({headless:true,args:['--no-sandbox']});page=await browser.newPage();
  page.setDefaultTimeout(30000);page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api/**',route=>route.abort());
  const quality=()=>page.locator('[aria-label="Climb quality"]');
  const open=async()=>{await page.goto(`http://127.0.0.1:${address.port}`);await quality().getByText('Not rated',{exact:true}).waitFor();};
  const save=async()=>{await page.getByRole('button',{name:'Save',exact:true}).click();await page.waitForFunction(()=>document.querySelector('[data-testid="saved"]')?.textContent!=='null');return JSON.parse(await page.getByTestId('saved').textContent());};
  await open();assert.equal((await save()).stars,null);
  await open();await quality().getByText('0 stars',{exact:true}).click();assert.equal((await save()).stars,0);
  await open();await quality().getByText('0 stars',{exact:true}).click();
  await page.getByRole('combobox',{name:'Who can see this'}).press('ArrowDown');await page.getByTitle('Only me',{exact:true}).click();
  assert.equal(await page.getByRole('checkbox',{name:'Count my quality rating anonymously'}).isChecked(),false);
  await page.getByRole('checkbox',{name:'Count my grade vote anonymously'}).check();
  const gradeOnly=await save();assert.equal(gradeOnly.countPrivateVote,true);assert.equal(gradeOnly.countPrivateQualityVote,false);
  await open();await quality().getByText('0 stars',{exact:true}).click();
  await page.getByRole('combobox',{name:'Who can see this'}).press('ArrowDown');await page.getByTitle('Only me',{exact:true}).click();
  await page.getByRole('checkbox',{name:'Count my quality rating anonymously'}).check();
  const qualityOnly=await save();assert.equal(qualityOnly.stars,0);assert.equal(qualityOnly.countPrivateQualityVote,true);assert.equal(qualityOnly.countPrivateVote,false);
  assert.deepEqual(errors,[]);console.log('Quality browser fixture passed: unrated, zero and separate private consent.');
}catch(error){console.error(JSON.stringify({pageErrors:errors,body:await page?.locator('body').innerText().catch(()=>null)}));throw error;}
finally{await browser?.close();await server.close();}
