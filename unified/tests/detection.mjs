// Analysis in Explore and Administration, in a real browser against a stand-in service: an outline drawn on the map
// shows which data and detectors apply and how far their work has come, puts waiting work first without creating any,
// and becomes a search area; the map shows analysis cell by cell; an administrator pauses, limits, cancels and
// reprocesses. A climber sees none of it.
import {createServer} from 'node:http'
import {generateKeyPairSync,sign} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {chromium} from 'playwright-core'
import assert from 'node:assert/strict'

const {publicKey,privateKey}=generateKeyPairSync('ed25519')
const user={id:'72ce4bb0-6094-4e84-b0cd-b3b43e5d5562',displayName:'Alex'}
const b64=data=>Buffer.from(JSON.stringify(data)).toString('base64url')
function permit(deviceId,developer,permissions){
  const iat=Math.floor(Date.now()/1000),keyId='test'
  const head=b64({alg:'EdDSA',typ:developer?'rockdev-offline-permit+jwt':'rockdb-offline-permit+jwt',kid:keyId})
  const body=b64(developer?{schemaVersion:1,contract:'topomare.platform.rockdev-offline-permit.v1',
    iss:'topomare-platform',aud:'rockdev-offline-field',applicationKey:'rockdev',permitId:'344cb714-2628-4086-b77a-b0dd1567beca',
    sub:user.id,deviceId,permissions,iat,exp:iat+30*86400}:{contract:'topomare.platform.rockdb-offline-permit.v1',iss:'topomare-platform',aud:'rockdb-offline-explorer',
    applicationKey:'catalog',sub:user.id,deviceId,permissions:['catalog.view'],iat,exp:iat+30*86400})
  const prefix=head+'.'+body
  return {...(developer?{schemaVersion:1,contract:'topomare.platform.rockdev-offline-permit.v1'}:{}),keyId,publicKey:publicKey.export({format:'jwk'}),token:prefix+'.'+sign(null,Buffer.from(prefix),privateKey).toString('base64url')}
}
const uuid=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0')
const square=(x,y,d)=>({type:'Polygon',coordinates:[[[x-d,y-d],[x+d,y-d],[x+d,y+d],[x-d,y+d],[x-d,y-d]]]})
const planOf=(n,detector,title,dataset,extra={})=>({id:uuid(n),regionId:'fixture-region',regionTitle:'Fixture coast',datasetId:uuid(50+n),datasetTitle:dataset,datasetKind:'ELEVATION',editionId:uuid(70+n),
  detector:{key:detector,version:'1.0',title},runner:'BUILT_IN',state:'ACTIVE',stoppedBy:null,extent:'CELL',resolutionMetres:2,listed:true,cellsTotal:40,listingFailure:null,
  cells:{waiting:28,running:0,completed:12,failed:0,superseded:0,cancelled:0},secondsPerCell:6,measured:false,remainingSeconds:168,lastFailure:null,createdAt:'2026-12-01T10:00:00.000Z',...extra})
