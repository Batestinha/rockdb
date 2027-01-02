// Parking first: the access journeys a climber takes, on the built application with synthetic records.
import {createHash} from 'node:crypto'
import {openBrowser,closeBrowser} from './chromium.mjs'
import {readFile} from 'node:fs/promises'
import assert from 'node:assert/strict'
import {traceFixture,checkTrace} from './walk-trace.mjs'
const formationOnly=process.env.FORMATION_ONLY==='1'
const historyOnly=process.env.HISTORY_ONLY==='1'
const pixel=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')
import {join} from 'node:path'
import {dateRules,checkAccessDates} from './access-dates.mjs'
import {walkOrigins,checkWalkOrigins} from './walk-origins.mjs'

const site='https://rockdb.invalid/'
const browser=await openBrowser()
const line=n=>({type:'LineString',coordinates:[[-9.49,38.77],[-9.48,38.77+n/1000]]})
const spatial={point:null,footprint:null,precision:'UNKNOWN',horizontalUncertaintyMetres:null,evidenceIds:[]}
const metrics=(metres,seconds)=>({schemaVersion:1,distanceMetres:metres,toblerSeconds:seconds,steepnessStars:1,safetyStars:3,
  elevation:{status:'COMPLETE',ascentMetres:42.4,descentMetres:95.2}})
const base={visibility:"PUBLIC",revision:1,description:'',characteristics:[],spatial,sectorIds:[],sectorId:null,parkingId:null}
const parkings=[{...base,id:'p1',kind:'PARKING',name:'Parking Espinhaço',sectorIds:['ridge','bay']},{...base,id:'p2',kind:'PARKING',name:'Parking Pirolita',sectorIds:['ridge']}]
const walks=[{...base,id:'w1',kind:'APPROACH',name:'Approach',sectorId:'ridge',parkingId:'p1',description:'Follow the flat path.'},
  {...base,id:'w2',segmentIds:['path'],kind:'APPROACH',name:'Acesso Força na Verga',sectorId:'ridge',parkingId:'p1',approachMetrics:metrics(1061.477,1500),approachPreference:{preferred:true,basis:'TERRAIN'}},
  {...base,id:'w3',segmentIds:['partial'],kind:'APPROACH',name:'Acesso Baieta C',sectorId:'ridge',parkingId:'p2',approachMetrics:metrics(420,360)},
  {...base,id:'w4',segmentIds:[],sourceAccess:{minutes:1,metres:null,lineOrigin:null},kind:'APPROACH',name:'Approach',sectorId:'ridge',parkingId:null,description:'1 minute from the parking.'},
  {...base,id:'w5',kind:'APPROACH',name:'Approach',sectorId:'bay',parkingId:'p1'}]
const ridge={id:'ridge',kind:'SECTOR',name:'Espinhaço'},bay={id:'bay',kind:'SECTOR',name:'Baía'},area={id:'area',kind:'AREA',name:'Forte do Espinhaço'}
const falcon='Restrições de escalada devido à nidificação de aves, nomeadamente do Falcão-peregrino.'
const notice=[{placeId:'ridge',placeKind:'SECTOR',placeName:'Espinhaço',text:falcon}]
const make=(record,ancestors,access,extra={},view={})=>({...record,parentId:ancestors.at(-1)?.id??null,revision:1,source:'ROCKEXPLORER',sourceId:record.id,subjectId:record.id,context:false,rootIds:[],provenance:{owner:'ROCKEXPLORER'},lifecycle:'DEVELOPMENT_ADVANCED',updatedAt:'2026-12-24T00:00:00Z',media:[],geometry:null,extent:null,description:'',
  path:[...ancestors,{id:record.id,kind:record.kind,name:record.name}],hasChildren:false,...extra,details:{...extra.details},
  view:{record:{...base,...record},children:[],access,ancestors,walks:Object.fromEntries(access.flatMap(a=>a.id==='w2'?[[a.id,mappedWalk]]:a.id==='w3'?[[a.id,partial]]:[])),counts:{climbs:0,problems:0,routes:0,pitches:0},credits:[],...view}})
const ridgeAccess=[walks[0],parkings[1],walks[3],parkings[0],walks[2],walks[1]]
const mappedWalk={legs:[{instruction:'FOLLOW',metres:1061}]}
const partial={legs:[{instruction:'UNVERIFIED',metres:420}]}
const older={...area,id:'older'}
const records={
  older:make({...older,visibility:undefined},[],[],{description:'Access: Unverified area path.'}),
  bay:make(bay,[area],[]),
  written:make({id:'written',kind:'SECTOR',name:'Written only'},[area],[],{description:'Access: Along the stream.'}),
  cliff:make({id:'cliff',kind:'CLIFF',name:'Força na Verga'},[area,ridge],ridgeAccess,{description:'A fine wall.\n\nAccess: Cross the stream.',details:{accessNotices:notice}}),
  ridge:make(ridge,[area],ridgeAccess,{description:'Main wall.\n\nAccess: Park by the last houses.\n\nAccess: '+falcon,details:{accessNotices:notice}}),
  // A place saved before the owner sent notices and sector names.
  saved:make({id:'ridge',kind:'SECTOR',name:'Espinhaço'},[area],ridgeAccess,{description:'Main wall.\n\nAccess: '+falcon}),
  area:make(area,[],[...parkings,...walks],{description:'Access: Unverified area path.',details:{accessPlaces:[ridge,bay]}}),
  empty:make({id:'empty',kind:'SECTOR',name:'Quiet'},[older],[]),
  p1:make(parkings[0],[],[walks[0],walks[1],walks[4]],{geometry:{type:'Point',coordinates:[-9.49,38.77]},details:{accessPlaces:[ridge,bay],accessNotices:notice}}),
  w2:make(walks[1],[area],[parkings[0]],{geometry:line(1),details:{approximate:true,distanceMetres:1061.477,sectorName:'Espinhaço',parkingName:'Parking Espinhaço',accessPlaces:[ridge],
    characteristics:[{key:'APPROACH_DISTANCE',value:{distanceMetres:1061.477,stars:2}},{key:'APPROACH_STEEPNESS',value:{stars:1}},{key:'APPROACH_SAFETY',value:{stars:3}}]}},
    {located:false,walks:{w2:{legs:[['FOLLOW',554],['LEFT',299],['LEFT',11],['LEFT',17],['RIGHT',180]].map(([instruction,metres])=>({instruction,metres}))}}}),
  w4:make(walks[3],[area],[],{description:'1 minute from the parking.',details:{sectorName:'Espinhaço',accessPlaces:[ridge]}},{located:false})
}
// Direct visits must resolve the public parent, even without browsing a sector.
const a={id:'a',kind:'AREA',name:'Highland'},s={id:'s',kind:'SECTOR',name:'Terrace'}
const practice={kind:'SITE_PRACTICE',id:'conserve',text:'Conservation notice',mandatory:true,validUntil:'2032-01-15'}
const warning={kind:'SITE_PRACTICE',id:'rockingest:environment:fixture:LOW_TIDE_ONLY',sourceId:'fixture',
  text:'Recorded constraint',sourceDate:'Edition 1',evidenceIds:['a'.repeat(64),'b'.repeat(64)]}
const scoped=(record,parents,accessRules,details={})=>make(record,parents,[],{details:{information:{accessRules},...details}},
  {counts:{climbs:1,problems:1,routes:0,pitches:0},record:{...base,...record,visibility:'PUBLIC',sources:[{sourceId:'fixture',guide:'Fixture guide'}]}})
records.a=scoped(a,[],[practice,{kind:'PERMISSION',text:'Permit notice',mandatory:true}])
records.s=scoped(s,[a],[{...practice,id:'advice',text:'Local advice',mandatory:false}])
records.dates=scoped({id:'dates',kind:'AREA',name:'Date fixture'},[],dateRules)
const district={id:'district',name:'District',kind:'AREA'}
const branch={id:'branch',name:'First branch',kind:'SECTOR'}
const originalText='Rock note\n\nAccess: First lane\n\nContinue from the old sign.\n\nAccess: Seasonal restrictions on first lane\n\nAccess: Second lane uncertain'
const passageRule={kind:'SITE_PRACTICE',text:'First arrival historical',sourceId:'fixture',
  evidenceIds:['c'.repeat(64),'d'.repeat(64)],
  id:'rockingest:passages:v1:district:branch:1:'+createHash('sha256').update(originalText).digest('hex')+':1,2,3'}
const passageCredit={recordId:district.id,ruleId:passageRule.id,authority:'Passage issuer',reference:'Notice 9',
  url:'https://public.example/passage',observed:'2026-03-01',evidenceSha256:'b'.repeat(64),
  ruleSha256:createHash('sha256').update(JSON.stringify(passageRule,Object.keys(passageRule).sort())).digest('hex')}
records.district=scoped(district,[],[practice,passageRule],{noticeCitations:[passageCredit]})
records.branch=make(branch,[district],[],{description:originalText,details:{accessNotices:[
  {placeId:district.id,placeKind:district.kind,placeName:district.name,text:passageRule.text,rule:passageRule,
    citation:{...passageCredit,authority:'Superseded issuer',url:'https://public.example/old'}},
  {placeId:branch.id,placeKind:branch.kind,placeName:branch.name,text:'Seasonal restrictions on first lane'}]}})
