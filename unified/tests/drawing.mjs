// The photo canvas: Drawpile embedded over the selected photograph inside Explore. A stand-in editor frame speaks the
// workflow bridge, so this proves the parent side: isolation, the verified manifest, scoped launches, verify-before-switch,
// Back closing the drawing first, the refreshed gallery, and the own-tab editor where the page is not isolated.
import {chromium} from 'playwright-core'
import {readFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
import {join} from 'node:path'

const site='https://rockdb.topomare.test/',editorOrigin='https://rockdevdraw.topomare.test',photos='https://rockdevphotos.topomare.test'
const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||join(process.env.HOME,'.local','bin','chromium'),headless:true,
  args:['--disable-dev-shm-usage','--enable-unsafe-swiftshader','--disable-background-networking']})
const rockId='7231a908-3576-4355-adc5-738e72b549ab',photoId='0b7c5e2a-91d4-4f6b-8a3e-5d2c1b0a9f8e'
const A='a1111111-1111-4111-8111-111111111111',B='b2222222-2222-4222-8222-222222222222'
const sector={id:'sector',kind:'SECTOR',name:'Ridge'}
const rock={id:rockId,kind:'BOULDER',name:'Stone',parentId:'sector',revision:3,description:'',source:'ROCKEXPLORER',lifecycle:'DEVELOPMENT_STARTED',hasProblems:true,hasChildren:true,media:[],
  geometry:{type:'Point',coordinates:[-9,38]},extent:null,path:[sector,{id:rockId,kind:'BOULDER',name:'Stone'}],details:{},
  view:{record:{},children:[],access:[],ancestors:[sector],counts:{climbs:2,problems:2,routes:0,pitches:0},credits:[]}}
const pageData={items:[rock],offset:0,limit:36,total:1,unlocated:0,revision:'1'}
const access={user:{id:'72ce4bb0-6094-4e84-b0cd-b3b43e5d5562',displayName:'Alex'},development:true,actions:['rockdev.curate','rockdev.photo.add','rockdev.topo.draw'],ingest:null}
const record={id:rockId,kind:'BOULDER',name:'Stone',description:'',parentId:'sector',revision:3,grade:null,stage:'DEVELOPMENT_STARTED',spatial:{point:{type:'Point',coordinates:[-9,38]}}}
const problem=(id,name,grade)=>({id,presentationName:name,description:'',gradeValue:grade,archiveState:'ACTIVE',capabilities:{canOpenEditor:true},editorLease:{state:'FREE'}})
const media={placeId:rockId,scopeKind:'BOULDER',acceptsNewBoulderMedia:true,capabilities:{canAddPhoto:true,canDrawTopo:true},
  boulders:[{id:rockId,name:'Stone',photos:[{id:photoId,capturedAt:'2026-03-01T10:00:00Z',canStartTopo:true,
    drawing:{problems:[problem(A,'Fern','6A'),problem(B,'Moss','6C')],capabilities:{canAddProblem:false}}}]}]}
const names=['assets.bundle','drawpile.css','drawpile.js','drawpile.svg','drawpile.wasm','drawpile.worker.js','favicon.ico','index.html','init.js','qtloader.js']
const files=names.map((name,i)=>({name,byteSize:100+i,sha256:createHash('sha256').update(name).digest('hex')}))
const applicationSha256=createHash('sha256').update(JSON.stringify(files)).digest('hex')
const manifest={schemaVersion:1,contract:'topomare.rockdev.drawpile-workflow-assets.v1',applicationSha256,entryPath:`/drawpile/releases/${applicationSha256}/index.html`,files}
// The stand-in editor: it answers the parent's commands the way the Drawpile shell does and keeps what it was told.
const editor=`<!doctype html><title>Editor</title><body>editor<script>
const workflowId=new URLSearchParams(location.search).get('workflow'),parentOrigin=${JSON.stringify(new URL(site).origin)};
const say=(type,extra={})=>parent.postMessage({schemaVersion:1,contract:'topomare.rockdev.drawpile-bridge.v1',workflowId,type,...extra},parentOrigin);
window.commands=[];window.isolated=crossOriginIsolated;
addEventListener('message',event=>{
  if(event.origin!==parentOrigin||event.source!==parent)return;
  const {type,launchId,problemId}=event.data;window.commands.push(event.data);
  if(type==='OPEN')setTimeout(()=>{say('CANVAS_READY',{launchId,problemId});
    say('ROUTE_NUMBERS',{launchId,problemId,routes:[{problemId:'${A}',number:1},{problemId:'${B}',number:2}]})},60);
  if(type==='DISCONNECT')setTimeout(()=>say('DISCONNECTED',{launchId,problemId}),40);
});
say('INITIALIZED');
</script>`
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==','base64')
const issues=[],calls=[]
let isolated=true,failDone=null,mediaReads=0,launches=0

