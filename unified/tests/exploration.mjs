import {connectFixture} from './fixture-network.mjs'
import {chooserPlaces,checkMapChooser} from './map-chooser.mjs'
// Progressive exploration in Explore: search areas and leads on the shared map, the two independent busted switches
// (both off until someone turns them on), and the steps of exploring an area: finds that leave it open, searched
// ground drawn on the map, completion, reopening and busting. Built application, synthetic records.
import {openBrowser,closeBrowser} from './chromium.mjs'
import {readFile} from 'node:fs/promises'
import assert from 'node:assert/strict'
import {join} from 'node:path'

const site='https://rockdb.invalid/'
const browser=await openBrowser()
const user={id:'72ce4bb0-6094-4e84-b0cd-b3b43e5d5562',displayName:'Alex'}
const all=['rockdev.view','rockdev.curate','rockdev.location.create','rockdev.location.transition']
const developer={user,development:true,actions:all,ingest:null}
const viewer={user,development:true,actions:['rockdev.view'],ingest:null}
const climber={user,development:false,actions:[],ingest:null}
const issues=[]
let access=developer
const square=(x,y,d=0.004)=>({type:'Polygon',coordinates:[[[x-d,y-d],[x+d,y-d],[x+d,y+d],[x-d,y+d],[x-d,y-d]]]})
const openId='5a0c6b1e-2f43-4d7a-9c11-0e8f7a6b5c4d',bustedId='6b1d7c2f-3a54-4e8b-8d22-1f9a8b7c6d5e',doneId='7c2e8d3a-4b65-4f9c-9e33-2a0b9c8d7e6f'
const area=(id,name,state,x,extra={})=>({id,name,revision:5,target:'BOULDER',state,closedByFirstFind:false,location:{type:'Point',coordinates:[x,38]},footprint:square(x,38),
  exploration:{revision:1,reopened:0,discoveries:0,placeIds:[],searched:{share:null,squareMetres:null,areaSquareMetres:480000,patches:0}},searchedGround:[],updatedAt:'2026-03-01T10:00:00.000Z',...extra})
let areas
const leadId='8d3f9e4b-5c76-4a0d-af44-3b1c0d9e8f70',bustedLead='9e4a0f5c-6d87-4b1e-b055-4c2d1e0f9a81',pointLead='af5b1a6d-7e98-4c2f-8166-5d3e2f1a0b92'
const lead=(id,resolution,x,extra={})=>({id,revision:3,target:'BOULDER',scope:'AREA',areaType:'COMPLEX_CLUSTER',state:'ACTIVE',resolution,placeId:null,
  location:{type:'Point',coordinates:[x,38.05]},geometry:square(x,38.05,0.003),uncertaintyMetres:null,label:null,sources:['LIDAR_SCANNER'],evidenceCount:2,currentEvidenceCount:2,
  findingCount:0,lastFinding:null,lastFindingAt:null,discoveryCount:2,searched:{share:null,squareMetres:null,patches:0},explorationRevision:1,excluded:false,exclusionReasons:[],
  confidence:null,heightMetres:null,areaSquareMetres:270000,potential:null,accessibility:null,uncertainty:null,rank:null,nearestPlaceMetres:null,
  createdAt:'2026-03-01T10:00:00.000Z',updatedAt:'2026-03-01T10:00:00.000Z',legacyObjectId:null,...extra})
let leads,ground
const unknown={share:null,status:'UNKNOWN',basis:null}
const dossier=id=>{
  const one=leads.find(entry=>entry.id===id),patches=ground.filter(patch=>!patch.withdrawn)
  const share=patches.length?patches.some(patch=>patch.whole)?1:0.25:null
  return {contract:'topomare.rockdev.leads.v1',lead:{...one,searched:{share,squareMetres:share===null?null:share*270000,patches:patches.length}},requestedId:null,assessment:null,assessmentHistory:[],
    evidence:[],findings:[],resolutions:[],discoveries:[],
    exploration:{revision:one.explorationRevision,dataCoverage:unknown,processingCoverage:unknown,
      searched:{share,status:share===null?'UNKNOWN':'MEASURED',basis:null,squareMetres:share===null?null:share*270000,patches:patches.length},discoveries:one.discoveryCount},
    searchedGround:ground,identity:[],matches:[],nearby:{leads:[],places:[]}}
}
const reads=[],writes=[]
let unlocated=false
function reset(){
  areas=[area(openId,'North slope','OPEN',-9,{exploration:{revision:1,reopened:0,discoveries:3,placeIds:['a','b','c'],searched:{share:null,squareMetres:null,areaSquareMetres:480000,patches:0}}}),
    area(bustedId,'Dry gully','BUSTED',-9.04),area(doneId,'Old quarry','COMPLETED',-8.95)]
  leads=[lead(leadId,'OPEN',-9),lead(bustedLead,'BUSTED',-9.05),lead(pointLead,'OPEN',-8.95,{scope:'OBJECT',areaType:null,geometry:{type:'Point',coordinates:[-8.95,38.05]},discoveryCount:0,areaSquareMetres:null})]
  ground=[];reads.length=0;writes.length=0
}
reset()
const empty={items:[],offset:0,limit:36,total:0,unlocated:0,revision:'1'}

async function serve(r){
  const u=new URL(r.request().url()),path=u.pathname,method=r.request().method()
  if(u.origin+'/'!==site){issues.push('External '+u.origin);return r.abort()}
  if(path==='/'||path.startsWith('/assets/')||path.startsWith('/map-assets/'))return r.fulfill({
    contentType:path==='/'?'text/html':path.endsWith('.css')?'text/css':path.endsWith('.js')?'application/javascript':'application/octet-stream',
    body:await readFile(join('dist',path==='/'?'index.html':decodeURIComponent(path)))})
  if(path.startsWith('/api/v1/explorer/tiles/'))return r.fulfill({status:204})
  if(path==='/api/v1/explorer/detail'){issues.push('Catalogue detail asked for '+u.searchParams.get('id'));return r.fulfill({status:404,json:{}})}
  const dev='/development/api/v1/rockdev/'
  if(path===dev+'search-areas'){
    reads.push(path+u.search)
    return r.fulfill({json:{contract:'topomare.rockdev.search-areas.v1',unreadable:0,areas:areas.filter(a=>
      (a.state!=='BUSTED'||u.searchParams.get('busted')==='true')&&(a.state!=='COMPLETED'||u.searchParams.get('completed')==='true'))}})
  }
  const explored=path.match(/^\/development\/api\/v1\/rockdev\/search-areas\/([0-9a-f-]+)\/exploration$/)
  if(explored&&method==='POST'){
    const body=r.request().postDataJSON(),one=areas.find(a=>a.id===explored[1]);writes.push({path,body})
    if(body.expectedAggregateRevision!==one.revision)return r.fulfill({status:409,json:{error:'climbing_conflict',reason:'STALE_REVISION',message:'The record changed'}})
    const {action}=body,searched={...one.exploration.searched}
    let patches=one.searchedGround,state=one.state
    if(action.type==='SEARCHED'||action.type==='SEARCHED_WHOLE')patches=[...patches,{id:action.patchId,whole:action.type==='SEARCHED_WHOLE',geometry:action.geometry??null,actor:user.id,
      searchedAt:action.searchedAt,recordedAt:'2026-03-02T10:00:00.000Z',explorationRevision:1}]
    if(action.type==='WITHDRAW_SEARCHED')patches=patches.filter(patch=>patch.id!==action.patchId)
    if(action.type==='COMPLETE')state='COMPLETED'
    if(action.type==='REOPEN')state='OPEN'
    // The fixture owner answers a quarter per drawn patch, capped, and everything for the whole area.
    searched.patches=patches.length
    searched.share=!patches.length?null:patches.some(patch=>patch.whole)?1:Math.min(1,0.25*patches.length)
    searched.squareMetres=searched.share===null?null:searched.share*searched.areaSquareMetres
    const next={...one,revision:one.revision+1,state,searchedGround:patches,exploration:{...one.exploration,searched,reopened:one.exploration.reopened+(action.type==='REOPEN'?1:0)}}
    areas=areas.map(a=>a.id===one.id?next:a)
    return r.fulfill({status:201,json:{place:{placeId:one.id},replayed:false,sequence:'12',area:next}})
  }
  const transition=path.match(/^\/development\/api\/v4\/rockdev\/places\/([0-9a-f-]+)\/transitions$/)
  if(transition&&method==='POST'){
    const body=r.request().postDataJSON();writes.push({path,body})
    areas=areas.map(a=>a.id===transition[1]?{...a,state:'BUSTED',revision:a.revision+1}:a)
    return r.fulfill({status:201,json:{place:{placeId:transition[1]},replayed:false,sequence:'13'}})
  }
  if(path===dev+'leads/geography')return r.fulfill({json:{groups:[]}})
  if(path===dev+'leads'&&method==='GET'){
    reads.push(path+u.search)
    const q=u.searchParams
    return r.fulfill({json:{contract:'topomare.rockdev.leads.v1',nextCursor:null,leads:leads.filter(l=>(l.resolution==='OPEN'||l.resolution==='BUSTED'&&q.get('busted')==='true')&&
      (!q.get('scope')||l.scope===q.get('scope'))&&(!q.get('target')||l.target===q.get('target')))}})
  }
  const one=path.match(/^\/development\/api\/v1\/rockdev\/leads\/([0-9a-f-]+)(\/searched|\/resolution)?$/)
  if(one&&method==='GET'&&!one[2])return r.fulfill({json:dossier(one[1])})
  if(one&&method==='POST'){
    const body=r.request().postDataJSON();writes.push({path,body})
    if(one[2]==='/searched')ground=[...ground,{id:body.patchId,whole:body.whole,geometry:body.geometry??null,actor:user.id,searchedAt:body.searchedAt??'2026-03-02T12:00:00.000Z',
      recordedAt:'2026-03-02T12:00:00.000Z',leadRevision:3,explorationRevision:1,note:'',withdrawn:false}]
    else leads=leads.map(l=>l.id===one[1]?{...l,resolution:body.resolution,revision:l.revision+1,explorationRevision:l.explorationRevision+(body.resolution==='OPEN'?1:0)}:l)
    return r.fulfill({status:201,json:{contract:'topomare.rockdev.leads.v1',leadId:one[1],replayed:false}})
  }
  // Places nobody has located yet: three sectors of one located area, read by the map's unknown-position pins.
  if(path==='/api/v1/explorer/items'&&unlocated&&u.searchParams.get('mode')==='FLAT'&&u.searchParams.get('limit')==='1500'){
    const kind=u.searchParams.get('kind'),place=(id,extra)=>({id,kind,name:'Place '+id,parentId:null,lifecycle:'DEVELOPMENT_STARTED',details:{},media:[],...extra})
    const mix={BOULDERING:4,SPORT:8,TRAD:0,UNKNOWN:0}
    const items=kind==='AREA'?[place('serra',{geometry:{type:'Point',coordinates:[-9,38.02]},...(unlocated==='anchor'?{details:{approximate:true}}:{})}),
        // A second area about 90 metres away, also placed only roughly by its guide.
        ...(unlocated==='anchor'?[place('vale',{geometry:{type:'Point',coordinates:[-8.999,38.02]},details:{approximate:true}})]:[])]:
      kind==='SECTOR'&&unlocated==='anchor'?[...['s1','s2'].map(id=>place(id,{parentId:'serra',details:{disciplineMix:mix}})),place('s3',{parentId:'vale',details:{disciplineMix:mix}})]:
      kind==='SECTOR'&&unlocated==='sectors'?['s1','s2','s3'].map(id=>place(id,{parentId:'serra',details:{disciplineMix:mix}})):
      kind==='CLIFF'&&unlocated==='rocks'?[place('wall',{parentId:'serra',lifecycle:'DEVELOPMENT_ADVANCED',details:{protectionStyle:'SPORT'}})]:
      kind==='BOULDER'&&unlocated==='rocks'?[place('stone',{parentId:'serra'})]:[]
    return r.fulfill({json:{...empty,items,total:items.length}})
  }
  const fixtures={
    '/platform-api/v1/rockdb/capabilities':access,
    '/api/v1/explorer/items':empty,'/api/v1/explorer/map':empty,
    '/api/v2/explorer/tools':{schemaVersion:1,contract:'topomare.explorer-tools.v1',search:true,route:true,inspect:true},
    '/api/v1/explorer/trails':{schemaVersion:1,contract:'topomare.explorer-trails.v1',records:[],nextCursor:null},
    '/api/v1/explorer/map-appearance':{schemaVersion:1,revision:1,containerColors:{REGION:'#004444',AREA:'#227755',SECTOR:'#447755'},updatedAt:'2026-03-01T10:00:00Z',updatedBy:null},
    '/api/v2/explorer/maps':{sources:[{id:'vector',role:'VECTOR_BASEMAP',title:'Outdoors',revision:'1',kind:'vector',minzoom:0,maxzoom:17,tileSize:512,attribution:'test',vectorSchema:'PROTOMAPS'}],
      geography:{initialCamera:{center:[-9,38.02],zoom:11}}}
  }
  if(fixtures[path])return r.fulfill({json:fixtures[path]})
  return r.fulfill({status:404,json:{error:'No fixture'}})
}