records.branchSibling=make({...branch,id:'branchSibling'},[district],[],{description:originalText})
records.inheritor=scoped({id:'inheritor',kind:'BOULDER',name:'Child'},[district,branch],[])
// Add the area decision alongside the existing child rule and its evidence.
const areaText='District facts\n\nAccess: Current district note\n\nAccess: Earlier district route\n\nEarlier continuation\n\nAccess: Earlier district restrictions'
const areaRule={...passageRule,text:'District text notice',
  id:'rockingest:passages:v1:district:district:1:'+createHash('sha256').update(areaText).digest('hex')+':2,3,4'}
records.district.details.information.accessRules.push(areaRule)
records.district.details.accessNotices=[
  {placeId:district.id,placeName:district.name,text:'Earlier district restrictions'}]
records.district.description=areaText
records.district.view.children=[branch]
records.district.view.access=[{...walks[3],id:'districtWalk',sectorId:branch.id,description:'Independent current approach'}]
records.fallback=make({...branch,id:'fallback',name:'Fallback'},[district],[])
const staleArea={...district,id:'staleDistrict'}
records.staleDistrict=scoped(staleArea,[],[{...areaRule,
  id:areaRule.id.replace(':district:district:',':staleDistrict:staleDistrict:')}])
records.staleDistrict.description=areaText+'!'
const reserved={kind:'SITE_PRACTICE',sourceId:'fixture',id:'rockingest:withheld',text:'Navigation suspended'}
const local={...practice,id:'recommended',text:'Separate advisory',mandatory:false}
const permit={kind:'PERMISSION',id:'permit',text:'Documented permission',mandatory:true}
const conservation={...practice,sourceId:'fixture',sourceDate:'Edition 3',reason:'Separate basis',validFrom:'2020-02-20'}
const high={id:'high',kind:'AREA',name:'High region'}
const lower={id:'lower',kind:'SECTOR',name:'Lower sector'}
const rules=[permit,conservation,local,reserved]
const credit={ruleId:conservation.id,recordId:high.id,authority:'Public fixture',reference:'Notice 4',
  observed:'2026-03-01',url:'https://public.example/page?entry_id=2',ruleSha256:createHash('sha256')
    .update(JSON.stringify(conservation,Object.keys(conservation).sort())).digest('hex'),evidenceSha256:'d'.repeat(64)}
const roadCredit={...credit,evidenceSha256:'c'.repeat(64),ruleId:reserved.id,reference:'Road order',url:'https://public.example/road',
  ruleSha256:createHash('sha256').update(JSON.stringify(reserved,Object.keys(reserved).sort())).digest('hex'),
  supporting:[{authority:'Arrival office',reference:'Access update',url:'https://public.example/arrival',observed:'2026-03-03'}]}
records.high=scoped(high,[],rules,{noticeCitations:[credit,roadCredit]})
records.lower=scoped(lower,[high],[reserved])
const observationUrls=Array.from({length:5},(_,i)=>'https://sources.example/'+('long-path-'.repeat(3))+i)
const observations=n=>['Rockingest observations',...observationUrls.slice(0,n).map((u,i)=>'2026-03-0'+(i+1)+' '+u)].join(' · ')
const original='a'.repeat(64)
const factualRule={id:'rockingest:advisory:'+original,kind:'SITE_PRACTICE',mandatory:false,sourceId:'fixture',
  text:'Factual fixture',sourceDate:'Edition 2',reason:observations(2),
  evidenceIds:[createHash('sha256').update(JSON.stringify([original,'facts'])).digest('hex'),original]}
records.facts=scoped({id:'facts',name:'Facts',kind:'SECTOR'},[high],[factualRule])
records.facts.view.record.sources[0].guide=observations(5)
records.testRoute=scoped({id:'testRoute',name:'Direct visit',kind:'ROUTE'},[high,lower],[],{
  accessNotices:[...rules.slice(0,3).map(rule=>({placeId:high.id,placeName:high.name,placeKind:high.kind,text:rule.text,rule})),
    {placeId:lower.id,placeName:lower.name,text:reserved.text}]})
// A saved record with only the native projection must still enforce the withholding.
records.high.view.record.information=records.high.details.information
delete records.high.details.information
const gated={id:'gated',kind:'SECTOR',name:'Linked sector'}
const gatedParking={...parkings[0],id:'gatedParking',sectorIds:['gated']}
const gatedWalk={...walks[1],id:'gatedWalk',sectorId:'gated',parkingId:gatedParking.id,description:'Old path text'}
const gatedAccess=[gatedParking,gatedWalk]
const inheritedText='Two old entrances. Follow the track to the bend. Check restrictions at the gate.'
const localText='Park beyond the barrier. Seasonal restrictions apply.'
const legacy=(place,text)=>({placeId:place.id,placeKind:place.kind,placeName:place.name,text,unverified:true})
records.high.description='Old free prose\n\nAccess: '+inheritedText
records.high.details.accessNotices=[legacy(high,inheritedText)]
records.high.details.accessPlaces=[gated]
records.high.view.access=gatedAccess
records.gated=make(gated,[high],gatedAccess,{description:'Old free prose\n\nAccess: Old itinerary'})
records.gated.description+='\n\nContinue past the gate.\n\nAccess: '+localText+'\n\nHistory: First edition note'
records.gated.details.accessNotices=[legacy(gated,localText),legacy(high,inheritedText)]
records.gatedWalkNotice=make({id:'gatedWalkNotice',kind:'SECTOR',name:'Old approach'},[high],
  [{...gatedWalk,description:'Access: '+localText}])
records.gatedParking=make(gatedParking,[],[gatedWalk],{description:'Old free prose',details:{accessPlaces:[gated]}})
records.gatedWalk=make(gatedWalk,[high],[gatedParking],{geometry:line(1),description:'Old free prose',details:{accessPlaces:[gated]}},
  {walks:{gatedWalk:mappedWalk}})
const directive={kind:'SITE_PRACTICE',id:'rockingest:directions',text:'Local statement text'}
records.narrow=scoped({...gated,id:'narrow'},[high],[directive])
records.locked=scoped({...gated,id:'locked'},[high],[directive,{id:'season',kind:'CLOSURE',text:'Seasonal notice',mandatory:true,recurrence:{start:'12-01',end:'02-15'}}])
records.mixed=make({...parkings[0],id:'mixed',sectorIds:['gated','ridge']},[],
  [{...gatedWalk,parkingId:'mixed'},{...walks[1],parkingId:'mixed',name:'Other sector walk'}],
  {details:{accessPlaces:[gated,ridge],accessNotices:[legacy(gated,localText),...notice]}})
records.testRoute.description='Access: Obsolete directions'
for(const id of ['s','a']){
  records[id].geometry={type:'Point',coordinates:[10,20]}
  Object.assign(records[id].details,{approximate:true,certainty:'APPROXIMATE',horizontalUncertaintyMetres:240})
}
for(const [id,kind] of [['face','CLIFF'],['block','BOULDER'],['sibling','BOULDER']]){
  const rock={id,name:'Physical '+id,kind}
  records[id]=scoped(rock,[a,s],id==='sibling'?[]:[warning])
  records[id+'-child']=scoped({id:id+'-child',name:'Example',kind:kind==='CLIFF'?'ROUTE':'PROBLEM'},[a,s,rock],[],
    {climb:{rockId:id,sectorId:s.id}})
}
// Identical prose on another rock is not an inherited condition.
records.sibling.description='Recorded constraint'
const sourceId='11111111-2222-4333-8444-555555555555'
for(const [id,role] of [['old','HISTORICAL_APPROACH'],['rough','APPROXIMATE_LOCATION'],['now','VERIFIED_NAVIGATION'],
    ['blocked','VERIFIED_NAVIGATION'],['raw',''],['cleared',null]]){
  const parent={id:'parent-'+id,kind:'BOULDER',name:'Physical parent'}
  records[parent.id]=scoped(parent,[a,s],id==='blocked'?[{kind:'SITE_PRACTICE',id:'rockingest:withheld',text:'Notice'}]:[])
  const evidenceIds=['a'.repeat(64),'b'.repeat(64),['rockingest','hint','v1',role,sourceId,sourceId,sourceId].join(':')]
  const locationHint=role===null?undefined:{description:'Same source words',evidenceIds:role?evidenceIds:['old']}
  const row=records[id]=scoped({id,kind:'PROBLEM',name:'Example'},[a,s,parent],[],
    {climb:{rockId:parent.id,sectorId:s.id,locationHint}})
  row.view.record.sources=[{sourceId,subjectId:sourceId,guide:'Test edition'}]
}
records.past=scoped({id:'past',name:'Historical example',kind:'ROUTE'},[a,s],[],
  {routeHistory:{status:'DESTROYED',reason:'Fixture reason',guide:'Fixture guide'},
    originals:[{book:'example',page:1,title:'Source figure',section:'Sector',raster:'f'.repeat(64)}]})
// Exact source photographs remain independent of a parent's linked plate.
const documentary={id:'guide-photo:'+'a'.repeat(64),sha256:'a'.repeat(64),provider:'CATALOG',kind:'PHOTO',
  status:'READY',attribution:'Documentary caption · Fixture',documentaryPhoto:{sourceId:'fixture'},problemIds:[]}
const plate={...documentary,id:'guide-plate:'+'b'.repeat(64),sha256:'b'.repeat(64),documentaryPhoto:undefined,
  attribution:'Marked plate',problemIds:['face-child']}
