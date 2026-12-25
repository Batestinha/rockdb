// Administration → Geographical datasets, on the built application.
//
// The stand-in for the dataset catalogue replays tests/fixtures/dataset-catalogue.json, a recording of the real
// catalogue (RockExplorer Geography on PostGIS) made by its dataset-catalogue-capture test: every request the screen
// sends is compared with the request the real service accepted, and every answer is one the real service gave.
// Two walks: an administrator registers a geology file through all eight steps, pauses the dataset and installs a
// second region; and, on a phone in Portuguese and dark mode, an unfinished registration of a file that does not say
// its coordinate system is opened again and discarded.
import {chromium} from 'playwright-core'
import {createHash} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import assert from 'node:assert/strict'
import {join} from 'node:path'

const site='https://rockdb.invalid/',api='/development/api/v1/rockdev/geography/catalogue'
const recording=JSON.parse(await readFile(new URL('./fixtures/dataset-catalogue.json',import.meta.url),'utf8'))
const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||join(process.env.HOME,'.local','bin','chromium'),headless:true,
  args:['--disable-dev-shm-usage','--enable-unsafe-swiftshader','--disable-background-networking']})
const access={user:{id:'72ce4bb0-6094-4e84-b0cd-b3b43e5d5562',displayName:'Alex'},development:true,actions:['rockdev.view','rockdev.admin'],ingest:null}
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const issues=[],failures=[]
const PART=4*1024*1024

