import {connectFixture,setFixtureOffline} from './fixture-network.mjs'
// Automatic offline contributions, end to end in a real browser against a stand-in service:
// discover a boulder with no connection, photograph it, save it, reconnect — and it arrives exactly once, through a
// lost answer and an interrupted upload. Then a withdrawn permission, reported in Activity and discarded on purpose.
import {createServer} from 'node:http'
import {createHash,generateKeyPairSync,sign} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {deflateSync} from 'node:zlib'
import {join} from 'node:path'
import {chromium} from 'playwright-core'
import assert from 'node:assert/strict'

const {publicKey,privateKey}=generateKeyPairSync('ed25519')
const user={id:'72ce4bb0-6094-4e84-b0cd-b3b43e5d5562',displayName:'Alex'}
const actions=['rockdev.view','rockdev.curate','rockdev.location.create','rockdev.boulder.add','rockdev.photo.add']
const b64=data=>Buffer.from(JSON.stringify(data)).toString('base64url')
const enrolments={rockdev:0,rockdb:0}
function permit(deviceId,developer){
  enrolments[developer?'rockdev':'rockdb']++
  const iat=Math.floor(Date.now()/1000),keyId='test'
  const head=b64({alg:'EdDSA',typ:developer?'rockdev-offline-permit+jwt':'rockdb-offline-permit+jwt',kid:keyId})
  const body=b64(developer?{schemaVersion:1,contract:'topomare.platform.rockdev-offline-permit.v1',
    iss:'topomare-platform',aud:'rockdev-offline-field',applicationKey:'rockdev',permitId:'344cb714-2628-4086-b77a-b0dd1567beca',
    sub:user.id,deviceId,permissions:actions,iat,exp:iat+30*86400}:{contract:'topomare.platform.rockdb-offline-permit.v1',iss:'topomare-platform',aud:'rockdb-offline-explorer',
    applicationKey:'catalog',sub:user.id,deviceId,permissions:['catalog.view'],iat,exp:iat+30*86400})
  const prefix=head+'.'+body
  return {...(developer?{schemaVersion:1,contract:'topomare.platform.rockdev-offline-permit.v1'}:{}),keyId,publicKey:publicKey.export({format:'jwk'}),token:prefix+'.'+sign(null,Buffer.from(prefix),privateKey).toString('base64url')}
}
// A real, decodable photograph: 2×2 RGBA, encoded here so its bytes and digest are known exactly.
function png(width,height){
  const table=Array.from({length:256},(_,n)=>{let c=n;for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;return c>>>0})
  const crc=bytes=>{let c=0xffffffff;for(const byte of bytes)c=table[(c^byte)&255]^(c>>>8);return (c^0xffffffff)>>>0}
  const chunk=(type,data)=>{const body=Buffer.concat([Buffer.from(type),data]),size=Buffer.alloc(4),sum=Buffer.alloc(4)
    size.writeUInt32BE(data.length);sum.writeUInt32BE(crc(body));return Buffer.concat([size,body,sum])}
  const header=Buffer.alloc(13);header.writeUInt32BE(width,0);header.writeUInt32BE(height,4);header.set([8,6,0,0,0],8)
  const rows=Buffer.concat(Array.from({length:height},()=>Buffer.concat([Buffer.from([0]),Buffer.alloc(width*4,0x7f)])))
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(rows)),chunk('IEND',Buffer.alloc(0))])
}
const image=png(2,2)
const sha256=createHash('sha256').update(image).digest('hex')
const item={id:'route-one',name:'Silver Fern',kind:'ROUTE',revision:1,details:{},path:[],source:'ROCKEXPLORER',
  geometry:{type:'Point',coordinates:[-9,38]},description:'A test route',media:[{id:'one',kind:'PHOTO',status:'READY',sha256}]}
const api={
  '/platform-api/v1/rockdb/capabilities':{user,development:true,actions,ingest:null},
  '/api/v1/explorer/detail':item,'/api/v1/explorer/offline-manifest':{items:[item],revision:'1'},
  '/api/v1/explorer/items':{items:[item],offset:0,limit:30,total:1,unlocated:0,revision:'1'},
  '/api/v1/logbook/entries':{entries:[]},
  '/api/v2/explorer/maps':{sources:[{id:'vector',role:'VECTOR_BASEMAP',title:'Map',revision:'1',kind:'vector',minzoom:1,maxzoom:2,offlineAllowed:true,tileSize:512,attribution:'test',vectorSchema:'PROTOMAPS'}]}
}

