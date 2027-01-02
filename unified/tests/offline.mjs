import {segmentItem,checkSegmentGallery} from './segment-topo.mjs'
import {connectFixture,setFixtureOffline} from './fixture-network.mjs'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {assignedMaps,checkMapGroups} from './map-groups.mjs'
import {withCatalogueCrop,checkCatalogueCrop} from './crop-views.mjs'
import {chooserPlaces,checkMapChooser} from './map-chooser.mjs'
import {createHash,generateKeyPairSync,sign} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {chromium} from 'playwright-core'
import assert from 'node:assert/strict'
import {dateRules,checkAccessDates} from './access-dates.mjs'
import {traceFixture,checkTrace} from './walk-trace.mjs'
import {walkOrigins,checkWalkOrigins} from './walk-origins.mjs'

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
const accessSector={id:'sector-fixture',name:'Sector fixture',kind:'SECTOR'}
const accessRock={id:'cliff-fixture',name:'Cliff fixture',kind:'CLIFF'}
const snapshot=(row,ancestors,details)=>({...item,...row,media:[],details,parentId:ancestors.at(-1)?.id??null,
  view:{record:{visibility:'PUBLIC'},ancestors,access:[],counts:{climbs:0},credits:[],children:[]}})
api['/api/v1/explorer/offline-manifest'].items.push(...traceFixture(snapshot))
api['/api/v1/explorer/offline-manifest'].items.push(...walkOrigins(snapshot))
const district={id:'district',name:'District',kind:'AREA'}
const originalText='Other facts\n\nAccess: Earlier instructions\n\nContinuation\n\nAccess: Other arrival uncertain'
const passageRule={kind:'SITE_PRACTICE',text:'Limited passage notice',sourceId:'fixture',
  evidenceIds:['c'.repeat(64),'d'.repeat(64)],
  id:'rockingest:passages:v1:district:branch:1:'+createHash('sha256').update(originalText).digest('hex')+':1,2'}
api['/api/v1/explorer/offline-manifest'].items.push(
  snapshot(district,[],{information:{accessRules:[passageRule]},noticeCitations:[{
    recordId:district.id,ruleId:passageRule.id,authority:'Saved passage issuer',reference:'Notice 9',
    url:'https://public.example/passage',observed:'2026-03-01',evidenceSha256:'b'.repeat(64),
    ruleSha256:createHash('sha256').update(JSON.stringify(passageRule,Object.keys(passageRule).sort())).digest('hex')}]}),
  snapshot({id:'district-lot',name:'District lot',kind:'PARKING',description:'Independent arrival uncertain'},
    [district],{arrivalEvidence:true,accessPlaces:[]}),
  snapshot({id:'branch',name:'Branch',kind:'SECTOR',description:originalText},[district],{}))
const areaText='District facts\n\nAccess: Current district note\n\nAccess: Earlier district route'
const areaRule={...passageRule,text:'District text notice',
  id:'rockingest:passages:v1:district:district:1:'+createHash('sha256').update(areaText).digest('hex')+':2'}
const savedPlaces=api['/api/v1/explorer/offline-manifest'].items
for(const row of chooserPlaces()){
  savedPlaces.push(snapshot(row,row.path.slice(0,-1),row.details))
}
const savedDistrict=savedPlaces.find(place=>place.id===district.id)
savedDistrict.description=areaText
savedDistrict.details.information.accessRules.push(areaRule)
savedPlaces.push(snapshot({id:'district-child',name:'Other sector',kind:'SECTOR',description:''},[district],{}))
// Older packs omitted the navigation decision from the inherited list.
// The direct area detail still contains the original rule.
const localArea={id:'local-area',name:'Local area',kind:'AREA'}
const localRules=['PERMISSION','CAPACITY_LIMIT','SITE_PRACTICE'].map((kind,i)=>({
  kind,id:'local-rule-'+i,text:'Local restriction '+i
}))
const localHold={kind:'SITE_PRACTICE',id:'rockingest:withheld',text:'Local navigation suspension'}
const localParking=snapshot({id:'local-parking',kind:'PARKING',name:'Local parking',description:'Access: Earlier instructions'},
  [localArea],{
    accessPlaces:[{id:'unsaved-sector',kind:'SECTOR',name:'Nearby sector'}],
    accessNotices:localRules.map(rule=>({placeId:localArea.id,placeKind:localArea.kind,placeName:localArea.name,text:rule.text,rule}))
  })
// A loaded sector belonging to a different area also leaves coverage incomplete.
const otherParking={...localParking,id:'other-parking',name:'Other parking',
  details:{...localParking.details,accessPlaces:[{id:'district-child',name:'Other sector',kind:'SECTOR'}]}}
savedPlaces.push(snapshot(localArea,[],{information:{accessRules:[...localRules,localHold]}}),localParking,otherParking)
// A partial download can contain inherited notices without the area's own detail.
const areaNotice=rule=>({placeId:'area-unsaved',placeKind:'AREA',placeName:'Saved area',guide:'Archived guide',text:rule.text,rule})
const savedPermit={id:'permission',kind:'PERMISSION',mandatory:true,text:'Saved permission'}
const permitDigest=createHash('sha256').update(JSON.stringify(savedPermit,Object.keys(savedPermit).sort())).digest('hex')
const withheldRule={kind:'SITE_PRACTICE',id:'rockingest:withheld',text:'Saved navigation withheld'}
const accessNotices=[
  ...dateRules.map(areaNotice),
  {...areaNotice(withheldRule),citation:{recordId:'area-unsaved',ruleId:withheldRule.id,
    authority:'Road agency',reference:'Road order',url:'https://public.example/road',observed:'2026-03-01',
    ruleSha256:createHash('sha256').update(JSON.stringify(withheldRule,Object.keys(withheldRule).sort())).digest('hex'),
    evidenceSha256:'c'.repeat(64),supporting:[{authority:'Arrival office',reference:'Access update',
      url:'https://public.example/arrival',observed:'2026-03-03'}]}},
  {placeId:'area-unsaved',placeKind:'AREA',placeName:'Saved area',text:'Old entrance via a restricted road.'},
  {...areaNotice(savedPermit),
    citation:{recordId:'area-unsaved',ruleId:'permission',authority:'Fixture agency',reference:'Article 7',
      url:'https://public.example/notice',observed:'2026-02-20',ruleSha256:permitDigest,evidenceSha256:'b'.repeat(64)}},
  {...areaNotice({id:'conservation',kind:'SITE_PRACTICE',mandatory:true,text:'Area practice',validUntil:'2030-10-10'}),
    citation:{recordId:'area-unsaved',ruleId:'conservation',authority:'Stale agency',reference:'Stale credit',
      url:'https://public.example/stale',observed:'2026-02-20',ruleSha256:permitDigest,evidenceSha256:'b'.repeat(64)}},
  areaNotice({id:'recommendation',kind:'SITE_PRACTICE',mandatory:false,text:'Area advice'}),
  areaNotice({id:'rockingest:directions',kind:'SITE_PRACTICE',text:'Not a general restriction'})]
api['/api/v1/explorer/offline-manifest'].items.push(
  snapshot(accessSector,[],{information:{accessRules:[{kind:'SITE_PRACTICE',id:'rule',mandatory:true,text:'Saved scope practice'}]}}),
  snapshot(accessRock,[accessSector],{information:{accessRules:[{kind:'SITE_PRACTICE',id:'rockingest:environment:source:LOW_TIDE_ONLY',
    sourceId:'source',evidenceIds:['a'.repeat(64),'b'.repeat(64)],text:'Saved environmental condition'}]}}),
  snapshot({id:'saved-child',name:'Saved route'},[accessSector,accessRock],{accessNotices,climb:{rockId:accessRock.id,sectorId:accessSector.id}}))