const state={access:null,controls:null,plans:[],cells:[],mutations:new Map(),writes:[],reads:[],areas:[]}
function reset(actions){
  state.access={user,development:true,actions,ingest:null}
  state.controls={paused:false,cellsPerHour:240,attempts:3,revision:1,processedLastHour:17}
  state.plans=[planOf(1,'elevation-escarpments','Elevation analysis','Coast elevation 2 m'),
    planOf(2,'exposed-rock','Exposed-rock analysis','Coast elevation 2 m',{cells:{waiting:0,running:0,completed:38,failed:2,superseded:0,cancelled:0},remainingSeconds:0,measured:true,secondsPerCell:4.2,lastFailure:'The catalogue did not answer'}),
    planOf(3,'lidar-objects','LiDAR object detection','Coast points',{runner:'UNAVAILABLE',datasetKind:'POINT_CLOUD',cells:{waiting:0,running:0,completed:0,failed:0,superseded:0,cancelled:0},cellsTotal:null,remainingSeconds:0}),
    planOf(4,'feature-import','Geographic feature import','National features',{runner:'LEGACY_SCANNER',extent:'EDITION',datasetKind:'FEATURES',cells:{waiting:0,running:0,completed:0,failed:0,superseded:0,cancelled:0},cellsTotal:null,remainingSeconds:0})]
  // Twelve cells around the middle of the map: four analysed, one running, one failed, six waiting.
  state.cells=Array.from({length:12},(_,i)=>({regionId:'fixture-region',key:(i%4)+'_'+Math.floor(i/4),state:i<4?'COMPLETED':i===4?'RUNNING':i===5?'FAILED':'WAITING',detectors:2,completed:i<4?2:0,failed:i===5?1:0,
    prioritised:false,geometry:square(-9.012+0.008*(i%4),38.002+0.008*Math.floor(i/4),0.004)}))
  state.mutations=new Map();state.writes=[];state.reads=[];state.areas=[]
}
const plansAnswer=()=>({contract:'topomare.rockdev.detection.v1',controls:state.controls,runners:[{key:'elevation-escarpments',version:'1.0'}],plans:state.plans,legacyScanner:{COMPLETED:1200,WAITING:40}})
const inside=(cell,geometry)=>{const xs=geometry.coordinates[0].map(p=>p[0]),ys=geometry.coordinates[0].map(p=>p[1]),[x,y]=[cell.geometry.coordinates[0][0][0]+0.004,cell.geometry.coordinates[0][0][1]+0.004]
  return x>=Math.min(...xs)-0.004&&x<=Math.max(...xs)+0.004&&y>=Math.min(...ys)-0.004&&y<=Math.max(...ys)+0.004}
