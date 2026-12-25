import {createServer} from 'node:http'
import {createHash,generateKeyPairSync,sign} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {chromium} from 'playwright-core'
import assert from 'node:assert/strict'

// Issue a short-lived test identity in memory. All traffic stays on this test server.
const {publicKey,privateKey}=generateKeyPairSync('ed25519')
const user={id:'72ce4bb0-6094-4e84-b0cd-b3b43e5d5562',displayName:'Alex'}
const b64=data=>Buffer.from(JSON.stringify(data)).toString('base64url')
const field=process.env.FIELD==='1'
const updates=[]
function permit(deviceId,developer){
  const iat=Math.floor(Date.now()/1000),keyId='test'
  const head=b64({alg:'EdDSA',typ:developer?'rockdev-offline-permit+jwt':'rockdb-offline-permit+jwt',kid:keyId})
  const body=b64(developer?{schemaVersion:1,contract:'topomare.platform.rockdev-offline-permit.v1',
    iss:'topomare-platform',aud:'rockdev-offline-field',applicationKey:'rockdev',permitId:'344cb714-2628-4086-b77a-b0dd1567beca',
    sub:user.id,deviceId,permissions:['rockdev.view','rockdev.curate'],iat,exp:iat+30*86400}:{contract:'topomare.platform.rockdb-offline-permit.v1',iss:'topomare-platform',aud:'rockdb-offline-explorer',
    applicationKey:'catalog',sub:user.id,deviceId,permissions:['catalog.view'],iat,exp:iat+30*86400})
  const prefix=head+'.'+body
  return {...(developer?{schemaVersion:1,contract:'topomare.platform.rockdev-offline-permit.v1'}:{}),keyId,publicKey:publicKey.export({format:'jwk'}),token:prefix+'.'+sign(null,Buffer.from(prefix),privateKey).toString('base64url')}
}
const image=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64')
const sha256=createHash('sha256').update(image).digest('hex')
const item={id:'route-one',name:'Silver Fern',kind:'ROUTE',revision:1,details:{},path:[],source:'ROCKEXPLORER',
  geometry:{type:'Point',coordinates:[-9,38]},description:'A test route',media:[{id:'one',kind:'PHOTO',status:'READY',sha256}]}
const api={
  '/platform-api/v1/rockdb/capabilities':{user,development:true,actions:field?['rockdev.curate']:[],ingest:null},
  '/api/v1/explorer/detail':item,'/api/v1/explorer/offline-manifest':{items:[item,
    {...item,id:'outao',name:'Outão',kind:'BOULDER',lifecycle:'DEVELOPMENT_STARTED',hasProblems:true},
    {...item,id:'empty',name:'Empty rock',kind:'BOULDER',lifecycle:'DEVELOPMENT_ADVANCED',hasProblems:false}
  ],revision:'1'},
  '/api/v1/explorer/items':{items:[item],offset:0,limit:30,total:1,unlocated:0,revision:'1'},
  '/api/v1/logbook/entries':{entries:[]},
  '/api/v2/explorer/maps':{sources:[{id:'vector',role:'VECTOR_BASEMAP',title:'Map',revision:'1',kind:'vector',minzoom:1,maxzoom:2,offlineAllowed:true,tileSize:512,attribution:'test',vectorSchema:'PROTOMAPS'}]}
}
const sheet=Buffer.concat([image,Buffer.from('test sheet')])
const sheetHash=createHash('sha256').update(sheet).digest('hex')
const cleaned='c'.repeat(64),original='d'.repeat(64)
const background={id:'bg',kind:'PHOTO',status:'READY',sha256:cleaned,
  preparation:{outputSha256:cleaned,originalSha256:original,outcome:'CLEANED'}}
const topo=(hash,photoSha256)=>({id:'drawing',kind:'TOPO',status:'READY',revisionId:'current',sha256:hash,
  publication:{revisionId:'current',imageSha256:hash,photoSha256,routes:[{climbId:'child',number:1,color:'red'},{climbId:'partner',number:2,color:'red'}]}})