const pitchWall={id:'pitch-wall',kind:'CLIFF',name:'Test wall'}
const pitchMembers=[
  snapshot({id:'owner',name:'Saved ascent'},[accessSector,pitchWall],{route:{pitchIds:['p1','missing'],pitchSequenceComplete:false}}),
  ...['owner','not-saved'].map((routeId,i)=>snapshot({id:'p'+(i+1),name:'Unnamed climb · L1',kind:'PITCH'},
    [accessSector,pitchWall],{nameKnown:false,climb:{routeId,rockId:pitchWall.id}}))]
pitchMembers[0].details.routeContext={discipline:'DWS',classifications:['Traverse'],noUnconditionalGrade:true,
  options:[{condition:'Variant A',system:'French',value:'6b',basis:'EXACT'}]}
pitchMembers[1].details.information={gradeReadings:[{kind:'TABLE',text:'IV+?',sourceDate:'2011'}]}
pitchMembers[0].view.children=[{id:'p1',kind:'PITCH',name:'Unnamed climb · L1',grade:null}]
const pitchRock=snapshot(pitchWall,[accessSector],{})
pitchRock.view.children=pitchMembers.map(({id,name,kind})=>({id,name,kind}))
api['/api/v1/explorer/offline-manifest'].items.push(pitchRock,...pitchMembers)
// A shared photo digest would mask a missing original map in the saved pack.
const mapImage=Buffer.concat([image,Buffer.from('distinct archived drawing')])
const mapDigest=createHash('sha256').update(mapImage).digest('hex')
const savedMap=snapshot({id:'archived-map',kind:'AREA',name:'Archived map'},[],{})
savedMap.media=[{id:'map',kind:'SOURCE_MAP',status:'READY',sha256:mapDigest,attribution:'Archive fixture',
  source:{mapId:'web',role:'WEB',purpose:'HISTORICAL',web:{gallery:2,entry:5,variant:'original'}}}]
api['/api/v1/explorer/offline-manifest'].items.push(savedMap)
const mainRoute={id:'saved-main',kind:'ROUTE',name:'Saved main',printedLabel:'7'}
const alternate={id:'saved-variant',kind:'ROUTE',name:'Saved alternate',printedLabel:'6'}
api['/api/v1/explorer/offline-manifest'].items.push(
  snapshot(mainRoute,[accessSector,pitchWall],{routeVariants:[alternate]}),
  snapshot(alternate,[accessSector,pitchWall],{variantBase:mainRoute,printedLabel:'6',
    route:{pitchIds:[],variantOfId:mainRoute.id,variantStatus:'PROJECT'},
    information:{gradeReadings:[{kind:'TABLE',text:'Proj. (7?)'}]}}))
const spread=snapshot({id:'spread',kind:'AREA',name:'Saved spread'},[],{})
const scans=['joined','first','second','obsolete'].map(id=>{
  const body=Buffer.concat([image,Buffer.from(id)])
  return {id,body,sha256:createHash('sha256').update(body).digest('hex')}
})
spread.media=scans.map(({id,sha256},i)=>({id,sha256,status:'READY',...(i===3?{kind:'PHOTO'}:{
  kind:'SOURCE_MAP',source:{role:i===0?'FIGURE':'PAGE',mapId:'current',page:i===2?10:9,
    ...(i===0?{joinedPages:[9,10]}:{})}})}))
spread.details.guideVisuals=[{kind:'spread',maps:['current','retired'],pages:[9,10],
  sha:scans[3].sha256,inputs:[scans[1].sha256,scans[2].sha256]}]
api['/api/v1/explorer/offline-manifest'].items.push(spread)
const crops=['figure','page','alternate'].map(id=>{
  const body=Buffer.concat([image,Buffer.from(id)])
  return {body,sha256:createHash('sha256').update(body).digest('hex')}
})
const paired={...item,id:'paired',name:'Saved figure',...withCatalogueCrop([...crops,...scans].map(m=>m.sha256),'paired')}
api['/api/v1/explorer/offline-manifest'].items.push(paired)
const artwork=snapshot({id:'artwork',kind:'SECTOR',name:'Saved artwork'},[],{})
artwork.media=spread.media.slice(1,3).map((m,i)=>({...m,source:{...m.source,mapId:m.id,order:i}}))
artwork.details.artworkPurposes=artwork.media.map(({id,sha256},i)=>({
  id,mapId:id,hash:sha256,purpose:i?'ROUTE_DIAGRAM':'HISTORICAL'}))
api['/api/v1/explorer/offline-manifest'].items.push(artwork)
const savedPark=snapshot({id:'park-fixture',kind:'PARKING',name:'Saved parking'},[],{accessPlaces:[accessSector]})
const mapsWithSharedPage={...item,id:'map-groups',name:'Shared page',...assignedMaps(scans.map(scan=>scan.sha256))}
api['/api/v1/explorer/offline-manifest'].items.push(mapsWithSharedPage)
savedPark.view.access=[{id:'other',kind:'APPROACH',name:'Other parking walk',parkingId:'different',sectorId:accessSector.id}]
api['/api/v1/explorer/offline-manifest'].items.push(savedPark)
// Only the association is saved for one sector. A namesake must not unlock it.
const outside={id:'outside',kind:'SECTOR',name:'Other sector'}
const sharedPark=snapshot({id:'shared-park',name:'Shared parking',kind:'PARKING'},[],{
  accessPlaces:[outside,accessSector],accessNotices:[{placeId:'shared-park',placeKind:'PARKING',placeName:'Shared parking',text:'Parking restriction fixture'}]})
api['/api/v1/explorer/offline-manifest'].items.push(sharedPark,snapshot({...outside,id:'namesake'},[],{}))
const onlinePlaces=[sharedPark,...[outside,accessSector].map(place=>
  snapshot({...place,description:'Online detail for '+place.name},[],{}))]
const parkingCases=[
  ['fixture','No approach recorded from here'],['retired','No approach recorded from here'],
  ['partial','Incomplete or estimated path'],['open','Mapped approach'],
  ['unknown','Access unknown'],['withheld','Directions withheld'],['moved','Unverified for navigation'],
  ['historical','Access unknown','UNKNOWN'],['historical-withheld','Directions withheld','WITHHELD']
]
for(const [state,,historicalStatus] of parkingCases.slice(1)){
  const id='park-'+state
  const park=snapshot({id,kind:'PARKING',name:'Saved '+state},[],{accessPlaces:[accessSector]})
  const evidenceIds=['rockingest:walk:v1','basis:field-verified']
  const status=historicalStatus??(state==='unknown'||state==='withheld'?state.toUpperCase():'OPEN')
  const source=historicalStatus?['rockingest:parking:v1']:evidenceIds
  if(state==='moved')park.geometry={type:'Point',coordinates:[-9.0001,38]}
  park.view.record={...park.view.record,id,kind:'PARKING',spatial:{point:park.geometry,evidenceIds:[...source,'access:'+status]}}
  park.view.access=[{id:'walk',kind:'APPROACH',name:'Saved connection',parkingId:id,sectorId:accessSector.id,
    stage:state==='retired'?'ARCHIVED':'DEVELOPMENT_ADVANCED',segmentIds:['leg'],characteristics:[],
    spatial:{evidenceIds:[...evidenceIds,'access:OPEN','start:PARKING',...(state==='partial'
      ?['scope:PARTIAL','end:GAP']:['scope:COMPLETE','end:DESTINATION'])]}}]
  // Deliberately stale actionable legs even for retired, partial and restricted records.
  park.view.walks={walk:{coordinates:[[-9,38],[-9,38.00225]],legs:[{from:0,to:1,instruction:'FOLLOW',metres:250}]}}
  api['/api/v1/explorer/offline-manifest'].items.push(park)
}
const savedLine=snapshot({
  id:'saved-line',kind:'PATH_SEGMENT',name:'Saved path',geometry:{type:'LineString',coordinates:[[-9,38],[-9.01,38.01]]},
  description:'Historical path evidence'
},[],{approximate:true,certainty:'ESTIMATED',horizontalUncertaintyMetres:12,
  information:{accessRules:[{id:'closed-path',kind:'CLOSURE',text:'Path closed'}]}})