const unavailable='c'.repeat(64)
for(const id of ['shared','missing','unbound']){
  const row=records[id]=structuredClone(records.past)
  row.id=row.view.record.id=row.path.at(-1).id=id
  row.details.routeHistory.status='HISTORICAL'
  row.details.climb={sectorId:s.id,rockId:null}
  row.view.access=ridgeAccess
  if(id==='unbound')continue
  const sha256=id==='missing'?unavailable:plate.sha256
  row.media=row.view.media=[{...plate,sha256,id:'guide-plate:'+sha256,
    attribution:'Archive panel · Mark F1',problemIds:[id,'past']}]
}
for(const id of ['s','block-child','face-child']){
  const row=records[id]
  row.view.media=id==='face-child'?[documentary,plate]:[documentary]
  row.media=row.view.media.map(({documentaryPhoto,...raw})=>raw)
  row.details.documentaryPhotos=[documentary]
}
records.unlinked=make({id:'unlinked',kind:'PARKING',name:'Other parking'},[],[walks[1],walks[3]],{details:{accessPlaces:[ridge]}})
records.unlinked.view.access.push(...[{stage:'ARCHIVED'},{lifecycle:'ARCHIVED'},{obsolete:{reason:'retired'}},{sectorId:'bay'}]
  .map((state,i)=>({...walks[1],id:'retired'+i,parkingId:'unlinked',...state})))
records.outdated=make({...parkings[0],id:'outdated'},[area,ridge],[{...walks[1],parkingId:'outdated',sectorId:gated.id}],
  {details:{accessPlaces:[gated]}})
for(const status of ['UNKNOWN','WITHHELD']){
  const lot={...parkings[0],id:'lot-'+status,name:'Shared arrival',spatial:{evidenceIds:['rockingest:parking:v1','access:'+status]}}
  const linked={...walks[1],parkingId:lot.id,description:'Old path text'}
  records[lot.id]=make(lot,[],[linked],{details:{accessPlaces:[ridge,bay],
    accessNotices:[{placeId:lot.id,placeName:lot.name,placeKind:lot.kind,text:'Access · '+status}]}})
  records['sector-'+status]=make({...ridge,id:'sector-'+status},[area],
    [{...lot,sectorIds:['sector-'+status,bay.id]},{...linked,sectorId:'sector-'+status}])
  records['walk-'+status]=make({...linked,id:'walk-'+status},[area],[lot],
    {geometry:line(1),description:linked.description,details:{accessPlaces:[ridge]}},
    {walks:{['walk-'+status]:mappedWalk}})
}
records.uncertain=make({...parkings[0],id:'uncertain',spatial:{evidenceIds:['rockingest:walk:v1','access:UNKNOWN']}},[],
  [{...walks[1],parkingId:'uncertain',description:'Old path text'}],{details:{accessPlaces:[ridge]}})
records.orphan=make({...walks[1],id:'orphan'},[area],[parkings[1],{...parkings[0],stage:'ARCHIVED'}],
  {geometry:line(1),details:{accessPlaces:[bay,ridge]}},{walks:{orphan:mappedWalk}})
records.inherited=make({id:'inherited',kind:'CLIFF',name:'Inherited access'},[area,ridge],
  [parkings[0],{...walks[1],sectorId:bay.id}])
records.partial=make({...parkings[1],id:'partial'},[],[{...walks[2],parkingId:'partial'}],{details:{accessPlaces:[ridge]}})
for(const card of walkOrigins((row,parents,details)=>make(row,parents,[],{details})))records[card.id]=card
const target='88888888-0000-4000-8000-000000000001'
const gapWalk={...walks[1],id:'gap',name:'Shared fragment',parkingId:null,spatial:{horizontalUncertaintyMetres:27,
  evidenceIds:['rockingest:walk:v1','scope:PARTIAL','end:GAP','access:WITHHELD','toward:'+target+':1']}}
records[target]=make({id:target,name:'Target rock',kind:'CLIFF',visibility:'PUBLIC'},[area,ridge],[gapWalk])
records.neighbour=make({id:'neighbour',name:'Other rock',kind:'CLIFF'},[area,ridge],[gapWalk])
records.gap=make(gapWalk,[area],[],{geometry:line(1),details:{accessPlaces:[ridge]}},{walks:{gap:mappedWalk}})
const sectionIds=['UNKNOWN','OPEN','CLOSED','WITHHELD'].map((status,i)=>{
  const id='88888888-0000-4000-8000-00000000001'+i
  records[id]=make({id,kind:'PATH_SEGMENT',name:'Recorded part',
    spatial:{evidenceIds:['rockingest:walk:v1','basis:documented','access:'+status]}},[area],[])
  return id
})
for (const [id,start,end,scope] of [
  ['both','GAP','GAP','PARTIAL'],['startOnly','GAP','DESTINATION','PARTIAL'],
  ['endOnly','TRAILHEAD','GAP','PARTIAL'],['whole','TRAILHEAD','DESTINATION','COMPLETE'],
  ['junction','NETWORK_JUNCTION','NETWORK_JUNCTION','PARTIAL'],['junctionGap','NETWORK_JUNCTION','GAP','PARTIAL']
]) {
  const walk={...gapWalk,id,description:'',segmentIds:id==='both'?sectionIds:[sectionIds[0]],
    spatial:{evidenceIds:['rockingest:walk:v1','basis:documented','shared:'+sectionIds[0],'reverse:'+sectionIds[0],'scope:'+scope,'start:'+start,'end:'+end,'access:WITHHELD']}}
  const journey={reviewed:true,scope,start,end,status:'WITHHELD',navigation:false,blocked:true}
  if(start==='NETWORK_JUNCTION')journey.startJunction={assessment:'a'.repeat(64)}
  if(end==='NETWORK_JUNCTION')journey.endJunction={assessment:'b'.repeat(64),
    segment:{id:'88888888-0000-4000-8000-000000000002',revision:1,vertex:3,shared:true,current:true,name:'Crossing path'}}
  const accessNotices=[scope+' · '+start+' → '+end+' · WITHHELD · Directions withheld','Keep this notice'].map(text=>({placeId:id,placeKind:'APPROACH',placeName:walk.name,text}))
  const geometry={type:'LineString',coordinates:[[-9,38],[-9,38.0006],[-9,38.000075]]}
  records[id]=make(walk,[area],[],{geometry,details:{journey,accessNotices}},
    {walks:{[id]:{legs:[{instruction:'UNVERIFIED',metres:999}]}}})
  records[id+'Sector']=make({...ridge,id:id+'Sector'},[area],[{...walk,sectorId:id+'Sector'}])
}
records.closed=make({...parkings[0],id:'closed'},[],[{...walks[1],parkingId:'closed'}],{details:{accessPlaces:[ridge],
  information:{accessRules:[{id:'rockingest:withheld',kind:'CLOSURE',text:'Closed for testing'}]}}})
const access={user:{id:'72ce4bb0-6094-4e84-b0cd-b3b43e5d5562',displayName:'Alex'},development:false,actions:[],ingest:null}
const issues=[]
async function serve(r){
  const u=new URL(r.request().url()),path=u.pathname
  if(u.origin+'/'!==site){issues.push('External '+u.origin);return r.abort()}
  if(path==='/'||path.startsWith('/assets/')||path.startsWith('/map-assets/'))return r.fulfill({
    contentType:path==='/'?'text/html':path.endsWith('.css')?'text/css':path.endsWith('.js')?'application/javascript':'application/octet-stream',
    body:await readFile(join('dist',path==='/'?'index.html':decodeURIComponent(path)))})
  if(path==='/api/v1/explorer/media/'+unavailable)return r.fulfill({status:404,body:''})
  if(path.startsWith('/api/v1/explorer/media/'))return r.fulfill({contentType:'image/png',body:pixel})
  if(path==='/platform-api/v1/rockdb/capabilities')return r.fulfill({json:access})
  if(path==='/api/v1/explorer/detail'){const found=records[u.searchParams.get('id')];return r.fulfill(found?{json:found}:{status:404,json:{}})}
  if(['/api/v1/explorer/items','/api/v1/explorer/map'].includes(path))return r.fulfill({json:{items:[],offset:0,limit:36,total:0,unlocated:0,revision:'1'}})
  return r.fulfill({status:404,json:{error:'No fixture'}})
}
// The map draws only the walks that start at the chosen parking, and only the chosen walk.
const at=(x,y)=>[-9.49+x/1000,38.77+y/1000]
const drawn=(id,name,parkingId,to)=>({...make({...base,id,kind:'APPROACH',name,sectorId:'ridge',parkingId},[area],[]),view:undefined,
  geometry:{type:'LineString',coordinates:[at(0,0),to]},details:{sectors:['ridge'],parkingId,preferred:false}})
const mapped=[{...make(ridge,[area],[]),view:undefined,extent:{type:'Polygon',coordinates:[[at(-12,-9),at(12,-9),at(12,9),at(-12,9),at(-12,-9)]]}},
  {...make(parkings[0],[],[]),view:undefined,geometry:{type:'Point',coordinates:at(0,0)},details:{places:['ridge']}},
  drawn('east','East walk','p1',at(8,0)),drawn('west','West walk','p2',at(-8,0))]