/** One browser's view of the catalogue: what it has done so far decides which recorded state it is shown. */
function catalogue(exchanges){
  const state={queue:structuredClone(exchanges),activated:false,paused:false,installed:false,abandoned:false,running:null,uploads:new Map(),lose:1,refused:0,csrf:[],sent:[]}
  const refuse=(r,status,error,extra={})=>r.fulfill({status,json:{error,message:'Stand-in refusal',...extra}})
  async function operations(r){
    const body=r.request().postDataJSON();state.sent.push(body.operation);state.csrf.push(r.request().headers()['x-topomare-csrf'])
    if(body.operation==='registrations')return r.fulfill({json:state.abandoned?{registrations:[]}:recording.registrations})
    if(body.operation==='region.install'){
      assert.match(body.mutationId,uuid);assert.deepEqual(body.configuration,recording.install.request.configuration)
      state.installed=true;return r.fulfill({json:recording.install.response})
    }
    const next=state.queue[0]
    if(!next||next.request.operation!==body.operation){failures.push(`Unexpected ${body.operation}; the recording has ${next?.request.operation??'nothing more'}`);return refuse(r,500,'unexpected')}
    const expected=structuredClone(next.request),sent=structuredClone(body)
    if(body.operation==='registration.start'){
      // The screen names its own upload group; everything else must be what the real service was sent.
      assert.match(sent.registration.requestId,uuid);assert.equal(sent.registration.access.uploadId,sent.registration.requestId)
      assert.ok(state.uploads.get(sent.registration.requestId+'/'+recording.fileName)?.complete,'The file was not uploaded before inspection')
      sent.registration.requestId=sent.registration.access.uploadId=expected.registration.requestId
    }
    if('mutationId' in expected){assert.match(sent.mutationId,uuid);
      if(body.operation==='registration.activate'){if(state.running)assert.equal(sent.mutationId,state.running,'A repeated activation must be the same request')}
      sent.mutationId=expected.mutationId}
    try{assert.deepEqual(sent,expected)}catch(error){failures.push(`${body.operation} differs from what the real catalogue accepted:\n${error.message}`);return refuse(r,500,'differs')}
    // A long import first answers that it is running; the same request again collects the result.
    if(body.operation==='registration.activate'&&!state.running){state.running=body.mutationId;return r.fulfill({json:{status:'RUNNING'}})}
    state.queue.shift()
    if(body.operation==='registration.activate')state.activated=true
    if(body.operation==='dataset.change')state.paused=true
    if(body.operation==='registration.abandon')state.abandoned=true
    return r.fulfill({json:next.response})
  }
  async function upload(r,u){
    const [group,name]=u.pathname.slice((api+'/uploads/').length).split('/'),offset=Number(u.searchParams.get('offset')),final=u.searchParams.get('final')==='1'
    const headers=r.request().headers(),bytes=r.request().postDataBuffer()??Buffer.alloc(0)
    assert.match(group,uuid);assert.match(name,/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/);assert.equal(headers['content-type'],'application/octet-stream')
    assert.ok(bytes.length<=PART,'A part is larger than the screen may send');state.csrf.push(headers['x-topomare-csrf'])
    const key=group+'/'+name,held=state.uploads.get(key)??{bytes:Buffer.alloc(0),complete:false}
    if(offset!==held.bytes.length){state.refused++;return refuse(r,409,'upload_out_of_order',{held:held.bytes.length})}
    state.uploads.set(key,{bytes:Buffer.concat([held.bytes,bytes]),complete:final})
    // The first part arrives but its answer is lost on the way back.
    if(state.lose-->0)return r.abort('connectionreset')
    return r.fulfill({json:{complete:final,held:held.bytes.length+bytes.length}})
  }
  return {state,async serve(r){
    const u=new URL(r.request().url()),path=u.pathname,method=r.request().method()
    if(u.origin+'/'!==site){issues.push('External '+u.origin);return r.abort()}
    try{
      if(path==='/'||path.startsWith('/assets/')||path.startsWith('/map-assets/'))return await r.fulfill({
        contentType:path==='/'?'text/html':path.endsWith('.css')?'text/css':path.endsWith('.js')?'application/javascript':'application/octet-stream',
        body:await readFile(join('dist',path==='/'?'index.html':decodeURIComponent(path)))})
      if(path==='/platform-api/v1/rockdb/capabilities')return await r.fulfill({json:access})
      if(path==='/development/api/v1/rockdev/discovery/sources')return await r.fulfill({json:{sources:[]}})
      if(path===api&&method==='GET')return await r.fulfill({json:state.installed?recording.catalogueAfter:recording.catalogue})
      if(path===api+'/regions/fixture-spain/datasets')return await r.fulfill({json:state.activated?recording.datasetsAfter:recording.datasetsBefore})
      if(path===api+'/regions/fixture-austral/datasets')return await r.fulfill({json:{regionId:'fixture-austral',datasets:[]}})
      if(path===api+'/datasets/'+recording.dataset.id)return await r.fulfill({json:state.paused?recording.datasetPaused:recording.dataset})
      if(path===api+'/operations'&&method==='POST')return await operations(r)
      if(path.startsWith(api+'/uploads/')&&method==='PUT')return await upload(r,u)
      return await r.fulfill({status:404,json:{error:'No fixture'}})
    }catch(error){failures.push(`${method} ${path}: ${error.message}`);return r.fulfill({status:500,json:{error:'stand_in'}}).catch(()=>{})}
  }}
}
async function open(width,height,locale,colorScheme,exchanges){
  const context=await browser.newContext({viewport:{width,height},locale,serviceWorkers:'block',colorScheme,hasTouch:width<500})
  await context.addCookies([{name:'topomare_csrf',value:'csrf-token',url:site}])
  const page=await context.newPage();page.setDefaultTimeout(9000);page.on('pageerror',e=>issues.push(e.message));page.on('dialog',d=>d.accept())
  const service=catalogue(exchanges);await page.route('**/*',service.serve)
  const fits=async where=>assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>document.documentElement.clientWidth+1||
    [...document.querySelectorAll('.rd *')].some(n=>n.getBoundingClientRect().right>document.documentElement.clientWidth+1)),false,'Wider than the screen at '+where)
  const shot=async name=>{if(process.env.SHOTS)await page.screenshot({path:join(process.env.SHOTS,`datasets-${name}-${width}-${locale}.png`),fullPage:true})}
  return {context,page,service:service.state,fits,shot}
}