async function journey(width,locale){
  reset()
  const context=await browser.newContext({viewport:{width,height:820},hasTouch:width<768,locale,serviceWorkers:'block'})
  await context.addCookies([{name:'topomare_csrf',value:'fixture',url:site}])
  const page=await context.newPage()
  await connectFixture(page);page.setDefaultTimeout(6000);page.on('pageerror',e=>issues.push(e.message))
  await page.route('**/*',serve)
  const en=locale==='en',label=(a,b)=>en?a:b
  const action=name=>page.getByRole('button',{name,exact:true})
  const open=async query=>{await page.goto(site+query);await page.locator('.rock-main').waitFor()}
  const tool=page.locator('.rx-tool'),canvas=page.locator('canvas.maplibregl-canvas')
  const param=key=>new URL(page.url()).searchParams.get(key)
  const shot=name=>process.env.SHOTS&&page.screenshot({path:join(process.env.SHOTS,`exploration-${name}-${width}-${locale}.png`)})
  const shown=async(count,what='data-search-areas')=>page.waitForFunction(([attribute,n])=>
    document.querySelector('['+attribute+']')?.getAttribute(attribute)===String(n),[what,count])
  const box=name=>page.getByRole('switch',{name,exact:true})
  const names={areas:label('Open search areas','Áreas de procura abertas'),boulders:label('Boulder leads','Pistas de bloco'),cliffs:label('Cliff leads','Pistas de falésia'),
    terrain:label('Search terrain','Terreno a explorar'),searched:label('Searched ground','Terreno percorrido'),datasets:label('Dataset coverage','Cobertura de dados'),
    bustedAreas:label('Show busted search areas','Mostrar áreas de procura sem interesse'),bustedLeads:label('Show busted leads','Mostrar pistas sem interesse')}
  const layersButton=page.locator('button.rockdev-map-legend')
  const keyButton=page.locator('button.rockdev-map-key')
  const legend=async()=>{
    if(!await page.locator('.map-key-content').isVisible())await keyButton.click()
    await box(names.areas).waitFor()
  }
  try{
    // A climber's map is the one they had: no exploration is read and no switch is offered.
    access=climber
    await open('')
    await canvas.waitFor({state:'attached'});await page.waitForTimeout(600)
    assert.deepEqual(reads,[]);assert.equal(await page.locator('[data-search-areas]').getAttribute('data-search-areas'),'0')
    await keyButton.click()
    await page.locator('.map-key-content').waitFor()
    assert.equal(await page.locator('[data-legend-section="leads"], [data-legend-section="search"]').count(),0)
    const expanded=()=>page.locator('.map-key-section [data-ui=collapse-header][aria-expanded=true]').evaluateAll(nodes=>
      nodes.map(node=>node.closest('[data-legend-section]').dataset.legendSection))
    assert.deepEqual(await expanded(),['places'])
    await keyButton.click()
    await layersButton.click();await page.locator('.map-options').waitFor()
    assert.equal(await page.locator('[data-exploration-controls]').count(),0)
    await page.keyboard.press('Escape')

    // A real point may host an unknown-position chooser, never a cloud of made-up points.
    unlocated='sectors'
    await open('')
    await canvas.waitFor({state:'attached'});await page.waitForTimeout(1800)
    const pins=page.locator('.rx-unknown-position'),pinGroup=page.locator('.rx-unknown-group')
    assert.equal(await pins.count(),0,'Sectors without a position wait for their parent to open')
    await canvas.focus()
    for(let i=0;i<4;i++){
      await zoomSteps(page,'Equal',1)
      if(i===1)assert.equal(await pins.count(),0,'The point-only area is still closed at sector marker zoom')
    }
    await page.locator('.rx-unknown-group[data-count="3"]').waitFor()
    assert.equal(await pins.count(),1,'Three overlapping pins are one counted pin')
    assert.equal(await pinGroup.getAttribute('data-anchor'),'serra')
    assert.match(await pinGroup.getAttribute('aria-label'),en?/^Place serra · 3 places · Position unknown$/:/^Place serra · 3 locais · Posição desconhecida$/)
    await shot('unknown-group')
    await canvas.focus()
    await zoomSteps(page,'Equal',3)
    assert.equal(await pinGroup.getAttribute('data-count'),'3')
    assert.equal(await pins.count(),1)
    unlocated='rocks'
    await open('')
    await canvas.waitFor({state:'attached'});await page.waitForTimeout(1800)
    await canvas.focus();await zoomSteps(page,'Equal',5)
    await page.locator('.rx-unknown-position[data-anchor="serra"]').first().waitFor()
    assert.equal(await pins.evaluateAll(nodes=>nodes.reduce((n,node)=>n+Number(node.dataset.count||1),0)),2)
    assert.equal(await page.locator('.rx-unknown-position:not([data-anchor="serra"])').count(),0)
    await shot('unknown-rocks')
    // Under an area whose own point is only approximate, the places without a position stand together at that point,
    // never scattered. They are drawn like every marker: counted and ringed by the climbing they hold, and two such
    // points that would overlap are one marker until the map is close enough.
    unlocated='anchor'
    await open('')
    await canvas.waitFor({state:'attached'});await page.waitForTimeout(1800)
    await canvas.focus()
    for(let i=0;i<4;i++){
      await zoomSteps(page,'Equal',1)
      if(i===1)assert.equal(await pins.count(),0,'The point-only area is still closed at sector marker zoom')
    }
    const merged=page.locator('.rx-unknown-group[data-count="3"]')
    await merged.waitFor()
    assert.equal(await pins.count(),1,'Two approximate anchors that would overlap show their places as one counted marker')
    assert.match(await merged.getAttribute('aria-label'),en?/^3 places · Position unknown$/:/^3 locais · Posição desconhecida$/)
    assert.match(await merged.getAttribute('data-marker'),/^rx-unknown-group:3:b8s16t0u0$/)
    assert.equal(await merged.getAttribute('data-anchor'),null)
    await shot('unknown-anchors-merged')
    for(let step=0;step<8&&await merged.count();step++){await merged.first().click();await page.waitForTimeout(900)}
    await page.waitForFunction(()=>document.querySelectorAll('.rx-unknown-position[data-anchor]').length===2)
    assert.equal(await pins.count(),2);assert.equal(await page.locator('.rx-count').count(),0)
    const atSerra=page.locator('.rx-unknown-position[data-anchor="serra"]'),atVale=page.locator('.rx-unknown-position[data-anchor="vale"]')
    // Two sectors of one anchor: a counted marker ringed by what they hold. One sector alone: its own disc.
    assert.equal(await atSerra.getAttribute('data-kind'),'GROUP');assert.equal(await atSerra.getAttribute('data-count'),'2')
    assert.match(await atSerra.getAttribute('data-marker'),/^rx-unknown-group:2:b8s16t0u0$/)
    assert.match(await atSerra.getAttribute('aria-label'),en?/^Place serra · 2 places · Position unknown$/:/^Place serra · 2 locais · Posição desconhecida$/)
    assert.equal(await atVale.getAttribute('data-kind'),'SECTOR')
    assert.match(await atVale.getAttribute('data-marker'),/^rock-art:SECTOR:DEVELOPMENT_STARTED:(stage|full):b\d+s\d+t0u0$/)
    assert.match(await atVale.getAttribute('aria-label'),en?/^Place s3 · Position unknown$/:/^Place s3 · Posição desconhecida$/)
    for(const marker of [atSerra,atVale]){
      const look=await marker.evaluate(node=>{const style=getComputedStyle(node),box=node.getBoundingClientRect();return {image:node.style.backgroundImage,outline:style.outlineStyle,width:box.width,height:box.height}})
      assert.match(look.image,/^url\("data:image\/png/);assert.equal(look.outline,'dashed');assert.ok(Math.abs(look.width-44)<1&&Math.abs(look.height-44)<1,JSON.stringify(look))
    }
    await shot('unknown-anchor')
    unlocated=false

    // Someone who works in RockDev sees open search areas. Busted ones and leads wait for their own switches.
    access=developer
    await open('')
    await canvas.waitFor({state:'attached'})
    await shown(1)
    assert.match(reads.find(path=>path.includes('search-areas')),/busted=false/)
    assert.equal(reads.some(path=>path.includes('/leads')),false,'Leads are read only when their layer is on')
    await keyButton.click()
    await page.locator('.map-key-content').waitFor()
    assert.deepEqual(await expanded(),['places'])
    await shot('legend')
    const section=key=>page.locator('[data-legend-section="'+key+'"] [data-ui=collapse-header]')
    await section('lifecycle').click()
    await page.locator('[data-legend-rings]').waitFor()
    await section('lifecycle').click()
    await section('access').click()
    await page.locator('.map-key-content [data-artwork="PARKING"]').waitFor()
    await section('access').click()
    await section('leads').click()
    await section('search').click()
    await page.locator('.map-key-content').getByText(label('Lead or mixed group','Pista ou grupo misto'),{exact:true}).waitFor()
    const legendMarkers=()=>page.locator('.map-key-content [data-artwork]').evaluateAll(nodes=>nodes.map(el=>el.dataset.artwork))
    const catalogue=await legendMarkers()
    // Both targets are explained even with no leads enabled and just a boulder search on screen.
    for(const key of ['MACHINE_CLIFF','MACHINE_BOULDER','CLIFF_SEARCH_AREA','BOULDER_SEARCH_AREA'])
      assert.ok(catalogue.includes(key),key)
    assert.equal(await box(names.datasets).count(),0)
    assert.equal(await box(names.areas).isChecked(),true)
    for(const off of [names.boulders,names.cliffs,names.terrain,names.searched,names.bustedAreas,names.bustedLeads])assert.equal(await box(off).isChecked(),false,off+' starts off')
    await layersButton.click()
    await box(names.datasets).waitFor()
    assert.equal(await box(names.datasets).isChecked(),false)
    for(const name of Object.values(names).filter(n=>n!==names.datasets))assert.equal(await box(name).count(),0)
    await shot('settings')
    await legend()

    // Search areas whose markers would overlap stand as one counted marker, like every marker on the map, and part
    // again when the map comes closer. At z9 these centers are 29px apart inside a 34px footprint.
    await box(names.bustedAreas).check();await shown(2);await shown(2,'data-search-area-markers');await shown('','data-search-area-groups')
    await canvas.focus();await page.keyboard.press('Minus');await page.waitForTimeout(850);await page.keyboard.press('Minus')
    await shown(2,'data-search-area-groups');await shown(0,'data-search-area-markers');await shot('grouped')
    await page.keyboard.press('Equal');await page.waitForTimeout(850);await page.keyboard.press('Equal')
    await shown('','data-search-area-groups');await shown(2,'data-search-area-markers')
    await legend();await box(names.bustedAreas).uncheck();await shown(1)

    // The two busted switches are independent.
    await box(names.bustedAreas).check()
    await shown(2);await shown(0,'data-leads-shown')
    assert.equal(reads.some(path=>path.includes('/leads')),false)
    await box(names.bustedAreas).uncheck();await shown(1)
    await box(names.bustedLeads).check()
    await shown(1,'data-leads-shown');await shown(1,'data-leads-busted');await shown(1)
    assert.match(reads.findLast(path=>path.includes('/leads')),/busted=true/)
    // Each kind of lead is its own layer: terrain alone, then single boulders with it. Busted ones follow the kinds shown.
    await box(names.terrain).check()
    await shown(2,'data-leads-shown');await shown(2,'data-search-terrain');await shown(0,'data-boulder-leads')
    assert.match(reads.findLast(path=>path.includes('/leads')),/scope=AREA/)
    await box(names.boulders).check()
    await shown(3,'data-leads-shown');await shown(1,'data-leads-busted');await shown(1,'data-boulder-leads');await shown(0,'data-cliff-leads')
    assert.match(reads.findLast(path=>path.includes('/leads')),/target=BOULDER|^(?!.*scope=)/)
    await box(names.bustedLeads).uncheck()
    await shown(2,'data-leads-shown');await shown(0,'data-leads-busted')
    const leadsGroup=page.locator('[data-legend-section="leads"] .map-key-switch [role="switch"]')
    await leadsGroup.uncheck();await shown(0,'data-leads-shown')
    await leadsGroup.check();await shown(2,'data-leads-shown')
    assert.equal(await box(names.cliffs).isChecked(),false)
    await keyButton.click()
    await legend()
    assert.deepEqual(await expanded(),['places','leads','search'])
    assert.deepEqual(await legendMarkers(),catalogue,'Filtering and moving the map must leave the marker key intact')
    await layersButton.click()
    // Switching focus preserves the lead filters and restores the same visible records.
    const focus=page.getByRole('combobox',{name:label('Map focus','Foco do mapa')})
    await focus.selectOption('explore')
    await shown(0,'data-leads-shown');await shown(0)
    await focus.selectOption('discovery')
    await shown(2,'data-leads-shown');await shown(1);await shown(0,'data-cliff-leads')
    await focus.selectOption('all')
    await shown(2,'data-leads-shown');await shown(1)
    await legend()
    // The busted area alone, with open areas hidden: each switch decides only its own kind.
    await box(names.areas).uncheck();await shown(0)
    await box(names.bustedAreas).check();await shown(1)
    await shot('busted')
    await box(names.areas).check();await shown(3-1)
    await box(names.bustedAreas).uncheck();await shown(1)
    await page.keyboard.press('Escape')

    // The switches are remembered on this device.
    await open('')
    await canvas.waitFor({state:'attached'});await shown(2,'data-leads-shown')

    if(width>=1000){
      // The markers are the map's own: a tap on a search area opens its tool, a tap on a lead opens the lead.
      await page.waitForTimeout(1200)
      const m=await canvas.boundingBox(),cx=m.x+m.width/2,cy=m.y+m.height/2
      await shot('map')
      await page.mouse.click(cx,cy+74)
      await tool.locator('[data-area-state=OPEN]').waitFor()
      assert.equal(param('page'),'area');assert.equal(param('selected'),openId)
      await shot('map-area')
      await action('Close tool').click();await tool.waitFor({state:'detached'})
      assert.equal(param('page'),null);assert.equal(param('selected'),null)
      await page.mouse.click(cx,cy-111)
      await tool.locator('[data-lead-resolution=OPEN]').waitFor()
      assert.equal(param('page'),'lead');assert.equal(param('lead'),leadId)
      await action('Close tool').click();await tool.waitFor({state:'detached'})
    }

    // A search area with three finds is still open, and nothing says how much of it was searched.
    await open('?page=area&selected='+openId)
    await tool.waitFor()
    await tool.locator('[data-area-state=OPEN]').waitFor()
    assert.equal(await tool.locator('[data-found]').innerText(),'3')
    assert.equal(await tool.locator('[data-searched]').innerText(),label('Not recorded','Sem registo'))
    assert.equal(issues.length,0,'A search area has no catalogue record to read: '+issues.join())
    await shot('area')

    // Two overlapping patches are drawn on the map; the owner's measure is shown as it answers.
    await action(label('Mark searched ground','Marcar terreno percorrido')).click()
    await page.locator('.rx-draw').waitFor();await page.waitForTimeout(850)
    const m=await canvas.boundingBox(),sheet=await tool.boundingBox()
    const wide=width>720,left=m.x+60,right=wide?Math.min(sheet.x,m.x+m.width)-80:m.x+m.width-70,top=m.y+110,bottom=(wide?m.y+m.height:Math.min(sheet.y,m.y+m.height))-120
    const corners=shift=>[[left+shift,top],[right-40+shift,top],[right-40+shift,bottom],[left+shift,bottom]]
    const tap=async(x,y)=>width<768?page.touchscreen.tap(x,y):page.mouse.click(x,y)
    for(const [x,y] of corners(0))await tap(x,y)
    await action(label('Save searched ground','Guardar terreno percorrido')).click()
    await tool.getByText(label('Searched ground saved','Terreno percorrido guardado')).waitFor()
    assert.match(await tool.locator('[data-searched]').innerText(),/^25 % · 12 ha/)
    await action(label('Mark searched ground','Marcar terreno percorrido')).click()
    await page.locator('.rx-draw').waitFor();await page.waitForTimeout(400)
    for(const [x,y] of corners(30))await tap(x,y)
    await action(label('Save searched ground','Guardar terreno percorrido')).click()
    await tool.getByText(label('Searched ground saved','Terreno percorrido guardado')).waitFor()
    assert.match(await tool.locator('[data-searched]').innerText(),/^50 %/)
    const drawn=writes.filter(write=>write.body.action?.type==='SEARCHED')
    assert.equal(drawn.length,2)
    assert.notEqual(drawn[0].body.action.patchId,drawn[1].body.action.patchId,'Each patch has its own identity')
    assert.notEqual(drawn[0].body.mutationId,drawn[1].body.mutationId)
    assert.deepEqual(drawn.map(write=>write.body.expectedAggregateRevision),[5,6])
    assert.equal(drawn[0].body.action.geometry.type,'Polygon');assert.equal(drawn[0].body.action.geometry.coordinates[0].length,5)
    assert.match(drawn[0].body.action.searchedAt,/^\d{4}-\d{2}-\d{2}T12:00:00.000Z$/)
    assert.equal(await tool.locator('[data-area-state=OPEN]').count(),1,'Searched ground does not close the area')
    await shot('searched')

    // One of my patches is withdrawn; the whole area is then marked searched.
    await action(label('Withdraw','Retirar')).first().click()
    await tool.getByText(label('Searched ground withdrawn','Terreno percorrido retirado')).waitFor()
    assert.match(await tool.locator('[data-searched]').innerText(),/^25 %/)
    await action(label('Mark searched ground','Marcar terreno percorrido')).click()
    await action(label('I searched all of it','Percorri tudo')).click()
    await tool.getByText(label('All of it is marked searched','Ficou tudo marcado como percorrido')).waitFor()
    assert.match(await tool.locator('[data-searched]').innerText(),/^100 %/)
    assert.equal(writes.at(-1).body.action.type,'SEARCHED_WHOLE')

    // Completing is explicit and can be taken back: only the step that applies is offered.
    assert.equal(await action(label('Open again','Reabrir')).count(),0)
    await action(label('Complete','Concluir')).click()
    await page.getByRole('alertdialog').waitFor()
    await page.getByRole('alertdialog').getByRole('button',{name:label('Complete','Concluir'),exact:true}).click()
    await tool.locator('[data-area-state=COMPLETED]').waitFor()
    assert.equal(writes.at(-1).body.action.type,'COMPLETE')
    assert.equal(await action(label('Complete','Concluir')).count(),0);assert.equal(await action(label('Bust','Sem interesse')).count(),0)
    assert.equal(await action(label('Mark searched ground','Marcar terreno percorrido')).count(),0)
    assert.equal(await tool.locator('[data-found]').innerText(),'3','Its finds stay')
    await action(label('Open again','Reabrir')).click()
    await page.getByRole('alertdialog').getByRole('button',{name:label('Open again','Reabrir'),exact:true}).click()
    await tool.locator('[data-area-state=OPEN]').waitFor()
    assert.equal(writes.at(-1).body.action.type,'REOPEN')

    // Busting asks first, goes through the stage the owner always had, and leaves nothing more to do.
    await action(label('Bust','Sem interesse')).click()
    await page.getByRole('alertdialog').getByRole('button',{name:label('Cancel','Cancelar'),exact:true}).click()
    await tool.locator('[data-area-state=OPEN]').waitFor()
    await action(label('Bust','Sem interesse')).click()
    await page.getByRole('alertdialog').getByRole('button',{name:label('Bust','Sem interesse'),exact:true}).click()
    await tool.locator('[data-area-state=BUSTED]').waitFor()
    assert.match(writes.at(-1).path,/\/v4\/rockdev\/places\/.+\/transitions$/);assert.equal(writes.at(-1).body.lifecycle,'BUSTED')
    assert.equal(await tool.locator('[data-exploration-steps]').count(),0)
    await shot('busted-area')
    // It left the map, and comes back only through its own switch.
    await action(label('Close tool','Fechar ferramenta')).click();await tool.waitFor({state:'detached'})
    await shown(0)
    await legend();await box(names.bustedAreas).check();await shown(2)
    await box(names.bustedAreas).uncheck();await page.keyboard.press('Escape')

    // An area lead: two finds, still open; data and detector coverage are not measured and say so.
    await open('?page=lead&lead='+leadId)
    await tool.locator('[data-lead-resolution=OPEN]').waitFor()
    assert.equal(await tool.locator('h2 [data-artwork="COMPLEX_CLUSTER"]').count(),1)
    assert.equal(await tool.locator('[data-found]').innerText(),'2')
    assert.equal(await tool.locator('[data-searched]').innerText(),label('Not recorded','Sem registo'))
    for(const kind of ['data','processing'])assert.equal(await tool.locator(`[data-coverage=${kind}]`).innerText(),label('Not measured','Não medido'))
    assert.equal(await tool.locator('[data-confidence]').innerText(),label('Unknown','Desconhecida'),'No confidence is invented')
    assert.equal(await tool.locator('[data-dossier]').count(),9,'Every part of the dossier is there, also when little is known')
    await action(label('Mark searched ground','Marcar terreno percorrido')).click()
    await action(label('I searched all of it','Percorri tudo')).click()
    await tool.getByText(label('All of it is marked searched','Ficou tudo marcado como percorrido')).waitFor()
    // The lead is read again after the step; its measure arrives with that answer.
    await page.waitForFunction(()=>/^100 % · 27 ha/.test(document.querySelector('.rx-tool [data-searched]')?.textContent??''))
    assert.equal(writes.at(-1).body.whole,true);assert.equal(writes.at(-1).body.expectedRevision,3)
    await tool.locator('[data-lead-resolution=OPEN]').waitFor()
    await shot('lead')
    await action(label('Bust','Sem interesse')).click()
    await page.getByRole('alertdialog').getByRole('button',{name:label('Bust','Sem interesse'),exact:true}).click()
    await tool.locator('[data-lead-resolution=BUSTED]').waitFor()
    assert.equal(await tool.locator('h2 [data-artwork="COMPLEX_CLUSTER"] [data-busted-strike]').count(),1)
    assert.equal(writes.at(-1).body.resolution,'BUSTED')
    // A single object has no ground to mark and cannot be completed; it can be busted.
    await open('?page=lead&lead='+pointLead)
    await tool.locator('[data-lead-resolution=OPEN]').waitFor()
    assert.equal(await tool.locator('h2 [data-artwork="MACHINE_BOULDER"]').count(),1)
    assert.equal(await tool.locator('[data-found]').count(),0)
    assert.equal(await action(label('Mark searched ground','Marcar terreno percorrido')).count(),0)
    assert.equal(await action(label('Complete','Concluir')).count(),0)
    await action(label('Bust','Sem interesse')).waitFor()

    // Without the grants the same panels only inform.
    access=viewer
    await open('?page=area&selected='+doneId)
    await tool.locator('[data-area-state=COMPLETED]').waitFor()
    assert.equal(await tool.locator('[data-exploration-steps]').count(),0)
    assert.deepEqual(issues,[])
    console.log('Passed exploration',width,locale)
  }catch(error){
    console.error(page.url(),(await page.locator('body').innerText()).slice(0,600),issues.slice(0,5),writes.slice(-2))
    if(process.env.SHOTS)await page.screenshot({path:join(process.env.SHOTS,'exploration-failure.png')})
    throw error
  }finally{await context.close()}
}
// Wait for MapLibre to finish a step before sending the next keystroke.
// A fixed delay can interrupt the camera during a slow render.
async function zoomSteps(page,key,n){
  for(let i=0;i<n;i++){
    const before=Number(await page.locator('.rx-map [data-map-markers]').getAttribute('data-zoom'))
    await page.keyboard.press(key)
    await page.waitForFunction(z=>Math.abs(Number(document.querySelector('.rx-map [data-map-markers]')?.dataset.zoom)-z)<0.0001,
      before+(key==='Equal'?1:-1))
  }
}
async function geographicJourney(width,locale,neighbours=false,selection=''){
  reset()
  access=viewer
  const context=await browser.newContext({viewport:{width,height:820},hasTouch:width<768,locale,colorScheme:width===390?'dark':'light',serviceWorkers:'block'})
  const page=await context.newPage()
  await connectFixture(page)
  const at={type:'Point',coordinates:[-9.15,38.7]}
  const roots=['REGION','CLIMBING_FACILITY'].map((kind,i)=>({kind,name:i?'Test gym':'Test region',id:'place-'+i,
    geometry:at,lifecycle:'DEVELOPMENT_STARTED',parentId:null,details:{matches:i?0:32,disciplineMix:{BOULDERING:i?1:24,SPORT:5,TRAD:3,UNKNOWN:1}},media:[]}))
  const framed=selection==='framed'
  if(selection==='administrative'||framed){
    roots.splice(0,roots.length,{...roots[0],id:'ridge',name:'Test ridge',geometry:null,extent:null,
      details:{...roots[0].details,administrative:{version:1,status:'ASSIGNED',members:[{country:'country:ES',region:'region:nuts:ES24'}]}}})
    if(framed){
      roots[0].details.openingBounds=[[-1.52,40.31],[-1.48,40.37]]
      roots[0].path=[{kind:'REGION',name:'Test ridge',id:'ridge'}]
      roots[0].hasProblems=true
    }
    access=climber
  }
  if(selection==='crowded'){
    roots.splice(0,roots.length,...['PT1B','PT11','PT1A','PT19','PT15','PT1C','PT1D'].map((code,i)=>({
      ...roots[0],id:'area-'+i,name:'Group '+i,geometry:null,extent:null,
      details:{disciplineMix:{BOULDERING:i===2?2141:120,SPORT:0,TRAD:0,UNKNOWN:0},
        administrative:{version:1,status:'ASSIGNED',members:[{country:'country:PT',region:'region:nuts:'+code}]}}
    })))
    access=climber
  }
  const searches=[{...areas[0],location:at,footprint:null}]
  const unknown={...roots[0],id:'cascais',kind:'AREA',parentId:'place-0',name:'Cascais · Farol da Guia',geometry:null,details:{}}
  const nested={...unknown,id:'sector',kind:'SECTOR',parentId:'cascais',name:'Ribeira das Vinhas'}
  const branch=[roots[0],unknown,nested]
  if(neighbours){
    // Phone overview around Lisbon, with a large neighbouring subdivision and
    // a search area available from both the catalogue and discovery feeds.
    const setubal={type:'Point',coordinates:[-8.92,38.56]}
    const alentejo={type:'Point',coordinates:[-8.29,38.68]}
    searches.push({...searches[0],id:'setubal',name:'Setubal search',location:setubal},
      {...searches[0],id:'alentejo',name:'Alentejo search',location:alentejo})
    roots.push({...roots[0],id:'setubal',kind:'SEARCH_AREA',name:'Setubal search',geometry:setubal,details:{}})
  }
  let unblock,started,formationReads=0
  const requested=new Promise(resolve=>{started=resolve})
  const delayed=new Promise(resolve=>{unblock=resolve})
  let opened=0
  page.setDefaultTimeout(20000)
  page.on('pageerror',error=>issues.push(error.message))
  await page.addInitScript(()=>localStorage.setItem('rockdb-exploration-v2',JSON.stringify({boulderLeads:true})))
  await page.route('**/*',async r=>{
    const u=new URL(r.request().url()),path=u.pathname
    if(path==='/api/v2/explorer/maps')return r.fulfill({json:{
      sources:[{id:'vector',role:'VECTOR_BASEMAP',title:'Outdoors',revision:'1',kind:'vector',minzoom:0,maxzoom:17,tileSize:512,attribution:'test',vectorSchema:'PROTOMAPS'}],
      geography:{initialCamera:neighbours?{center:[-8.75,38.7],zoom:7.5}:{center:[-9.15,38.7],zoom:selection==='place-1'?9:3}}}})
    if(path==='/api/v1/explorer/detail'){
      const id=u.searchParams.get('id')
      const row=[...branch,roots[1]].find(row=>row.id===id)
      assert.ok(row)
      const children=branch.filter(child=>child.parentId===id)
      const ancestors=selection==='cascais'?[roots[0]]:[]
      return r.fulfill({json:{...row,revision:1,source:'ROCKEXPLORER',sourceId:id,subjectId:id,description:'',
        rootIds:[],provenance:{owner:'ROCKEXPLORER'},context:false,extent:null,path:[...ancestors,row],hasChildren:!!children.length,
        view:{record:{id,kind:row.kind,name:row.name},children,ancestors,located:!!row.geometry,access:[],credits:[],counts:{climbs:0,problems:0,routes:0,pitches:0}}}})
    }
    if(selection==='cascais' && path==='/api/v1/explorer/items' && u.searchParams.get('mode')==='FLAT'){
      const items=branch.filter(row=>row.kind===u.searchParams.get('kind'))
      return r.fulfill({json:{...empty,items,total:items.length}})
    }
    if(framed&&(path==='/api/v1/explorer/map'||(path==='/api/v1/explorer/items'&&u.searchParams.get('mode')==='FLAT'&&u.searchParams.has('kind')))){
      const child={...roots[0],id:'below',kind:'AREA',name:'Test child',parentId:'ridge',
        geometry:{type:'Point',coordinates:[-1.5,40.34]},details:{}}
      child.path=[...roots[0].path,{id:child.id,kind:child.kind,name:child.name}]
      // A real bounds read skips unlocated parents. Stall the last kind
      // until the missing parent can already be reached, then fail it once.
      const kind=u.searchParams.get('kind')
      if(kind==='BOULDER'&&++formationReads===1){
        started()
        await delayed
        return r.fulfill({status:403,json:{}})
      }
      const items=path.endsWith('/map')?[child]:[roots[0],child].filter(row=>row.kind===kind)
      return r.fulfill({json:{...empty,items,total:items.length}})
    }
    if(selection==='cascais' && path==='/api/v1/explorer/map')
      return r.fulfill({json:{...empty,items:[roots[0]],total:1}})
    if((path==='/api/v1/explorer/items'&&u.searchParams.get('mode')==='TREE')||path==='/api/v1/explorer/map')
      return r.fulfill({json:{...empty,items:roots,total:roots.length,unplaced:0}})
    if(path.endsWith('/rockdev/search-areas'))return r.fulfill({json:{areas:searches}})
    if(path.endsWith('/rockdev/leads/geography')){
      assert.equal(u.searchParams.get('family'),'boulder')
      if(u.searchParams.has('branch')){
        assert.equal(u.searchParams.get('branch'),'region:nuts:PT1A')
        opened++
        return r.fulfill({json:{leads:[{...leads[2],location:at,label:'Test lead'}],next:null}})
      }
      return r.fulfill({json:{groups:[{country:'country:PT',region:'region:nuts:PT1A',kind:'boulder',count:507}]}})
    }
    if(path.endsWith('/rockdev/leads'))return r.fulfill({json:{leads:[{...leads[2],location:at}],nextCursor:null}})
    return serve(r)
  })
  try{
    if(selection==='administrative'||framed||selection==='crowded'){
      await page.goto(site)
      const pin=id=>page.locator('.rx-geo-pin[data-geo-id="'+id+'"] button')
      if(selection==='administrative'||framed){
        await pin('country:ES').click()
        await pin('region:nuts:ES24').click()
        const visibleBranch=async()=>{
          await page.waitForFunction(()=>{
            const mark=document.querySelector('[data-map-markers] [data-place-id="ridge"]')
            const b=mark?.getBoundingClientRect()
            return b&&b.width>0&&b.left>0&&b.right<innerWidth&&b.top>105&&b.bottom<innerHeight-65
          })
        }
        if(framed){
          await visibleBranch()
          await page.getByText('Loading places…',{exact:true}).waitFor()
          await Promise.race([requested,page.waitForTimeout(5000).then(()=>{throw Error('Missing formation request')})])
          assert.equal(formationReads,1)
          unblock()
          await page.getByText('Some places could not be loaded',{exact:true}).waitFor()
          await visibleBranch()
          await page.locator('.rx-map-status').getByRole('button',{name:'Retry'}).click()
          await page.locator('.rx-inventory,.rx-map-status').first().waitFor({state:'hidden'})
          await visibleBranch()
          assert.ok(formationReads>=2)
          await page.locator('.rx-toolbar').getByRole('radio',{name:'List',exact:true}).click()
        }
        await page.locator('.rx-geography[data-geo-id="region:nuts:ES24"][aria-expanded="true"]').waitFor()
        await page.getByText('Test ridge',{exact:true}).waitFor()
        if(framed){
          await page.locator('.rx-geo-row').filter({hasText:'Aragón'}).locator('button').last().click()
          await visibleBranch()
        }
      }else{
        await pin('country:PT').click()
        await page.waitForTimeout(900)
        const exposed=await page.locator('.rx-geo-pin button').evaluateAll(nodes=>nodes.filter(n=>{
          const b=n.getBoundingClientRect()
          return n.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2))
        }).length)
        assert.equal(exposed,7)
      }
      assert.deepEqual(issues,[])
      console.log('Passed administrative navigation',selection,width)
      return
    }
    const query=selection==='area'?'?page=area&selected='+openId:selection==='lead'?'?page=lead&lead='+pointLead:
      selection?'?selected='+selection:''
    if(width===1280){
      await page.addInitScript(()=>{
        if(location.search.includes('kind=PROBLEM'))
          localStorage.setItem('rockdb-map-presentation-v1',JSON.stringify({hiddenKinds:['CLIMBING_FACILITY']}))
      })
      await page.goto(site+'?kind=PROBLEM&bounds=-12,34,-5,45')
      const filtered=page.locator('.rx-geo-pin[data-geo-id="country:PT"]')
      await filtered.waitFor()
      assert.equal(await filtered.locator('[data-metric="matches"]').innerText(),'32')
      assert.equal(await filtered.locator('[data-metric]').count(),1)
      await page.evaluate(()=>localStorage.removeItem('rockdb-map-presentation-v1'))
    }
    await page.goto(site+query)
    const country=page.locator('.rx-geo-pin[data-geo-id="country:PT"][data-count="510"]')
    const region=page.locator('.rx-geo-pin[data-geo-id="region:nuts:PT1A"][data-count="510"]')
    if(selection){
      const canvas=page.locator('canvas.maplibregl-canvas')
      const dots=page.locator('.rx-unknown-position')
      const anchors=n=>page.locator('[data-anchor-count="'+n+'"]').waitFor({state:'attached'})
      const zoom=async(key,n)=>{
        await canvas.focus()
        await zoomSteps(page,key,n)
      }
      if(selection==='area'||selection==='lead')await page.locator('.rx-tool').waitFor()
      else await page.locator('.rx-detail h2').filter({hasText:selection==='cascais'?unknown.name:'Test gym'}).waitFor()
      if(selection==='place-1'){
        await anchors(2)
        for(let i=0;i<16&&!await country.isVisible();i++)await zoom('Minus',1)
      }
      await country.waitFor()
      await anchors(selection==='place-1'?1:0)
      const areaCount=selection==='area'?1:0,leadCount=selection==='lead'?1:0
      await page.locator('[data-search-areas="'+areaCount+'"][data-leads-shown="'+leadCount+'"]').waitFor({state:'attached'})
      assert.equal(await dots.count(),0)
      if(selection==='cascais'){
        await zoom('Equal',9)
        await anchors(1)
        await page.waitForTimeout(1300)
        assert.equal(await dots.count(),0,'Closed region contains its unlocated area and sector')
        await zoom('Equal',1)
        await page.locator('.rx-unknown-position[data-kind="AREA"]').waitFor()
        await anchors(0)
        assert.equal(await dots.count(),1)
        await zoom('Equal',2)
        await page.locator('.rx-unknown-position[data-kind="SECTOR"]').waitFor()
        assert.equal(await dots.count(),1)
        await zoom('Minus',2)
        await page.locator('.rx-unknown-position[data-kind="AREA"]').waitFor()
        await zoom('Minus',1)
        await anchors(1)
        assert.equal(await dots.count(),0)
        await page.locator('.rx-detail h2').filter({hasText:unknown.name}).waitFor()
      }
      assert.deepEqual(issues,[])
      console.log('Passed selected geographic branch',selection,width,locale)
      return
    }
    if(neighbours){
      const collapsed=async()=>{
        await region.waitFor()
        const counts=await page.locator('.rx-geo-pin').evaluateAll(nodes=>Object.fromEntries(nodes.map(n=>[n.dataset.geoId,+n.dataset.count])))
        assert.deepEqual(counts,{'region:nuts:PT1A':510,'region:nuts:PT1B':1,'region:nuts:PT1C':1})
        await page.locator('[data-search-areas="0"][data-leads-shown="0"]').waitFor({state:'attached'})
      }
      const expanded=async()=>{
        await page.locator('[data-search-areas="3"][data-leads-shown="1"]').waitFor({state:'attached'})
        assert.equal(await page.locator('.rx-geo-pin').count(),0)
      }
      await collapsed()
      const boxes=await page.locator('.rx-geo-pin button:visible').evaluateAll(nodes=>nodes.map(n=>n.getBoundingClientRect().toJSON()))
      assert.equal(boxes.length,3)
      for(const [i,a] of boxes.entries()){
        assert.ok(a.left>=0 && a.right<=width && a.height>=44)
        for(const b of boxes.slice(i+1))assert.ok(a.right<=b.left || b.right<=a.left || a.bottom<=b.top || b.bottom<=a.top)
      }
      if(process.env.SHOTS)await page.screenshot({path:join(process.env.SHOTS,'neighbours.png')})
      await page.locator('.rx-geo-pin[data-geo-id="region:nuts:PT1B"] button').first().click()
      await expanded()
      const canvas=page.locator('canvas.maplibregl-canvas')
      await canvas.focus()
      await page.keyboard.press('Minus')
      await collapsed()
      await page.keyboard.press('Equal')
      await expanded()
      assert.deepEqual(issues,[])
      console.log('Passed synchronized subdivision zoom',width,locale)
      return
    }
    if(process.env.SHOTS){await country.waitFor();await page.screenshot({path:join(process.env.SHOTS,"geo-"+width+".png")})}
    const button=country.locator('button')
    await button.waitFor()
    assert.equal(await button.count(),1)
    assert.match(await button.locator('.geo-name:visible').innerText(),/Portugal/)
    assert.equal(await button.locator('.geo-flag:visible').count(),1)
    const checkSymbol=async pin=>{
      const symbol=pin.locator('.geo-symbol:visible')
      assert.equal(await symbol.locator('[data-metric]').count(),1)
      assert.equal(await symbol.locator('[data-metric="climbs"]').innerText(),'32')
      assert.equal(await symbol.locator('[data-ring]').count(),1)
      const ring=await symbol.locator('[data-metric="climbs"] svg').evaluate(node=>{
        const {width,height}=getComputedStyle(node)
        return [width,height]
      })
      assert.deepEqual(ring,['24px','24px'])
      assert.ok((await symbol.boundingBox()).height<=30)
      assert.ok((await pin.locator('button').boundingBox()).height>=44)
    }
    await checkSymbol(country)
    assert.match(await button.getAttribute('aria-label'),locale==='en'?/Climbs 32/:/Escaladas 32/)
    assert.match(await button.getAttribute('aria-label'),locale==='en'?/Leads 507/:/Pistas 507/)
    await button.press('Enter')
    await region.waitFor()
    assert.equal(await country.count(),0)
    assert.equal(await region.locator('button').count(),1)
    assert.equal(await region.locator('.geo-flag').count(),0)
    await checkSymbol(region)
    assert.match(await region.locator('button').getAttribute('aria-label'),/Grande Lisboa/)
    if(process.env.SHOTS)await page.screenshot({path:join(process.env.SHOTS,'subdivision-'+width+'.png')})
    await region.locator('button').click()
    await page.locator('[data-leads-shown="1"]').waitFor({state:'attached'})
    assert.equal(await page.locator('.rx-geo-pin').count(),0)
    await page.locator('.rx-toolbar').getByRole('radio',{name:locale==='en'?'List':'Lista',exact:true}).click()
    await page.locator('.rx-geography[data-geo-id="region:nuts:PT1A"][aria-expanded="true"]').waitFor()
    await page.getByText('Test gym',{exact:true}).waitFor()
    await page.getByText('Test region',{exact:true}).waitFor()
    await page.getByText('North slope',{exact:true}).waitFor()
    assert.equal(opened,0)
    await page.locator('[data-level=leads]').click()
    await page.getByText('Test lead',{exact:true}).waitFor()
    if(process.env.SHOTS)await page.screenshot({path:join(process.env.SHOTS,'list-'+width+'.png')})
    assert.equal(opened,1)
    const branchButton=page.locator('.rx-geography[data-geo-id="region:nuts:PT1A"]')
    assert.match(await branchButton.innerText(),/24/)
    await branchButton.click()
    await page.locator('.rx-geo-row').filter({hasText:'Grande Lisboa'}).locator('button').last().click()
    await page.waitForFunction(()=>new URL(location.href).searchParams.get('view')==='map')
    await page.locator('[data-leads-shown="1"]').waitFor({state:'attached'})
    await page.waitForTimeout(1000)
    assert.equal(await page.locator('.rx-geo-pin').count(),0)
    assert.deepEqual(issues,[])
    await page.locator('.rx-toolbar').getByRole('radio',{name:locale==='en'?'List':'Lista',exact:true}).click()
    await branchButton.waitFor()
    assert.equal(await branchButton.getAttribute('aria-expanded'),'false')
    console.log('Passed geographic branches',width,locale)
  }catch(error){
    console.error((await page.locator('body').innerText()).slice(0,600),issues.slice(0,4))
    throw error
  }finally{await context.close()}
}
// The bounded response has both located records but excludes their
// coordinate-free region. Only the membership read can restore that level.
async function branchJourney(width,locale,role){
  reset()
  access=role
  const context=await browser.newContext({viewport:{width,height:820},hasTouch:width<768,locale,serviceWorkers:'block'})
  const page=await context.newPage()
  await connectFixture(page)
  page.setDefaultTimeout(18000)
  const point={type:'Point',coordinates:[-9,38.02]}
  let chain=[]
  for(const kind of ['REGION','AREA','SECTOR','BOULDER']){
    const row={id:'branch-'+kind,kind,name:'Test '+kind,parentId:chain.at(-1)?.id??null,
      lifecycle:'DEVELOPMENT_STARTED',geometry:chain.length?point:null,extent:null,
      details:{},hasProblems:true,media:[],revision:1,source:'ROCKEXPLORER'}
    chain.push(row)
    row.path=chain.map(({id,name,kind})=>({id,name,kind}))
  }
  chain[0].details.openingBounds=[[-9.004,38.017],[-8.996,38.023]]
  page.on('pageerror',error=>issues.push(error.message))
  await page.route('**/*',async r=>{
    const url=new URL(r.request().url()),q=url.searchParams
    if(url.pathname==='/api/v1/explorer/detail'){
      const id=q.get('id')
      const row=chain.find(item=>item.id===id)
      assert.ok(row)
      return r.fulfill({json:{...row,sourceId:id,subjectId:id,description:'',rootIds:[],provenance:{owner:'ROCKEXPLORER'},context:false,
        view:{record:{id,kind:row.kind,name:row.name},children:chain.filter(item=>item.parentId===id),ancestors:row.path.slice(0,-1),
          located:!!(row.geometry||row.details.openingBounds),access:[],credits:[],counts:{climbs:0,problems:0,routes:0,pitches:0}}}})
    }
    if(url.pathname==='/api/v1/explorer/items'||url.pathname==='/api/v1/explorer/map'){
      const items=chain.filter(p=>(!q.has('bounds')||p.geometry)&&(!q.has('kind')||p.kind===q.get('kind')))
      return r.fulfill({json:{...empty,items,total:items.length}})
    }
    if(url.pathname.endsWith('/rockdev/search-areas'))return r.fulfill({json:{areas:[]}})
    return serve(r)
  })
  const pin=kind=>page.locator('[data-map-markers] [data-pin^="rock-art:'+kind+':"]')
  const canvas=page.locator('canvas.maplibregl-canvas')
  const check=async(kind,key,n)=>{
    await canvas.focus()
    await zoomSteps(page,key,n)
    await pin(kind).waitFor({state:'attached'})
    for(const row of chain)assert.equal(await pin(row.kind).count(),Number(row.kind===kind))
    assert.equal(await page.locator('.rx-unknown-position').count(),0)
    assert.equal(await pin(kind).getAttribute('data-place-id'),'branch-'+kind)
    assert.equal(await pin(kind).getAttribute('data-display-anchor'),kind==='REGION'?'branch-AREA':null)
    if(kind==='REGION'){
      const rings=await pin(kind).locator(':scope > g[stroke-dasharray] > circle').evaluateAll(nodes=>nodes.map(node=>{
        const style=getComputedStyle(node)
        return {dash:style.strokeDasharray,width:parseFloat(style.strokeWidth),color:style.stroke}
      }))
      assert.equal(rings.length,2)
      assert.notEqual(rings[0].dash,'none')
      assert.equal(rings[0].dash,rings[1].dash)
      assert.notEqual(rings[0].color,rings[1].color)
      assert.ok(rings[0].width>rings[1].width&&rings[1].width>0)
    }
  }
  try{
    await page.goto(site)
    await check('REGION','',0)
    await check('AREA','Equal',2)
    await check('SECTOR','Equal',2)
    await check('BOULDER','Equal',2)
    await check('SECTOR','Minus',2)
    await check('AREA','Minus',2)
    await check('REGION','Minus',2)
    const zoom=async()=>Number(await page.locator('.rx-map [data-map-markers]').getAttribute('data-zoom'))
    const previousZoom=await zoom()
    const box=await pin('REGION').boundingBox()
    assert.ok(box)
    const x=box.x+box.width/2,y=box.y+box.height/2
    if(width<768)await page.touchscreen.tap(x,y)
    else await page.mouse.click(x,y)
    await page.waitForURL(url=>url.searchParams.get('selected')==='branch-REGION')
    assert.deepEqual(issues,[])
    // Choosing a group on the map opens it there and then: what it holds shows in place of its own marker, with no
    // further step, and stays so when the panel has opened and the map has settled (user, 2027-01-01).
    const member=pin('AREA').or(pin('SECTOR')).or(pin('BOULDER')).first()
    await member.waitFor({state:'attached'})
    await page.waitForFunction(()=>!document.querySelector('[data-map-markers] [data-pin^="rock-art:REGION:"]'))
    await page.waitForTimeout(1500)
    assert.equal(await pin('REGION').count(),0)
    assert.ok(await member.count()>0)
    console.log('Chosen group opened',width,previousZoom,await zoom())
    const detail=page.locator('.rx-detail')
    await detail.getByText(locale==='en'?/map frames this group/:/mapa enquadra o conjunto/).waitFor()
    assert.equal(await detail.locator('a[href^="geo:"]').count(),0)
    await detail.getByRole('button',{name:locale==='en'?'Show on map':'Ver no mapa',exact:true}).click()
    const child=pin('AREA').or(pin('SECTOR')).or(pin('BOULDER')).first()
    await child.waitFor({state:'attached'})
    await page.waitForFunction(z=>Number(document.querySelector('.rx-map [data-map-markers]')?.dataset.zoom)>z+0.5,previousZoom)
    const shown=await child.boundingBox()
    assert.ok(shown && shown.x>=0 && shown.y>=0 && shown.x<width && shown.y<820)
    console.log('Framed branch',width,previousZoom,await zoom(),await child.getAttribute('data-place-id'))
    assert.equal(await pin('REGION').count(),0)
    assert.deepEqual(issues,[])
    console.log('Passed unlocated parent journey',width,locale,role.development)
    chain=chooserPlaces()
    await checkMapChooser(page,site,width<768)
    assert.deepEqual(issues,[])
  }catch(error){
    console.error('Branch markers',await page.locator('[data-pin]').evaluateAll(nodes=>nodes.map(n=>n.dataset.pin)),issues.slice(0,4))
    throw error
  }finally{await context.close()}
}
// Drilling down by clicking. A region of two areas, each of two sectors of a dozen placed boulders, and a second region
// far away. No group has a position or outline of its own: the owner publishes the box of the rocks it holds
// (`openingBounds`), and the map places, frames and tints it by those rocks. On every level a click opens the chosen group there and then: its own marker goes, what
// it holds shows, no group above it stays painted, its neighbours stay shut, and its tint arrives
// (user, 2027-01-02: "the parent container remain visible, and often the drill down is absent").
async function drillJourney(width,locale,branch='members'){
  reset()
  access=climber
  const context=await browser.newContext({viewport:{width,height:820},hasTouch:width<768,locale,serviceWorkers:'block'})
  const page=await context.newPage()
  await connectFixture(page)
  page.setDefaultTimeout(30000)
  const found=[]
  page.on('pageerror',error=>found.push(error.message))
  // Short names here, record ids as the catalogue has them (the map's observer reports owners by such ids only).
  const rows=[],names=new Map()
  const uid=name=>names.get(name)??names.set(name,'d0000000-0000-4000-8000-'+String(names.size).padStart(12,'0')).get(name)
  const short=ids=>ids.map(id=>[...names].find(([,value])=>value===id)?.[0]??id)
  const add=(id,kind,parent,geometry=null,name='Drill '+id)=>{
    const above=parent?rows.find(row=>row.id===uid(parent)):null
    const row={id:uid(id),kind,name,parentId:above?.id??null,lifecycle:'DEVELOPMENT_STARTED',geometry,extent:null,
      details:{},hasProblems:true,media:[],revision:1,source:'ROCKEXPLORER'}
    row.path=[...(above?.path??[]),{id:row.id,name:row.name,kind}]
    rows.push(row)
  }
  // The same scatter on every run.
  let seed=7
  const scatter=()=>(seed=seed*16807%2147483647)/2147483647-.5
  const sector=(id,area,x,y)=>{
    add(id,'SECTOR',area)
    for(let i=0;i<12;i++)add(id+'-'+i,'BOULDER',id,{type:'Point',coordinates:[x+scatter()*.0016,y+scatter()*.0012]})
  }
  add('R','REGION',null);add('Q','REGION',null)
  add('A1','AREA','R');add('A2','AREA','R');add('A3','AREA','Q')
  sector('S1','A1',-9.02,38.02);sector('S2','A1',-9.012,38.024)
  sector('S3','A2',-8.985,38.016);sector('S4','A2',-8.978,38.021)
  sector('S5','A3',-8.7,38.2)
  // Two small sectors 60 m apart, one due south of the other: names are written under their markers, so at the
  // right scale the northern one's long name lies across the southern one's marker. (Nearer than some 77 px the two
  // merge into one counted marker, so the name has to reach further down than that.)
  const small=(id,x,y,name)=>{
    add(id,'SECTOR','A2',null,name)
    for(let i=0;i<3;i++)add(id+'-'+i,'BOULDER',id,{type:'Point',coordinates:[x+scatter()*.00004,y+scatter()*.00004]})
  }
  if(branch==='names'){small('L1',-8.9815,38.0125,'Drill L1 has a name that is long enough to wrap over and over, down to a fourth line');small('N1',-8.9815,38.0125-.00054)}
  const under=id=>short(rows.filter(row=>row.path.some(step=>step.id===uid(id))&&row.id!==uid(id)).map(row=>row.id))
  // As the owner does for a group without an outline: the box of every placed rock under it.
  for(const row of rows.filter(row=>!row.geometry)){
    const points=rows.filter(rock=>rock.geometry&&rock.path.some(step=>step.id===row.id)).map(rock=>rock.geometry.coordinates)
    row.details.openingBounds=[[Math.min(...points.map(p=>p[0])),Math.min(...points.map(p=>p[1]))],[Math.max(...points.map(p=>p[0])),Math.max(...points.map(p=>p[1]))]]
  }
  await page.route('**/*',async r=>{
    const url=new URL(r.request().url()),q=url.searchParams
    if(url.pathname==='/api/v1/explorer/detail'){
      const id=q.get('id'),row=rows.find(item=>item.id===id)
      assert.ok(row)
      return r.fulfill({json:{...row,sourceId:id,subjectId:id,description:'',rootIds:[],provenance:{owner:'ROCKEXPLORER'},context:false,
        view:{record:{id,kind:row.kind,name:row.name},children:rows.filter(item=>item.parentId===id),ancestors:row.path.slice(0,-1),
          located:true,access:[],credits:[],counts:{climbs:0,problems:0,routes:0,pitches:0}}}})
    }
    if(url.pathname==='/api/v1/explorer/items'||url.pathname==='/api/v1/explorer/map'){
      const items=rows.filter(p=>(!q.has('bounds')||p.geometry)&&(!q.has('kind')||p.kind===q.get('kind')))
      return r.fulfill({json:{...empty,items,total:items.length}})
    }
    if(url.pathname.endsWith('/rockdev/search-areas'))return r.fulfill({json:{areas:[]}})
    return serve(r)
  })
  const pin=id=>page.locator('[data-map-markers] [data-place-id="'+uid(id)+'"]')
  const painted=async()=>short(await page.locator('[data-map-markers] [data-place-id]').evaluateAll(nodes=>nodes.map(node=>node.dataset.placeId)))
  const counted=()=>page.locator('[data-map-markers] [data-pin]:not([data-place-id])').count()
  // What the map's own read-only observer finds painted beside a member's marker: the tint of the chosen group.
  // The marker itself covers the map, so the ground around it is read.
  const tinted=(id,x,y)=>page.waitForFunction(([id,x,y])=>{
    const canvas=document.querySelector('canvas.maplibregl-canvas')
    return [[0,34],[34,0],[0,-34],[-34,0],[26,26],[-26,26],[26,-26],[-26,-26],[0,52],[52,0],[0,-52],[-52,0]].some(([dx,dy])=>{
      const detail={x:Math.round(x+dx),y:Math.round(y+dy)}
      canvas.dispatchEvent(new CustomEvent('rockexplorer:boundaries',{detail}))
      return (detail.result?.hits??[]).some(hit=>hit.role==='climbing-footprint'&&!hit.nearby&&hit.owner?.id===id&&hit.owner.selected)
    })
  },[uid(id),x,y])
  const choose=async(id,kind,above)=>{
    const before=await painted()
    const box=await pin(id).boundingBox()
    assert.ok(box,'The marker of '+id+' is painted before it is chosen: '+before.join())
    assert.deepEqual(before.filter(one=>under(id).includes(one)),[],id+' is shut before it is chosen')
    const x=box.x+box.width/2,y=box.y+box.height/2
    if(width<768)await page.touchscreen.tap(x,y)
    else await page.mouse.click(x,y)
    await page.waitForURL(url=>url.searchParams.get('selected')===uid(id))
    const members=under(id)
    await page.waitForFunction(([id,members])=>{
      const ids=[...document.querySelectorAll('[data-map-markers] [data-place-id]')].map(node=>node.dataset.placeId)
      return !ids.includes(id)&&(members.some(one=>ids.includes(one))||
        document.querySelectorAll('[data-map-markers] [data-pin]:not([data-place-id])').length>0)
    },[uid(id),members.map(uid)])
    // It stays so once the panel has opened and the map has settled.
    await page.waitForTimeout(1500)
    const after=await painted(),shown=after.filter(one=>members.includes(one))
    assert.ok(!after.includes(id),'The chosen '+kind+' gave way to what it holds: '+after.join())
    assert.ok(shown.length>0||await counted()>0,'What the chosen '+kind+' holds is painted: '+after.join())
    for(const one of above)assert.ok(!after.includes(one),'No group above the chosen '+kind+' stays painted: '+after.join())
    // A tint is worked out after the markers have opened. It arrives where a member stands.
    const member=shown.length?await pin(shown[0]).boundingBox():null
    if(member)await tinted(id,member.x+member.width/2,member.y+member.height/2)
    assert.deepEqual(found,[])
    return after
  }
  // The map itself, for the one case that needs an exact scale and what the app's click search meets there.
  const inMap=(code,...args)=>page.evaluate(({code,args})=>{
    const canvas=document.querySelector('canvas.maplibregl-canvas');let map=null
    for(let node=canvas;node&&!map;node=node.parentElement){
      const key=Object.keys(node).find(name=>name.startsWith('__reactFiber$'))
      for(let fiber=key&&node[key];fiber&&!map;fiber=fiber.return)for(let hook=fiber.memoizedState;hook&&!map;hook=hook.next){
        const held=hook.memoizedState?.current;if(held?.getStyle&&held?.getSource)map=held
      }
    }
    if(!map)throw new Error('The test no longer finds the map instance')
    return new Function('map','a',code)(map,args)
  },{code,args})
  const centre=async id=>{const box=await pin(id).count()?await pin(id).boundingBox():null;return box?[box.x+box.width/2,box.y+box.height/2]:null}
  /** A click in the middle of a marker opens that place, although the name of a neighbour lies across it. */
  const nameAcrossMarker=async()=>{
    let north=null,south=null
    for(let tries=0;tries<10;tries++){
      north=await centre('L1');south=await centre('N1')
      const apart=north&&south?south[1]-north[1]:null
      if(apart!==null&&apart>=80&&apart<=92)break
      // Merged into one counted marker: a little closer. Apart: straight to the scale that puts them a name apart,
      // which is never further out than where they first parted, so the chosen area stays open.
      await inMap('map.jumpTo({center:a[0],zoom:map.getZoom()+a[1]})',[-8.9815,38.0122],apart?Math.max(-.5,Math.min(1.5,Math.log2(86/apart))):.25)
      await page.waitForTimeout(1500)
    }
    assert.ok(north&&south&&south[1]-north[1]>=80&&south[1]-north[1]<=92&&Math.abs(south[0]-north[0])<12,
      'The two small sectors stand one under the other, a name apart: '+JSON.stringify([north,south]))
    const met=await inMap(`const box=map.getCanvas().getBoundingClientRect(),x=a[0]-box.left,y=a[1]-box.top
      return map.queryRenderedFeatures([[x-6,y-6],[x+6,y+6]]).filter(f=>f.source==='rockdev-places'&&f.properties?.id).map(f=>[f.layer.id,f.properties.id])`,...south)
    assert.ok(met.some(([layer,id])=>layer==='rockdev-place-labels'&&id===uid('L1')),
      'The fixture puts the name of L1 across the marker of N1, which is what this click has to survive: '+JSON.stringify(met.map(([layer,id])=>[layer,...short([id])])))
    await page.mouse.click(...south)
    await page.waitForTimeout(1200)
    assert.equal(await page.locator('.map-hit-chooser').count(),0,'The click in the middle of the marker of N1 opens N1 and does not ask which place was meant')
    await page.waitForURL(url=>url.searchParams.get('selected')===uid('N1'))
    assert.deepEqual(found,[])
  }
  try{
    await page.goto(site)
    await pin('R').waitFor({state:'attached'})
    const region=await choose('R','REGION',[])
    if(branch==='names'){
      await choose('A2','AREA',['R'])
      await nameAcrossMarker()
      console.log('Passed a click on a marker under the name of its neighbour',width,locale)
      return
    }
    // One level at a time: the region shows its two areas, and the other region keeps everything it holds to itself.
    assert.deepEqual(region.filter(one=>one!=='Q').sort(),['A1','A2'],'A chosen region shows its areas')
    const area=await choose('A1','AREA',['R'])
    assert.deepEqual(area.filter(one=>under('A1').includes(one)).sort(),['S1','S2'],'A chosen area shows its sectors')
    assert.deepEqual(area.filter(one=>under('A2').includes(one)||under('Q').includes(one)),[],'Neighbours of the chosen area stay shut')
    const rocks=await choose('S1','SECTOR',['R','A1'])
    assert.ok(rocks.filter(one=>one.startsWith('S1-')).length+await counted()>0,'A chosen sector shows its rocks')
    assert.deepEqual(rocks.filter(one=>under('A2').includes(one)||under('Q').includes(one)),[],'Other areas stay shut')
    console.log('Passed drill-down by clicks',width,locale,region.length,area.length,rocks.length)
  }catch(error){
    console.error('Drill markers',await painted().catch(()=>[]),await counted().catch(()=>-1),page.url(),found.slice(0,4))
    if(process.env.SHOTS)await page.screenshot({path:join(process.env.SHOTS,`drill-failed-${width}.png`)}).catch(()=>{})
    throw error
  }finally{await context.close()}
}
try{
  if(process.env.ADMINISTRATIVE){
    for(const width of [412,1440])await geographicJourney(width,'en',false,'administrative')
    await geographicJourney(412,'en',false,'crowded')
    for(const width of [412,1440])await geographicJourney(width,'en',false,'framed')
  }else{
    if(!process.env.DRILL_ONLY)for(const [width,locale,role] of [[1746,'en',viewer],[390,'pt-PT',climber]])await branchJourney(width,locale,role)
    for(const [width,locale] of [[1440,'en'],[390,'pt-PT']])await drillJourney(width,locale)
    await drillJourney(1440,'en','names')
  }
  if(!process.env.BRANCH_ONLY&&!process.env.DRILL_ONLY&&!process.env.ADMINISTRATIVE){
    for(const selection of ['place-1','cascais','area','lead'])await geographicJourney(1749,'en',false,selection)
    await geographicJourney(412,'en',true)
    for(const [width,locale] of [[1280,'en'],[390,'pt-PT'],[320,'en']])await geographicJourney(width,locale)
    if(!process.env.GEOGRAPHY_ONLY)for(const [width,locale] of [[1280,'en'],[390,'pt-PT']])await journey(width,locale)
  }
}finally{await closeBrowser(browser)}
