// Leads in Explore, end to end in a real browser against a stand-in service: the layers by kind, the list with its
// filters and orders, the dossier and its nine parts, a finding that closes nothing, confirming a lead as a new place
// or as a known one, reporting a lead from the map, and a lead saved in Library that opens — and takes a finding —
// with no connection, delivered exactly once on return.
import {createServer} from 'node:http'
import {generateKeyPairSync,sign} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {chromium} from 'playwright-core'
import assert from 'node:assert/strict'

const {publicKey,privateKey}=generateKeyPairSync('ed25519')
const user={id:'72ce4bb0-6094-4e84-b0cd-b3b43e5d5562',displayName:'Alex'}
const all=['rockdev.view','rockdev.curate','rockdev.location.create','rockdev.location.transition','rockdev.photo.add','rockdev.boulder.add']
const b64=data=>Buffer.from(JSON.stringify(data)).toString('base64url')
function permit(deviceId,developer){
  const iat=Math.floor(Date.now()/1000),keyId='test'
  const head=b64({alg:'EdDSA',typ:developer?'rockdev-offline-permit+jwt':'rockdb-offline-permit+jwt',kid:keyId})
  const body=b64(developer?{schemaVersion:1,contract:'topomare.platform.rockdev-offline-permit.v1',
    iss:'topomare-platform',aud:'rockdev-offline-field',applicationKey:'rockdev',permitId:'344cb714-2628-4086-b77a-b0dd1567beca',
    sub:user.id,deviceId,permissions:all,iat,exp:iat+30*86400}:{contract:'topomare.platform.rockdb-offline-permit.v1',iss:'topomare-platform',aud:'rockdb-offline-explorer',
    applicationKey:'catalog',sub:user.id,deviceId,permissions:['catalog.view'],iat,exp:iat+30*86400})
  const prefix=head+'.'+body
  return {...(developer?{schemaVersion:1,contract:'topomare.platform.rockdev-offline-permit.v1'}:{}),keyId,publicKey:publicKey.export({format:'jwk'}),token:prefix+'.'+sign(null,Buffer.from(prefix),privateKey).toString('base64url')}
}
const pixel=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64')
const uuid=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0')
const square=(x,y,d=0.003)=>({type:'Polygon',coordinates:[[[x-d,y-d],[x+d,y-d],[x+d,y+d],[x-d,y+d],[x-d,y-d]]]})
const ids={boulder:uuid(1),cliff:uuid(2),terrain:uuid(3),known:uuid(4),far:uuid(5)}
const place={id:'place-known',kind:'BOULDER',name:'Pedra Velha'},sector={id:'sector-one',name:'Sector Norte'}
const evidenceOf=(n,source,kind,extra={})=>({id:uuid(100+n),kind,source,detector:kind==='DETECTION'?'point-cloud-v1':null,sourceKey:null,contentSha256:'a'.repeat(64),role:'SUPPORTING',currency:'CURRENT',
  target:'BOULDER',scope:'OBJECT',location:{type:'Point',coordinates:[-9,38]},uncertaintyMetres:4,score:0.8,summary:{},binding:{},recordedAt:'2026-03-01T10:00:00.000Z',legacyCandidateId:null,...extra})
const summary=(id,extra={})=>({id,revision:3,target:'BOULDER',scope:'OBJECT',areaType:null,state:'ACTIVE',resolution:'OPEN',placeId:null,
  location:{type:'Point',coordinates:[-9,38]},uncertaintyMetres:4,label:null,sources:['LIDAR_SCANNER'],evidenceCount:1,currentEvidenceCount:1,
  findingCount:0,lastFinding:null,lastFindingAt:null,discoveryCount:0,searched:{share:null,squareMetres:null,patches:0},explorationRevision:1,excluded:false,exclusionReasons:[],
  confidence:0.8,heightMetres:4.2,areaSquareMetres:18,potential:0.6,accessibility:null,uncertainty:0.4,rank:0.5,nearestPlaceMetres:18,
  createdAt:'2026-03-01T10:00:00.000Z',updatedAt:'2026-03-01T10:00:00.000Z',legacyObjectId:null,...extra})
const measured=(value,status='MEASURED')=>({value,status,source:value===null?null:'LIDAR_SCANNER'})
const assessment=(extra={})=>({contract:'topomare.rockdev.lead-assessment.v1',algorithm:'lead-assessment-1',
  existence:{confidence:0.8,basis:'DETECTOR',explanation:['INDEPENDENT_SOURCES_COMBINED']},
  classification:{target:'BOULDER',scope:'OBJECT',areaType:null,contested:false,explanation:['EVIDENCE_AGREES_ON_TARGET']},
  dimensions:{heightMetres:measured(4.2),areaSquareMetres:measured(18,'ESTIMATED'),slopeDegrees:measured(null,'UNKNOWN')},
  geology:{lithologies:['Granite'],coverage:'FULL',suitability:'FAVOURABLE',explanation:['BOULDER_BEARING_CONTEXT_MAPPED']},
  climbability:{value:0.7,explanation:['HEIGHT_IN_BOULDER_RANGE','FACE_SLOPE_UNKNOWN']},
  accessibility:{value:null,explanation:['NO_APPROACH_INFORMATION']},
  novelty:{value:0.01,nearestKnownPlaceMetres:18,explanation:['KNOWN_PLACE_VERY_CLOSE_NOT_ASSUMED_SAME']},
  evidence:{total:2,current:2,sources:['LIDAR_SCANNER','OSM_FEATURES'],independentSources:2,humanFindings:0,uncertainty:0.4,explanation:['SEVERAL_INDEPENDENT_SOURCES']},
  ranking:{potential:0.6,default:0.5,assumed:['NOVELTY_NEUTRAL'],explanation:['EXISTENCE_TIMES_QUALITY_TIMES_NOVELTY','WEIGHTED_BY_WHAT_IS_KNOWN']},
  unknown:['slope','accessibility'],...extra})
