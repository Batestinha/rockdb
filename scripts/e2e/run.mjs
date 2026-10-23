import assert from 'node:assert/strict';
import {readFile,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {chromium,firefox} from 'playwright-core';
import {options,selectProjects,ORIGIN,UUID,save,scrub,accepted,readOptionalJson} from './core.mjs';
import {login,verifyBuild,api,revoke,screenshot,photos,navigate,select} from './browser.mjs';
import {preflight,JOURNEYS} from './journeys.mjs';
process.umask(0o077);
const args=options(process.argv.slice(2),['credentials','output','proof','project','case','mode']);
assert(args.credentials?.startsWith('/')&&args.output?.startsWith('/')&&args.proof?.startsWith('/'));
assert(['run','cleanup'].includes(args.mode));if(args.case)assert(Object.hasOwn(JOURNEYS,args.case),'Unknown case');
const proof=JSON.parse(await readFile(args.proof,'utf8')),projects=selectProjects(args.project);
const ledgerPath=join(args.output,'devices.json');let devices=await readOptionalJson(ledgerPath,[]),writeQueue=Promise.resolve();
const flush=()=>writeQueue;
const persist=()=>{writeQueue=writeQueue.then(()=>save(ledgerPath,devices));return writeQueue;};
const markRevoked=async id=>{const device=devices.find(d=>d.id===id);assert(device);device.revoked=true;device.revokedAt=new Date().toISOString();await persist();};
const hardware=process.env.ROCKDB_E2E_HARDWARE==='1';
const launch=browser=>({chromium,firefox}[browser]).launch({headless:false,...(browser==='chromium'?{args:['--disable-dev-shm-usage',...(hardware?['--enable-gpu','--use-gl=angle','--use-angle=gl']:['--enable-unsafe-swiftshader'])]}:{firefoxUserPrefs:hardware?{}:{'webgl.force-enabled':true,'gfx.webrender.all':true,'gfx.webrender.software':true}})});
async function newContext(browser,project){
  const context=await browser.newContext({viewport:project.mobile?{width:390,height:844}:{width:1440,height:1000},locale:'en-US',hasTouch:project.mobile,...(project.mobile&&project.browser==='chromium'?{isMobile:true}:{}),serviceWorkers:'allow'});
  await context.addCookies([{name:'topomare-ui-preferences-v1',value:encodeURIComponent(JSON.stringify({version:1,language:'en',theme:'light'})),domain:'.topomare.de',path:'/',secure:true,sameSite:'Lax'}]);
  await context.addInitScript(()=>{if(location.hostname!=='rockdb.topomare.de')return;
    if(!localStorage.getItem('topomare-ui-preferences-v1'))localStorage.setItem('topomare-ui-preferences-v1',JSON.stringify({version:1,language:'en',theme:'light'}));
    if(!localStorage.getItem('rockdb-language-v1'))localStorage.setItem('rockdb-language-v1','en');
  });return context;
}
async function cleanupDevices(projectId){
  await flush();const pending=devices.filter(d=>!d.revoked&&(!projectId||d.project===projectId));if(!pending.length)return {passed:true};
  const browser=await launch('chromium');const errors=[];
  try{for(const role of [...new Set(pending.map(d=>d.role))]){
    const context=await newContext(browser,{mobile:false,browser:'chromium'}),page=await context.newPage();page.setDefaultTimeout(45000);
    try{await login(page,args.credentials,role);for(const device of pending.filter(d=>d.role===role)){await revoke(page,device);await markRevoked(device.id);}}
    catch{errors.push({role,error:'Exact device cleanup could not be verified'});}finally{await context.close();}
  }}finally{await browser.close();}return {passed:errors.length===0,errors};
}
if(args.mode==='cleanup'){
  const result=await cleanupDevices();await save(join(args.output,'device-cleanup.json'),result);if(!result.passed)process.exitCode=1;
}else{
  const reports={},summary={contract:'rockdb.live-e2e.v1',release:proof,projects:projects.map(p=>p.id),reports,startedAt:new Date().toISOString(),passed:false};
  const suiteDeadline=Date.now()+90*60*1000;
  for(const project of projects){
    if(Date.now()>=suiteDeadline)break;
    const output=join(args.output,project.id);await mkdir(output,{mode:0o700});
    const report={project,cases:[],errors:[],coverageGaps:[],cleanup:{passed:false},passed:false};reports[project.id]=report;
    let browser,context,page,hardTimer;
    const ctx={project,report,output,devices,proof,credentials:args.credentials,flush,markRevoked,authenticated:false,expectedFault:null,network:[],runId:args.output.split('/').at(-1),caseName:'startup'};
    try{
      browser=await launch(project.browser);report.browserVersion=browser.version();hardTimer=setTimeout(()=>void browser.close(),args.case==='stack-performance'?20*60*1000:12*60*1000);
      if(project.browser==='chromium'){
        const cdp=await browser.newBrowserCDPSession();const {gpu}=await cdp.send('SystemInfo.getInfo');await cdp.detach();
        report.rendering={requested:hardware?'hardware':'software',renderer:gpu.auxAttributes?.glRenderer,compositor:gpu.featureStatus?.gpu_compositing,webgl:gpu.featureStatus?.webgl};
        if(hardware)assert(report.rendering.compositor==='enabled'&&report.rendering.webgl==='enabled'&&!/swiftshader|llvmpipe|softpipe|software/iu.test(report.rendering.renderer??''),'Hardware rendering qualification failed');
      }
      context=await newContext(browser,project);page=await context.newPage();page.setDefaultTimeout(45000);page.setDefaultNavigationTimeout(45000);Object.assign(ctx,{browser,context,page});
      // Anonymous checks use an independent cookie jar and real protected endpoints.
      const anonymous=await browser.newContext();
      try{for(const path of ['/api/v1/explorer/items','/api/v1/explorer/maps']){
        const r=await anonymous.request.get(ORIGIN+path,{maxRedirects:0});assert([401,403].includes(r.status()),'Anonymous explorer request was not denied');
      }}finally{await anonymous.close();}
      const requestFaults=new WeakMap();
      page.on('request',request=>requestFaults.set(request,ctx.expectedFault));
      page.on('pageerror',error=>{if(ctx.authenticated)report.errors.push({case:ctx.caseName,type:'pageerror',message:scrub(error.message)});});
      page.on('response',response=>{
        const url=new URL(response.url());if(!ctx.authenticated||![ORIGIN,'https://rockdev.topomare.de'].includes(url.origin)||!url.pathname.startsWith('/api/'))return;
        // Injected route aborts never create HTTP error responses. Exempt only
        // responses produced while the browser is deliberately fully offline.
        const item={case:ctx.caseName,origin:url.origin,path:url.pathname,status:response.status(),serviceWorker:response.fromServiceWorker(),expected:requestFaults.get(response.request())==='offline'};
        if(ctx.network.length<5000)ctx.network.push(item);
        if(item.status>=400&&!item.expected){
          const failure={...item,type:'response'};report.errors.push(failure);
          // Keep only a bounded machine-readable code, never response bodies.
          void response.json().then(body=>{if(typeof body?.error==='string'&&/^[a-z][a-z0-9_]{0,79}$/u.test(body.error))failure.errorCode=body.error;}).catch(()=>{});
        }
      });
      page.on('requestfailed',request=>{
        if(!ctx.authenticated)return;const url=new URL(request.url()),error=request.failure()?.errorText??'';
        if(url.origin!==ORIGIN||!url.pathname.startsWith('/api/')||/abort|cancel/iu.test(error))return;
        const fault=requestFaults.get(request);if(fault&&(fault==='offline'||url.pathname.startsWith(fault)))return;
        report.errors.push({case:ctx.caseName,type:'requestfailed',path:url.pathname,message:scrub(error)});
      });
      const enrollmentPattern='**/platform-api/v1/rockdb/offline/devices/enroll',enrollmentRoute=async route=>{
        const request=route.request();if(request.method()!=='POST'){await route.continue();return;}
        try{const id=request.postDataJSON().deviceId;assert(UUID.test(id)&&ctx.userId);if(!devices.some(d=>d.id===id)){
          devices.push({id,userId:ctx.userId,role:project.role,project:project.id,createdAt:new Date().toISOString(),revoked:false});await persist();
        }await route.continue();}catch{report.errors.push({type:'ledger',message:'Device enrollment stopped because its cleanup ledger could not be saved'});await route.abort();}
      };
      ctx.caseName='login';const session=await login(page,args.credentials,project.role);ctx.userId=session.user.id;ctx.authenticated=true;
      ctx.caseName='explorer-startup';await page.locator('.rockexplorer-map canvas.maplibregl-canvas').waitFor();
      await verifyBuild(page,proof);
      if(['stack-speed','android-speed','map-startup','map-performance','stack-performance','stack-startup','stack-parity','stack-panels'].includes(args.case))ctx.fixture=await api(page,'/api/v1/explorer/items?limit=1');else await preflight(ctx);
      report.cases.push({name:'login-build-preflight',passed:true});
      const names=project.full?(args.case?[args.case]:Object.keys(JOURNEYS)):['role-smoke'];
      for(const name of names){
        ctx.caseName=name;ctx.phase=name;ctx.expectedFault=null;const start=Date.now();const before=report.errors.length;
        try{
          // Keep ordinary browsing cache behavior; enrollment alone needs this durable request barrier.
          if(name==='offline'){
            await context.route(enrollmentPattern,enrollmentRoute);
            ctx.stopEnrollmentInterception=()=>context.unroute(enrollmentPattern,enrollmentRoute);
          }
          if(name==='role-smoke'){await navigate(page,'q='+encodeURIComponent(ctx.baseline.name));await select(page,ctx.baseline);await photos(page,ctx.baseline);assert.equal(await page.title(),'RockDB');assert.equal(await page.getByRole('button',{name:/accept|publish|final stamp/iu}).count(),0);await screenshot(ctx,'role-explorer');}
          else await JOURNEYS[name](ctx);
          assert.equal(report.errors.length,before,'Unexpected browser/network errors');report.cases.push({name,passed:true,durationMs:Date.now()-start});
        }catch(error){report.cases.push({name,phase:ctx.phase,passed:false,durationMs:Date.now()-start,message:ctx.authenticated||error.authStage?scrub(error.message):'Authentication transition failed'});
          if(ctx.authenticated)await screenshot(ctx,'failure-'+name).catch(()=>{});
        }finally{if(name==='offline')await context.unroute(enrollmentPattern,enrollmentRoute);await flush();await save(join(output,'report.json'),report);}
        console.log(JSON.stringify({project:project.id,case:name,passed:report.cases.at(-1).passed}));
      }
      ctx.caseName='release-dataset-readback';await verifyBuild(page,proof);
      const current=await api(page,'/api/v1/explorer/items?limit=1');assert.equal(current.revision,ctx.fixture.revision,'Live dataset changed during project; rerun against a fresh snapshot');
      report.passed=report.cases.every(c=>c.passed)&&report.errors.length===0;
    }catch(error){report.cases.push({name:ctx.caseName,passed:false,message:ctx.authenticated||error.authStage?scrub(error.message):'Browser startup or machine authentication failed'});
      if(ctx.authenticated)await screenshot(ctx,'failure-startup').catch(()=>{});
    }
    finally{
      clearTimeout(hardTimer);await context?.close().catch(()=>{});await browser?.close().catch(()=>{});
      try{report.cleanup=await cleanupDevices(project.id);}catch{report.cleanup={passed:false,error:'Device cleanup failed'};}
      if(!report.cleanup.passed)report.passed=false;
      report.network=ctx.network;await save(join(output,'report.json'),report);await save(join(args.output,'report.json'),summary);
    }
  }
  summary.passed=accepted(reports,projects);summary.finishedAt=new Date().toISOString();await save(join(args.output,'report.json'),summary);
  console.log(JSON.stringify({passed:summary.passed,projects:projects.map(p=>({id:p.id,passed:reports[p.id]?.passed??false,cleanup:reports[p.id]?.cleanup}))}));if(!summary.passed)process.exitCode=1;
}