async function register(){
  const {context,page,service,fits,shot}=await open(1280,900,'en','light',recording.wizard)
  const id=recording.wizard[0].response.id,step=n=>page.locator('.rd-steps li[aria-current]').filter({hasText:new RegExp('^'+n)}).waitFor()
  try{
    await page.goto(site+'?page=admin')
    await page.getByRole('button',{name:/Geographical datasets/}).click()
    await page.getByRole('heading',{name:'Spain fixture'}).waitFor()
    await page.getByText('Fixture elevation model').waitFor()
    // The unfinished registration is offered, and a dataset says which detectors read it.
    await page.getByText('Unfinished registrations').waitFor();await page.getByRole('button',{name:/^Relieve/}).waitFor()
    assert.match(await page.locator('.rd').innerText(),/Fixture elevation model\s+Elevation · GEOTIFF · edition 1 · 2 m\s+1 detector\n[\s\S]*Fixture LiDAR tile[\s\S]*2 detectors/)
    assert.match(await page.locator('.rd').innerText(),/LiDAR object detection\s+point cloud with classified ground; 1 m or finer/)
    await shot('overview')

    await page.getByRole('button',{name:'Add dataset'}).click();await step(1)
    await page.getByRole('radio',{name:/^Geology/}).click()
    // More than one part, under a name with an accent and spaces.
    const source=Buffer.from(JSON.stringify({type:'FeatureCollection',features:[]}).padEnd(PART+300_000,' '))
    await page.locator('.rd-file input[type=file]').setInputFiles({name:'Geología del valle.geojson',mimeType:'application/geo+json',buffer:source})
    assert.equal(await page.getByLabel('Title').inputValue(),'Geología del valle')
    const inspect=page.getByRole('button',{name:'Inspect'})
    assert.equal(await inspect.isDisabled(),true,'A dataset without stated rights is not inspected')
    await page.getByLabel('Licence').fill('CC BY 4.0');await page.getByLabel('Attribution').fill('Instituto Geológico (fixture)')
    await inspect.click();await step(2)
    const stored=service.uploads.get([...service.uploads.keys()][0])
    assert.equal([...service.uploads.keys()][0].split('/')[1],recording.fileName)
    assert.equal(createHash('sha256').update(stored.bytes).digest('hex'),createHash('sha256').update(source).digest('hex'),'The file arrived changed')
    assert.equal(service.refused,1,'The part whose answer was lost was not sent twice')
    assert.equal(new URL(page.url()).searchParams.get('registration'),id)
    let text=await page.locator('.rd').innerText()
    assert.match(text,/EPSG:4326/);assert.match(text,/stated by the source/);assert.match(text,/geology\s+areas · 3 features · unit_id, unit, lithology/)
    assert.match(text,/Some features have several parts/)
    await shot('found')
    await page.getByRole('button',{name:'Continue'}).click();await step(3)

    await page.getByRole('button',{name:'Add rule'}).click()
    const rule=page.locator('.rd-rule')
    await rule.getByLabel('When field').selectOption('lithology')
    assert.equal(await rule.getByLabel('is one of').getAttribute('placeholder'),'granite, clay, quartzite')
    await rule.getByLabel('is one of').fill('granite, quartzite')
    assert.equal(await rule.getByLabel('it is a').inputValue(),'GEOLOGY_UNIT')
    await rule.getByLabel('For climbing').selectOption('FAVOURABLE')
    await page.getByRole('button',{name:'Continue'}).click();await step(4)
    assert.equal(await page.getByLabel('Coordinate system').inputValue(),'EPSG:4326')
    await page.getByRole('button',{name:'Continue'}).click();await step(5)

    await page.getByText('Features that will be imported').waitFor()
    assert.equal(await page.locator('.rd-sketch-feature').count(),3)
    assert.match(await page.locator('.rd').innerText(),/geology unit\s+2[\s\S]*context\s+1/)
    await shot('preview')
    await page.getByRole('button',{name:'Continue'}).click();await step(6)

    // Without the right to process, the dataset would only be listed.
    assert.match(await page.locator('.rd').innerText(),/Will be listed, not processed\s+its licence does not allow processing/)
    await page.getByLabel(/Processing by detectors/).check()
    await page.getByRole('button',{name:'Check'}).click()
    await page.getByText('Eligible for detection').waitFor()
    await page.getByRole('button',{name:'Continue'}).click();await step(7)
    await page.getByText('Processing cells').waitFor()
    text=await page.locator('.rd').innerText()
    assert.match(text,/EPSG:25830 · 500 m\s+4/);assert.match(text,/LiDAR object detection\s+Cannot run: it needs another kind of data/)
    await page.getByRole('button',{name:'Continue'}).click();await step(8)

    assert.equal(await page.getByLabel(/LiDAR object detection/).isDisabled(),true)
    await page.getByLabel(/Geology interpretation/).check()
    await shot('activate')
    await page.getByRole('button',{name:'Activate'}).click()
    await page.getByText('Importing…').waitFor()
    await page.getByRole('heading',{name:'Edition 1 is in use'}).waitFor({timeout:15000})
    await page.getByText('3 features imported.').waitFor()
    assert.equal(service.sent.filter(name=>name==='registration.activate').length,2)
    await page.getByRole('button',{name:'Open dataset'}).click()

    await page.getByRole('heading',{name:'Geología del valle'}).waitFor()
    await page.getByText('Edition 1 · in use').waitFor()
    assert.equal(await page.getByLabel(/Geology interpretation/).isChecked(),true)
    // The catalogue says what the edition in use allows; nothing else can be ticked.
    assert.equal(await page.getByLabel(/LiDAR object detection/).isDisabled(),true)
    assert.equal(await page.getByLabel(/Geographic feature import/).isDisabled(),false)
    await page.getByText('Uploaded files').waitFor()
    // Only the action that applies is offered.
    assert.equal(await page.getByRole('button',{name:'Resume'}).count(),0)
    await page.getByRole('button',{name:'Pause'}).click()
    await page.getByRole('button',{name:'Resume'}).waitFor()
    assert.equal(await page.getByRole('button',{name:'Pause'}).count(),0)
    await shot('dataset')
    assert.deepEqual(service.queue,[],'The recording was not walked to its end')

    await page.getByRole('button',{name:'Datasets',exact:true}).click()
    await page.getByRole('heading',{name:'Spain fixture'}).waitFor()
    await page.getByText('Geología del valle').waitFor()
    await page.locator('.rd-file input[type=file]').setInputFiles({name:'fixture-austral.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(recording.install.request.configuration))})
    await page.getByRole('heading',{name:'Southern fixture (synthetic)'}).waitFor()
    await page.getByText(/^Installed fixture-austral: 4 datasets registered\.$/).waitFor()
    assert.equal(new URL(page.url()).searchParams.get('region'),'fixture-austral')
    // Leaving Administration drops its own place from the address.
    await page.goBack();await page.goto(site+'?page=admin&admin=datasets&region=fixture-austral&view=list')
    await page.getByRole('heading',{name:'Southern fixture (synthetic)'}).waitFor()
    await page.evaluate(()=>history.pushState(null,'','/?page=explore&admin=datasets&region=fixture-austral'))
    await fits('the overview')
    assert.ok(service.csrf.length>10&&service.csrf.every(token=>token==='csrf-token'),'A change went out without its CSRF token')
    console.log('Passed dataset registration 1280 en')
  }catch(error){failures.push('register: '+error.message+'\nsent: '+service.sent.join(', ')+'\nat: '+page.url());await shot('failed').catch(()=>{})}finally{await context.close()}
}

async function resume(){
  const {context,page,service,fits,shot}=await open(390,800,'pt-PT','dark',recording.resume)
  const id=recording.resume[0].response.id,step=n=>page.locator('.rd-steps li[aria-current]').filter({hasText:new RegExp('^'+n)}).waitFor()
  try{
    await page.goto(site+'?page=admin&admin=datasets&region=fixture-spain&registration='+id);await step(2)
    let text=await page.locator('.rd').innerText()
    assert.match(text,/Relieve/);assert.match(text,/Sistema de coordenadas\s+A origem não indica\. Confirma-o no passo 4; nunca é adivinhado\.\s+Desconhecido/)
    assert.match(text,/40 × 40 · 1 bandas · text · NoData -9999/)
    await fits('step 2');await shot('found')
    await page.getByRole('button',{name:'Continuar'}).click();await step(3)
    assert.equal(await page.getByLabel('Valor NoData').inputValue(),'-9999')
    await page.getByRole('button',{name:'Continuar'}).click();await step(4)
    // Nothing is filled in for a system the source does not state.
    assert.equal(await page.getByLabel('Sistema de coordenadas').inputValue(),'')
    assert.equal(await page.getByLabel('Unidade de altura').inputValue(),'UNKNOWN')
    await fits('step 4')
    await page.getByRole('button',{name:'Continuar'}).click();await step(5)
    await page.getByText('A origem não pode ser posicionada até o sistema de coordenadas ser confirmado.').waitFor()
    await page.getByRole('button',{name:'Continuar'}).click();await step(6)
    text=await page.locator('.rd').innerText()
    assert.match(text,/Será listado, não processado\s+o sistema de coordenadas não está confirmado; a unidade de altura não está confirmada; a resolução não está indicada; a licença não permite o processamento/)
    assert.match(text,/Confirme o sistema de coordenadas desta origem\. Não é adivinhado\./)
    await fits('step 6');await shot('rights')
    await page.getByRole('button',{name:'Descartar registo'}).click()
    await page.getByRole('heading',{name:'Spain fixture'}).waitFor()
    assert.equal(new URL(page.url()).searchParams.has('registration'),false)
    assert.equal(await page.getByText('Registos por terminar').count(),0)
    assert.deepEqual(service.queue,[],'The recording was not walked to its end')
    await fits('the overview');await shot('overview')
    console.log('Passed resumed registration 390 pt-PT')
  }catch(error){failures.push('resume: '+error.message);await shot('failed').catch(()=>{})}finally{await context.close()}
}
await register()
await resume()
await browser.close()
assert.deepEqual(failures,[]);assert.deepEqual(issues,[])