const unknown={share:null,status:'UNKNOWN',basis:null},none={share:null,status:'NOT_APPLICABLE',basis:null}

const state={access:null,leads:new Map(),findings:new Map(),mutations:new Map(),reads:[],writes:[],places:0,created:0}
function reset(){
  state.access={user,development:true,actions:all,ingest:null}
  state.leads=new Map([
    [ids.boulder,{lead:summary(ids.boulder,{sources:['LIDAR_SCANNER','OSM_FEATURES'],evidenceCount:3,currentEvidenceCount:2}),assessment:assessment(),
      evidence:[evidenceOf(1,'LIDAR_SCANNER','DETECTION',{legacyCandidateId:uuid(201)}),evidenceOf(2,'OSM_FEATURES','IMPORT',{score:0.5,summary:{label:'natural=bare_rock'}}),
        evidenceOf(3,'OSM_FEATURES','IMPORT',{role:'CONFLICTING',target:'CLIFF',score:0.3})],
      nearby:{leads:[{id:ids.terrain,target:'BOULDER',scope:'AREA',resolution:'OPEN',distanceMetres:140,confidence:null}],places:[{id:place.id,kind:'BOULDER',name:place.name,distanceMetres:18}]},
      matches:[{id:uuid(301),leadId:ids.boulder,otherLeadId:null,placeId:place.id,basis:'PROXIMITY',distanceMetres:18,overlap:null,state:'PENDING',decidedBy:null,decidedAt:null,createdAt:'2026-03-01T10:00:00.000Z'}]}],
    [ids.cliff,{lead:summary(ids.cliff,{target:'CLIFF',location:{type:'Point',coordinates:[-9.02,38.01]},confidence:0.55,heightMetres:null,sources:['OSM_FEATURES'],potential:null,rank:0.2}),
      assessment:assessment({classification:{target:'CLIFF',scope:'OBJECT',areaType:null,contested:false,explanation:[]},dimensions:{heightMetres:measured(null,'UNKNOWN'),areaSquareMetres:measured(null,'UNKNOWN'),slopeDegrees:measured(null,'UNKNOWN')}}),
      evidence:[evidenceOf(4,'OSM_FEATURES','IMPORT',{target:'CLIFF'})],nearby:{leads:[],places:[]},matches:[]}],
    [ids.terrain,{lead:summary(ids.terrain,{scope:'AREA',areaType:'COMPLEX_CLUSTER',location:{type:'Point',coordinates:[-8.99,38.02]},geometry:square(-8.99,38.02),confidence:null,heightMetres:null,
      areaSquareMetres:270000,discoveryCount:2,potential:null,rank:null,uncertaintyMetres:null}),assessment:null,evidence:[],nearby:{leads:[],places:[]},matches:[]}],
    [ids.known,{lead:summary(ids.known,{location:{type:'Point',coordinates:[-9.01,38]},confidence:0.9,heightMetres:6,rank:0.8}),assessment:assessment(),
      evidence:[evidenceOf(5,'LIDAR_SCANNER','DETECTION')],nearby:{leads:[],places:[{id:place.id,kind:'BOULDER',name:place.name,distanceMetres:9}]},matches:[]}],
    [ids.far,{lead:summary(ids.far,{location:{type:'Point',coordinates:[-8.2,39.4]},confidence:0.3,heightMetres:2.5,rank:0.1}),assessment:assessment(),evidence:[evidenceOf(6,'LIDAR_SCANNER','DETECTION')],
      nearby:{leads:[],places:[]},matches:[]}]
  ])
  state.findings=new Map();state.mutations=new Map();state.reads=[];state.writes=[];state.places=0;state.created=0
}
reset()
function dossier(id){
  const one=state.leads.get(id);if(!one)return null
  const findings=state.findings.get(id)??[],area=one.lead.scope==='AREA'
  return {contract:'topomare.rockdev.leads.v1',lead:{...one.lead,findingCount:findings.length},requestedId:null,assessment:one.assessment,assessmentHistory:[],
    evidence:one.evidence,findings,resolutions:one.resolutions??[],discoveries:[],
    exploration:{revision:1,dataCoverage:unknown,processingCoverage:unknown,searched:{...(area?unknown:none),squareMetres:null,patches:0},discoveries:one.lead.discoveryCount},
    searchedGround:[],identity:[],matches:one.matches,nearby:one.nearby}
}
const receipt=(operation,leadId,extra={})=>({contract:'topomare.rockdev.leads.v1',operation,leadId,revision:state.leads.get(leadId).lead.revision,replayed:false,...extra})
/** Every write answers the same mutation the same way, as the service does. */
function once(body,work){
  if(state.mutations.has(body.mutationId))return {...state.mutations.get(body.mutationId),replayed:true}
  const answer=work();state.mutations.set(body.mutationId,answer);return answer
}
const browse=kind=>({nodes:kind==='SECTOR'?[{nodeId:'n-sector',candidateId:null,kind:'SECTOR',placeId:sector.id,problemId:null,name:sector.name,path:[{name:sector.name}],grade:null,stage:'DEVELOPMENT_STARTED'}]
  :[{nodeId:'n-place',candidateId:null,kind:'BOULDER',placeId:place.id,problemId:null,name:place.name,path:[{name:place.name}],grade:null,stage:'DEVELOPMENT_STARTED'}],nextCursor:null})