savedLine.path=[{id:savedLine.id,name:savedLine.name,kind:savedLine.kind}]
savedLine.view.located=false
savedLine.view.record={...savedLine.view.record,id:savedLine.id,kind:savedLine.kind,revision:savedLine.revision,
  line:savedLine.geometry,information:savedLine.details.information}
api['/api/v1/explorer/offline-manifest'].items.push(savedLine)
api['/api/v1/explorer/offline-manifest'].items.push(snapshot({
  id:'saved-arrival',kind:'PARKING',name:'Saved arrival',geometry:{type:'Point',coordinates:[-9,38]}
},[],{arrivalEvidence:true,places:[]}))
const savedLeg='88888888-0000-4000-8000-000000000024'
const leg=snapshot({id:savedLeg,kind:'PATH_SEGMENT',name:'Saved section'},[],{})
leg.view.record={...leg.view.record,id:savedLeg,kind:leg.kind,
  spatial:{evidenceIds:['rockingest:walk:v1','basis:documented','access:UNKNOWN']}}
api['/api/v1/explorer/offline-manifest'].items.push(leg)
const savedFragment=snapshot({id:'gap-fixture',kind:'APPROACH',name:'Partial walk',
  geometry:{type:'LineString',coordinates:[[-9,38],[-9,38.0006],[-9,38.000075]]}},[],{})
savedFragment.view.record={...savedFragment.view.record,id:savedFragment.id,kind:'APPROACH',parkingId:null,
  segmentIds:[savedLeg,'88888888-0000-4000-8000-000000000025'],
  spatial:{horizontalUncertaintyMetres:19,evidenceIds:['rockingest:walk:v1','basis:documented','shared:'+savedLeg,'reverse:'+savedLeg,'scope:PARTIAL','start:GAP','end:GAP','access:CLOSED']}}
savedFragment.description='Old walking instructions'
savedFragment.details.journey={scope:'PARTIAL',start:'GAP',end:'GAP',status:'CLOSED',blocked:true,navigation:false,reviewed:true}
savedFragment.details.accessNotices=[{placeId:savedFragment.id,placeName:savedFragment.name,placeKind:'APPROACH',text:'PARTIAL · GAP → GAP · CLOSED · Directions withheld'}]
api['/api/v1/explorer/offline-manifest'].items.push(savedFragment)
// The parent retains the signed tags. The standalone snapshot has only
// the typed journey and an independent notice, without generated wording.
const partialParent=snapshot({id:'partial-parent',kind:'SECTOR',name:'Saved sector'},[],{})
const sparse=snapshot({id:'sparse-walk',kind:'APPROACH',name:'Recorded portion'},[],{
  journey:{...savedFragment.details.journey,status:'WITHHELD'},
  accessNotices:[{placeId:'sparse-walk',placeKind:'APPROACH',placeName:'Recorded portion',text:'Keep this notice'}]
})
sparse.view.record={...sparse.view.record,id:sparse.id,kind:sparse.kind,segmentIds:['leg']}
partialParent.view.access=[{...sparse.view.record,name:sparse.name,sectorId:partialParent.id,
  description:'Long text '.repeat(100),spatial:{evidenceIds:['rockingest:walk:v1','scope:PARTIAL','start:GAP','end:GAP','access:WITHHELD']}}]
api['/api/v1/explorer/offline-manifest'].items.push(partialParent,sparse)
const savedJunction=structuredClone(savedFragment)
savedJunction.id=savedJunction.view.record.id='junction-fixture'
savedJunction.geometry.coordinates.reverse() // End at vertex zero of saved-line.
savedJunction.view.record.spatial.evidenceIds=['rockingest:walk:v1','scope:PARTIAL','start:NETWORK_JUNCTION',
  'end:NETWORK_JUNCTION','access:WITHHELD']
savedJunction.details.journey={...savedFragment.details.journey,start:'NETWORK_JUNCTION',end:'NETWORK_JUNCTION',
  status:'WITHHELD',startJunction:{assessment:'a'.repeat(64)},endJunction:{assessment:'b'.repeat(64),
    segment:{id:'saved-line',revision:1,vertex:0,shared:true,current:true,name:'Saved path'}}}
savedJunction.details.accessNotices=[{placeId:savedJunction.id,placeName:savedJunction.name,placeKind:'APPROACH',
  text:'PARTIAL · NETWORK_JUNCTION → NETWORK_JUNCTION · WITHHELD · Directions withheld'}]
savedJunction.view.walks={[savedJunction.id]:{legs:[{instruction:'FOLLOW',metres:250}]}}
api['/api/v1/explorer/offline-manifest'].items.push(savedJunction)
const adjusted=Buffer.concat([image,Buffer.from('adjusted photo')])
const sheet=Buffer.concat([image,Buffer.from('test sheet')])
const sheetHash=createHash('sha256').update(sheet).digest('hex')
// Neither exposure is referenced by another saved record. Both must survive
// a disconnected reload, without downloading the historical provider render.
const pair=['clean','ink'].map(tag=>{
  const body=Buffer.concat([image,Buffer.from(tag)])
  return {body,sha256:createHash('sha256').update(body).digest('hex')}
})
const lines=[{climbId:'saved-panel',label:'7',points:[{x:.2,y:.8},{x:.5,y:.3}]}]
const savedPanel=snapshot({id:'saved-panel',name:'Saved exposure'},[accessSector,accessRock],{
  guideLayers:[{direct:true,revisionId:'native',imageSha256:'8'.repeat(64),photoSha256:'9'.repeat(64),
    selection:{basis:'7'.repeat(64),sheetId:'old',holderId:accessRock.id,members:[{id:'saved-panel',pinned:1,head:1}]},
    lines,frames:[{clean:pair[0].sha256,original:pair[1].sha256,size:[1,1],lines}]}]})
savedPanel.media=pair.map(({sha256})=>({id:'guide-frame:'+sha256,kind:'PHOTO',status:'READY',provider:'CATALOG',sha256}))
api['/api/v1/explorer/offline-manifest'].items.push(savedPanel)
savedPlaces.push(segmentItem(snapshot({},[accessSector,accessRock],{}),sha256))
const savedPlate=snapshot({id:'saved-plate',name:'Saved illustration'},[accessSector,accessRock],{})
const originals=['plate','documentary'].map(tag=>{
  const body=Buffer.concat([image,Buffer.from(tag)])
  return {body,sha256:createHash('sha256').update(body).digest('hex')}
})
savedPlate.view.record.printedLabel='B7'
savedPlate.media=savedPlate.view.media=originals.map(({sha256},i)=>({
  id:(i?'guide-photo:':'guide-plate:')+sha256,sha256,kind:'PHOTO',status:'READY',provider:'CATALOG',
  ...(i?{documentaryPhoto:{sourceId:'archive'},attribution:'Documentary witness'}:{problemIds:[savedPlate.id]})}))