function overview(geometry){
  const cells=state.cells.filter(cell=>inside(cell,geometry)),count=s=>cells.filter(cell=>cell.state===s).length
  const plan={...state.plans[0],cells:{waiting:count('WAITING'),running:count('RUNNING'),completed:count('COMPLETED'),failed:count('FAILED'),superseded:0,cancelled:0},remainingSeconds:(count('WAITING')+count('RUNNING'))*6}
  return {contract:'topomare.rockdev.detection.v1',areaSquareMetres:70000,regions:[{id:'fixture-region',title:'Fixture coast'}],controls:{paused:state.controls.paused,cellsPerHour:state.controls.cellsPerHour},
    detectors:[
      {key:'elevation-escarpments',title:'Elevation analysis',maximumResolutionMetres:10,regionId:'fixture-region',regionTitle:'Fixture coast',state:count('RUNNING')?'RUNNING':count('WAITING')?'WAITING':'COMPLETED',
        datasets:[{datasetId:uuid(51),title:'Coast elevation 2 m',kind:'ELEVATION',resolutionMetres:2,eligible:true,reason:null,selected:true,plan}]},
      {key:'terrain-morphology',title:'Terrain morphology',maximumResolutionMetres:2,regionId:'fixture-region',regionTitle:'Fixture coast',state:'INSUFFICIENT_QUALITY',
        datasets:[{datasetId:uuid(59),title:'Old survey 30 m',kind:'ELEVATION',resolutionMetres:30,eligible:false,reason:'TOO_COARSE',selected:false,plan:null}]},
      {key:'lidar-objects',title:'LiDAR object detection',maximumResolutionMetres:1,regionId:'fixture-region',regionTitle:'Fixture coast',state:'NOT_RUNNABLE',
        datasets:[{datasetId:uuid(53),title:'Coast points',kind:'POINT_CLOUD',resolutionMetres:0.5,eligible:true,reason:null,selected:true,plan:state.plans[2]}]},
      {key:'geology-interpretation',title:'Geology interpretation',maximumResolutionMetres:null,regionId:'fixture-region',regionTitle:'Fixture coast',state:'UNAVAILABLE_DATA',datasets:[]}],
    remaining:{cells:count('WAITING')+count('RUNNING'),seconds:(count('WAITING')+count('RUNNING'))*6,completed:count('COMPLETED'),failed:count('FAILED')},
    queue:{waiting:state.cells.filter(cell=>cell.state==='WAITING').length,running:1,prioritisedElsewhere:0}}
}
const empty={items:[],offset:0,limit:36,total:0,unlocated:0,revision:'1'}
const api={
  '/api/v1/explorer/items':empty,'/api/v1/explorer/map':empty,'/api/v1/logbook/entries':{entries:[]},
  '/api/v2/explorer/tools':{schemaVersion:1,contract:'topomare.explorer-tools.v1',search:true,route:true,inspect:true},
  '/api/v1/explorer/trails':{schemaVersion:1,contract:'topomare.explorer-trails.v1',records:[],nextCursor:null},
  '/api/v1/explorer/map-appearance':{schemaVersion:1,revision:1,containerColors:{REGION:'#004444',AREA:'#227755',SECTOR:'#447755'},updatedAt:'2026-03-01T10:00:00Z',updatedBy:null},
  '/api/v2/explorer/maps':{sources:[{id:'vector',role:'VECTOR_BASEMAP',title:'Outdoors',revision:'1',kind:'vector',minzoom:0,maxzoom:17,tileSize:512,attribution:'test',vectorSchema:'PROTOMAPS'}],
    geography:{initialCamera:{center:[-9,38.01],zoom:13}}},
  '/development/api/v1/rockdev/discovery/sources':{sources:[]}
}
const text=async req=>{let body='';for await(const chunk of req)body+=chunk;return body}
const server=createServer(async(req,res)=>{
  const u=new URL(req.url,'http://127.0.0.1'),path=u.pathname,q=u.searchParams
  function reply(body,type='application/json',status=200){res.statusCode=status;res.setHeader('content-type',type);res.end(type==='application/json'?JSON.stringify(body):body)}
  if(path==='/platform-api/v1/rockdb/capabilities')return reply(state.access)
  const dev='/development/api/v1/rockdev/',admin=state.access.actions.includes('rockdev.admin')
  if(path.startsWith(dev+'detection/')){
    const what=path.slice((dev+'detection/').length),body=req.method==='GET'?null:JSON.parse(await text(req)||'{}')
    if(body)state.writes.push({path,method:req.method,body});else state.reads.push(req.url)
    if(!state.access.development)return reply({error:'forbidden'},'application/json',403)
    if(what==='coverage'){
      const box=['west','south','east','north'].map(key=>Number(q.get(key)))
      return reply({contract:'topomare.rockdev.detection.v1',limited:false,cells:state.cells.filter(cell=>{const [x,y]=cell.geometry.coordinates[0][0];return x<box[2]&&x+0.008>box[0]&&y<box[3]&&y+0.008>box[1]})})
    }
    if(what==='overview')return body.geometry?.type==='Polygon'?reply(overview(body.geometry)):reply({error:'invalid_request'},'application/json',400)
    if(what==='priorities'){
      if(!/^[0-9a-f-]{36}$/.test(body.mutationId??''))return reply({error:'invalid_request'},'application/json',400)
      if(state.mutations.has(body.mutationId))return reply({...state.mutations.get(body.mutationId),replayed:true})
      const cells=state.cells.filter(cell=>inside(cell,body.geometry)),waiting=cells.filter(cell=>cell.state==='WAITING'),fresh=waiting.filter(cell=>!cell.prioritised)
      for(const cell of fresh)cell.prioritised=true
      const answer={contract:'topomare.rockdev.detection.v1',requestId:uuid(800+state.mutations.size),raised:fresh.length,alreadyAhead:waiting.length-fresh.length,running:cells.filter(cell=>cell.state==='RUNNING').length,
        completed:cells.filter(cell=>cell.state==='COMPLETED').length,failed:0,waiting:waiting.length,replayed:false}
      state.mutations.set(body.mutationId,answer);return reply(answer)
    }
    if(what==='plans'&&req.method==='GET')return reply(plansAnswer())
    if(!admin)return reply({error:'forbidden'},'application/json',403)
    if(what==='controls'){
      if(body.expectedRevision!==state.controls.revision)return reply({error:'detection_controls_changed',message:'Someone else changed these settings. Reload them and apply your change again.'},'application/json',409)
      state.controls={...state.controls,paused:body.paused,cellsPerHour:body.cellsPerHour,revision:state.controls.revision+1};return reply(plansAnswer())
    }
    if(what==='sync')return reply({created:0,superseded:0,stopped:0,resumed:0,...plansAnswer()})
    const action=what.match(/^plans\/([0-9a-f-]{36})\/actions$/)
    if(action){
      const plan=state.plans.find(item=>item.id===action[1])
      if(!state.mutations.has(body.mutationId)){
        state.mutations.set(body.mutationId,true)
        if(body.action==='PAUSE')plan.state='PAUSED'
        if(body.action==='RESUME'){plan.state='ACTIVE';plan.stoppedBy=null}
        if(body.action==='CANCEL'){plan.state='CANCELLED';plan.stoppedBy='ADMINISTRATOR';plan.cells={...plan.cells,cancelled:plan.cells.waiting,waiting:0}}
        if(body.action==='REPROCESS')plan.cells={...plan.cells,waiting:plan.cells.waiting+plan.cells.completed+plan.cells.failed,completed:0,failed:0}
      }
      return reply(plansAnswer())
    }
  }
  if(path===dev+'search-areas')return reply({contract:'topomare.rockdev.search-areas.v1',unreadable:0,areas:state.areas})
  if(path==='/development/api/v4/rockdev/places/point-proposals'&&req.method==='POST'){
    const body=JSON.parse(await text(req));state.writes.push({path,method:'POST',body})
    const id=uuid(900+state.areas.length)
    if(!state.areas.some(area=>area.mutationId===body.mutationId))state.areas.push({mutationId:body.mutationId,id,name:body.name,revision:1,target:body.searchTarget==='CLIFFS'?'CLIFF':'BOULDER',state:'OPEN',closedByFirstFind:false,
      location:body.location,footprint:null,exploration:{revision:1,reopened:0,discoveries:0,placeIds:[],searched:{share:null,squareMetres:null,areaSquareMetres:null,patches:0}},searchedGround:[],updatedAt:'2026-12-25T10:00:00.000Z'})
    return reply({place:{placeId:state.areas.find(area=>area.mutationId===body.mutationId).id,aggregateRevision:1,geometryRevision:1}},'application/json',201)
  }
  const boundary=path.match(/^\/development\/api\/v4\/rockdev\/places\/([0-9a-f-]{36})\/geometry$/)
  if(boundary&&req.method==='PATCH'){
    const body=JSON.parse(await text(req));state.writes.push({path,method:'PATCH',body})
    const area=state.areas.find(item=>item.id===boundary[1]);area.footprint=body.footprint;area.revision=2
    return reply({place:{placeId:area.id,aggregateRevision:2,geometryRevision:2}})
  }
  if(api[path])return reply(api[path])
  if(path.startsWith('/development/api/'))return reply({error:'not_found'},'application/json',404)
  if(path.endsWith('/devices/enroll'))return reply(permit(JSON.parse(await text(req)).deviceId,path.includes('/rockdev/'),state.access.actions))
  if(path.endsWith('/status'))return reply({revoked:false})
  if(path.startsWith('/api/v1/explorer/tiles/')){res.statusCode=204;return res.end()}
  if(/^\/map-assets\//.test(path)||path==='/'||/^\/(assets\/)?[a-zA-Z0-9._-]+$/.test(path)){
    try{return reply(await readFile(join('dist',path==='/'?'index.html':decodeURIComponent(path))),
      path==='/'?'text/html':path.endsWith('.css')?'text/css':path.endsWith('.js')?'application/javascript':'application/octet-stream')}catch{}
  }
  res.statusCode=404;res.end()
})
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
const origin='http://127.0.0.1:'+server.address().port
const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||join(process.env.HOME,'.local','bin','chromium'),headless:true,
  args:['--disable-dev-shm-usage','--enable-unsafe-swiftshader','--disable-background-networking']})