const empty={items:[],offset:0,limit:36,total:0,unlocated:0,revision:'1'}
const api={
  '/api/v1/explorer/items':empty,'/api/v1/explorer/map':empty,'/api/v1/logbook/entries':{entries:[]},
  '/api/v2/explorer/tools':{schemaVersion:1,contract:'topomare.explorer-tools.v1',search:true,route:true,inspect:true},
  '/api/v1/explorer/trails':{schemaVersion:1,contract:'topomare.explorer-trails.v1',records:[],nextCursor:null},
  '/api/v1/explorer/map-appearance':{schemaVersion:1,revision:1,containerColors:{REGION:'#004444',AREA:'#227755',SECTOR:'#447755'},updatedAt:'2026-03-01T10:00:00Z',updatedBy:null},
  '/api/v2/explorer/maps':{sources:[{id:'vector',role:'VECTOR_BASEMAP',title:'Outdoors',revision:'1',kind:'vector',minzoom:0,maxzoom:17,tileSize:512,attribution:'test',vectorSchema:'PROTOMAPS'},
    {id:'ortho',role:'IMAGERY_BASEMAP',title:'Orthophotos 2024',revision:'7',kind:'raster',minzoom:6,maxzoom:19,tileSize:256,attribution:'Imagery © test'},
    {id:'slope',role:'LIDAR_SLOPE',title:'LiDAR slope',revision:'2',kind:'raster',minzoom:8,maxzoom:16,tileSize:256,attribution:'Terrain © test'}],
    geography:{initialCamera:{center:[-9,38.01],zoom:12}}},
  '/development/api/v1/rockdev/search-areas':{contract:'topomare.rockdev.search-areas.v1',unreadable:0,areas:[]},
  '/development/api/v1/rockdev/discovery/sources':{sources:[{key:'LIDAR_SCANNER',label:'LiDAR scanner',attribution:null,enabled:true,revision:1,activeSnapshot:null},
    {key:'OSM_FEATURES',label:'OpenStreetMap features',attribution:null,enabled:true,revision:1,activeSnapshot:null}]},
  // Two detectors run on one registered dataset; a third plan comes from an API that does not name its source yet.
  '/development/api/v1/rockdev/detection/plans':{contract:'topomare.rockdev.detection.v1',controls:{paused:false},runners:[],plans:[
    {id:'p1',regionId:'fixture-region',regionTitle:'Fixture coast',datasetId:'d1',datasetTitle:'Coast elevation',datasetKind:'ELEVATION',source:'DATASET:fixture-region:coast-dem'},
    {id:'p2',regionId:'fixture-region',regionTitle:'Fixture coast',datasetId:'d1',datasetTitle:'Coast elevation',datasetKind:'ELEVATION',source:'DATASET:fixture-region:coast-dem'},
    {id:'p3',regionId:'fixture-region',regionTitle:'Fixture coast',datasetId:'d2',datasetTitle:'Old cloud',datasetKind:'POINT_CLOUD'}]},
  '/development/api/v1/rockdev/geography/catalogue':{regions:[{id:'fixture-region',revision:'1',state:'ACTIVE',title:'Fixture coast',countryCodes:['PT'],bounds:[-9.5,37.5,-8.5,38.5],
    coverage:square(-9,38,0.5),grid:{crs:'EPSG:3763',cellSizeMetres:1000},coordinateSystems:[],detectors:[],datasets:1}],detectors:[],mounts:[],limits:{uploadBytes:1}},
  '/development/api/v1/rockdev/geography/catalogue/regions/fixture-region/coverage':{type:'FeatureCollection',features:[{type:'Feature',id:'d1',
    properties:{datasetId:'d1',key:'lidar',kind:'POINT_CLOUD',title:'LiDAR 2024',state:'ACTIVE',processingEligible:true},geometry:square(-9,38,0.2)}]},
  '/development/api/v1/rockdev/leads/searched':{contract:'topomare.rockdev.leads.v1',limited:false,
    patches:[{id:uuid(401),leadId:ids.terrain,whole:false,geometry:square(-8.99,38.02,0.001),searchedAt:'2026-03-02T12:00:00.000Z'}]}
}
const text=async req=>{let body='';for await(const chunk of req)body+=chunk;return body}
const server=createServer(async(req,res)=>{
  const u=new URL(req.url,'http://127.0.0.1'),path=u.pathname,q=u.searchParams
  function reply(body,type='application/json',status=200){res.statusCode=status;res.setHeader('content-type',type);res.end(type==='application/json'?JSON.stringify(body):body)}
  if(path==='/platform-api/v1/rockdb/capabilities')return reply(state.access)
  const dev='/development/api/v1/rockdev/'
  if(path===dev+'leads'&&req.method==='GET'){
    state.reads.push(req.url)
    const inside=l=>{const [x,y]=l.location.coordinates;return x>=Number(q.get('west'))&&x<=Number(q.get('east'))&&y>=Number(q.get('south'))&&y<=Number(q.get('north'))}
    const closed=l=>l.resolution!=='OPEN'&&l.resolution!=='BUSTED'
    let rows=[...state.leads.values()].map(one=>one.lead).filter(l=>inside(l)&&(!q.get('scope')||l.scope===q.get('scope'))&&(!q.get('target')||l.target===q.get('target'))&&
      (l.resolution!=='BUSTED'||q.get('busted')==='true')&&(!closed(l)||q.get('resolved')==='true')&&
      (!q.get('minimumConfidence')||l.confidence!==null&&l.confidence>=Number(q.get('minimumConfidence')))&&
      (!q.get('minimumHeightMetres')||l.heightMetres!==null&&l.heightMetres>=Number(q.get('minimumHeightMetres')))&&
      (!q.get('sources')||l.sources.includes(q.get('sources'))))
    // Unknown values go last in every order.
    const key={HEIGHT:'heightMetres',CONFIDENCE:'confidence',AREA:'areaSquareMetres',POTENTIAL:'potential'}[q.get('sort')]??'rank'
    rows.sort((a,b)=>(b[key]??-1)-(a[key]??-1))
    if(q.get('shapes')!=='true')rows=rows.map(({geometry,...row})=>row)
    const limit=Number(q.get('limit')??100),size=limit===50?3:limit,from=Number(q.get('cursor')??0)
    return reply({contract:'topomare.rockdev.leads.v1',leads:rows.slice(from,from+size),nextCursor:from+size<rows.length?String(from+size):null})
  }
  if(path===dev+'leads'&&req.method==='POST'){
    const body=JSON.parse(await text(req));state.writes.push({path,body})
    return reply(once(body,()=>{
      // A second report at the same spot joins the lead that is already there.
      const existing=[...state.leads.values()].find(one=>one.lead.target===body.target&&one.reported&&JSON.stringify(one.lead.location)===JSON.stringify(body.geometry))
      if(existing)return receipt('report',existing.lead.id,{matchIds:[]})
      const id=uuid(900+state.created++)
      state.leads.set(id,{reported:true,lead:summary(id,{target:body.target,scope:body.scope,location:body.geometry.type==='Point'?body.geometry:{type:'Point',coordinates:[-9,38]},
        sources:['HUMAN_REPORT'],confidence:body.certainty==='SEEN'?0.7:0.35,heightMetres:null,uncertaintyMetres:body.uncertaintyMetres,revision:1}),assessment:null,
        evidence:[evidenceOf(50+state.created,'HUMAN_REPORT','REPORT',{target:body.target,score:null})],nearby:{leads:[],places:[]},matches:[]})
      return receipt('report',id,{createdLeadId:id,matchIds:[]})
    }),'application/json',201)
  }
  const one=path.match(/^\/development\/api\/v1\/rockdev\/leads\/([0-9a-f-]{36})(\/findings|\/confirmation|\/resolution)?$/)
  if(one&&req.method==='GET'&&!one[2]){const answer=dossier(one[1]);return answer?reply(answer):reply({error:'lead_not_found',message:'This lead does not exist.'},'application/json',404)}
  if(one&&req.method==='POST'){
    const body=JSON.parse(await text(req)),entry=state.leads.get(one[1]);state.writes.push({path,body})
    if(one[2]==='/findings')return reply(once(body,()=>{
      const findingId=uuid(500+state.writes.length)
      state.findings.set(one[1],[...(state.findings.get(one[1])??[]),{id:findingId,determination:body.determination,method:body.method,actor:'user:'+user.id,
        observedAt:body.observedAt??'2026-03-02T12:00:00.000Z',recordedAt:'2026-03-02T12:00:00.000Z',note:body.note||null,withdrawn:false,detail:{}}])
      entry.lead={...entry.lead,revision:entry.lead.revision+1}
      return receipt('finding',one[1],{findingId})
    }),'application/json',201)
    if(one[2]==='/confirmation'){
      if(!state.mutations.has(body.mutationId)){
        if(body.expectedRevision!==entry.lead.revision)return reply({error:'lead_changed',message:'This lead changed since it was read.'},'application/json',409)
        if(body.place.mode==='CREATE'&&entry.lead.target==='CLIFF'&&!body.place.parentId)return reply({error:'cliff_sector_required',message:'A cliff is created inside a sector. Choose the sector.'},'application/json',400)
      }
      return reply(once(body,()=>{
        const created=body.place.mode==='CREATE',placeId=created?'place-new-'+(++state.places):body.place.placeId
        entry.lead={...entry.lead,revision:entry.lead.revision+1,resolution:created?'CONFIRMED':'ALREADY_KNOWN',placeId}
        return receipt('confirm',one[1],{placeId,placeCreated:created})
      }),'application/json',201)
    }
    if(one[2]==='/resolution')return reply(once(body,()=>{entry.lead={...entry.lead,revision:entry.lead.revision+1,resolution:body.resolution};return receipt('resolution',one[1])}),'application/json',201)
  }
  if(/^\/development\/api\/v6\/rockdev\/detector\/candidates\/[0-9a-f-]{36}$/.test(path)){
    state.reads.push(req.url)
    return reply({candidateId:path.split('/').pop(),candidateKind:'BOULDER',status:'UNREVIEWED',score:0.83,excluded:false,observationRevision:2,location:{coordinates:[-9,38]},
      reviewFlags:['SLOPING_BASE'],sourceSummaries:[{label:'DGT LiDAR 2024'}],reviewedPlaceId:null})
  }
  if(path==='/development/api/v7/rockdev/browse')return reply(browse(q.get('kind')))
  if(api[path])return reply(api[path])
  if(path.startsWith('/development/api/'))return reply({error:'not_found'},'application/json',404)
  if(path.endsWith('/devices/enroll'))return reply(permit(JSON.parse(await text(req)).deviceId,path.includes('/rockdev/')))
  if(path.endsWith('/status'))return reply({revoked:false})
  if(path.startsWith('/api/v1/explorer/tiles/')){
    if(/\/(ortho|slope)\//.test(path))return reply(pixel,'image/png')
    res.statusCode=204;return res.end()
  }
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

async function journey(width,locale){
  reset()
  const context=await browser.newContext({viewport:{width,height:860},hasTouch:width<768,locale})
  await context.addCookies([{name:'topomare_csrf',value:'fixture',url:origin}])
  const page=await context.newPage();page.setDefaultTimeout(7000)
  const issues=[];page.on('pageerror',error=>issues.push(error.message))
  const en=locale==='en',label=(a,b)=>en?a:b
  const action=name=>page.getByRole('button',{name,exact:true})
  const open=async query=>{await page.goto(origin+'/'+query);await page.locator('.rock-main').waitFor()}
  const tool=page.locator('.rx-tool'),list=page.locator('[data-lead-list]')
  const param=key=>new URL(page.url()).searchParams.get(key)
  const shot=name=>process.env.SHOTS&&page.screenshot({path:join(process.env.SHOTS,`leads-${name}-${width}-${locale}.png`)})
  const shown=(count,what)=>page.waitForFunction(([attribute,n])=>document.querySelector('['+attribute+']')?.getAttribute(attribute)===String(n),[what,count])
  const lastRead=()=>new URL(state.reads.findLast(url=>url.includes('/rockdev/leads?')),origin).searchParams
  const part=name=>tool.locator(`[data-dossier=${name}]`)
  const written=suffix=>state.writes.filter(write=>write.path.endsWith(suffix))
  const choice=name=>tool.getByRole('radio',{name:new RegExp('^'+name)})
  /** Wait until the list has been read the way the filters now ask. */
  const readWith=async(test,what)=>{
    for(let turn=0;turn<40;turn++){if(state.reads.some(url=>url.includes('/rockdev/leads?'))&&test(lastRead()))return;await page.waitForTimeout(125)}
    assert.fail('The list was not read with '+what+': '+state.reads.at(-1))
  }
  const count=n=>page.waitForFunction(n=>document.querySelectorAll('[data-lead-list] [data-lead]').length===n,n)
  const rows=()=>list.locator('[data-lead]').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('data-lead')))
  try{
    // A climber's list is the list of places: no leads are offered and none is read.
    state.access={user,development:false,actions:[],ingest:null}
    await open('?view=list&list=leads')
    await page.locator('.rx-results').waitFor()
    assert.equal(await list.count(),0);assert.equal(await page.getByRole('radio',{name:label('Leads','Pistas'),exact:true}).count(),0)
    assert.equal(state.reads.length,0)

    // The list of leads, in the default order: potential weighed by what is known. Every kind is listed when no layer is on.
    state.access={user,development:true,actions:all,ingest:null}
    await open('?view=list')
    await page.getByRole('radio',{name:label('Leads','Pistas'),exact:true}).click()
    await list.locator('[data-lead]').first().waitFor()
    assert.equal(param('list'),'leads')
    assert.equal(lastRead().get('sort'),'DEFAULT');assert.equal(lastRead().get('scope'),null);assert.equal(lastRead().get('busted'),'false')
    assert.deepEqual(await rows(),[ids.known,ids.boulder,ids.cliff])
    // The rest comes on request, without repeating any.
    await action(label('Show more','Mostrar mais')).click()
    await page.waitForFunction(()=>document.querySelectorAll('[data-lead-list] [data-lead]').length===5)
    assert.deepEqual(await rows(),[ids.known,ids.boulder,ids.cliff,ids.far,ids.terrain])
    assert.equal(await action(label('Show more','Mostrar mais')).count(),0)
    await shot('list')

    // Another order; what nobody measured reads as unknown and goes last.
    await list.getByRole('combobox',{name:label('Order','Ordem')}).selectOption('HEIGHT')
    await page.waitForFunction(()=>document.querySelector('[data-lead-list] [data-measure]')?.textContent?.startsWith('6'))
    assert.equal(lastRead().get('sort'),'HEIGHT')
    assert.deepEqual(await rows(),[ids.known,ids.boulder,ids.far])
    await action(label('Show more','Mostrar mais')).click()
    await page.waitForFunction(()=>document.querySelectorAll('[data-lead-list] [data-lead]').length===5)
    assert.equal(await list.locator(`[data-lead="${ids.cliff}"] [data-measure]`).innerText(),label('Unknown','Desconhecido'))

    // Filters narrow the read itself: confidence, source, what kind, and where.
    await list.getByRole('button',{name:new RegExp('^'+label('Filters','Filtros'))}).click()
    const filters=list.locator('[data-lead-filters]')
    await filters.locator('select[name=minimumConfidence]').selectOption('0.5')
    await readWith(q=>q.get('minimumConfidence')==='0.5','a minimum confidence');await count(3)
    assert.deepEqual(await rows(),[ids.known,ids.boulder,ids.cliff],'A lead with no measured confidence does not pass a minimum')
    await filters.locator('select[name=source]').selectOption('OSM_FEATURES')
    await readWith(q=>q.get('sources')==='OSM_FEATURES','the source');await count(2)
    await filters.getByLabel(label('Cliffs','Falésias')).check()
    await readWith(q=>q.get('target')==='CLIFF'&&q.get('scope')==='OBJECT','cliffs only');await count(1)
    await filters.getByLabel(label('Cliffs','Falésias')).uncheck()
    // A registered dataset that detectors run on is a source too, listed once by its title and region.
    assert.deepEqual(await filters.locator('select[name=source] option').evaluateAll(options=>options.map(option=>[option.value,option.textContent])),
      [['',label('Any','Qualquer')],['LIDAR_SCANNER','LiDAR scanner'],['OSM_FEATURES','OpenStreetMap features'],
        ['DATASET:fixture-region:coast-dem','Coast elevation · Fixture coast'],['HUMAN_REPORT',label('Reported by a person','Comunicada por uma pessoa')]])
    await filters.locator('select[name=source]').selectOption('DATASET:fixture-region:coast-dem')
    await readWith(q=>q.get('sources')==='DATASET:fixture-region:coast-dem','a dataset as the source')
    await filters.locator('select[name=source]').selectOption('')
    await filters.locator('select[name=minimumConfidence]').selectOption('0')
    await readWith(q=>!q.get('minimumConfidence')&&!q.get('sources')&&!q.get('target'),'no filter');await count(3)
    await filters.locator('select[name=region]').selectOption('fixture-region')
    await readWith(q=>q.get('west')==='-9.5'&&q.get('north')==='38.5','the region');await count(3)
    await action(label('Show more','Mostrar mais')).click()
    await page.waitForFunction(()=>document.querySelectorAll('[data-lead-list] [data-lead]').length===4)
    assert.equal((await rows()).includes(ids.far),false,'The lead outside the region is not listed')
    await list.getByRole('combobox',{name:label('Order','Ordem')}).selectOption('DEFAULT')
    await page.waitForFunction(()=>document.querySelector('[data-lead-list] [data-lead]'))

    // Opening a lead from the list: its dossier, in nine parts, in order.
    await list.locator(`[data-lead="${ids.boulder}"]`).click()
    await tool.locator('[data-lead-resolution=OPEN]').waitFor()
    assert.equal(param('page'),'lead');assert.equal(param('lead'),ids.boulder);assert.equal(param('list'),'leads')
    assert.deepEqual(await tool.locator('[data-dossier]').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('data-dossier'))),
      ['actions','location','previews','physical','evidence','conflicting','assessment','nearby','access','history'])
    // Where, and how exactly.
    assert.match(await part('location').innerText(),/38\.000000, -9\.000000/);assert.match(await part('location').innerText(),/± 4 m/)
    assert.equal(await part('location').locator('[data-footprint]').innerText(),label('A point only','Só um ponto'))
    // The dossier hands its position and its uncertainty to the terrain canvas, and Back returns to the dossier.
    await tool.locator('[data-open-terrain]').click()
    await page.waitForFunction(()=>new URL(location.href).searchParams.get('page')==='terrain')
    assert.equal(param('at'),'-9.0000000,38.0000000');assert.equal(param('u'),'4');assert.ok(param('lead'))
    await page.goBack()
    await part('location').waitFor()
    assert.equal(param('page'),'lead');assert.equal(param('u'),null)
    // Imagery and terrain from the layers this installation has, centred on the lead.
    await part('previews').locator('[data-preview=IMAGERY_BASEMAP] img').first().waitFor()
    assert.equal(await part('previews').locator('[data-preview]').count(),2)
    assert.match(await part('previews').locator('[data-preview=IMAGERY_BASEMAP] img').first().getAttribute('src'),/^\/api\/v1\/explorer\/tiles\/ortho\/7\/18\/\d+\/\d+$/)
    assert.equal(await part('previews').locator('[data-preview=LIDAR_SLOPE]').getAttribute('data-zoom'),'16','A layer is never asked beyond its own zoom')
    assert.match(await part('previews').innerText(),/Imagery © test/)
    // What it may be like: measured, estimated and unknown each say which they are.
    assert.match(await part('physical').locator('[data-height]').innerText(),label(/^4[.,]2 m · measured$/,/^4[.,]2 m · medido$/))
    assert.match(await part('physical').innerText(),label(/18 m² · estimated/,/18 m² · estimado/))
    assert.match(await part('physical').innerText(),label(/Steepness\s+Unknown/,/Inclinação\s+Desconhecido/))
    assert.equal(await part('physical').locator('[data-rock]').innerText(),label('Favourable','Favorável'))
    // For and against.
    assert.equal(await part('evidence').locator('[data-evidence=SUPPORTING]').count(),2)
    assert.equal(await part('conflicting').locator('[data-evidence=CONFLICTING]').count(),1)
    assert.match(await part('evidence').innerText(),/natural=bare_rock/)
    // Why it is assessed as it is, and what is not known.
    assert.equal(await part('assessment').locator('[data-confidence]').innerText(),'80 %')
    assert.match(await part('assessment').innerText(),label(/Several independent sources point to it/,/Várias fontes independentes apontam para aqui/))
    assert.match(await part('assessment').locator('[data-unknown]').innerText(),label(/Not known: steepness, access\./,/Não se sabe: inclinação, acesso\./))
    // Nearby: a known place eighteen metres away is offered, never assumed.
    assert.match(await part('nearby').innerText(),/Pedra Velha/)
    assert.match(await part('nearby').innerText(),label(/never taken to be the same thing/,/nunca é dado como sendo a mesma coisa/))
    assert.match(await part('nearby').innerText(),label(/could be the same: undecided/,/pode ser o mesmo: por decidir/))
    // Access is unknown and says so.
    assert.equal(await part('access').locator('[data-access]').innerText(),label('Unknown','Desconhecido'))
    assert.match(await part('access').innerText(),label(/Nothing is known about the approach/,/Nada se sabe sobre a aproximação/))
    assert.match(await part('history').innerText(),label(/Nobody has recorded a visit/,/Ainda ninguém registou uma visita/))
    await shot('dossier')
    // The source's own record is read when asked for.
    await part('evidence').locator('summary').first().click()
    await part('evidence').getByText('DGT LiDAR 2024').waitFor()

    // An inconclusive finding is history: the lead stays open.
    await action(label('Record a finding','Registar o que encontrou')).click()
    const finding=tool.locator('[data-finding-form]')
    await finding.waitFor()
    assert.equal(await tool.locator('[data-exploration-steps]').count(),0,'One thing is edited at a time')
    await choice(label('Could not tell','Inconclusivo')).click()
    await choice(label('In the field','No terreno')).click()
    await finding.locator('textarea').fill('Fog; could not see the far side')
    await action(label('Save finding','Guardar registo')).click()
    await tool.getByText(label('Finding saved. The lead stays open.','Registo guardado. A pista fica aberta.')).waitFor()
    const found=written('/findings')
    assert.equal(found.length,1);assert.equal(found[0].body.determination,'INCONCLUSIVE');assert.equal(found[0].body.method,'FIELD')
    assert.match(found[0].body.mutationId,/^[0-9a-f-]{36}$/);assert.equal(found[0].body.correctTarget,undefined)
    await tool.locator('[data-lead-resolution=OPEN]').waitFor()
    await part('history').getByText(label('Could not tell','Inconclusivo')).waitFor()
    assert.match(await part('history').innerText(),/Fog; could not see the far side/)

    // Confirming as a new boulder: the name, the evidence chosen, the revision read; then straight on to the place.
    await action(label('Confirm…','Confirmar…')).click()
    const confirm=tool.locator('[data-confirm-form]')
    await confirm.waitFor()
    assert.equal(await action(label('Create boulder','Criar bloco')).isDisabled(),true,'A place needs a name')
    await confirm.getByLabel(label('Name','Nome')).fill('Bloco do Nevoeiro')
    assert.equal(await confirm.locator('[data-evidence-choice] input').count(),2,'Only evidence in use that supports it is offered')
    await confirm.locator('[data-evidence-choice] input').nth(1).uncheck()
    await action(label('Create boulder','Criar bloco')).click()
    await tool.locator('[data-confirmed]').waitFor()
    const made=written('/confirmation')
    assert.equal(made.length,1)
    assert.deepEqual(made[0].body.place,{mode:'CREATE',name:'Bloco do Nevoeiro'});assert.equal(made[0].body.expectedRevision,4)
    assert.deepEqual(made[0].body.evidenceIds,[uuid(101)])
    await tool.locator('[data-lead-resolution=CONFIRMED]').waitFor()
    assert.equal(await tool.locator('[data-confirmed]').getAttribute('data-confirmed'),'place-new-1')
    assert.equal(await action(label('Record a finding','Registar o que encontrou')).count(),0,'A confirmed lead takes no more steps')
    await shot('confirmed')
    await tool.getByText(label('Photograph it','Fotografar')).click()
    await page.waitForFunction(()=>new URL(location.href).searchParams.get('page')==='photos')
    assert.equal(param('selected'),'place-new-1')

    // It is already in the catalogue: a person says which place, and nothing is created.
    await open('?page=lead&lead='+ids.known)
    await tool.locator('[data-lead-resolution=OPEN]').waitFor()
    await action(label('Confirm…','Confirmar…')).click()
    await choice(label('It is already in the catalogue','Já está no catálogo')).click()
    assert.equal(await action(label('Link to this place','Ligar a este local')).isDisabled(),true)
    await confirm.getByText('Pedra Velha').first().click()
    await action(label('Link to this place','Ligar a este local')).click()
    await tool.locator('[data-lead-resolution=ALREADY_KNOWN]').waitFor()
    assert.deepEqual(written('/confirmation').at(-1).body.place,{mode:'LINK',placeId:place.id})
    assert.equal(state.places,1,'Linking creates no place')

    // A cliff belongs to a sector, chosen before it can be created.
    await open('?page=lead&lead='+ids.cliff)
    await tool.locator('[data-lead-resolution=OPEN]').waitFor()
    assert.match(await part('physical').locator('[data-height]').innerText(),label(/^Unknown$/,/^Desconhecido$/),'No height is invented')
    await action(label('Confirm…','Confirmar…')).click()
    await confirm.getByLabel(label('Name','Nome')).fill('Falésia Nova')
    assert.equal(await action(label('Create cliff','Criar falésia')).isDisabled(),true)
    await confirm.getByText(sector.name).first().click()
    await action(label('Create cliff','Criar falésia')).click()
    await tool.locator('[data-lead-resolution=CONFIRMED]').waitFor()
    assert.deepEqual(written('/confirmation').at(-1).body.place,{mode:'CREATE',name:'Falésia Nova',parentId:sector.id})

    // An area is never confirmed: places found in it are added and it stays open.
    await open('?page=lead&lead='+ids.terrain)
    await tool.locator('[data-lead-resolution=OPEN]').waitFor()
    assert.equal(await action(label('Confirm…','Confirmar…')).count(),0)
    await action(label('Record a finding','Registar o que encontrou')).waitFor()
    assert.equal(await part('assessment').locator('[data-confidence]').innerText(),label('Unknown','Desconhecida'))

    // Reporting a lead at a point on the map; a second report at the same spot joins it.
    const report=async()=>{
      await open('?page=lead&at=-9.0300000,38.0400000')
      const form=tool.locator('[data-report-form]');await form.waitFor()
      await choice(label('Cliff','Falésia')).click();await choice(label('I suspect it','Suspeito')).click()
      await form.locator('textarea').fill('Seen from the road')
      await action(label('Report lead','Comunicar pista')).click()
      await tool.locator('[data-lead-resolution=OPEN]').waitFor()
    }
    await report()
    const reported=written('/rockdev/leads').at(-1).body
    assert.deepEqual([reported.target,reported.scope,reported.certainty,reported.uncertaintyMetres],['CLIFF','OBJECT','SUSPECTED',10])
    assert.deepEqual(reported.geometry,{type:'Point',coordinates:[-9.03,38.04]})
    assert.equal(param('lead'),uuid(900));assert.equal(param('at'),null);assert.equal(param('reported'),null)
    assert.match(await part('evidence').innerText(),label(/Reported by a person/,/Comunicada por uma pessoa/))
    await report()
    assert.equal(param('lead'),uuid(900),'The second report joined the first lead');assert.equal(param('reported'),'joined')
    await tool.getByText(label('A lead was already here. Your report was added to it.','Já havia aqui uma pista. A sua comunicação foi-lhe acrescentada.')).waitFor()
    assert.equal(state.created,1)

    if(width>=1000){
      // The layers by kind, human searched ground and dataset coverage, each from its own switch.
      await open('')
      await page.locator('canvas.maplibregl-canvas').waitFor({state:'attached'})
      const box=name=>page.getByRole('switch',{name,exact:true})
      await page.locator('button.rockdev-map-key').click()
      for(const id of ['leads','search']){
        const header=page.locator('[data-legend-section="'+id+'"] [data-ui=collapse-header]')
        if(await header.getAttribute('aria-expanded')==='false')await header.click()
      }
      await box(label('Boulder leads','Pistas de bloco')).waitFor()
      await shown(0,'data-leads-shown')
      await box(label('Cliff leads','Pistas de falésia')).check()
      await shown(1,'data-cliff-leads');await shown(0,'data-boulder-leads')
      assert.equal(lastRead().get('target'),'CLIFF')
      await box(label('Search terrain','Terreno a explorar')).check()
      await shown(1,'data-search-terrain')
      await box(label('Searched ground','Terreno percorrido')).check();await shown(1,'data-searched-patches')
      await page.locator('button.rockdev-map-legend').click()
      await box(label('Dataset coverage','Cobertura de dados')).check();await shown(1,'data-dataset-coverage')
      await shot('layers')
      await page.keyboard.press('Escape')

      // Saved in Library with the evidence this person may read; then no connection.
      await open('?page=lead&lead='+ids.far)
      await tool.locator('[data-lead-resolution=OPEN]').waitFor()
      // Opened from a link, the lead is on the map and in view whatever the switches say.
      await page.waitForFunction(()=>Number(document.querySelector('[data-leads-shown]')?.getAttribute('data-leads-shown'))>=1)
      await action(label('Save','Guardar')).click()
      await tool.getByText(label('Saved in Library','Guardada na Biblioteca')).waitFor()
      await tool.getByText(new RegExp(label('Its evidence is kept on this device','Os indícios estão guardados neste dispositivo'))).waitFor()
      assert.equal(await action(label('Save','Guardar')).count(),0,'Only the step that applies is offered')
      await open('?page=library')
      await page.locator(`[data-saved-lead="${ids.far}"]`).waitFor()
      assert.match(await page.locator(`[data-saved-lead="${ids.far}"]`).innerText(),label(/Possible boulder[\s\S]*Evidence kept on this device/,/Possível bloco[\s\S]*Indícios guardados neste dispositivo/))
      await context.setOffline(true)
      await page.locator(`[data-saved-lead="${ids.far}"]`).getByRole('button',{name:label('Possible boulder','Possível bloco'),exact:true}).click()
      await tool.locator('[data-lead-resolution=OPEN]').waitFor()
      await tool.getByText(label('No connection. This is what this device has of the lead.','Sem ligação. Isto é o que este dispositivo tem da pista.')).waitFor()
      assert.equal(await part('assessment').locator('[data-confidence]').innerText(),'80 %')
      assert.equal(await action(label('Confirm…','Confirmar…')).count(),0,'A place is created by its owner, which needs a connection')
      await part('previews').getByText(label('The imagery and terrain layers could not be read. They need a connection.','Não foi possível ler as camadas de imagem e de terreno. Precisam de ligação.')).waitFor()
      await shot('offline')
      // A finding made out there is kept and sent by itself, once.
      const before=written('/findings').length
      await action(label('Record a finding','Registar o que encontrou')).click()
      await choice(label('It is there','Está lá')).click()
      await action(label('Save finding','Guardar registo')).click()
      await tool.getByText(label('Saved on this device. It will be sent when you are back online.','Guardado neste dispositivo. Será enviado quando voltar a ter ligação.')).waitFor()
      assert.equal(written('/findings').length,before)
      await context.setOffline(false)
      await page.evaluate(()=>window.dispatchEvent(new Event('online')))
      for(let turn=0;turn<40&&written('/findings').length===before;turn++)await page.waitForTimeout(250)
      const sent=written('/findings').slice(before)
      assert.equal(new Set(sent.map(write=>write.body.mutationId)).size,1,'One finding, however often it was sent')
      assert.equal(sent[0].body.determination,'PRESENT')
      assert.equal(state.findings.get(ids.far).length,1,'Recorded exactly once')
      // Taken out of Library again, with what was kept.
      await open('?page=lead&lead='+ids.far)
      await tool.getByText(label('Saved in Library','Guardada na Biblioteca')).waitFor()
      await action(label('Remove','Remover')).click()
      await action(label('Save','Guardar')).waitFor()
    }

    // Without the grants the dossier only informs.
    state.access={user,development:true,actions:['rockdev.view'],ingest:null}
    await open('?page=lead&lead='+ids.terrain)
    await tool.locator('[data-lead-resolution=OPEN]').waitFor()
    assert.equal(await tool.locator('[data-lead-actions]').count(),0)
    assert.equal(await tool.locator('[data-exploration-steps]').count(),0)
    await open('?page=lead&at=-9.03,38.04')
    await tool.getByText(label('Reporting a lead needs permission to add places','Comunicar uma pista requer permissão para adicionar locais')).waitFor()
    assert.deepEqual(issues,[])
    console.log('Passed leads',width,locale)
  }catch(error){
    console.error(page.url(),(await page.locator('body').innerText().catch(()=>'')).slice(0,900),issues.slice(0,5),state.writes.slice(-2),state.reads.slice(-2))
    if(process.env.SHOTS)await page.screenshot({path:join(process.env.SHOTS,'leads-failure.png')}).catch(()=>{})
    throw error
  }finally{await context.close()}
}
try{
  for(const [width,locale] of [[1280,'en'],[390,'pt-PT']])await journey(width,locale)
}finally{await browser.close();server.close()}