async function serve(r){
  const u=new URL(r.request().url()),path=u.pathname,method=r.request().method()
  const isolation=isolated?{'cross-origin-opener-policy':'same-origin','cross-origin-embedder-policy':'require-corp'}:{}
  if(u.origin===editorOrigin){
    if(path==='/drawpile/workflow-assets.json')return r.fulfill({json:manifest,headers:{'access-control-allow-origin':'*','cross-origin-resource-policy':'cross-origin'}})
    if(path===manifest.entryPath)return r.fulfill({contentType:'text/html',body:editor,
      headers:{'cross-origin-embedder-policy':'require-corp','cross-origin-resource-policy':'cross-origin'}})
    issues.push('Editor asset '+path);return r.abort()
  }
  if(u.origin===photos)return r.fulfill({contentType:'image/png',body:png,headers:{'cross-origin-resource-policy':'cross-origin'}})
  if(u.origin+'/'!==site){issues.push('External '+u.origin);return r.abort()}
  if(path==='/'||path.startsWith('/assets/')||path.startsWith('/map-assets/'))return r.fulfill({
    contentType:path==='/'?'text/html':path.endsWith('.css')?'text/css':path.endsWith('.js')?'application/javascript':'application/octet-stream',
    headers:isolation,body:await readFile(join('dist',path==='/'?'index.html':decodeURIComponent(path)))})
  if(path.startsWith('/api/v1/explorer/tiles/'))return r.fulfill({status:204})
  const api='/development/api'
  if(path===api+'/v1/rockdev/climbing/records/'+rockId)return r.fulfill({json:record})
  if(path===api+'/v7/rockdev/places/'+rockId+'/media'){mediaReads++;return r.fulfill({json:media})}
  if(path===api+'/v7/rockdev/photos/'+photoId+'/preview-authorization')return r.fulfill({json:{url:photos+'/preview.png'}})
  const launch=/^\/development\/api\/v6\/rockdev\/topo-problems\/([0-9a-f-]+)\/editor-launches$/.exec(path)
  if(launch&&method==='POST'){
    const launchId=`c${String(++launches).padStart(7,'0')}-3333-4333-8333-333333333333`,problemId=launch[1]
    calls.push(['launch',problemId,r.request().postDataJSON().mutationId])
    return r.fulfill({status:201,json:{launchId,problemId,drawingDocumentId:'d4444444-4444-4444-8444-444444444444',expiresAt:'2026-12-25T18:00:00Z',
      editorUrl:`${editorOrigin}/drawpile/?session=01hzy3k9m2n4p6q8r0s2t4v6w8&launch=${launchId}&problem=${problemId}&code=R001&layer=257`,
      preset:{color:'#ff334e',opacity:1,widthPixels:12,dashPaintWidths:3,dashGapWidths:2,eraserWidthMultiplier:2}}})
  }
  const done=/^\/development\/api\/v6\/rockdev\/topo-problems\/([0-9a-f-]+)\/editor-done$/.exec(path)
  if(done&&method==='POST'){
    calls.push(['done',done[1],r.request().postDataJSON().launchId])
    return failDone===done[1]?r.fulfill({status:503,json:{error:'drawing_verification_pending'}}):r.fulfill({json:{verified:true}})
  }
  const shown=/^\/development\/api\/v7\/rockdev\/editor-launches\/([0-9a-f-]+)\/presentation$/.exec(path)
  if(shown)return r.fulfill({json:{schemaVersion:1,contract:'topomare.rockdev.editor-presentation.v1',launchId:shown[1],targetProblemId:A,layers:[]}})
  const fixtures={
    '/platform-api/v1/rockdb/capabilities':access,
    '/api/v1/explorer/items':pageData,'/api/v1/explorer/map':pageData,'/api/v1/explorer/detail':rock,
    '/api/v2/explorer/tools':{schemaVersion:1,contract:'topomare.explorer-tools.v1',search:true,route:true,inspect:true},
    '/api/v1/explorer/trails':{schemaVersion:1,contract:'topomare.explorer-trails.v1',records:[],nextCursor:null},
    '/api/v1/explorer/map-appearance':{schemaVersion:1,revision:1,containerColors:{REGION:'#004444',AREA:'#227755',SECTOR:'#447755'},updatedAt:'2026-03-01T10:00:00Z',updatedBy:null},
    '/api/v2/explorer/maps':{sources:[{id:'vector',role:'VECTOR_BASEMAP',title:'Outdoors',revision:'1',kind:'vector',minzoom:0,maxzoom:17,tileSize:512,attribution:'test',vectorSchema:'PROTOMAPS'}],
      geography:{initialCamera:{center:[-9,38],zoom:10}}},
    [api+'/v1/rockdev/problems/without-drawing']:{problems:[]}
  }
  if(fixtures[path])return r.fulfill({json:fixtures[path]})
  return r.fulfill({status:404,json:{error:'No fixture'}})
}