api['/api/v1/explorer/offline-manifest'].items.push(savedPlate)
const cleaned='c'.repeat(64),original='d'.repeat(64)
const background={id:'bg',kind:'PHOTO',provider:'CATALOG',status:'READY',sha256:cleaned,
  preparation:{owner:'ROCKINGEST',schemaVersion:1,recipe:'topo-cleanup-v1',verificationId:'checked',outputSha256:cleaned,originalSha256:original,outcome:'CLEANED'}}
const topo=(hash,photoSha256)=>({id:'drawing',kind:'TOPO',status:'READY',revisionId:'current',sha256:hash,
  preparation:photoSha256===cleaned?background.preparation:{...background.preparation,outputSha256:original,outcome:'ALREADY_CLEAN'},
  publication:{preparationEvidenceId:'checked',originalSha256:original,revisionId:'current',imageSha256:hash,photoSha256,routes:[{climbId:'child',number:1,color:'red'},{climbId:'partner',number:2,color:'red'}]}})
const boulder={...item,id:'stone',kind:'BOULDER',name:'Stone',media:[topo(sha256,original),background],
  view:{ancestors:[],access:[],counts:{climbs:2,problems:2,routes:0},credits:[],
    children:[{id:'child',name:'Linked climb',kind:'PROBLEM'},{id:'partner',name:'Left',kind:'PROBLEM'}],
    media:[{id:'bg',sha256:cleaned,problemIds:['child','partner']}]}}