const boulder={...item,id:'stone',kind:'BOULDER',name:'Stone',media:[topo(sha256,original),background],
  view:{ancestors:[],access:[],counts:{climbs:2,problems:2,routes:0},credits:[],
    children:[{id:'child',name:'Linked climb',kind:'PROBLEM'},{id:'partner',name:'Left',kind:'PROBLEM'}],
    media:[{id:'bg',sha256:cleaned,problemIds:['child','partner']}]}}
const child={...item,id:'child',parentId:'stone',name:'Linked climb',media:[topo(sheetHash,cleaned),background]}
const second={...item,id:'route-two',name:'Granite Corner'}
const edition={id:'edition',state:'QUEUED',createdAt:'2026-03-04',progress:0,error:null,manifest:null}
let created=false,guideRequests=0,manifests=0
let tile, saves=0
const server=createServer(async(req,res)=>{
  const path=new URL(req.url,'http://127.0.0.1').pathname
  function reply(body,type='application/json'){res.setHeader('content-type',type);res.end(type==='application/json'?JSON.stringify(body):body)}
  if(path==='/api/v1/collections')return reply([{id:'guide',version:1,definition:{name:'Spring',places:['route-one'],filter:{}}}])
  if(path==='/api/v1/collections/guide/editions'){
    if(req.method==='POST'){created=true;return reply(edition)}
    return reply(created?[edition]:[])
  }
  if(path==='/api/v1/collection-editions/edition/guidebooks'){
    if(req.method==='POST')guideRequests++
    return reply([])
  }
  if(path==='/api/v1/explorer/detail'&&req.url.includes('route-two'))return reply(second)
  if(path==='/development/api/v1/rockdev/climbing/records/route-two')return reply({...second,grade:null,spatial:{point:null}})
  if(path==='/development/api/v1/rockdev/climbing/records/route-one'){
    // Someone else saves the route while this device is away: the record is at revision 3 by the time it reconnects.
    if(req.method==='GET')return reply({...item,revision:updates.length?3:1,grade:null,spatial:{point:null}})
    let body=''
    for await(const chunk of req)body+=chunk
    updates.push(JSON.parse(body))
    if(updates.at(-1).expectedRevision!==3){res.statusCode=409;return reply({error:'stale_revision',message:'The record is at revision 3'})}
    return reply({record:{...item,revision:4}})
  }
  if(path==='/api/v1/explorer/offline-manifest')manifests++
  if(path==='/api/v1/explorer/detail'&&req.url.includes('id=child'))return reply(child)
  if(path==='/api/v1/explorer/detail'&&req.url.includes('id=stone'))return reply(boulder)
  if(path==='/api/v1/explorer/items'&&req.url.includes('parent=stone'))
    return reply({items:[child,{...child,id:'partner',name:'Left',description:'Exit left at the lip.'}],total:2})
  if(path==='/api/v1/explorer/items'&&req.url.includes('q=Stone'))return reply({items:[boulder]})
  if(path==='/api/v1/explorer/media/'+sheetHash)return reply(sheet,'image/png')
  if(api[path])return reply(api[path])
  if(path.endsWith('/devices/enroll')){
    let body=''
    for await(const chunk of req)body+=chunk
    return reply(permit(JSON.parse(body).deviceId,path.includes("/rockdev/")))
  }
  if(path.endsWith('/status'))return reply({revoked:false})
  if(path.startsWith('/api/v1/explorer/tiles/')){tile=path;res.statusCode=204;return res.end()}
  if(path==='/api/v1/explorer/media/'+sha256)return reply(image,'image/png')
  if(path.startsWith('/api/v1/logbook/entries/')&&req.method==='PUT'){saves++;return reply({id:path.split('/').pop(),version:1})}
  if(/^\/map-assets\/fonts\/Noto%20Sans%20(Regular|Italic)\/\d+-\d+\.pbf$/.test(path)){
    return reply(await readFile(join('dist',decodeURIComponent(path))),'application/octet-stream')
  }
  if(path==='/'||/^\/(assets\/)?[a-zA-Z0-9._-]+$/.test(path)){
    try{return reply(await readFile(join('dist',path==='/'?'index.html':path)),
      path==='/'?'text/html':path.endsWith('.css')?'text/css':path.endsWith('.js')?'application/javascript':'application/octet-stream')}catch{}
  }
  res.statusCode=404;res.end()
})
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
let browser,page
try{
  const origin='http://127.0.0.1:'+server.address().port
  browser=await chromium.launch({executablePath:process.env.CHROME_BIN||join(process.env.HOME,'.local','bin','chromium'),args:['--disable-background-networking']})
  const context=await browser.newContext({locale:'en',viewport:{width:980,height:850}})
  page=await context.newPage()
  const problems=[]
  page.on('pageerror',err=>problems.push(err.message))
  page.setDefaultTimeout(7500)
  const button=name=>page.getByRole('button',{name,exact:true})
  if(!field){
    await page.goto(origin+'/?page=guidebooks')
    await button('Create guidebook').click()
    await button('Cancel').waitFor()
    assert.equal(guideRequests,0)
    edition.state='READY'
    const ready=page.waitForResponse(r=>r.url().endsWith('edition/guidebooks')&&r.request().method()==='POST')
    await button('Refresh').first().click()
    await ready
    await button('Create guidebook').waitFor()
    assert.equal(guideRequests,1)
    console.log('Passed single guide request when queued edition becomes ready')
  }
  await page.goto(origin+'/?page=library&view=list&selected=route-one')
  await page.waitForFunction(()=>!!navigator.serviceWorker.controller)
  await button('Silver Fern').first().click()
  await button('Unsave Silver Fern').waitFor()
  await button('Manage storage').click()
  await button('Remove').first().waitFor()
  assert.ok(tile)
  await context.setOffline(true)
  await page.goto(origin+'/?page=library&view=list')
  await button('Unsave Silver Fern').waitFor()
  await context.setOffline(false)
  await page.getByRole('link',{name:'Fieldwork'}).waitFor()
  assert.equal(manifests,0,'A recent visit does not request a full area export')
  console.log('Passed automatic retention and offline library without manual download')
  if(field){
    await page.goto(origin+'/?page=surveys')
    await page.getByLabel('Survey name').fill('Trailhead')
    await button('Start survey').click()
    await page.getByLabel('Notes').fill('Stay left')
    await button('Save observation').click()
    await page.getByText('Stay left',{exact:true}).waitFor()
    await page.reload()
    await page.getByText('Stay left',{exact:true}).waitFor()
    const download=page.waitForEvent('download')
    await button('GeoJSON').click()
    const file=await download
    const data=JSON.parse(await readFile(await file.path(),'utf8'))
    assert.equal(data.features[0].properties.note,'Stay left')
    console.log('Passed local survey, reload and GeoJSON export')
  }
  for(const id of field?['route-one','route-two']:['route-one']){
    await page.goto(origin+'/?page=offline&view=list&selected='+id)
    await page.waitForFunction(()=>!!navigator.serviceWorker.controller)
    if(field)await page.getByText('Allow field corrections here offline').click()
    await button('Save offline').click()
    await button('Save offline').waitFor({state:'hidden'})
    await button('Remove').first().waitFor()
    assert.ok(tile)
  }
  await context.setOffline(true)
  await page.reload()
  await button('Remove').first().waitFor()
  assert.equal(await page.getByRole('link',{name:'Fieldwork'}).count(),field?1:0)
  assert.equal(await page.locator('[data-account-role]').getAttribute('data-account-role'),field?'developer':'climber')
  const statuses=await page.evaluate(async paths=>Promise.all(paths.map(async path=>{
    const result=await fetch(path)
    return [result.status,(await result.arrayBuffer()).byteLength]
  })),[tile,'/api/v1/explorer/media/'+sha256,'/api/v1/explorer/media/'+'0'.repeat(64)])
  assert.deepEqual(statuses.slice(0,2),[[204,0],[200,image.length]])
  assert.equal(statuses[2][0],404)
  await page.goto(origin+'/?view=list&kind=BOULDER&hideEmptyBoulders='+field)
  const list=page.locator('.rx-results')
  await list.getByText('Outão',{exact:true}).waitFor()
  assert.equal(await list.getByText('Empty rock',{exact:true}).count(),Number(field))
  console.log('Passed offline boulder visibility with field access',field)
  if(field){
    await page.goto(origin+'/?page=work')
    await page.getByText('Granite Corner',{exact:true}).waitFor()
    await page.getByText('Silver Fern',{exact:true}).click()
    await button('Edit').click()
    await page.getByRole('textbox',{name:'Name',exact:true}).fill('Fern East')
    await button('Save').click()
    await page.getByText('Saved on this device. It will be sent when you are back online.').first().waitFor()
    await page.locator('.rock-saved').getByText('1 change saved on this device, waiting to be sent').waitFor()
    // The person sees their own unsent edit while still offline.
    await page.reload()
    assert.equal(await page.getByRole('textbox',{name:'Name',exact:true}).inputValue(),'Fern East')
    await page.goto(origin+'/?page=offline&view=list&development=1&selected=route-one')
  }
  await page.goto(origin+'/?page=log&selected=route-one')
  await button('Save entry').click()
  await page.getByText('Waiting to sync',{exact:true}).waitFor()
  await page.getByText('Silver Fern',{exact:true}).waitFor()
  assert.equal(saves,0)
  await page.goto(origin+'/?page=offline&view=list&selected=route-one')
  await button('Remove').first().waitFor()
  // New edits are sent by themselves: Storage no longer asks for each one, and shows nothing when no earlier drafts exist.
  if(field)assert.equal(await page.getByText('Earlier corrections').count(),0)
  await context.setOffline(false)
  await page.getByRole('link',{name:'Fieldwork'}).waitFor()
  await page.waitForFunction(id=>!JSON.parse(localStorage.getItem('rockdb-logbook-queue-v1:'+id)||'[]').length,user.id)
  assert.equal(saves,1)
  if(field){
    // Sent without being asked, and refused: the route changed meanwhile. Nothing is overwritten, nothing is retried.
    const saved=page.locator('.rock-saved')
    await saved.getByText('1 saved change needs your attention').waitFor({timeout:60000})
    assert.equal(updates.length,1)
    assert.equal(updates[0].expectedRevision,1)
    await saved.click()
    const conflict=page.locator('.rock-activity[data-state=CONFLICT]')
    await conflict.getByText('This record changed after you saw it. Your change was not applied, and nothing was overwritten.').waitFor()
    await conflict.getByText(/The record is at revision 3/).waitFor()
    await page.waitForTimeout(6000)
    assert.equal(updates.length,1,'A conflict waits for its owner')
    // The owner applies the same change to the record as it is now: a new mutation against the current revision.
    page.on('dialog',dialog=>dialog.accept())
    await conflict.getByRole('button',{name:'Apply my change to the current version'}).click()
    await page.waitForFunction(()=>document.querySelector('.rock-activity[data-state=DONE]')&&!document.querySelector('.rock-activity:not([data-state=DONE])'))
    assert.equal(updates.length,2)
    assert.notEqual(updates[1].mutationId,updates[0].mutationId)
    assert.equal(updates[1].expectedRevision,3)
    assert.deepEqual(updates[1].patch,updates[0].patch)
    assert.equal(updates[1].patch.name,'Fern East')
    console.log('Passed field enrollment, encrypted edit, automatic sending, conflict without overwrite and deliberate reapply')
  }
  if(!field){
    await page.goto(origin+'/?view=list&selected=stone')
    await page.locator('.rx-gallery').getByText('Exit left at the lip.').waitFor()
    await page.locator('.rx-gallery img[src$="'+sheetHash+'"]').waitFor()
    await page.locator('.rx-detail').getByRole('button',{name:'Save',exact:true}).click()
    await button('Unsave Stone').waitFor()
    await button('Manage storage').click()
    await button('Remove').nth(1).waitFor()
    await context.setOffline(true)
    await page.reload()
    await button('Remove').nth(1).waitFor()
    assert.equal(await page.evaluate(async hash=>(await fetch('/api/v1/explorer/media/'+hash)).status,sheetHash),200)
    await page.goto(origin+'/?view=list&selected=stone')
    await page.locator('.rx-gallery').getByText('Exit left at the lip.').waitFor()
    console.log('Passed offline access to cleaned topo and sibling descriptions')
  }
  assert.deepEqual(problems,[])
  console.log('Passed encrypted save, offline reload, photo, tile, coverage limit, reconnect and queue replay')
}catch(error){
  if(page)console.error((await page.locator('body').innerText()).slice(0,400))
  throw error
}finally{await browser?.close();server.closeAllConnections();server.close()}