async function journey(width,locale){
  const context=await browser.newContext({viewport:{width,height:820},hasTouch:width<768,locale,serviceWorkers:'block',ignoreHTTPSErrors:true})
  await context.addCookies([{name:'topomare_csrf',value:'fixture',url:site}])
  const page=await context.newPage();page.setDefaultTimeout(8000);page.on('pageerror',e=>issues.push(e.message))
  await page.route('**/*',serve)
  const en=locale==='en',label=(a,b)=>en?a:b
  const tool=page.locator('.rx-tool'),canvas=page.locator('.rd-canvas'),param=key=>new URL(page.url()).searchParams.get(key)
  const start=id=>tool.locator(`[data-draw="${id}"]`),status=canvas.locator('header [role=status]')
  const frame=()=>page.frames().find(f=>f.url().startsWith(editorOrigin))
  const commands=()=>frame().evaluate(()=>window.commands.map(c=>[c.type,c.problemId]))
  const shot=name=>process.env.SHOTS&&page.screenshot({path:join(process.env.SHOTS,`drawing-${name}-${width}-${locale}.png`)})
  try{
    isolated=true;failDone=null;calls.length=0;launches=0
    await page.goto(site+'?page=draw&selected='+rockId)
    await start(A).waitFor()
    assert.equal(await page.evaluate(()=>crossOriginIsolated),true)
    await page.locator('canvas.maplibregl-canvas').waitFor({state:'attached'})
    await page.evaluate(()=>{window.map=document.querySelector('canvas.maplibregl-canvas')})
    assert.equal(await canvas.isVisible(),false)
    const reads=mediaReads

    // The editor opens over the photograph, for exactly the launched problem, and the open canvas is a history step.
    await start(A).click()
    await canvas.waitFor()
    await page.waitForFunction(()=>document.querySelector('.rd-canvas')?.dataset.ready==='true')
    assert.equal(await status.innerText(),label('Drawing','A desenhar'))
    assert.equal(param('canvas'),A);assert.equal(param('page'),'draw')
    assert.equal(await frame().evaluate(()=>window.isolated),true,'The editor frame is cross-origin isolated')
    const opened=await frame().evaluate(()=>window.commands[0])
    assert.equal(opened.type,'OPEN');assert.equal(opened.problemId,A);assert.equal(opened.launchId,calls[0][1]===A?'c0000001-3333-4333-8333-333333333333':'')
    assert.match(opened.editorUrl,new RegExp('^'+editorOrigin+'/drawpile/\\?session='))
    const box=await canvas.boundingBox()
    assert.ok(box.x===0&&box.y===0&&box.width===width&&box.height===820,'The photo canvas takes the whole viewport')
    // Route numbers from the editor label the problems of this photograph.
    const row=id=>canvas.locator(`[data-problem="${id}"]`)
    await page.waitForFunction(id=>document.querySelector(`.rd-canvas [data-problem="${id}"] .rd-canvas-number`)?.textContent==='2',B)
    assert.equal(await row(A).locator('.rd-canvas-number').innerText(),'1')
    assert.equal(await row(A).getAttribute('aria-current'),'true')
    await shot('open')

    // Switching problems: the open drawing is disconnected and verified by the service before the next one is launched.
    await row(B).click()
    await page.waitForFunction(id=>document.querySelector(`.rd-canvas [data-problem="${id}"]`)?.getAttribute('aria-current')==='true'&&
      document.querySelector('.rd-canvas').dataset.ready==='true',B)
    assert.deepEqual(calls.map(c=>c.slice(0,2)),[['launch',A],['done',A],['launch',B]])
    assert.equal(calls[1][2],'c0000001-3333-4333-8333-333333333333')
    assert.deepEqual(await commands(),[['OPEN',A],['DISCONNECT',A],['OPEN',B]])
    assert.equal(param('canvas'),B)
    assert.equal(await page.frames().filter(f=>f.url().startsWith(editorOrigin)).length,1,'One editor frame serves the whole session')

    // A drawing that cannot be verified keeps the next problem closed.
    failDone=B
    await row(A).click()
    await canvas.waitFor({state:'hidden'})
    await tool.getByText(label('The drawing is still being verified.','O desenho ainda está a ser verificado.')).first().waitFor()
    assert.deepEqual(calls.slice(3).map(c=>c.slice(0,2)),[['done',B]])
    assert.equal(param('canvas'),null);assert.equal(param('page'),'draw')
    failDone=null

    // Back closes and verifies the drawing first; the tool, the record and the map stay where they were.
    calls.length=0
    await start(A).click()
    await page.waitForFunction(()=>document.querySelector('.rd-canvas')?.dataset.ready==='true'&&!document.querySelector('.rd-canvas').hidden)
    assert.equal(param('canvas'),A)
    await page.goBack()
    await canvas.waitFor({state:'hidden'})
    await page.waitForFunction(()=>true)
    assert.deepEqual(calls.map(c=>c.slice(0,2)),[['launch',A],['done',A]])
    assert.equal(param('page'),'draw');assert.equal(param('selected'),rockId);assert.equal(param('canvas'),null)
    assert.equal(await page.evaluate(()=>window.map===document.querySelector('canvas.maplibregl-canvas')),true,'The map was not recreated')
    await start(A).waitFor()
    assert.ok(mediaReads>reads,'The gallery is read again after a drawing')

    // The Done button does the same, and a link that still names a canvas opens nothing by itself.
    await start(B).click()
    await page.waitForFunction(()=>document.querySelector('.rd-canvas')?.dataset.ready==='true'&&!document.querySelector('.rd-canvas').hidden)
    await canvas.getByRole('button',{name:label('Finish drawing','Concluir desenho')}).click()
    await canvas.waitFor({state:'hidden'})
    assert.equal(param('canvas'),null)
    const before=calls.length
    await page.goto(site+'?page=draw&selected='+rockId+'&canvas='+A)
    await start(A).waitFor()
    await page.waitForFunction(()=>!new URLSearchParams(location.search).has('canvas'))
    assert.equal(await canvas.isVisible(),false);assert.equal(calls.length,before)

    // Where the page is not isolated the scoped session opens in its own tab, as before.
    isolated=false
    await page.goto(site+'?page=draw&selected='+rockId)
    await start(A).waitFor()
    assert.equal(await page.evaluate(()=>crossOriginIsolated),false)
    assert.equal(await page.locator('.rd-canvas').count(),0)
    await start(A).click()
    const link=tool.getByRole('link',{name:label('Open Drawpile','Abrir Drawpile')})
    await link.waitFor()
    assert.match(await link.getAttribute('href'),new RegExp('^'+editorOrigin+'/drawpile/\\?session='))
    assert.deepEqual(issues,[])
    console.log('Passed photo canvas',width,locale)
  }catch(error){
    console.error(page.url(),(await page.locator('body').innerText()).slice(0,400),issues.slice(0,5),calls)
    if(process.env.SHOTS)await page.screenshot({path:join(process.env.SHOTS,'drawing-failure.png')})
    throw error
  }finally{await context.close()}
}
try{
  for(const [width,locale] of [[1280,'en'],[390,'pt-PT']])await journey(width,locale)
}finally{await browser.close()}