const child={...item,id:'child',parentId:'stone',name:'Linked climb',media:[topo(sheetHash,cleaned),background]}
const second={...item,id:'route-two',name:'Granite Corner'}
const edition={id:'edition',state:'QUEUED',createdAt:'2026-03-04',progress:0,error:null,manifest:null}
const unlocated={...item,id:'no-position',name:'Unlocated Boulder',kind:'BOULDER',hasProblems:true,geometry:null,extent:null,media:[],revision:2}
let created=false,guideRequests=0,manifests=0
let tile, saves=0
// Hold the install's bare shell fetch through Guidebooks even on a fast
// machine. FIELD starts directly in Library with a normal install.
const shell=Promise.withResolvers()
let shellPending=false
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
  if(path==='/api/v1/explorer/detail'&&req.url.includes('id=large-area'))return reply({...item,id:'large-area'})
  if(path==='/api/v1/explorer/offline-manifest'&&req.url.includes('within=large-area')){
    res.statusCode=413
    return reply({code:'scope_too_large'})
  }
  // A stale detail must not override the withdrawal in the refreshed manifest.
  if(path==='/api/v1/explorer/detail'&&req.url.includes('id=no-position'))
    return reply({...unlocated,revision:1,geometry:item.geometry})
  if(path==='/api/v1/explorer/offline-manifest'&&req.url.includes('within=no-position'))
    return reply({items:[unlocated],revision:'unlocated-revision'})
  if(path==='/api/v1/explorer/offline-manifest')manifests++
  if(path==='/api/v1/explorer/detail'){
    const id=new URL(req.url,'http://127.0.0.1').searchParams.get('id')
    const place=onlinePlaces.find(row=>row.id===id)
    if(place)return reply(place)
  }
  if(path==='/api/v1/explorer/detail'&&req.url.includes('id=child'))return reply(child)
  if(path==='/api/v1/explorer/detail'&&req.url.includes('id=stone'))return reply(boulder)
  if(path==='/api/v1/explorer/items'&&req.url.includes('parent=stone'))
    return reply({items:[child,{...child,id:'partner',name:'Left',description:'Exit left at the lip.'}],total:2})
  if(path==='/api/v1/explorer/items'&&req.url.includes('q=Stone'))return reply({items:[boulder]})
  if(path==='/api/v1/explorer/items'&&new URL(req.url,'http://127.0.0.1').searchParams.get('q')===sharedPark.name)
    return reply({...api[path],items:[sharedPark]})
  if(path==='/api/v1/explorer/media/'+mapDigest)return reply(mapImage,'image/png')
  if(path==='/api/v1/explorer/media/'+sheetHash)return reply(sheet,'image/png')
  for(const entry of [...pair,...scans,...originals,...crops])if(path==='/api/v1/explorer/media/'+entry.sha256)return reply(entry.body,'image/png')
  if(api[path])return reply(api[path])
  if(path.endsWith('/devices/enroll')){
    let body=''
    for await(const chunk of req)body+=chunk
    return reply(permit(JSON.parse(body).deviceId,path.includes("/rockdev/")))
  }
  if(path.endsWith('/status'))return reply({revoked:false})
  if(path.startsWith('/api/v1/explorer/tiles/')){tile=path;res.statusCode=204;return res.end()}
  if(path==='/api/v1/explorer/media/'+sha256&&req.url.endsWith('?tone=photo-v1')){
    res.setHeader('x-source-sha256',sha256)
    res.setHeader('x-content-sha256',createHash('sha256').update(adjusted).digest('hex'))
    res.setHeader('x-photo-tone','photo-v1')
    return reply(adjusted,'image/png')
  }
  if(path==='/api/v1/explorer/media/'+sha256)return reply(image,'image/png')
  if(path.startsWith('/api/v1/logbook/entries/')&&req.method==='PUT'){saves++;return reply({id:path.split('/').pop(),version:1})}
  if(/^\/map-assets\/fonts\/Noto%20Sans%20(Regular|Italic)\/\d+-\d+\.pbf$/.test(path)){
    return reply(await readFile(join('dist',decodeURIComponent(path))),'application/octet-stream')
  }
  if(path==='/'||/^\/(assets\/)?[a-zA-Z0-9._-]+$/.test(path)){
    if(!field&&req.url==='/'&&req.headers['sec-fetch-dest']==='empty'&&!shellPending){
      shellPending=true
      server.emit('shellPending')
      await shell.promise
    }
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
  await connectFixture(page)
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
    // clients.claim() can attach to the departing document and miss the
    // incoming one. An active registration alone does not imply control.
    if(!shellPending)await once(server,'shellPending',{signal:AbortSignal.timeout(7500)})
    assert(await page.evaluate(async()=>!navigator.serviceWorker.controller&&
      !!(await navigator.serviceWorker.getRegistration())?.installing),'Expected a pending first install')
    shell.resolve()
    await page.waitForFunction(()=>!!navigator.serviceWorker.controller)
    console.log('Passed first-install control before leaving Guidebooks')
  }
  const library=await page.goto(origin+'/?page=library&view=list&selected=route-one')
  if(!field)assert(library?.fromServiceWorker(),'Library navigation missed worker control')
  await page.waitForFunction(()=>!!navigator.serviceWorker.controller)
  await button('Silver Fern').first().click()
  await button('Unsave Silver Fern').waitFor()
  await button('Manage storage').click()
  await button('Remove').first().waitFor()
  assert.ok(tile)
  await setFixtureOffline(page,true)
  await page.goto(origin+'/?page=library&view=list')
  await button('Unsave Silver Fern').waitFor()
  await setFixtureOffline(page,false)
  await page.locator('[data-account-role=developer]').waitFor()
  // Fieldwork is retired for everyone: no such destination, online or offline.
  assert.equal(await page.getByRole('link',{name:'Fieldwork'}).count(),0)
  assert.equal(manifests,0,'A recent visit does not request a full area export')
  console.log('Passed automatic retention and offline library without manual download')
  if(field){
    // Surveys are retired. A link to them lands in Storage, where earlier surveys are kept, exported and recovered.
    await page.goto(origin+'/?page=surveys')
    await page.waitForFunction(()=>new URL(location.href).searchParams.get('page')==='offline')
    const earlier=page.locator('[data-earlier-surveys]')
    await earlier.getByText('No surveys on this device.').waitFor()
    assert.equal(await button('Start survey').count(),0)
    const uuid=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0'),photo='data:image/png;base64,'+image.toString('base64')
    const exported={contract:'rockdb.surveys-export.v1',exportedAt:'2026-12-01T10:00:00.000Z',photos:{[uuid(11)]:photo},surveys:[{id:uuid(1),name:'Trailhead',started:1764583200000,finished:1764586800000,
      points:[{longitude:-8.9,latitude:38.5,accuracy:5,at:1764583200000},{longitude:-8.8995,latitude:38.5004,accuracy:6,at:1764583260000}],
      observations:[{id:uuid(11),kind:'boulder',note:'Stay left',point:{longitude:-8.8996,latitude:38.5003,accuracy:4,at:1764583250000},photo:true}]}]}
    const posts=[];page.on('request',request=>{if(request.method()!=='GET')posts.push(request.url())})
    const chooser=earlier.getByLabel('Survey export file')
    // Something that is not an export is refused whole.
    await chooser.setInputFiles({name:'notes.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({surveys:[{name:'x'}]}))})
    await earlier.getByText('That file is not a survey export.').waitFor()
    await chooser.setInputFiles({name:'surveys.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(exported))})
    await earlier.getByText('1 recovered onto this device. 0 were already here and were left as they are.').waitFor()
    await earlier.getByRole('button',{name:'Trailhead'}).click()
    await earlier.getByText('Stay left',{exact:true}).waitFor()
    await earlier.locator('[data-observation] img').waitFor()
    // It is in the device's encrypted storage: still there after a reload, opened straight from its link.
    await page.reload()
    await earlier.getByText('Stay left',{exact:true}).waitFor()
    const download=page.waitForEvent('download')
    await button('GeoJSON').click()
    const file=await download
    const data=JSON.parse(await readFile(await file.path(),'utf8'))
    assert.equal(data.features[1].properties.note,'Stay left')
    const track=page.waitForEvent('download')
    await button('Track as GPX').click()
    assert.match(await readFile(await (await track).path(),'utf8'),/<trkpt lat="38.5" lon="-8.9">/)
    await button('All surveys').click()
    const whole=page.waitForEvent('download')
    await button('Export all with photographs').click()
    const again=JSON.parse(await readFile(await (await whole).path(),'utf8'))
    assert.deepEqual(again.surveys,exported.surveys);assert.deepEqual(again.photos,exported.photos)
    // Recovering the same file twice changes nothing.
    await chooser.setInputFiles({name:'surveys.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(again))})
    await earlier.getByText('0 recovered onto this device. 1 were already here and were left as they are.').waitFor()
    assert.equal(await earlier.getByRole('button',{name:'Trailhead'}).count(),1)
    // None of it left the device.
    assert.deepEqual(posts.filter(url=>!/\/platform-api\//.test(url)),[])
    console.log('Passed earlier surveys: recovery, reload, GeoJSON, GPX, full export, nothing sent')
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
  await setFixtureOffline(page,true)
  const reload=await page.reload()
  assert(reload?.fromServiceWorker(),'Expected the disconnected reload from the saved shell')
  assert(await page.evaluate(()=>!!navigator.serviceWorker.controller),'Disconnected document lost worker control')
  await button('Remove').first().waitFor()
  const flags=await page.evaluate(async()=> (await document.fonts.load('28px "Twemoji Country Flags"','🇵🇹🇪🇸')).map(f=>f.status))
  assert.deepEqual(flags,['loaded'])
  assert.equal(await page.locator('[data-account-role]').getAttribute('data-account-role'),field?'developer':'climber')
  const statuses=await page.evaluate(async paths=>Promise.all(paths.map(async path=>{
    const result=await fetch(path)
    return [result.status,(await result.arrayBuffer()).byteLength]
  })),[tile,'/api/v1/explorer/media/'+sha256,'/api/v1/explorer/media/'+'0'.repeat(64)])
  assert.deepEqual(statuses.slice(0,2),[[204,0],[200,image.length]])
  assert.equal(statuses[2][0],404)
  assert.deepEqual(await page.evaluate(async hash=>Promise.all(['?tone=photo-v1','?tone=unknown',''].map(async suffix=>
    (await (await fetch('/api/v1/explorer/media/'+hash+suffix)).arrayBuffer()).byteLength)),sha256),
    [adjusted.length,image.length,image.length])
  await page.goto(origin+'/?view=list&kind=BOULDER&hideEmptyBoulders='+field)
  const list=page.locator('.rx-results')
  await list.getByText('Outão',{exact:true}).waitFor()
  assert.equal(await list.getByText('Empty rock',{exact:true}).count(),Number(field))
  console.log('Passed offline boulder visibility with field access',field)
  await page.goto(origin+'/?view=list&selected=saved-child')
  await page.locator('.rx-detail').getByText('Saved scope practice',{exact:false}).first().waitFor()
  await page.locator('.rx-detail').getByText('Low tide only',{exact:false}).first().waitFor()
  const saved=await page.locator('.rx-detail').innerText()
  for(const token of ['Saved area','Saved permission','Area practice','Mandatory','Area advice','Advisory','Archived guide','2030-10-10'])
    assert(saved.includes(token),token)
  assert(!saved.includes('Stale agency'))
  assert(saved.includes('Fixture agency')&&saved.includes('2026-02-20')&&saved.includes('No verified notice source'))
  assert.equal(await page.locator('.rx-detail').getByRole('link',{name:'Article 7'}).getAttribute('href'),
    'https://public.example/notice')
  assert(!saved.includes('Not a general restriction'))
  assert.match(saved,/Saved navigation withheld/)
  for(const token of ['Road agency','2026-03-01','Arrival office','2026-03-03'])assert(saved.includes(token))
  for(const [name,path] of [['Road order','road'],['Access update','arrival']])
    assert.equal(await page.locator('.rx-detail').getByRole('link',{name,exact:true}).getAttribute('href'),
      'https://public.example/'+path)
  assert.doesNotMatch(saved,/Old entrance via a restricted road/)
  const savedViewport=page.viewportSize()
  for(const width of [390,1440]){
    await page.setViewportSize({width,height:900})
    await checkAccessDates(page.locator('.rx-detail'),true,'Saved area','Archived guide')
  }
  await page.setViewportSize(savedViewport)
  await page.locator('.rx-detail .rx-excerpt summary').click()
  assert.match(await page.locator('.rx-detail').innerText(),/Old entrance via a restricted road/)
  console.log('Passed offline held excerpt without parent',field)
  const branch=page.locator('.rx-detail')
  for(const width of [390,1440]){
    await page.setViewportSize({width,height:900})
    await page.goto(origin+'/?view=list&selected=district')
    await branch.getByText('District text notice',{exact:false}).first().waitFor()
    const current=await branch.innerText()
    assert.match(current,/District facts/)
    assert.match(current,/Current district note/)
    assert.doesNotMatch(current,/Earlier district route/)
    const disclosure=branch.locator('.rx-reference')
    await disclosure.locator('summary').click()
    assert.equal(await disclosure.locator('p').textContent(),areaText)
    assert.doesNotMatch(await branch.locator('.rx-there').innerText(),/Earlier district route/)
    await page.goto(origin+'/?view=list&selected=district-child')
    await branch.locator('.rx-there').getByText('Current district note',{exact:false}).first().waitFor()
    assert.doesNotMatch(await branch.innerText(),/Earlier district route|District text notice|Limited passage notice/)
    console.log('Passed offline AREA current, disclosure and inherited fallback',width,field)
  }
  await page.setViewportSize(savedViewport)
  await page.goto(origin+'/?view=list&selected=branch')
  await branch.getByText('Other arrival uncertain',{exact:false}).filter({visible:true}).first().waitFor()
  assert.match(await branch.innerText(),/Limited passage notice/)
  assert.equal(await branch.getByRole('link',{name:'Notice 9'}).getAttribute('href'),'https://public.example/passage')
  assert.match(await branch.innerText(),/Other facts/)
  assert.doesNotMatch(await branch.innerText(),/Earlier instructions|Continuation|Earlier district route|District text notice/)
  await branch.locator('.rx-reference summary').click()
  assert((await branch.innerText()).includes(originalText))
  await page.goto(origin+'/?view=list&selected=district-lot')
  await branch.getByText('Area parking · no confirmed climbing destination',{exact:true}).waitFor()
  assert.doesNotMatch(await branch.innerText(),/Earlier district route|District text notice/)
  await branch.getByText('Independent arrival uncertain',{exact:true}).waitFor()
  assert.doesNotMatch(await branch.innerText(),/Limited passage notice|Earlier instructions|Continuation|Saved passage issuer|Notice 9/)
  console.log('Passed offline scoped passages',field)
  for(const width of [390,1280]){
    await page.setViewportSize({width,height:920})
    await page.goto(origin+'/?view=list&selected='+localParking.id)
    const detail=page.locator('.rx-detail')
    await detail.locator('h2').filter({hasText:localParking.name}).waitFor()
    const retry=detail.getByRole('button',{name:'Retry access check'})
    for(const again of [false,true]){
      if(again)await retry.click()
      await retry.waitFor()
      const text=await detail.innerText()
      assert.match(text,/Some access notices could not be checked/)
      assert.match(text,/Area · Local area · Directions withheld/)
      for(const rule of [...localRules,localHold])assert.equal(text.split(rule.text).length,2,rule.id)
      assert.match(text,/Guide text · Reference only/)
      assert.match(text,/Nearby sector[\s\S]*No approach recorded from here/)
      assert.doesNotMatch(text,/Earlier instructions|Written directions|Mapped approach/)
    }
    await page.goto(origin+'/?view=list&selected='+otherParking.id)
    await detail.locator('h2').filter({hasText:otherParking.name}).waitFor()
    await detail.getByText('Some access notices could not be checked.',{exact:true}).waitFor()
    assert.match(await detail.innerText(),/Area · Local area · Directions withheld/)
    assert.equal(await retry.count(),0)
  }
  await page.setViewportSize(savedViewport)
  console.log('Passed saved area navigation notice with unavailable destination',field)
  console.log('Passed saved area practices without parent detail',field)
  console.log('Passed offline inherited formation access',field)
  await page.goto(origin+'/?view=list&kind=PATH_SEGMENT')
  const savedRow=page.locator('.rx-results .rx-row').filter({hasText:'Saved path'})
  await savedRow.getByText(/Estimated line.*Horizontal uncertainty 12 m/).waitFor()
  await page.goto(origin+'/?view=list&show=tree&within=saved-line&q=Saved+path')
  await savedRow.click()
  await page.getByText('Mapped path segment',{exact:true}).waitFor()
  await branch.getByText(/Path closed/).first().waitFor()
  assert.doesNotMatch(await branch.innerText(),/Unlocated|Getting there|Turn left|Turn right/)
  await branch.locator('.rx-reference summary').click()
  assert.match(await branch.innerText(),/Historical path evidence/)
  await branch.getByRole('button',{name:'Show on map'}).click()
  await page.locator('.rx-map .rx-path-end').nth(1).waitFor()
  assert.equal(await page.evaluate(()=>navigator.onLine),false)
  assert.equal(await page.locator('.rx-map .rx-path-end').count(),2)
  console.log('Passed offline path segment',field)
  await page.goto(origin+'/?view=list&selected=saved-arrival')
  await page.getByText('Area parking · no confirmed climbing destination',{exact:true}).waitFor()
  assert.equal(await page.getByText('Related climbing',{exact:true}).count(),0)
  console.log('Passed offline unlinked arrival',field)
  await page.goto(origin+'/?view=list&selected=pitch-wall')
  const pitchRows=page.locator('.rx-detail .rx-row').filter({hasText:'Pitch'})
  await pitchRows.filter({hasText:'Saved ascent'}).first().waitFor()
  assert.equal(await pitchRows.count(),2)
  assert.equal(await pitchRows.filter({hasText:'Saved ascent'}).count(),1)
  assert.equal(await pitchRows.first().locator('.rx-entry > strong').innerText(),'L1')
  assert.equal((await pitchRows.last().innerText()).includes('not-saved'),false)
  await page.goto(origin+'/?view=list&selected=p2')
  await page.locator('.rx-detail h2').first().waitFor()
  assert.equal(await page.locator('.rx-detail .rx-pitch-owner').count(),0)
  await page.goto(origin+'/?view=list&selected=p1')
  await page.locator('.rx-detail .rx-pitch-owner').filter({hasText:'Saved ascent'}).click()
  const sequence=page.locator('.rx-detail ol').filter({hasText:'Source grades · unconfirmed'}).first()
  await sequence.waitFor()
  assert.match(await sequence.innerText(),/IV\+\? Table · 2011/)
  assert.match(await sequence.innerText(),/Pitch unavailable/)
  assert.doesNotMatch(await sequence.innerText(),/Grade unknown/)
  const heading=page.locator('.rx-detail > div > .rx-route-facts').first()
  assert.match(await heading.innerText(),/Deep-water solo/)
  assert.match(await heading.innerText(),/Variant A · French 6b/)
  assert.equal(await page.locator('.rx-detail h2 .rx-grade').count(),0)
  console.log('Passed offline source-only pitch',field)
  console.log('Passed offline pitch scope',field)
  await page.goto(origin+'/?view=list&selected=saved-variant')
  const alternateTitle=page.locator('.rx-detail h2').filter({hasText:'Saved alternate'}).first()
  await alternateTitle.waitFor()
  assert.match(await alternateTitle.innerText(),/6\s+Saved alternate/)
  assert.equal(await alternateTitle.locator('.rx-grade').count(),0)
  await page.locator('.rx-detail').getByText('Project',{exact:true}).first().waitFor()
  await page.locator('.rx-detail').getByText('Proj. (7?)',{exact:false}).first().waitFor()
  await page.locator('.rx-detail .rx-pitch-owner').filter({hasText:'Variant of · 7 · Saved main'}).click()
  await page.locator('.rx-detail .rx-pitch-owner').filter({hasText:'Variant · 6 · Saved alternate'}).click()
  await alternateTitle.waitFor()
  console.log('Passed offline project variant round trip',field)
  const parkingViewport=page.viewportSize()
  async function checkRelated(offline){
    for(const width of [390,1280]){
      await page.setViewportSize({width,height:width===390?844:900})
      for(const target of [outside,accessSector]){
        await page.goto(origin+'/?view=list&search=1')
        assert.equal(await page.evaluate(()=>!navigator.onLine),offline)
        const search=page.locator('.rx-search input')
        await search.fill(sharedPark.name)
        await search.press('Enter')
        await page.waitForFunction(name=>new URL(location.href).searchParams.get('q')===name,sharedPark.name)
        await page.locator('.rx-results button.rx-row').filter({hasText:sharedPark.name}).click()
        const detail=page.locator('.rx-detail')
        const row=detail.locator('.rx-parking button.rx-row').filter({hasText:target.name})
        await row.scrollIntoViewIfNeeded()
        assert.equal(new URL(page.url()).searchParams.get('selected'),sharedPark.id)
        assert.equal(await row.evaluate(b=>b.scrollWidth<=b.clientWidth+1),true)
        if(offline&&target===outside){
          assert(await row.isDisabled())
          assert.match(await row.innerText(),/Details unavailable offline/)
          assert.equal(await row.locator('.rx-next').count(),0)
          const before=page.url(),box=await row.boundingBox()
          const point={x:box.x+box.width/2,y:box.y+box.height/2}
          assert(await row.evaluate((button,{x,y})=>button.contains(document.elementFromPoint(x,y)),point))
          await page.mouse.click(point.x,point.y)
          assert.equal(page.url(),before)
          assert.match(await detail.innerText(),/Shared parking[\s\S]*Parking restriction fixture[\s\S]*Other sector[\s\S]*No approach recorded from here/)
        }else{
          assert(await row.isEnabled())
          assert.doesNotMatch(await row.innerText(),/unavailable offline/)
          await row.click()
          await detail.locator('h2').filter({hasText:target.name}).waitFor()
          await detail.getByText(offline?'Saved scope practice':'Online detail for '+target.name,{exact:false}).first().waitFor()
          assert.equal(new URL(page.url()).searchParams.get('selected'),target.id)
        }
      }
    }
    await page.setViewportSize(parkingViewport)
    console.log('Passed related place clicks', {offline,field})
  }
  await checkRelated(true)
  for(const width of [412,1440]){
    await page.setViewportSize({width,height:920})
    const detail=page.locator('.rx-detail')
    await checkWalkOrigins(detail,async id=>{
      await page.goto(origin+'/?view=list&selected='+id)
      await detail.locator('.rx-there').first().waitFor()
      await detail.locator('.rx-there [role=status]').first().waitFor({state:'hidden'})
    },true)
    for(const [state,label,historicalStatus] of parkingCases){
      await page.goto(origin+'/?view=list&selected=park-'+state)
      const card=page.locator('.rx-detail .rx-parking')
      if(state==='partial'){
        // A signed gap supersedes the generic estimated-path label.
        await card.getByText('Reference only · Do not use for navigation').first().waitFor()
        assert(!(await card.innerText()).includes(label))
      }else await card.getByText(label,{exact:false}).first().waitFor()
      const parking=await page.locator('.rx-detail').innerText()
      assert.match(parking,/Related climbing[\s\S]*Sector fixture/)
      assert.doesNotMatch(parking,/Where you can go|Other parking walk/)
      if(state!=='open')assert.doesNotMatch(parking,/Mapped approach|Preferred|Written directions|Turn-by-turn/)
      const restricted=historicalStatus||state==='unknown'||state==='withheld'
      if(restricted){
        assert.match(parking,/Do not start a walk here/)
        assert(parking.includes(label+' · Reference only'),parking)
      }
      if(restricted||['fixture','retired'].includes(state))assert.doesNotMatch(parking,/Saved connection/)
      if(state==='partial')assert.match(parking,/Gap before destination/)
      if(state==='moved')assert.match(parking,/Saved connection/)
    }
  }
  await page.setViewportSize(parkingViewport)
  console.log('Passed offline parking association',field)
  await page.goto(origin+'/?view=list&selected=archived-map')
  await button('Original guide map').first().click()
  const archive=page.locator('.rx-lightbox:visible img')
  await archive.waitFor()
  assert.match(await archive.getAttribute('alt'),/Historical reference · Gallery 2 · Entry 5 · Original/)
  assert.match(await page.locator('.rx-map-caption:visible').innerText(),/Historical reference .*Archive fixture/)
  assert.equal(await archive.getAttribute('src'),'/api/v1/explorer/media/'+mapDigest)
  assert.equal(await page.evaluate(async hash=>(await fetch('/api/v1/explorer/media/'+hash)).status,mapDigest),200)
  await page.waitForFunction(()=>document.querySelector('.rx-lightbox img')?.naturalWidth===1)
  assert.equal(await page.locator('[data-ui=modal-title]').innerText(),'Original guide map · Archived map')
  console.log('Passed offline web map',field)
  const previousSize=page.viewportSize()
  for(const width of [390,1440]){
    await page.setViewportSize({width,height:850})
    await page.goto(origin+'/?view=list&selected=paired')
    await button('Original guide map').first().click()
    await checkCatalogueCrop(page,paired)
    await page.goto(origin+'/?view=list&selected=artwork')
    await page.locator('.rx-gallery:visible').getByText('Route diagram',{exact:true}).waitFor()
    await button('Original guide artwork').first().click()
    for(const [i,name] of ['Historical reference','Route diagram'].entries()){
      await page.locator('.rx-map-select select:visible').selectOption(String(i))
      await page.waitForFunction(hash=>document.querySelector('.rx-lightbox img[src$="'+hash+'"]')?.naturalWidth===1,artwork.media[i].sha256)
      assert.ok((await page.locator('.rx-map-caption:visible').innerText()).includes(name))
      const notice=await page.locator('.rx-media-dialog:visible p.rx-dim').innerText()
      assert.match(notice,i?/identifying climbing lines/:/Current access and safety are unverified/)
    }
    await page.goto(origin+'/?view=list&selected=map-groups')
    await button('Original guide map').first().click()
    await checkMapGroups(page,mapsWithSharedPage)
    await checkMapChooser(page,origin+'/')
  }
  await page.setViewportSize(previousSize)
  await page.goto(origin+'/?view=list&selected=spread')
  await button('Original guide map').first().click()
  const selector=page.locator('.rx-map-select select:visible')
  assert.equal(await selector.locator('option').count(),3)
  for(const [index,scan] of scans.slice(0,3).entries()){
    await selector.selectOption(String(index))
    await page.waitForFunction(hash=>document.querySelector('.rx-lightbox img[src$="'+hash+'"]')?.naturalWidth===1,scan.sha256)
    assert.equal(await page.evaluate(async hash=>{
      const bytes=await (await fetch('/api/v1/explorer/media/'+hash)).arrayBuffer()
      return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('')
    },scan.sha256),scan.sha256)
  }
  console.log('Passed offline signed spread with exact leaves',field)
  await page.goto(origin+'/?view=list&selected=saved-panel')
  const gallery=page.locator('.rx-gallery:visible').first()
  const dialog=page.getByRole('dialog')
  async function enlarged(figure,entry,text,overlay){
    const same='img[src$="'+entry.sha256+'"]'
    // Both originals are square. Ignore the empty space around contained pixels.
    const size=img=>img.evaluate(async el=>{
      await el.decode()
      return Math.min(el.clientWidth,el.clientHeight)
    })
    const before=await size(figure.locator(same))
    await figure.getByRole('button',{name:'Enlarge',exact:true}).click()
    const after=await size(dialog.locator('.rx-lightbox '+same))
    const header=dialog.locator('[data-ui=modal-title]')
    await header.getByText(text,{exact:true}).waitFor()
    if(originals.includes(entry)){
      assert.ok(after>before && before>0,JSON.stringify({before,after}))
      console.log('Passed disconnected fit',page.viewportSize().width,before,after)
    }
    if(!overlay)assert.equal(await dialog.locator('.rx-guide-overlay').count(),0)
    else await dialog.locator('.rx-guide-overlay g[data-selected=true]').waitFor()
    if(text==='Documentary photo')assert.equal(await header.innerText(),text)
    await dialog.getByRole('button',{name:'Close',exact:true}).click()
    await dialog.waitFor({state:'hidden'})
  }
  for(const [index,entry] of pair.entries()){
    if(index)await gallery.getByText('Original',{exact:true}).click()
    await page.waitForFunction(hash=>document.querySelector('.rx-gallery img[src$="'+hash+'"]')?.naturalWidth===1,entry.sha256)
    if(!index)await gallery.locator('.rx-guide-overlay g[data-selected=true]').waitFor()
    assert.equal(await gallery.locator('.rx-guide-overlay').count(),1-index)
    await enlarged(gallery,entry,'7 · Saved exposure',!index)
  }
  await gallery.getByText('Digital topo',{exact:true}).click()
  await gallery.locator('.rx-guide-overlay [data-label="7"]').waitFor()
  assert.equal(await gallery.locator('.rx-frame img').evaluate(i=>i.currentSrc),origin+'/api/v1/explorer/media/'+pair[0].sha256)
  console.log('Passed offline direct pair',field)
  const priorViewport=page.viewportSize()
  for(const size of [{width:390,height:844},{width:1440,height:900}]){
    await page.setViewportSize(size)
    await page.goto(origin+'/?view=list&selected=entry-pitch')
    await checkSegmentGallery(page,en=>en)
    assert(await page.locator('.rx-segments [data-binding=entry-route]').isDisabled())
    assert(await page.locator('.rx-segments [data-binding=entry-pitch]').isEnabled())
    await page.goto(origin+'/?view=list&selected=saved-plate')
    await enlarged(gallery,originals[0],'B7 · Saved illustration',false)
    await enlarged(page.locator('.rx-gallery:visible').filter({hasText:'Documentary witness'}),
      originals[1],'Documentary photo',false)
  }
  await page.setViewportSize(priorViewport)
  console.log('Passed offline enlarged original, pair, map and documentary',field)
  for(const width of [412,1440]){
    await page.setViewportSize({width,height:900})
    await page.goto(origin+'/?view=map&selected=trace-map')
    assert.equal(await page.evaluate(()=>navigator.onLine),false,'The walking trace must come from the saved guide')
    await checkTrace(page)
  }
  await page.setViewportSize(priorViewport)
  console.log('Passed saved reference line and outer gaps',field)
  await page.goto(origin+'/?view=list&selected=gap-fixture')
  await page.locator('.rx-detail').getByText('Gaps at both ends',{exact:false}).first().waitFor()
  const sections=page.locator('.rx-detail .rx-walk-sections')
  await sections.locator('li').first().filter({hasText:'Access unknown'}).waitFor()
  await sections.locator('li').nth(1).filter({hasText:'Section unavailable'}).waitFor()
  assert.match(await sections.innerText(),/Recorded line · 125 m · Documented/)
  assert.match(await sections.innerText(),/Shared section · Reversed order · Documented · Access unknown/)
  assert.match(await page.locator('.rx-detail').innerText(),/Gaps at both ends.*Closed.*19 m/)
  assert.doesNotMatch(await page.locator('.rx-detail').innerText(),/PARTIAL|GAP|CLOSED/)
  assert.match(await page.locator('.rx-detail').innerText(),/Gaps at both ends.*Closed.*Directions withheld/)
  assert.doesNotMatch(await page.locator('.rx-detail').innerText(),/Old walking instructions|Written directions|Turn-by-turn/)
  await page.locator('.rx-detail .rx-reference summary').click()
  assert.match(await page.locator('.rx-detail').innerText(),/Old walking instructions/)
  console.log('Passed offline partial walk',field)
  for(const width of [390,1440]){
    await page.setViewportSize({width,height:900})
    await page.goto(origin+'/?view=list&selected=partial-parent')
    const row=page.locator('.rx-detail .rx-walk-row').filter({hasText:'Recorded portion'})
    assert.match(await row.innerText(),/Gaps at both ends.*Directions withheld/)
    await row.click()
    await page.locator('.rx-detail').getByText('Keep this notice',{exact:true}).waitFor()
    const limits=page.locator('.rx-detail .rx-there .rx-connection-limits')
    await limits.waitFor()
    assert.match(await limits.innerText(),/Gaps at both ends.*Directions withheld/)
    const text=await page.locator('.rx-detail').innerText()
    assert.match(text,/Keep this notice/)
    assert.doesNotMatch(text,/Mapped approach|Preferred|Turn-by-turn|PARTIAL|GAP|WITHHELD/)
    await page.goto(origin+'/?view=list&selected=junction-fixture')
    await page.locator('.rx-detail').getByText('Starts at a network junction',{exact:false}).first().waitFor()
    const junctionText=await page.locator('.rx-detail').innerText()
    assert.match(junctionText,/Ends at a network junction.*Saved path.*Directions withheld/)
    assert.doesNotMatch(junctionText,/NETWORK_JUNCTION|Gaps at|Trailhead|Old walking instructions|Turn-by-turn|Preferred/)
  }
  await page.setViewportSize(priorViewport)
  console.log('Passed offline walk card and sparse journey',field)
  await page.goto(origin+'/?view=list&selected=park-fixture')
  await page.locator('.rx-detail').getByText('Related climbing',{exact:true}).waitFor()
  if(field){
    // Offline corrections start where the record is: its place in Explore, then Edit.
    await page.goto(origin+'/?view=list')
    await page.locator('.rx-results').getByText('Silver Fern',{exact:true}).first().click()
    await button('Edit').first().click()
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
  await setFixtureOffline(page,false)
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
    await page.locator('.rx-gallery img[src*="'+sheetHash+'"]').waitFor()
    await page.locator('.rx-detail').getByRole('button',{name:'Save',exact:true}).click()
    await button('Unsave Stone').waitFor()
    await button('Manage storage').click()
    await button('Remove').nth(1).waitFor()
    await setFixtureOffline(page,true)
    await page.reload()
    await button('Remove').nth(1).waitFor()
    assert.equal(await page.evaluate(async hash=>(await fetch('/api/v1/explorer/media/'+hash)).status,sheetHash),200)
    await page.goto(origin+'/?view=list&selected=stone')
    await page.locator('.rx-gallery').getByText('Exit left at the lip.').waitFor()
    console.log('Passed offline access to cleaned topo and sibling descriptions')
    await setFixtureOffline(page,false)
    await page.goto(origin+'/?page=offline&view=list&selected=large-area')
    await button('Save offline').click()
    await page.getByText('This download is too large.',{exact:false}).waitFor()
    await button('Change place').click()
    await page.goto(origin+'/?page=offline&view=list&selected=no-position')
    await button('Save offline').click()
    const savedRow=page.locator('.rock-row').filter({hasText:'Unlocated Boulder'}).filter({hasText:'No offline basemap'})
    await savedRow.first().waitFor()
    await setFixtureOffline(page,true)
    await page.reload()
    await savedRow.first().waitFor()
    await page.goto(origin+'/?view=list&selected=no-position')
    await page.locator('.rx-detail h2').filter({hasText:'Unlocated Boulder'}).waitFor()
    await page.locator('.rx-detail').getByText('Position unknown',{exact:true}).waitFor()
    console.log('Passed explicit unlocated save and disconnected selection')
    await setFixtureOffline(page,false)
  }
  // Both vaults are reconnected. Opening the outside target earlier could
  // retain it as a recent visit and invalidate the missing-detail check.
  await checkRelated(false)
  assert.deepEqual(problems,[])
  console.log('Passed encrypted save, offline reload, photo, tile, coverage limit, reconnect and queue replay')
}catch(error){
  if(page)console.error((await page.locator('body').innerText()).slice(0,400))
  throw error
}finally{shell.resolve();await browser?.close();server.closeAllConnections();server.close()}