// The stand-in for RockDev's offline synchronisation: a batch is identified by its id, an operation by its own, and
// repeating either changes nothing. A photograph is applied only once its bytes have arrived.
const uuid=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0')
const service={submissions:[],places:new Map(),photos:new Map(),uploads:new Map(),puts:[],lose:1,cut:1,revoke:false,csrf:[]}
function submit(batch){
  assert.equal(batch.schemaVersion,11); assert.equal(batch.contract,'topomare.rockdev.offline-sync.v11')
  service.submissions.push(batch)
  const results=[]
  for(const operation of batch.operations){
    if(service.revoke){results.push({operationId:operation.operationId,status:'REVOKED',reason:'permission_denied'});continue}
    if(operation.kind==='BOULDER_CREATE'){
      if(!service.places.has(operation.operationId))service.places.set(operation.operationId,{id:uuid(100+service.places.size),name:operation.name,location:operation.location,localPlaceId:operation.localPlaceId})
      results.push({operationId:operation.operationId,status:'APPLIED',recordId:service.places.get(operation.operationId).id,localPlaceId:operation.localPlaceId})
    }else if(operation.kind==='PHOTO_ADD'){
      const place=operation.boulder.referenceKind==='PLACE'?operation.boulder.placeId
        :[...service.places.values()].find(place=>place.localPlaceId===operation.boulder.localPlaceId&&batch.operations.some(o=>o.operationId===operation.dependsOn?.[0]))?.id
      if(!place){results.push({operationId:operation.operationId,status:'REJECTED',reason:'unknown_place'});continue}
      const received=service.uploads.get(operation.operationId)
      if(received){
        if(!service.photos.has(operation.operationId))service.photos.set(operation.operationId,{id:uuid(200+service.photos.size),place,sha256:received})
        results.push({operationId:operation.operationId,status:'APPLIED',recordId:service.photos.get(operation.operationId).id,localPhotoId:operation.localPhotoId,blobSha256:received})
      }else results.push({operationId:operation.operationId,status:'DEFERRED',localPhotoId:operation.localPhotoId,uploadIntent:{
        uploadId:uuid(300+service.submissions.length),uploadUrl:'https://uploads.invalid/'+operation.operationId,uploadMethod:'PUT',
        requiredHeaders:{'content-type':operation.photo.mimeType,'x-upload-sha256':operation.photo.sha256},expiresAt:new Date(Date.now()+600000).toISOString()}})
    }else results.push({operationId:operation.operationId,status:'REJECTED',reason:'unsupported'})
  }
  const stage=results.some(r=>r.status==='DEFERRED')?'RETRY_PENDING':results.every(r=>r.status==='APPLIED')?'COMMITTED':'NEEDS_REVIEW'
  return {schemaVersion:11,contract:'topomare.rockdev.offline-sync.v11',batchId:batch.batchId,stage,results}
}
let tile
const server=createServer(async(req,res)=>{
  const path=new URL(req.url,'http://127.0.0.1').pathname
  function reply(body,type='application/json'){res.setHeader('content-type',type);res.end(type==='application/json'?JSON.stringify(body):body)}
  if(path==='/development/api/v11/rockdev/offline/batches'&&req.method==='POST'){
    let body=''
    for await(const chunk of req)body+=chunk
    service.csrf.push(req.headers['x-topomare-csrf'])
    const receipt=submit(JSON.parse(body))
    // The first answer is lost on the way back: the work was done, the device cannot know.
    if(service.lose-->0)return res.destroy()
    return reply(receipt)
  }
  if(path.startsWith('/development/api/')){res.statusCode=404;return reply({error:'not_found'})}
  if(api[path])return reply(api[path])
  if(path.endsWith('/devices/enroll')){
    let body=''
    for await(const chunk of req)body+=chunk
    return reply(permit(JSON.parse(body).deviceId,path.includes('/rockdev/')))
  }
  if(path.endsWith('/status'))return reply({revoked:false})
  if(path.startsWith('/api/v1/explorer/tiles/')){tile=path;res.statusCode=204;return res.end()}
  if(path==='/api/v1/explorer/media/'+sha256)return reply(image,'image/png')
  if(/^\/map-assets\/fonts\/Noto%20Sans%20(Regular|Italic)\/\d+-\d+\.pbf$/.test(path))
    return reply(await readFile(join('dist',decodeURIComponent(path))),'application/octet-stream')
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
  await context.addCookies([{name:'topomare_csrf',value:'csrf-token',url:origin}])
  // The upload address is signed and lives on another origin. The first transfer is cut off half way.
  await context.route('https://uploads.invalid/**',async route=>{
    const request=route.request()
    assert.equal(request.method(),'PUT')
    const headers=request.headers()
    assert.equal(headers.cookie,undefined,'An upload carries no session')
    assert.equal(headers['x-topomare-csrf'],undefined)
    if(service.cut-->0)return route.abort('connectionreset')
    const bytes=request.postDataBuffer()
    const digest=createHash('sha256').update(bytes).digest('hex')
    assert.equal(headers['x-upload-sha256'],digest,'The bytes are the ones that were declared')
    service.puts.push(request.url())
    service.uploads.set(new URL(request.url()).pathname.slice(1),digest)
    return route.fulfill({status:200,body:''})
  })
  page=await context.newPage()
  await connectFixture(page)
  const problems=[]
  page.on('pageerror',err=>problems.push(err.message))
  page.on('dialog',dialog=>dialog.accept())
  if(process.env.DEBUG)page.on('console',m=>console.log('CONSOLE',m.type(),m.text().slice(0,400)))
  const button=name=>page.getByRole('button',{name,exact:true})
  const saved=page.locator('.rock-saved')

  // A signed-in account that has never saved anything owns no device, and looking at Activity does not create one.
  await page.goto(origin+'/?page=activity')
  await page.getByText('Nothing waiting',{exact:true}).waitFor()
  assert.deepEqual(enrolments,{rockdev:0,rockdb:0})

  // Saving a place for offline use gives the account its device, and with it a permit for offline work.
  await page.goto(origin+'/?page=offline&view=list&selected=route-one')
  await page.waitForFunction(()=>!!navigator.serviceWorker.controller)
  await button('Save offline').click()
  await button('Remove').first().waitFor()
  assert.ok(tile)
  for(let i=0;i<50&&!enrolments.rockdev;i++)await page.waitForTimeout(100)
  assert.equal(enrolments.rockdev,1,'The device holds one offline permit')

  // No connection. The permissions come from the verified permit, not from a fixed list.
  await setFixtureOffline(page,true)
  await page.reload()
  await page.getByText('Offline · Showing saved data').waitFor()
  await page.goto(origin+'/?page=add&view=list&at=-9.1234,38.5678')
  const tool=page.locator('.rx-tool')
  await tool.getByRole('textbox',{name:'Name',exact:true}).fill('Hidden block')
  await tool.getByRole('textbox',{name:'Description'}).fill('Mossy, north face')
  await tool.locator('input[type=file]').setInputFiles({name:'block.png',mimeType:'image/png',buffer:image})
  await tool.getByText('block.png').waitFor()
  await tool.getByText(/No connection: this is saved on this device/).waitFor()
  await tool.getByRole('button',{name:'Add',exact:true}).click()
  await tool.getByText('Saved on this device',{exact:true}).waitFor()
  await saved.getByText('1 change saved on this device, waiting to be sent').waitFor()
  if(process.env.SHOTS)await page.screenshot({path:join(process.env.SHOTS,'add-kept.png')})
  assert.equal(service.submissions.length,0,'Nothing is sent without a connection')

  // The new place has no record yet. A second photograph for it is kept too, and will wait for the place.
  await tool.locator('input[type=file]').setInputFiles({name:'side.png',mimeType:'image/png',buffer:image})
  await tool.getByRole('button',{name:'Save photographs',exact:true}).click()
  await tool.getByText('1 photograph',{exact:true}).waitFor()
  await saved.getByText('2 changes saved on this device, waiting to be sent').waitFor()

  // Activity says what is waiting and why, and the work survives a reload: it is in the encrypted device vault.
  await page.reload()
  await saved.click()
  const activity=page.locator('.rock-page')
  await activity.getByText('Waiting to be sent',{exact:true}).waitFor()
  assert.equal(await activity.locator('.rock-activity[data-state=WAITING]').count(),2)
  await activity.getByText(/Hidden block · 1 photograph/).first().waitFor()
  await activity.getByText(/Waits for “New · Boulder · Hidden block”/).waitFor()
  assert.equal(await activity.getByText('Will be sent when you are back online').count(),1)
  if(process.env.SHOTS)await page.screenshot({path:join(process.env.SHOTS,'activity-waiting.png')})
  const stored=await page.evaluate(()=>new Promise((resolve,reject)=>{
    const open=indexedDB.open('topomare-rockdb-offline-v1')
    open.onerror=()=>reject(open.error)
    open.onsuccess=()=>{
      const store=open.result.transaction(open.result.objectStoreNames[0]).objectStore(open.result.objectStoreNames[0])
      const keys=store.getAllKeys(),values=store.getAll()
      values.onsuccess=()=>resolve(keys.result.map((key,index)=>[String(key),Object.keys(values.result[index]??{}).join()])
        .filter(([key])=>key.includes('contribution')))
    }
  }))
  assert.equal(stored.filter(([key])=>key.endsWith(':contributions:v1')).length,1)
  assert.equal(stored.filter(([key])=>key.includes(':contribution-file:')).length,2)
  for(const [,shape] of stored)assert.equal(shape,'iv,data','Saved work and its photographs are stored encrypted')

  // Back online. Nobody presses anything: the first answer is lost, the first upload is cut, and it still arrives once.
  await setFixtureOffline(page,false)
  await activity.getByText('Sent',{exact:true}).waitFor({timeout:60000})
  await page.waitForFunction(()=>document.querySelectorAll('.rock-activity[data-state=DONE]').length===2,null,{timeout:90000})
  assert.equal(await activity.locator('.rock-activity[data-state=WAITING]').count(),0)
  assert.equal(await saved.count(),0)
  assert.equal(service.places.size,1,'One boulder, however often the batch was repeated')
  assert.equal(service.photos.size,2)
  const [place]=service.places.values()
  assert.equal(place.name,'Hidden block')
  assert.deepEqual(place.location,{type:'Point',coordinates:[-9.1234,38.5678]})
  const batches=new Set(service.submissions.map(batch=>batch.batchId))
  assert.equal(batches.size,2,'Two contributions, two batches')
  const first=service.submissions.filter(batch=>batch.operations[0].kind==='BOULDER_CREATE')
  assert.ok(first.length>=3,'Lost answer, interrupted upload, then the delivery: '+first.length)
  for(const batch of first)assert.deepEqual(batch,first[0],'A repeated batch is byte for byte the same batch')
  assert.equal(first[0].operations[0].notes,'Mossy, north face')
  assert.deepEqual(first[0].operations[1].dependsOn,[first[0].operations[0].operationId])
  assert.equal(first[0].operations[1].photo.sha256,sha256)
  // The second contribution was held until the place existed, then pointed at the real record.
  const second=service.submissions.filter(batch=>batch.operations[0].kind==='PHOTO_ADD')
  assert.ok(service.submissions.indexOf(second[0])>service.submissions.lastIndexOf(first.at(-1)),'In order')
  for(const batch of second)assert.deepEqual(batch.operations[0].boulder,{referenceKind:'PLACE',placeId:place.id})
  assert.deepEqual([...service.photos.values()].map(photo=>[photo.place,photo.sha256]),[[place.id,sha256],[place.id,sha256]])
  assert.equal(service.puts.length,2,'Each photograph was transferred once after the interruption')
  assert.ok(service.csrf.every(token=>token==='csrf-token'))
  // The delivered place opens as the real record.
  await activity.locator('.rock-activity[data-state=DONE]').filter({hasText:'New · Boulder'}).getByRole('button',{name:'Open record'}).click()
  await page.waitForFunction(id=>new URLSearchParams(location.search).get('selected')===id,place.id)
  console.log('Passed offline discovery with photographs: saved encrypted, held in order, delivered exactly once through a lost answer and an interrupted upload')

  // A second discovery, without a photograph, made while the connection is away again.
  service.lose=0;service.cut=0
  const before=service.submissions.length
  await page.goto(origin+'/?page=activity')
  await setFixtureOffline(page,true)
  await page.reload()
  await page.goto(origin+'/?page=add&view=list&at=-9.2,38.6')
  await tool.getByRole('textbox',{name:'Name',exact:true}).fill('Second block')
  await tool.getByRole('button',{name:'Add',exact:true}).click()
  await tool.getByText('Saved on this device',{exact:true}).waitFor()
  // Meanwhile the permission is withdrawn. On reconnect the service refuses; nothing is lost and nothing is retried blindly.
  service.revoke=true
  await setFixtureOffline(page,false)
  await saved.getByText('1 saved change needs your attention').waitFor({timeout:60000})
  await saved.click()
  await activity.getByText('Needs your attention',{exact:true}).waitFor()
  const refused=activity.locator('.rock-activity[data-state=REVOKED]')
  await refused.getByText('You no longer have access to make this change. It is still saved here.').waitFor()
  await refused.getByText(/permission_denied/).waitFor()
  if(process.env.SHOTS)await page.screenshot({path:join(process.env.SHOTS,'activity-attention.png')})
  const attempts=service.submissions.length-before
  assert.equal(attempts,1,'A refusal is not retried by itself')
  // Access is restored: the same batch is tried again on request and goes through.
  service.revoke=false
  await refused.getByRole('button',{name:'Try again'}).click()
  await page.waitForFunction(()=>document.querySelectorAll('.rock-activity[data-state=DONE]').length===3&&
    !document.querySelector('.rock-activity:not([data-state=DONE])'))
  assert.equal(service.places.size,2)
  assert.deepEqual(service.submissions.at(-1),service.submissions.at(-2))
  // A third one is refused for good and discarded on purpose, with its confirmation.
  service.revoke=true
  await setFixtureOffline(page,true)
  await page.reload()
  await page.goto(origin+'/?page=add&view=list&at=-9.3,38.7')
  await tool.getByRole('textbox',{name:'Name',exact:true}).fill('Third block')
  await tool.locator('input[type=file]').setInputFiles({name:'third.png',mimeType:'image/png',buffer:image})
  await tool.getByRole('button',{name:'Add',exact:true}).click()
  await tool.getByText('Saved on this device',{exact:true}).waitFor()
  await setFixtureOffline(page,false)
  await saved.getByText('1 saved change needs your attention').waitFor({timeout:60000})
  // The place exists only on this device, and the map says so where it was put: the boulder's own marker in a ring,
  // marked as needing attention. It is no record: a tap leads to Activity.
  await page.goto(origin+'/?page=explore&view=map')
  await page.locator('canvas.maplibregl-canvas').waitFor({state:'attached'})
  const waitingPlace=page.locator('.rx-waiting-place')
  await waitingPlace.waitFor()
  assert.deepEqual(await waitingPlace.evaluateAll(nodes=>nodes.map(node=>[node.dataset.kind,node.dataset.state,node.dataset.marker,node.getAttribute('aria-label')])),
    [['BOULDER','ATTENTION','rockdev-marker-BOULDER-DEVELOPMENT_STARTED','Third block · not accepted, see Activity']])
  assert.match(await waitingPlace.evaluate(node=>node.style.backgroundImage),/^url\("data:image\/png/)
  await page.locator('.rx-waiting-key[data-state=ATTENTION]').getByText('Red ring · saved on this device, not accepted: see Activity').waitFor()
  if(process.env.SHOTS)await page.screenshot({path:join(process.env.SHOTS,'map-waiting-place.png')})
  await waitingPlace.click()
  await activity.getByText('Needs your attention',{exact:true}).waitFor()
  await activity.locator('.rock-activity[data-state=REVOKED]').getByRole('button',{name:'Discard'}).click()
  await page.waitForFunction(()=>!document.querySelector('.rock-activity[data-state=REVOKED]'))
  assert.equal(service.places.size,2)
  const left=await page.evaluate(()=>new Promise(resolve=>{
    const open=indexedDB.open('topomare-rockdb-offline-v1')
    open.onsuccess=()=>{const name=open.result.objectStoreNames[0],keys=open.result.transaction(name).objectStore(name).getAllKeys()
      keys.onsuccess=()=>resolve(keys.result.filter(key=>String(key).includes(':contribution-file:')).length)}
    open.onerror=()=>resolve(-1)
  }))
  assert.equal(left,0,'Delivered and discarded photographs leave the device')
  assert.deepEqual(problems,[])
  console.log('Passed withdrawn permission: reported in Activity, retried only on request, discarded only on purpose')
}catch(error){
  if(page)console.error((await page.locator('body').innerText()).slice(0,900))
  console.error(JSON.stringify({submissions:service.submissions.length,places:service.places.size,photos:service.photos.size,puts:service.puts.length,enrolments}))
  throw error
}finally{await browser?.close();server.closeAllConnections();server.close()}