async function mapJourney(width=1100,segments=false){
  const {PNG}=await import('pngjs')
  const context=await browser.newContext({viewport:{width,height:800},locale:'en',serviceWorkers:'block',colorScheme:'light'})
  await context.addInitScript(()=>Object.defineProperty(navigator,"onLine",{get:()=>true}))
  const page=await context.newPage();page.setDefaultTimeout(8000);page.on('pageerror',e=>issues.push(e.message))
  await page.route('**/*',serve)
  let away=false,arrivals=false
  const detail={p1:{...records.p1,geometry:{type:'Point',coordinates:at(0,0)}},east:{...records.w2,id:'east',name:'East walk',geometry:mapped[2].geometry}}
  const segment={id:'single',kind:'PATH_SEGMENT',name:'Standalone path',
    spatial:{evidenceIds:['rockingest:walk:v1','basis:documented','access:UNKNOWN']}}
  const geometry={type:'LineString',coordinates:[at(-1.5,0),at(0,0.8),at(1.5,0)]}
  detail.single=make({...segment,line:geometry},[area],[],{geometry,
    details:{certainty:'UNKNOWN',approximate:true,accessNotices:[{placeId:segment.id,placeName:segment.name,placeKind:segment.kind,text:'Access · UNKNOWN'}]}},
    {located:false}) // Pre-line location flag in a saved owner view.
  detail.missing=make({...segment,id:'missing',name:'Unmapped',spatial:{...spatial,point:{type:'Point',coordinates:at(1,1)}}},[area],[],{},{located:true})
  detail[area.id]=make(area,[],[],{},{children:[segment]})
  for(const row of traceFixture((record,parents,details)=>make(record,parents,[],{geometry:record.geometry,details})))detail[row.id]=row
  const lot={...base,id:'standalone-lot',name:'Arrival fixture',kind:'PARKING'}
  detail[lot.id]=make(lot,[area],[],{geometry:{type:'Point',coordinates:at(-1.5,0)},details:{arrivalEvidence:true,places:[]}})
  const evidence=[detail[lot.id],{...detail.single,details:{arrivalEvidence:true}}].map(row=>({...row,view:undefined}))
  await page.route('**/api/v1/explorer/detail?*',r=>r.fulfill({json:detail[new URL(r.request().url()).searchParams.get('id')]}))
  const match={...detail.single,view:undefined}
  await page.route('**/api/v1/explorer/items?*',r=>{
    const items=new URL(r.request().url()).searchParams.get('q')===segment.name?[match]:[]
    return r.fulfill({json:{items,offset:0,limit:36,total:items.length,unlocated:0,revision:'1'}})
  })
  await page.route('**/api/v1/explorer/map?*',r=>{
    const query=new URL(r.request().url()).searchParams
    const items=query.get('q')===segment.name?[match]:arrivals?evidence:mapped
    return r.fulfill({json:{items,offset:0,limit:5000,total:items.length,unlocated:0,revision:'1'}})
  })
  await page.route('**/api/v2/explorer/maps',r=>r.fulfill({json:{sources:[{id:'vector',role:'VECTOR_BASEMAP',title:'Outdoors',revision:'1',kind:'vector',minzoom:0,maxzoom:17,tileSize:512,attribution:'test',vectorSchema:'PROTOMAPS'},
    {id:'slope',role:'LIDAR_SLOPE',title:'Slope fixture',revision:'1',kind:'raster',minzoom:0,maxzoom:17,tileSize:256,attribution:'test'}],geography:{initialCamera:{center:away?[-9.2,38.9]:[-9.49,38.77],zoom:14}}}}))
  await page.route('**/api/v1/explorer/map-appearance',r=>r.fulfill({json:{schemaVersion:1,revision:1,containerColors:{REGION:'#004444',AREA:'#227755',SECTOR:'#447755'},updatedAt:'2026-03-01T10:00:00Z',updatedBy:null}}))
  await page.route('**/api/v1/explorer/tiles/**',r=>r.fulfill({status:204}))
  try{
    // Pixels of the walk colour on either side of the parking, which sits where both walks begin.
    const lines=async()=>{
      const {width,height,data}=PNG.sync.read(await page.locator('.rx-map canvas.maplibregl-canvas').screenshot())
      let min=width,max=0,count=0
      for(let y=60;y<height-90;y++)for(let x=60;x<width;x++){const i=4*(y*width+x);if(data[i]>95&&data[i]<150&&data[i+1]<90&&data[i+2]>200){count++;min=Math.min(min,x);max=Math.max(max,x)}}
      return {count,min,max,width}
    }
    // Check pixels of the selected stroke and both white-centred end rings.
    // The feature is absent from map results and has no point or approach.
    const selectedPixels=async()=>{
      const {width:w,height:h,data}=PNG.sync.read(await page.locator('.rx-map canvas.maplibregl-canvas').screenshot())
      const pink=(x,y)=>{const i=4*(y*w+x);return Math.abs(data[i]-194)<5&&Math.abs(data[i+1]-24)<5&&Math.abs(data[i+2]-99)<5}
      let count=0,rings=0,minX=w,maxX=0,minY=h,maxY=0
      for(let y=8;y<h-8;y++)for(let x=8;x<w-8;x++){
        if(pink(x,y)){count++;minX=Math.min(minX,x);maxX=Math.max(maxX,x);minY=Math.min(minY,y);maxY=Math.max(maxY,y)}
        else if(data[4*(y*w+x)+1]>245&&pink(x-6,y)&&pink(x+6,y)&&pink(x,y-6)&&pink(x,y+6))rings|=x<w/2?1:2
      }
      return {count,rings,dx:maxX-minX,dy:maxY-minY}
    }
    const checkLine=async()=>{
      const end=Date.now()+10000
      let seen
      do{await page.waitForTimeout(300);seen=await selectedPixels()}while(seen.rings!==3&&Date.now()<end)
      assert.ok(seen.count>600&&seen.rings===3&&seen.dx>200&&seen.dy>55,JSON.stringify(seen))
    }
    if(segments){
      away=true
      const button=name=>page.getByRole('button',{name,exact:true})
      await page.goto(site+'?view=list&selected=missing')
      await page.getByText('Recorded line unavailable',{exact:true}).waitFor()
      assert.equal(await button('Show on map').count(),0)
      await page.goto(site+'?view=list&selected='+area.id)
      await page.locator('.rx-detail').getByText('Path segments',{exact:false}).first().waitFor()
      await page.locator('.rx-detail .rx-row').filter({hasText:segment.name}).click()
      await page.getByText('Mapped path segment',{exact:true}).waitFor()
      await page.locator('.rx-detail').getByText('Access unknown',{exact:true}).waitFor()
      await page.locator('.rx-detail').getByText('Line accuracy unknown',{exact:true}).waitFor()
      assert.doesNotMatch(await page.locator('.rx-detail').innerText(),/Unlocated|Location unknown/)
      await button('Show on map').click()
      await checkLine()
      await button('Map settings').click()
      await button('More map sources').click()
      await page.getByText('Slope fixture',{exact:false}).first().click()
      await button('Apply').click()
      await button('Map settings').click()
      await checkLine()
      await page.evaluate(()=>history.pushState({},'', '?view=map&selected=p1'))
      await page.evaluate(()=>dispatchEvent(new PopStateEvent('popstate')))
      await page.locator('.rx-detail').getByText('Parking Espinhaço',{exact:true}).first().waitFor()
      await page.waitForTimeout(400)
      assert.equal((await selectedPixels()).count,0)
      console.log('Passed standalone path and endpoints',width)

      // An area with no sector or outline. Select the unlinked line by
      // its actual pixels after a camera interaction, with the lot present.
      arrivals=true
      away=false
      const canvas=page.locator('.rx-map canvas.maplibregl-canvas')
      const findLine=async()=>{
        for(let i=0;i<24;i++){
          await page.waitForTimeout(300)
          const {width:w,height:h,data}=PNG.sync.read(await canvas.screenshot())
          const hits=[]
          for(let y=60;y<h-90;y++)for(let x=45;x<w-45;x++){
            const k=4*(y*w+x)
            if(data[k]<5&&Math.abs(data[k+1]-105)<5&&Math.abs(data[k+2]-92)<5)hits.push({x,y})
          }
          if(hits.length>55)return hits[Math.floor(hits.length/2)]
        }
        throw Error('No independent evidence stroke at '+width)
      }
      await page.goto(site+'?view=map')
      await canvas.waitFor()
      const initial=await findLine()
      await canvas.hover({position:initial})
      await page.mouse.wheel(0,-120)
      await page.waitForTimeout(700)
      await canvas.click({position:await findLine()})
      await page.getByText('Mapped path segment',{exact:true}).waitFor()
      await checkLine()
      assert.equal((await lines()).count,0)
      await page.locator('.rockexplorer-parking-marker').filter({hasText:lot.name}).click()
      await page.getByText('Area parking · no confirmed climbing destination',{exact:true}).waitFor()
      assert.equal(await page.getByText('Related climbing',{exact:true}).count(),0)
      console.log('Passed unlinked arrival discovery, zoom, hit and detail',width)
      arrivals=false
      // An ordinary search match without arrivalEvidence also has its
      // own dashed stroke. Hit that feature to open the full owner view.
      await page.goto(site+'?view=map&q='+encodeURIComponent(segment.name))
      await page.locator('.rx-results .rx-row').filter({hasText:segment.name}).getByText(/Line accuracy unknown/).waitFor()
      await canvas.waitFor()
      await canvas.click({position:await findLine()})
      await page.getByText('Mapped path segment',{exact:true}).waitFor()
      await checkLine()
      assert.equal((await lines()).count,0)
      console.log('Passed search stroke selection without an approach',width)
    }
    for(const [id,elsewhere] of [['p1',false],['east',true]]){
      away=elsewhere
      await page.goto(site+'?view=map&selected='+id);await page.locator('.rx-map canvas.maplibregl-canvas').waitFor()
      let seen;const end=Date.now()+9000
      do{await page.waitForTimeout(300);seen=await lines()}while(seen.count<60&&Date.now()<end)
      if(process.env.SHOTS)await page.screenshot({path:join(process.env.SHOTS,`map-${id}.png`)})
      assert.ok(seen.count>=60,id+' drew no walk '+JSON.stringify(seen))
      if(id==='p1')assert.ok(seen.min>seen.width/2-25,'A walk from another parking is drawn '+JSON.stringify(seen))
    }
    // The viewport sector has an unpositioned parent. Its key can appear
    // after fitting the walk, while the remaining inventory is still loading.
    const sibling={id:'located-sector',kind:'SECTOR',name:'Located sector'}
    const inventory=[make(area,[],[]),mapped[0],make(sibling,[area],[],{geometry:{type:'Point',coordinates:at(8,3)}})]
    const formations=Promise.withResolvers()
    await page.route('**/api/v1/explorer/items?*',async r=>{
      const q=new URL(r.request().url()).searchParams
      if(q.has('browse')||!q.has('kind'))return r.fallback()
      if(q.get('kind')==='CLIFF')await formations.promise
      const items=inventory.filter(row=>row.kind===q.get('kind'))
      return r.fulfill({json:{items,offset:0,limit:1500,total:items.length,unlocated:0,revision:'1'}})
    })
    // Absent from the viewport page. The selected detail is the only authorized line.
    try {
      await page.goto(site+'?view=map&selected=trace-map')
      await page.locator('.rx-unknown-key').waitFor()
      await page.locator('.rx-inventory').waitFor()
      await checkTrace(page)
    } finally {formations.resolve()}
    await page.locator('.rx-inventory').waitFor({state:'hidden'})
    await page.locator('.rx-unknown-key').waitFor()
    await checkTrace(page)
    console.log('Passed map access and selected reference line',width)
  }catch(error){console.error(page.url(),(await page.locator('body').innerText()).slice(0,520));failures.push('map: '+error.stack)}finally{await context.close()}
}
async function rockSearch(width){
  const context=await browser.newContext({viewport:{width,height:920},locale:'en',serviceWorkers:'block'})
  await context.addInitScript(()=>Object.defineProperty(navigator,'onLine',{get:()=>true}))
  const page=await context.newPage()
  page.setDefaultTimeout(9000)
  page.on('pageerror',e=>issues.push(e.message))
  const rocks=['first','second','absent'].map((id,i)=>make({id,kind:'BOULDER',name:'Rock '+id},[area,ridge],[],{
    hasProblems:true,geometry:i===2?null:{type:'Point',coordinates:at(i*9,0)}
  },{located:i!==2,counts:{climbs:1,problems:1,routes:0,pitches:0}}))
  const leaves=rocks.map(({id,kind,name})=>make({id:'child-'+id,kind:'PROBLEM',name:id==='absent'?'No position':'Same label'},
    [area,ridge,{id,kind,name}],[],{details:{climb:{rockId:id,sectorId:ridge.id}}},{located:id!=='absent'}))
  const all=[...leaves,...rocks,records.ridge,records.area]
  await page.route('**/*',serve)
  await page.route('**/api/v1/explorer/detail?*',r=>{
    const row=all.find(x=>x.id===new URL(r.request().url()).searchParams.get('id'))
    return r.fulfill(row?{json:row}:{status:404,json:{}})
  })
  const results=items=>({items,offset:0,limit:5000,total:items.length,unlocated:0,revision:'1'})
  await page.route('**/api/v1/explorer/items?*',r=>r.fulfill({json:results(leaves.slice(0,2))}))
  // The text filter matches two leaf records and no independently mapped objects.
  await page.route('**/api/v1/explorer/map?*',r=>r.fulfill({json:results(new URL(r.request().url()).searchParams.has('q')?[]:all)}))
  await page.route('**/api/v2/explorer/maps',r=>r.fulfill({json:{sources:[{id:'vector',role:'VECTOR_BASEMAP',title:'Map',revision:'1',kind:'vector',minzoom:0,maxzoom:17,tileSize:512,attribution:'test',vectorSchema:'PROTOMAPS'}],geography:{initialCamera:{center:at(5,0),zoom:14}}}}))
  await page.route('**/api/v1/explorer/tiles/**',r=>r.fulfill({status:204}))
  try{
    for(const [i,rock] of rocks.slice(0,2).entries()){
      await page.goto(site+'?view=list&q=Same+label&search=1')
      await page.locator('.rx-results').getByText('Same label',{exact:true}).nth(i).click()
      await page.locator('.rx-detail').getByRole('button',{name:'Show on map',exact:true}).click()
      const pin=page.locator('[data-map-markers] [data-place-id="'+rock.id+'"]')
      await pin.first().waitFor({state:'visible'})
      assert.equal(new URL(page.url()).searchParams.get('selected'),leaves[i].id)
      assert.equal(new URL(page.url()).searchParams.get('q'),'Same label')
      assert.equal(await page.getByText('No mapped results',{exact:true}).count(),0)
      assert.equal(await page.locator('[data-place-id^="child-"], [data-place-id="'+rocks[1-i].id+'"]').count(),0)
      await page.goBack()
      await page.locator('.rx-results').getByText('Same label',{exact:true}).first().waitFor()
    }
    await page.goto(site+'?view=list&selected=child-absent')
    await page.locator('.rx-detail h2').waitFor()
    assert.equal(await page.locator('.rx-detail').getByRole('button',{name:'Show on map'}).count(),0)
    console.log('Passed filtered rock search',width)
  }catch(error){
    console.error(page.url(),(await page.locator('body').innerText()).slice(0,440),await page.locator('[data-place-id]').evaluateAll(nodes=>nodes.map(n=>n.dataset.placeId)))
    failures.push(width+' rock search '+error.message)
  }finally{await context.close()}
}

