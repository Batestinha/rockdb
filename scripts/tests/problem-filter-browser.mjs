// Product UI fixture: real production bundle, disposable source records, no live accounts.
import assert from 'node:assert/strict';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {chromium} from 'playwright-core';
const root=path.resolve(import.meta.dirname,'../..'),dist=path.join(root,'apps/catalog-web/dist');
const evidence=process.env.APPROACH_EVIDENCE;assert(evidence);await mkdir(evidence,{recursive:true});
const origin='https://rockdb.fixture.invalid',source='10000000-0000-4000-8000-000000000001';
const id=n=>`10000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const record=(n,name,kind,parent,hasProblems)=>({id:`rockdev:${source}:${id(n)}`,subjectId:id(n),sourceId:source,source:'ROCKDEV',name,kind,
 parentId:parent?`rockdev:${source}:${id(parent)}`:null,description:'',context:false,lifecycle:'DEVELOPMENT_STARTED',rootIds:[],
 geometry:{type:'Point',coordinates:[-9.1+n*.001,38.44]},extent:null,revision:1,updatedAt:'2026-10-24T00:00:00Z',details:{},media:[],provenance:{},hasProblems,hasChildren:hasProblems});
const items=[record(2,'Photo only boulder','BOULDER',null,false),record(3,'Developed boulder','BOULDER',null,true),record(4,'Problem 1','PROBLEM',3,false)];
const report=[];
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_BINARY,args:['--no-sandbox','--disable-dev-shm-usage']});
try{for(const width of process.env.FILTER_WIDTH?[Number(process.env.FILTER_WIDTH)]:[1440,390]){
 const context=await browser.newContext({viewport:{width,height:900},locale:'en-GB',isMobile:width===390,hasTouch:width===390,serviceWorkers:'block'});
 try{
  await context.addInitScript(()=>localStorage.setItem('topomare-ui-preferences-v1',JSON.stringify({version:1,theme:'dark',language:'en'})));
  const page=await context.newPage(),errors=[],requests=[];
  page.on('pageerror',e=>errors.push(String(e)));
  await context.route('**/*',async route=>{
   const u=new URL(route.request().url());assert.equal(u.origin,origin,'Fixture must not contact external services');
   const send=(body,type='application/json')=>route.fulfill({status:200,contentType:type,body:typeof body==='string'||Buffer.isBuffer(body)?body:JSON.stringify(body)});
   if(u.pathname==='/platform-api/v1/auth/session')return send({authenticated:true,user:{id:id(99),displayName:'Fixture'}});
   if(['/api/v1/explorer/map','/api/v1/explorer/items'].includes(u.pathname)){
    requests.push({path:u.pathname,hide:u.searchParams.get('hideEmptyBoulders')});
    const visible=items.filter(i=>u.searchParams.get('hideEmptyBoulders')!=='true'||i.kind!=='BOULDER'||i.hasProblems);
    return send({schemaVersion:1,contract:'rockdb.explorer-page.v1',items:visible,total:visible.length,unlocated:0,revision:'fixture-v1',limit:5000,offset:0});
   }
   if(u.pathname==='/api/v1/explorer/maps')return send({schemaVersion:1,contract:'topomare.maps-2d-provider.v1',revision:'fixture',sources:[]});
   if(u.pathname.startsWith('/api/'))return send({schemaVersion:1,records:[],limited:false});
   const asset=path.resolve(dist,'.'+(u.pathname==='/'?'/index.html':u.pathname));assert(asset.startsWith(dist+'/'));
   try{return send(await readFile(asset),asset.endsWith('.html')?'text/html':asset.endsWith('.js')?'text/javascript':asset.endsWith('.css')?'text/css':asset.endsWith('.svg')?'image/svg+xml':'application/octet-stream');}
   catch{return route.fulfill({status:404,body:''});}
  });
  await page.goto(origin+'/?view=list&mode=FLAT');
  const rows=page.locator('[data-node-id]').filter({visible:true});
  await page.getByRole('button',{name:'Developed boulder',exact:true}).filter({visible:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Photo only boulder',exact:true}).count(),0);
  if(width<800&&!await page.getByRole('button',{name:'Filters',exact:true}).isVisible())await page.getByRole('button',{name:'Open search',exact:true}).click();
  await page.getByRole('button',{name:'Filters',exact:true}).click();
  const filter=page.getByRole('checkbox',{name:'Hide boulders without problems',exact:true});
  assert(await filter.isChecked(),'Initially on');await filter.uncheck();
  await page.getByRole('button',{name:/^close$/iu}).click();
  await page.getByRole('button',{name:'Photo only boulder',exact:true}).filter({visible:true}).waitFor();
  await page.reload();await page.getByRole('button',{name:'Photo only boulder',exact:true}).filter({visible:true}).waitFor();
  if(width<800&&!await page.getByRole('button',{name:'Filters',exact:true}).isVisible())await page.getByRole('button',{name:'Open search',exact:true}).click();
  await page.getByRole('button',{name:'Filters',exact:true}).click();assert.equal(await filter.isChecked(),false,'Choice survives reload');
  await filter.waitFor({state:'visible'});await page.locator('.ant-drawer-content-wrapper').evaluate(e=>Promise.all(e.getAnimations().map(a=>a.finished)));await page.screenshot({path:path.join(evidence,width+'-filter.png')});
  await filter.check();await page.getByRole('button',{name:/^close$/iu}).click();
  await page.waitForFunction(()=>!document.body.textContent.includes('Photo only boulder'));
  await page.getByRole('button',{name:'Map',exact:true}).click();
  assert(requests.some(r=>r.path.endsWith('/map')&&r.hide==='false'),'Map receives unchecked filter');
  assert(requests.some(r=>r.path.endsWith('/map')&&r.hide==='true'),'Map receives checked filter');
  assert.equal(await page.evaluate(()=>localStorage.getItem('rockdb-hide-boulders-without-problems-v1')),'true');
  assert.deepEqual(errors,[]);report.push({width,defaultHidden:true,uncheckingShowsPhotoOnly:true,choicePersists:true,mapAndListFilter:true,errors});
 }catch(error){const p=context.pages()[0];await p.screenshot({path:path.join(evidence,width+'-failure.png')});console.log(JSON.stringify({width,buttons:await p.getByRole('button').allTextContents()}));throw error;}finally{await context.close();}
}}finally{await browser.close();}
await writeFile(path.join(evidence,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