const developer=['rockdev.view','rockdev.location.create'],curator=[...developer,'rockdev.curate'],administrator=[...developer,'rockdev.admin']

async function journey(width,locale){
  reset(developer)
  const context=await browser.newContext({viewport:{width,height:860},hasTouch:width<768,locale})
  await context.addCookies([{name:'topomare_csrf',value:'fixture',url:origin}])
  const page=await context.newPage();page.setDefaultTimeout(7000)
  const issues=[];page.on('pageerror',error=>issues.push(error.message))
  const en=locale==='en',label=(a,b)=>en?a:b
  const action=name=>page.getByRole('button',{name,exact:true})
  const open=async query=>{await page.goto(origin+'/'+query);await page.locator('.rock-main').waitFor()}
  const tool=page.locator('.rx-tool'),canvas=page.locator('canvas.maplibregl-canvas')
  const param=key=>new URL(page.url()).searchParams.get(key)
  const shot=name=>process.env.SHOTS&&page.screenshot({path:join(process.env.SHOTS,`detection-${name}-${width}-${locale}.png`)})
  const shown=(count,what)=>page.waitForFunction(([attribute,n])=>document.querySelector('['+attribute+']')?.getAttribute(attribute)===String(n),[what,count])
  const written=suffix=>state.writes.filter(write=>write.path.endsWith(suffix))
  const detector=key=>tool.locator(`[data-detector=${key}]`)
  const layersButton=page.locator('button.rockdev-map-legend')
  const analysis=page.getByRole('switch',{name:label('Analysis coverage','Cobertura da análise'),exact:true})
  try{
    // A climber's Explore has no area tool and reads nothing about analysis.
    state.access={user,development:false,actions:[],ingest:null}
    await open('?page=ground&at=-9.0000000,38.0060000')
    await canvas.waitFor({state:'attached'});await page.waitForTimeout(500)
    assert.equal(await tool.count(),0);assert.equal(param('page'),null)
    await layersButton.click();await page.locator('.map-options').waitFor()
    assert.equal(await analysis.count(),0);assert.equal(state.reads.length+state.writes.length,0)

    // Someone who works in RockDev opens the area tool at a point on the map: a square to drag into shape, and what is known inside it.
    reset(developer)
    await open('?page=ground&at=-9.0000000,38.0060000')
    await tool.locator('[data-ground]').waitFor()
    await tool.locator('[data-coverage]').waitFor()
    const asked=written('/detection/overview').at(-1).body
    assert.equal(asked.geometry.type,'Polygon');assert.equal(asked.geometry.coordinates[0].length,5);assert.deepEqual(Object.keys(asked),['geometry'])
    // Each detector says how it stands in its own words; poor data and missing data are told apart, and so is data nothing here can process.
    assert.match(await detector('elevation-escarpments').getAttribute('data-state'),/^(WAITING|RUNNING)$/)
    assert.match(await detector('elevation-escarpments').innerText(),/Coast elevation 2 m/)
    assert.match(await detector('terrain-morphology').innerText(),label(/Old survey 30 m: 30 m · this needs 2 m or finer/,/Old survey 30 m: 30 m · isto requer 2 m ou mais fino/))
    assert.match(await detector('lidar-objects').innerText(),label(/nothing that runs this detector/,/não tem como correr este detetor/))
    assert.match(await tool.locator('[data-no-data]').innerText(),label(/Geology interpretation/,/Interpretação geológica/))
    const remaining=Number(await tool.locator('[data-remaining]').innerText()),completed=Number(await tool.locator('[data-completed]').innerText())
    assert.ok(remaining>=1);assert.ok(completed>=1)
    await shot('area')

    // Prioritising moves the waiting work of this ground to the front, once. Asking again raises nothing more.
    await action(label('Prioritise analysis','Dar prioridade à análise')).click()
    await tool.locator('[data-raised]').waitFor()
    const first=written('/detection/priorities')
    assert.equal(first.length,1);assert.match(first[0].body.mutationId,/^[0-9a-f-]{36}$/);assert.equal(first[0].body.geometry.type,'Polygon')
    const raised=Number(await tool.locator('[data-raised]').getAttribute('data-raised'))
    assert.ok(raised>=1);assert.equal(state.cells.filter(cell=>cell.prioritised).length,raised)
    assert.equal(state.cells.length,12,'No work was created')
    await action(label('Prioritise analysis','Dar prioridade à análise')).click()
    await tool.getByText(label('This ground is already at the front.','Este terreno já está à frente.')).waitFor()
    assert.equal(written('/detection/priorities').length,2);assert.notEqual(written('/detection/priorities')[1].body.mutationId,first[0].body.mutationId)
    assert.equal(state.cells.filter(cell=>cell.prioritised).length,raised)
    await shot('prioritised')

    // The outline becomes a search area. Without curation rights it is the circle its owner keeps, and the tool says so.
    await tool.getByLabel(label('Name','Nome')).fill('Encosta norte')
    await action(label('Create search area','Criar área de procura')).click()
    await tool.locator('[data-created]').waitFor()
    const proposal=written('/places/point-proposals')[0].body
    assert.equal(proposal.kind,'SEARCH_AREA');assert.equal(proposal.name,'Encosta norte');assert.equal(proposal.searchTarget,'BOULDERS')
    assert.ok(proposal.radiusMetres>=340&&proposal.radiusMetres<=365,'the circle reaches the corners of the outline');assert.equal(written('/geometry').length,0)
    await action(label('Open search area','Abrir área de procura')).click()
    await tool.locator('[data-area-state=OPEN]').waitFor()
    assert.equal(param('page'),'area');assert.equal(param('selected'),state.areas[0].id)

    // A curator's outline is kept exactly as drawn.
    reset(curator)
    await open('?page=ground&at=-9.0000000,38.0060000')
    await tool.locator('[data-coverage]').waitFor()
    await tool.getByLabel(label('Name','Nome')).fill('Falésia do cabo')
    await tool.getByRole('radio',{name:label('Cliffs','Falésias')}).click()
    await action(label('Create search area','Criar área de procura')).click()
    await tool.locator('[data-area-state=OPEN]').waitFor()
    assert.equal(written('/places/point-proposals')[0].body.searchTarget,'CLIFFS')
    const drawn=written('/geometry')[0].body
    assert.equal(drawn.footprint.type,'Polygon');assert.equal(drawn.expectedAggregateRevision,1);assert.match(drawn.mutationId,/^[0-9a-f-]{36}$/)
    assert.equal(param('page'),'area')

    // On the map: analysis cell by cell, from its own switch, with the ground that was put first.
    reset(developer)
    state.cells[7].prioritised=true
    await open('')
    await canvas.waitFor({state:'attached'})
    assert.equal(state.reads.filter(url=>url.includes('/detection/coverage')).length,0,'Analysis is read only when its layer is on')
    await layersButton.click();await analysis.waitFor()
    assert.equal(await analysis.isChecked(),false)
    await analysis.check()
    await shown(12,'data-processing-cells');await shown(4,'data-processing-completed');await shown(1,'data-processing-prioritised')
    const read=new URL(state.reads.findLast(url=>url.includes('/detection/coverage')),origin).searchParams
    for(const key of ['west','south','east','north'])assert.ok(Number.isFinite(Number(read.get(key))))
    await shot('layer')
    if(width>=1000){
      // The Layers panel also starts an outline from nothing: four taps on the map make it.
      await action('Draw an area').click()
      await tool.locator('[data-ground]').waitFor();await page.locator('.rx-draw').waitFor()
      await layersButton.click();await page.locator('.map-options').waitFor({state:'detached'});await page.waitForTimeout(500)
      assert.equal(await tool.locator('[data-coverage]').count(),0)
      const m=await canvas.boundingBox(),sheet=await tool.boundingBox(),right=Math.min(sheet.x,m.x+m.width)-90
      for(const [x,y] of [[m.x+90,m.y+140],[right,m.y+140],[right,m.y+m.height-160],[m.x+90,m.y+m.height-160]])await page.mouse.click(x,y)
      await tool.locator('[data-coverage]').waitFor()
      assert.equal(written('/detection/overview').at(-1).body.geometry.coordinates[0].length,5)
      await shot('drawn')
      // Leaving the tool leaves Explore where it was.
      await action('Close tool').click();await tool.waitFor({state:'detached'})
      assert.equal(param('page'),null)
    }

    // Administration is closed to everyone else.
    await open('?page=admin&admin=detection')
    await page.waitForTimeout(300);assert.equal(param('page'),null)

    // An administrator sees every analysis with its progress, and the steps that apply to it.
    reset(administrator)
    await open('?page=admin')
    await page.getByRole('button',{name:new RegExp('^'+label('Analysis','Análise'))}).click()
    const board=page.locator('[data-detection]');await board.waitFor()
    assert.equal(param('admin'),'detection')
    const plan=key=>board.locator(`[data-plan=${key}]`)
    assert.match(await plan('elevation-escarpments').innerText(),label(/12 of 40 cells/,/12 de 40 células/))
    assert.match(await plan('exposed-rock').innerText(),label(/2 failed/,/2 falharam/));assert.match(await plan('exposed-rock').innerText(),/The catalogue did not answer/)
    // Data nothing here can process, and data the national scanner keeps, are listed without steps that would do nothing.
    assert.equal(await plan('lidar-objects').getByRole('button').count(),0);assert.match(await plan('lidar-objects').innerText(),label(/No work is queued/,/Não há trabalho em fila/))
    assert.equal(await plan('feature-import').getByRole('button').count(),0)
    await shot('administration')
    // Only the step that applies is offered: Pause while running, Resume while paused.
    const escarpments=plan('elevation-escarpments')
    assert.equal(await escarpments.getByRole('button',{name:label('Resume','Retomar')}).count(),0)
    await escarpments.getByRole('button',{name:label('Pause','Suspender')}).click()
    await board.locator('[data-plan=elevation-escarpments][data-plan-state=PAUSED]').waitFor()
    assert.equal(await escarpments.getByRole('button',{name:label('Pause','Suspender')}).count(),0)
    await escarpments.getByRole('button',{name:label('Resume','Retomar')}).click()
    await board.locator('[data-plan=elevation-escarpments][data-plan-state=ACTIVE]').waitFor()
    // Reprocessing and cancelling ask first. Declined, nothing is sent.
    let answer=false;page.on('dialog',dialog=>void dialog[answer?'accept':'dismiss']())
    const sent=()=>state.writes.filter(write=>/\/actions$/.test(write.path)).length,before=sent()
    await plan('exposed-rock').getByRole('button',{name:label('Reprocess','Reprocessar')}).click()
    await page.waitForTimeout(250);assert.equal(sent(),before)
    answer=true
    await plan('exposed-rock').getByRole('button',{name:label('Reprocess','Reprocessar')}).click()
    await page.waitForFunction(()=>/0 (of|de) 40/.test(document.querySelector('[data-plan=exposed-rock]')?.textContent??''))
    assert.equal(state.writes.at(-1).body.action,'REPROCESS');assert.match(state.writes.at(-1).body.mutationId,/^[0-9a-f-]{36}$/)
    await escarpments.getByRole('button',{name:label('Cancel','Cancelar')}).click()
    await board.locator('[data-plan=elevation-escarpments][data-plan-state=CANCELLED]').waitFor()
    assert.equal(await escarpments.getByRole('button',{name:label('Reprocess','Reprocessar')}).count(),0)
    assert.equal(await escarpments.getByRole('button',{name:label('Resume','Retomar')}).count(),1)
    // The whole schedule: paused and limited with the revision it was read at; a change made meanwhile is not overwritten.
    await board.getByRole('radio',{name:new RegExp('^'+label('Paused','Suspensa'))}).click()
    await board.getByLabel(label('Cells an hour at most','Células por hora no máximo')).fill('60')
    await action(label('Save','Guardar')).click()
    await page.waitForFunction(()=>document.querySelector('[data-controls]')?.getAttribute('data-unsaved')==='false')
    assert.deepEqual(written('/detection/controls')[0].body,{expectedRevision:1,paused:true,cellsPerHour:60})
    assert.equal(state.controls.paused,true);assert.equal(state.controls.revision,2)
    state.controls={...state.controls,revision:9}
    await board.getByRole('radio',{name:new RegExp('^'+label('Running','A decorrer'))}).click()
    await action(label('Save','Guardar')).click()
    await board.getByText(label('The record changed. Review the current version before saving.','O registo mudou. Reveja a versão atual antes de guardar.')).waitFor()
    assert.equal(state.controls.paused,true)
    await shot('administration-after')
    assert.deepEqual(issues,[])
    console.log('Passed detection',width,locale)
  }catch(error){
    console.error(page.url(),(await page.locator('body').innerText().catch(()=>'')).slice(0,900),issues.slice(0,5),state.writes.slice(-2),state.reads.slice(-2))
    if(process.env.SHOTS)await page.screenshot({path:join(process.env.SHOTS,'detection-failure.png')}).catch(()=>{})
    throw error
  }finally{await context.close()}
}
try{
  for(const [width,locale] of [[1280,'en'],[390,'pt-PT']])await journey(width,locale)
}finally{await browser.close();server.close()}