const failures=[]
async function journey(width,locale){
  const context=await browser.newContext({viewport:{width,height:900},locale,serviceWorkers:'block',colorScheme:width<500?'dark':'light'})
  await context.addInitScript(()=>Object.defineProperty(navigator,"onLine",{get:()=>true}))
  const page=await context.newPage();page.setDefaultTimeout(6000);page.on('pageerror',e=>issues.push(e.message))
  await page.route('**/*',serve)
  const en=locale==='en',detail=page.locator('.rx-detail')
  const open=async id=>{await page.goto(site+'?view=list&selected='+id);await detail.locator('h2').waitFor();
    if(process.env.SHOTS)await page.screenshot({path:join(process.env.SHOTS,`access-${id}-${width}-${locale}.png`),fullPage:false})
    assert.equal(await page.evaluate(()=>[...document.querySelectorAll('.rx-detail,.rx-pane')].some(n=>n.scrollWidth>n.clientWidth+1)),false,'overflow on '+id)
    await detail.locator('.rx-scope-status,.rx-there [role=status]').filter({hasText:/Checking|A verificar/}).first().waitFor({state:'hidden'})
    return detail.innerText()}
  const before=(text,...parts)=>{let at=-1;for(const p of parts){const next=text.indexOf(p,at+1);assert.ok(next>at,`"${p}" missing or out of order in:\n${text}`);at=next}}
  try{
    const unlinkedWalk=en?'No car park linked to this approach':'Sem estacionamento associado a esta aproximação',there=en?'Getting there':'Como chegar',approach=en?'Approach · ':'Aproximação · '
    await checkWalkOrigins(detail,open,en)
    for(const id of ['block-child','face-child','block','sibling-child','s']){
      await open(id)
      await detail.getByText('Conservation notice',{exact:false}).first().waitFor()
      await detail.getByText('Local advice',{exact:false}).first().waitFor()
      const applies=id.startsWith('block')||id==='face-child'
      if(applies)await detail.getByText('Recorded constraint',{exact:false}).first().waitFor()
      if(id.endsWith('-child')){
        const text=await detail.innerText()
        assert(text.includes('Permit notice')&&text.includes('Conservation notice')&&text.includes('Local advice'))
        const tide=en?'Low tide only':'Apenas na maré baixa'
        assert.equal(text.includes(tide),applies)
        if(applies){
          before(text,'Physical '+id.split('-')[0],tide,'Recorded constraint',en?'Log ascent':'Registar ascensão',there)
          const line=detail.locator('strong').filter({hasText:tide})
          assert(await line.evaluate(el=>{
            const b=el.getBoundingClientRect(),p=el.closest('p').getBoundingClientRect()
            return b.top>=0&&p.bottom<=innerHeight&&el.closest('.rx-detail').scrollTop===0
          }),'Scoped warning missing from initial viewport')
        }
      }
      if(['s','block-child','face-child'].includes(id)){
        const photo=detail.locator('figure.rx-gallery').filter({hasText:'Documentary caption'})
        await photo.scrollIntoViewIfNeeded()
        const image=photo.locator('img')
        await image.evaluate(img=>img.decode())
        assert.equal(await image.getAttribute('src'),'/api/v1/explorer/media/'+documentary.sha256)
        assert((await photo.innerText()).includes(en?'Documentary photo':'Fotografia documental'))
        assert.equal(await photo.locator('ol,svg.rx-lines,[role=tablist]').count(),0)
        assert.equal(await detail.locator('figure.rx-gallery').filter({hasText:'Marked plate'}).count(),Number(id==='face-child'))
        assert.equal((await detail.innerText()).includes(en?'No linked topo':'Sem croqui associado'),id==='block-child')
      }
      const shown=await detail.innerText()
      assert.equal(shown.split('Conservation notice').length,2)
      assert.equal(shown.split('Recorded constraint').length,applies?2:1)
      assert.match(shown,/2032-01-15/)
      assert(shown.includes(en?'Advisory':'Recomendação'))
      assert(shown.includes(en?'Mandatory':'Obrigatório'))
      if(applies){
        before(shown,'Physical '+id.split('-')[0],en?'Low tide only':'Apenas na maré baixa','Edition 1','Recorded constraint','Fixture guide')
        if(id.endsWith('-child'))before(shown,'Recorded constraint',en?'Log ascent':'Registar ascensão')
      }
    }
    console.log('Passed initial scoped warning, sibling isolation and combined rules',width,locale)
    await open('dates')
    await checkAccessDates(detail,en,'Date fixture','Fixture guide')
    if(width===390||width===1440){
      const late='**/api/v1/explorer/detail?id=lower'
      let resume
      const wait=new Promise(resolve=>{resume=resolve})
      await page.route(late,async route=>{await wait;await route.fulfill({status:404,json:{}})},{times:1})
      await page.goto(site+'?view=list&selected=testRoute')
      const status=detail.locator('.rx-scope-status')
      try{
        await status.filter({hasText:en?'Checking access notices…':'A verificar avisos de acesso…'}).waitFor()
      }finally{resume()}
      await status.getByRole('button').click()
      await status.waitFor({state:'hidden'})
      await detail.getByText('Navigation suspended',{exact:false}).first().waitFor()
      console.log('Passed delayed access and retry',width)
    }
    for(const id of ['high','testRoute']){
      await open(id)
      const notice=detail.getByText('Navigation suspended',{exact:false}).first()
      await notice.waitFor()
      await detail.getByText('Edition 3',{exact:false}).first().waitFor()
      const text=await detail.innerText()
      for(const token of ['Documented permission','Conservation notice','Separate advisory','Navigation suspended',
        'Separate basis','2020-02-20','Edition 3',en?'Site practice':'Prática local',en?'Advisory':'Recomendação']){
        assert(text.includes(token),token)
      }
      for(const token of ['Documented permission','Conservation notice','Separate advisory','Navigation suspended'])
        assert.equal(text.split(token).length,2)
      const alerts=detail.locator('[data-ui=alert]')
      const general=alerts.filter({hasText:'Documented permission'})
      assert(!(await general.innerText()).includes('Navigation suspended'))
      const withheld=alerts.filter({hasText:'Navigation suspended'})
      const nav=await withheld.innerText()
      for(const source of [roadCredit,...roadCredit.supporting]){
        const ref=withheld.getByRole('link',{name:source.reference,exact:true})
        assert.equal(await ref.getAttribute('href'),source.url)
        assert.equal(await ref.getAttribute('rel'),'noopener noreferrer')
        assert(nav.includes(source.authority)&&nav.includes(source.observed))
      }
      assert.equal(nav.split('Access update').length,2)
      assert(nav.includes('Fixture guide'))
      assert(nav.includes(high.name)&&(!id.includes('Route')||nav.includes(lower.name)))
      assert(!text.includes('Obsolete directions'))
      const line=general.locator('p').filter({hasText:'Conservation notice'})
      assert.ok((await line.innerText()).includes((en?'Catalogue reference':'Referência do catálogo')+' · Fixture guide'))
      const link=line.getByRole('link',{name:credit.reference})
      assert.equal(await link.getAttribute('href'),credit.url)
      assert.equal(await link.getAttribute('rel'),'noopener noreferrer')
      assert(text.includes(credit.observed)&&text.includes(credit.authority))
      assert(text.includes(en?'No verified notice source':'Sem fonte verificada para o aviso'))
      await line.scrollIntoViewIfNeeded()
      assert(await line.evaluate(p=>p.clientWidth>0&&p.scrollWidth<=p.clientWidth+1&&p.scrollHeight<=p.clientHeight+1))
    }
    await open('facts')
    await detail.getByText('Edition 3',{exact:false}).first().waitFor()
    const factualLine=detail.locator('[data-ui=alert] p').filter({hasText:'Factual fixture'})
    assert.deepEqual(await factualLine.locator('a').evaluateAll(as=>as.map(a=>a.href)),observationUrls)
    assert.equal(await factualLine.locator('small a').count(),3)
    const creditText=await factualLine.innerText()
    assert(!creditText.includes('https://')&&creditText.includes('2026-03-05')&&creditText.includes('2026-03-02'))
    assert(await factualLine.evaluate(p=>p.scrollWidth<=p.clientWidth+1))
    for(const text of ['Documented permission','Navigation suspended'])assert((await detail.innerText()).includes(text))
    for(const id of ['high','gated','gatedParking','gatedWalk']){
      const text=await open(id)
      assert.match(text,/Navigation suspended/)
      assert.doesNotMatch(text,/Old free prose|Old itinerary|Old path text|Written directions|Indicações escritas|25 min|Preferred|Preferida|passo a passo|Turn-by-turn/)
      assert(text.includes(en?'Reference only':'Apenas para consulta'))
      if(id==='gated')assert.match(await detail.locator('.rx-parking').first().innerText(),/Reference only|Apenas para consulta/)
      for(const token of [inheritedText,localText,'Continue past the gate.'])assert(!text.includes(token),text)
      assert(!(await detail.locator('[data-ui=alert]').allTextContents()).some(t=>t.includes(inheritedText)||t.includes(localText)))
      if(id==='gated'){
        assert(text.includes('First edition note'))
        await detail.locator('.rx-excerpt summary').click()
        assert((await detail.innerText()).includes(inheritedText))
        await detail.locator('.rx-excerpt summary').click()
      }
      await detail.locator('.rx-reference summary').click()
      if(id==='gated'||id==='high')assert((await detail.innerText()).includes(records[id].description),id)
      assert.match(await detail.innerText(),/Old free prose/)
    }
    assert(!(await open('gatedWalkNotice')).includes(localText))
    console.log('Passed held original, inherited excerpt and linked walk',width,locale)
    const districtCurrent=await open('district')
    await detail.locator('.rx-walk-row').getByText('Independent current approach',{exact:true}).waitFor()
    for(const text of ['District facts','Current district note','District text notice','Conservation notice','First arrival historical'])
      assert(districtCurrent.includes(text),districtCurrent)
    assert.doesNotMatch(districtCurrent,/Earlier district|Earlier continuation/)
    const reference=detail.locator('.rx-reference')
    assert.equal(await reference.count(),1)
    assert.equal(await reference.evaluate(el=>el.open),false)
    await reference.locator('summary').click()
    assert.equal(await reference.locator('p').textContent(),areaText)
    assert.doesNotMatch(await detail.locator('.rx-there').innerText(),/Earlier district|Earlier continuation/)
    await reference.locator('summary').click()
    assert.doesNotMatch(await detail.innerText(),/Earlier district|Earlier continuation/)
    const districtFallback=await open('fallback')
    assert.match(districtFallback,/Current district note/)
    assert.doesNotMatch(districtFallback,/Earlier district|Earlier continuation|First arrival historical|District text notice/)
    const stale=await open('staleDistrict')
    assert.match(stale,/Guide passage conflict|Conflito nos excertos/)
    assert.doesNotMatch(stale,/Earlier district|Earlier continuation|Current district note/)
    console.log('Passed independent AREA current, disclosure, stale and inherited views',width,locale)
    for(const id of ['inheritor','branch']){
      const current=await open(id)
      assert.doesNotMatch(current,/Earlier district|District text notice/)
      for(const token of ['Conservation notice','First arrival historical','Second lane uncertain'])assert(current.includes(token),current)
      assert.doesNotMatch(current,/First lane|Continue from|Seasonal restrictions|Superseded issuer/)
      const line=detail.locator('p').filter({hasText:passageRule.text})
      assert((await line.innerText()).includes(en?'Selected guide passages withheld':'Excertos do guia suspensos'))
      assert.equal(await line.getByRole('link',{name:passageCredit.reference}).getAttribute('href'),passageCredit.url)
    }
    assert((await detail.innerText()).includes('Rock note'))
    await detail.locator('.rx-reference summary').click()
    assert((await detail.innerText()).includes(originalText))
    await detail.locator('.rx-reference summary').click()
    assert.doesNotMatch(await detail.innerText(),/Continue from/)
    const adjacent=await open('branchSibling')
    assert.match(adjacent,/First lane/)
    assert.doesNotMatch(adjacent,/First arrival historical|Passage issuer|Notice 9/)
    console.log('Passed scoped passage disclosure and unaffected sibling',width,locale)
    const mixed=await open('mixed')
    assert(mixed.includes(falcon)&&!mixed.includes(localText),mixed)
    assert(mixed.includes('Other sector walk')&&!mixed.includes(gatedWalk.name),mixed)
    assert.match(await open('narrow'),/Local statement text/)
    const locked=await open('locked')
    assert.match(locked,/12-01.*02-15/)
    assert.doesNotMatch(locked,/Local statement text/)
    console.log('Passed inherited navigation and reference disclosure',width,locale)
    console.log('Passed mandatory and advisory practice, scoped withholding and partial details',width,locale)
    const associated=en?'Related climbing':'Locais de escalada relacionados'
    const gap=en?'Gap before destination':'Falta o troço final'
    before(await open(target),'Shared fragment',gap,'27 m')
    assert(!(await open('neighbour')).includes('Shared fragment'))
    await open('gap')
    await detail.getByText('Target rock',{exact:false}).first().waitFor()
    const gapDetail=await detail.innerText()
    before(gapDetail,gap,en?'Directions withheld':'Indicações omitidas','27 m','Target rock')
    assert.doesNotMatch(gapDetail,/Turn-by-turn|passo a passo|Preferred|Preferida/)
    for(const [id,message] of [
      ['both',en?'Gaps at both ends':'Faltam os troços inicial e final'],
      ['startOnly',en?'Gap at the start':'Falta o troço inicial'],['endOnly',gap],['whole',null]
    ]){
      const text=await open(id)
      assert.doesNotMatch(text,/PARTIAL|WITHHELD|GAP|TRAILHEAD|Turn-by-turn|passo a passo/)
      assert(text.includes('Keep this notice'))
      assert(text.includes(en?'Directions withheld':'Indicações omitidas'))
      assert.doesNotMatch(text,/Incomplete or estimated|incompleto ou estimado|999 m/)
      const evidence=detail.locator('.rx-walk-sections')
      assert.match(await evidence.innerText(),/Recorded line · 125 m · Documented|Linha registada · 125 m · Documentado/)
      if(id==='both'){
        const legs=evidence.locator('li')
        await legs.filter({hasText:/Access unknown|Acesso desconhecido/}).waitFor()
        assert.equal(await legs.count(),3)
        assert.match(await legs.first().innerText(),/Shared section.*Reversed order.*Documented.*Access unknown|Troço partilhado.*Ordem inversa.*Documentado.*Acesso desconhecido/)
        await legs.nth(1).filter({hasText:/Reported open|Indicado como aberto/}).waitFor()
        await legs.nth(2).filter({hasText:/Closed|Encerrado/}).waitFor()
        assert.match(await evidence.innerText(),/No linked parking.*No recorded connection|Sem estacionamento associado.*Sem ligação registada/)
        await evidence.getByRole('button',{name:en?'More sections':'Mais troços'}).click()
        await legs.filter({hasText:/Directions withheld|Indicações omitidas/}).waitFor()
        assert.equal(await evidence.locator('ol').getAttribute('start'),'4')
        await evidence.getByRole('button',{name:en?'Previous sections':'Troços anteriores'}).click()
        await legs.first().filter({hasText:/Access unknown|Acesso desconhecido/}).waitFor()
      }
      const card=await open(id+'Sector')
      if(message){
        assert.equal(text.split(message).length,3,text)
        assert(card.includes(message),card)
        const limits=detail.locator('.rx-walk-row .rx-connection-limits')
        assert((await limits.innerText()).includes(message))
        assert(await limits.evaluate(el=>!el.closest('.rx-clamp')&&el.clientHeight>0&&
          el.scrollHeight<=el.clientHeight+1&&el.scrollWidth<=el.clientWidth+1))
        assert.doesNotMatch(card+text,/Preferred|Preferida|Mapped approach|Aproximação no mapa|Incomplete or estimated|incompleto ou estimado/)
        if(id!=='endOnly')assert(!text.includes(gap)&&!card.includes(gap))
      }else{
        assert.doesNotMatch(text+card,/Gaps? (at|before)|Faltam? os? troços?/)
      }
    }
    for(const id of ['junction','junctionGap']){
      const text=await open(id),card=await open(id+'Sector')
      for(const value of [text,card]){
        assert(value.includes(en?'Starts at a network junction':'Início num cruzamento de caminhos'),value)
        assert(value.includes(id==='junctionGap'?gap:en?'Ends at a network junction':'Fim num cruzamento de caminhos'),value)
        assert(value.includes(en?'Directions withheld':'Indicações omitidas'),value)
        assert.doesNotMatch(value,/NETWORK_JUNCTION|TRAILHEAD|Turn-by-turn|passo a passo|Preferred|Preferida/)
      }
      if(id==='junction')assert(text.includes('Crossing path')&&!text.includes(gap),text)
    }
    console.log('Passed endpoint labels',width,locale)
    console.log('Passed partial target isolation',width,locale)
    const noWalk=en?'No approach recorded from here':'Sem aproximação registada a partir daqui'
    const unlinked=await open('unlinked')
    before(unlinked,associated,ridge.name,noWalk)
    assert.doesNotMatch(unlinked,/Acesso Força|1 minute|Where you can go|Onde pode ir/)
    const unsafe=/Mapped approach|Aproximação no mapa|Preferred|Preferida|25 min|Written directions|Indicações escritas|Turn-by-turn|passo a passo|Old path text/
    const uncertain=await open('uncertain')
    before(uncertain,associated,en?'Access unknown':'Acesso desconhecido',ridge.name)
    for(const status of ['WITHHELD','UNKNOWN']){
      for(const type of ['lot','sector','walk']){
        const text=await open(type+'-'+status)
        assert(text.includes(en?'Do not start a walk here':'Não iniciar a caminhada aqui'),text)
        assert(text.includes(status==='UNKNOWN'?(en?'Access unknown':'Acesso desconhecido'):
          (en?'Directions withheld':'Indicações omitidas')),text)
        assert.doesNotMatch(text,/Access · (UNKNOWN|WITHHELD)/)
        assert.doesNotMatch(text,unsafe)
      }
    }
    assert.doesNotMatch(uncertain,unsafe)
    const orphan=await open('orphan')
    before(orphan,en?'Unverified for navigation':'Não verificado para navegação',en?'Linked parking details unavailable':'Dados do estacionamento associado indisponíveis',ridge.name)
    assert.doesNotMatch(orphan,unsafe)
    assert.doesNotMatch(orphan,/Parking Pirolita|Parking Espinhaço|Baía/)
    const inherited=await open('inherited')
    before(inherited,parkings[0].name,en?'no linked approach from here':'sem aproximação associada a partir daqui')
    assert.doesNotMatch(inherited,/Acesso Força/)
    const outdated=await open('outdated')
    before(outdated,associated,gated.name,en?'Directions withheld':'Indicações omitidas')
    assert.doesNotMatch(outdated,/Acesso Força/)
    before(await open('partial'),associated,ridge.name,en?'Incomplete or estimated path':'Trilho incompleto ou estimado')
    const withheld=await open('closed')
    before(withheld,associated,ridge.name,en?'Directions withheld':'Indicações omitidas')
    assert.doesNotMatch(withheld,/Acesso Força|1 minute/)
    before(await open('p1'),associated,ridge.name,en?'Mapped approach':'Aproximação no mapa')
    console.log('Passed parking associations',width,locale)
    if(formationOnly)return
    for(const id of ['a','s']){
      const text=await open(id)
      assert(text.includes(en?'Horizontal uncertainty · 240 m':'Incerteza horizontal · 240 m'))
      assert(text.includes(en?'For orientation only':'Apenas para orientação'))
      assert.equal(await detail.locator('a[href^="geo:"]').count(),0)
    }
    assert(!(await open('face-child')).includes('240 m'))
    console.log('Passed site uncertainty and separate child access',width,locale)
    for(const [id,title] of [['old',en?'Historical approach observation':'Observação histórica de acesso'],
        ['rough',en?'Approximate location reference':'Referência de localização aproximada'],
        ['raw',en?'Source location note':'Nota de localização da fonte']]){
      const content=await open(id)
      before(content,title,'Same source words',en?'Not verified for navigation':'Sem confirmação para navegação','Test edition',there)
    }
    const current=await open('now')
    before(current,there,en?'Verified navigation':'Indicações verificadas','Test edition','Same source words')
    for(const id of ['blocked','cleared'])assert(!(await open(id)).includes('Same source words'))
    console.log('Passed location note roles and withholding',width,locale)
    for(const id of ['past','unbound','shared','missing']){
      const past=await open(id)
      assert(past.includes(en?'Historical route':'Via histórica'))
      assert.equal(past.includes(en?'Destroyed':'Destruída'),id==='past')
      for(const action of [there,en?'Exact rock pending':'Rocha por identificar',en?'Log ascent':'Registar ascensão',
        en?'Show on map':'Ver no mapa',en?'Original topo':'Croqui original'])assert(!past.includes(action),action)
      assert.equal(await detail.locator('a[href^="geo:"]').count(),0)
      if(id==='shared'){
        assert(!past.includes(en?'No linked topo':'Sem croqui associado'))
        assert(past.includes(en?'Marked illustration':'Ilustração marcada'))
        const image=detail.locator('figure.rx-gallery').filter({hasText:'Archive panel · Mark F1'}).locator('img')
        await image.scrollIntoViewIfNeeded()
        await image.evaluate(img=>img.decode())
        assert.equal(await image.getAttribute('src'),'/api/v1/explorer/media/'+plate.sha256)
      }else{
        if(id==='missing')await detail.getByText(en?'Image unavailable':'Imagem indisponível',{exact:false}).first().waitFor()
        else assert(past.includes(en?'No linked topo':'Sem croqui associado'))
        assert.equal(await detail.locator('figure.rx-gallery').count(),0)
      }
    }
    console.log('Passed documentary, shared, unavailable and unbound historical detail',width,locale)
    if(historyOnly)return
    console.log('Passed formation conditions',width,locale)
    let text=await open('cliff')
    before(text,en?'Restrictions':'Restrições','Espinhaço: ',falcon,'A fine wall.',there,'Cross the stream.','Parking Espinhaço','Acesso Força na Verga',en?'Preferred':'Preferida',
      en?'25 min · 1.1 km':'25 min · 1,1 km',approach+'Espinhaço','Parking Pirolita','Acesso Baieta C',unlinkedWalk,approach+'Espinhaço','1 minute from the parking.')
    assert.equal(text.includes('Access:'),false)
    before(text,en?'Mapped approach':'Aproximação no mapa',en?'Guide description':'Descrição do guia',en?'Incomplete or estimated path':'Trilho incompleto ou estimado')
    text=await open('written')
    before(text,there,en?'Written directions':'Indicações escritas','Along the stream.')
    assert.doesNotMatch(text,/No parking or approach|Ainda sem estacionamento/)
    text=await open('ridge');before(text,falcon,'Main wall.',there,'Park by the last houses.','Parking Espinhaço');assert.equal(text.split(falcon).length,2)
    text=await open('saved');before(text,falcon,there,'Parking Espinhaço')
    text=await open('area');before(text,there,'Baía','Parking Espinhaço',approach+'Baía','Espinhaço','Parking Espinhaço','Acesso Força na Verga','Parking Pirolita')
    assert.equal(/^Approach$/m.test(text),false)
    // An older area snapshot without public visibility cannot supply directions.
    text=await open('empty');before(text,en?'Reference only':'Apenas para consulta',en?'No verified directions to display':'Sem indicações verificadas para apresentar')
    assert.match(text,/Some access notices could not be checked|Não foi possível verificar todos os avisos/)
    assert.doesNotMatch(text,/Unverified area path|No parking or approach|Ainda sem estacionamento/)
    text=await open('p1');before(text,falcon,en?'Related climbing':'Locais de escalada relacionados','Espinhaço','Acesso Força na Verga','Baía',approach+'Baía')
    text=await open('w2');before(text,'Parking Espinhaço','Espinhaço',en?'about 25 min':'cerca de 25 min',en?'1.1 km':'1,1 km','42 m',en?'Steep':'Íngreme',en?'Low':'Baixa')
    assert.equal(/1061|★|Unlocated|Por localizar|Approximate|aproximada/.test(text),false,text)
    await page.locator('.rx-steps summary').click()
    assert.equal(await page.locator('.rx-steps li').count(),3)
    text=await open('w4');before(text,approach+'Espinhaço',en?'Guide description':'Descrição do guia',en?'No mapped path':'Sem trilho no mapa',unlinkedWalk,'1 min')
    assert.equal(await detail.locator('.rx-steps').count(),0)
    assert.doesNotMatch(text,/Show on map|Ver no mapa/)
    await open('cliff');await page.getByRole('button',{name:/^Parking Espinhaço/}).click()
    await detail.getByRole('heading',{name:'Parking Espinhaço'}).waitFor()
    await page.getByRole('button',{name:/^Acesso Força na Verga/}).click()
    await detail.getByRole('heading',{name:'Acesso Força na Verga'}).waitFor()
    console.log('Passed access journeys',width,locale)
  }catch(error){failures.push(`${width} ${locale}: ${error.message}`)}finally{await context.close()}
}
async function pitches(width){
  const context=await browser.newContext({viewport:{width,height:920},locale:'en',serviceWorkers:'block'})
  // The host qualification container has no network. Route this online
  // journey to the in-memory API, just as rockSearch does.
  await context.addInitScript(()=>Object.defineProperty(navigator,'onLine',{get:()=>true}))
  const page=await context.newPage()
  page.setDefaultTimeout(7500)
  page.on('pageerror',e=>issues.push(e.message))
  const rock={id:'wall',kind:'CLIFF',name:'Wall'}
  const line=(id,name,pitchIds)=>make({id,kind:'ROUTE',name},[area,ridge,rock],[],
    {details:{climb:{rockId:rock.id},route:{pitchIds,pitchSequenceComplete:false}}})
  const pitch=(id,routeId,label)=>make({id,kind:'PITCH',name:'Unnamed climb · '+label},[area,ridge,rock],[],
    {details:{nameKnown:false,climb:{rockId:rock.id,routeId}}})
  const members=[line('r1','Red',['pa','absent','pc']),line('r2','Green',['pb']),
    pitch('pc','r1','L3'),pitch('pb','r2','L1'),pitch('pa','r1','L1')]
  const [red,green,last,first,one]=members
  first.details.information={gradeReadings:[{kind:'TABLE',text:'IV+?',sourceId:'guide',sourceDate:'2006'}]}
  first.provenance.sources=[{sourceId:'guide',guide:'Printed guide'}]
  one.details.information={gradeReadings:[{kind:'SCHEMATIC',text:'V-/A0',sourceDate:'2001'},{kind:'PHOTO_CAPTION',text:'5c ?',sourceDate:'2004'}]}
  const blank=pitch('blank','r1','L4')
  const shared=pitch('other','r2','L5')
  shared.parentId='another-wall'
  shared.details.information={gradeReadings:[{kind:'TABLE',text:'III?'}]}
  red.details.route.pitchIds.push(blank.id,shared.id)
  red.view.children=[one,last,blank,shared].map(({id,kind,name})=>({id,kind,name,grade:id==='pc'?'6a':null}))
  green.view.children=[{id:first.id,kind:first.kind,name:first.name,grade:null}]
  last.details.information={gradeReadings:[{kind:'HIGHLIGHT',text:'5+',sourceDate:'1996'}]}
  last.details.gradeValue='6a'
  const wall=make(rock,[area,ridge],[],{hasChildren:true},{children:members.map(({id,name,kind})=>({id,name,kind}))})
  const all=[...members,wall,records.ridge,records.area]
  await page.route('**/*',serve)
  await page.route('**/api/v1/explorer/detail?*',r=>{
    const row=all.find(x=>x.id===new URL(r.request().url()).searchParams.get('id'))
    return r.fulfill(row?{json:row}:{status:404,json:{}})
  })
  let queries=0
  await page.route('**/api/v1/explorer/items?*',r=>{
    const q=new URL(r.request().url()).searchParams
    const group=q.get('related')==='wall'
    if(group)queries++
    const items=(q.get('related')==='r1'?[shared]:group?(q.get('kind')==='PITCH'?[one,last,first,blank]:members):members.slice(3)).map(({view,...row})=>row)
    return r.fulfill({json:{items,offset:0,limit:5000,total:items.length,unlocated:0,revision:'1'}})
  })
  try{
    await page.goto(site+'?view=list&q=L1&search=1')
    const rows=page.locator('.rx-results[aria-busy=false] .rx-row')
    await rows.filter({hasText:'Red'}).first().waitFor()
    assert.deepEqual(await rows.locator('.rx-entry > strong').allTextContents(),['L1','L1'])
    assert.equal(queries,1)
    await rows.filter({hasText:'Green'}).click()
    await page.waitForURL(u=>u.searchParams.get('selected')==='pb')
    const owner=page.locator('.rx-detail .rx-pitch-owner')
    await owner.filter({hasText:'Green'}).waitFor()
    assert((await owner.boundingBox()).y<480)
    await owner.click()
    const seq=page.locator('.rx-detail section').filter({has:page.getByRole('heading',{name:'Pitch sequence'})}).last()
    await seq.getByText('Source grades · unconfirmed',{exact:true}).first().waitFor()
    assert.match(await seq.innerText(),/IV\+\? Table · Printed guide · 2006/)
    assert.doesNotMatch(await seq.innerText(),/Grade unknown|V-\/A0/)
    assert.equal(await seq.evaluate(n=>n.scrollWidth>n.clientWidth+1),false)
    await page.goto(site+'?view=list&selected=wall')
    const detail=page.locator('.rx-detail')
    await detail.getByRole('heading',{name:/Climbs\s*2/}).waitFor()
    const group=detail.locator('section').filter({has:page.getByRole('heading',{name:/Pitches\s*3/})}).last()
    await group.locator('button.rx-row').filter({hasText:'Red'}).first().waitFor()
    assert.deepEqual(await group.locator('.rx-entry > strong').allTextContents(),['L1','L1','L3'])
    assert.equal(await group.locator('button.rx-row').filter({hasText:'Red'}).count(),2)
    assert.equal(await group.evaluate(n=>n.scrollWidth>n.clientWidth+1),false)
    await group.locator('button.rx-row').last().click()
    await page.waitForURL(u=>u.searchParams.get('selected')==='pc')
    await owner.filter({hasText:'Red'}).click()
    await detail.getByText('Incomplete pitch sequence',{exact:true}).first().waitFor()
    await seq.getByText('Source grades · unconfirmed',{exact:true}).first().waitFor()
    const lines=seq.locator('ol > li')
    assert.equal(await lines.count(),5)
    assert.match(await lines.nth(4).innerText(),/III\? Table/)
    assert.deepEqual(await lines.nth(0).locator('p').allInnerTexts(),['V-/A0 Schematic · 2001','5c ? Photo caption · 2004'])
    assert.match(await lines.nth(1).innerText(),/Pitch unavailable/)
    assert.match(await lines.nth(2).innerText(),/6a/)
    assert.match(await lines.nth(2).innerText(),/Grades in sources/)
    assert.match(await lines.nth(2).innerText(),/5\+ Highlight · 1996/)
    assert.match(await lines.nth(3).innerText(),/Grade unknown/)
    assert.equal(await seq.evaluate(n=>n.scrollWidth>n.clientWidth+1),false)
    console.log('Passed pitch observations',width)
    console.log('Passed explicit pitch ownership',width)
  }finally{await context.close()}
}
if(process.env.SEGMENTS){
  for(const width of [412,1440])await mapJourney(width,true)
}else if(process.env.PITCHES){
  for(const width of [412,1440])await pitches(width)
}else if(process.env.ROCK_SEARCH){
  for(const width of [412,1440])await rockSearch(width)
}else if(formationOnly||historyOnly){
  for(const width of [412,1440])for(const locale of ['en','pt-PT'])await journey(width,locale)
}else{
  for(const [width,locale] of [[1440,'en'],[390,'pt-PT'],[320,'en'],[768,'pt-PT']])await journey(width,locale)
  await mapJourney()
}
await closeBrowser(browser)
assert.deepEqual(failures,[]);assert.deepEqual(issues,[])
