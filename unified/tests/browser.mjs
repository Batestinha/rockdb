import {segmentItem,checkSegmentGallery} from './segment-topo.mjs'
import {PNG} from 'pngjs'
import {openBrowser,closeBrowser} from './chromium.mjs'
import {readFile} from 'node:fs/promises'
import assert from 'node:assert/strict'
import {join} from 'node:path'

import {sectorGuide,followCheck} from './sector-guide.mjs'
import {withCatalogueCrop,checkCatalogueCrop} from './crop-views.mjs'
import {assignedMaps,checkMapGroups} from './map-groups.mjs'

const site='https://rockdb.invalid/'
const browser=await openBrowser()
const issues=[]
const calls=[]
const route={id:'route-one',name:'Silver Fern',kind:'ROUTE',parentId:'cliff',geometry:{type:'Point',coordinates:[-9,38]},
  revision:1,media:[],details:{gradeValue:'6b',lengthMetres:21,protectionStyle:'SPORT'},path:[{id:'cliff',kind:'CLIFF',name:'West Wall'}],
  description:'Follow the corner to a ledge.',source:'ROCKEXPLORER'}
const pageData={items:[route],offset:0,limit:36,total:1,unlocated:0,revision:'1'}
const user={id:'72ce4bb0-6094-4e84-b0cd-b3b43e5d5562',displayName:'Alex'}
const developer={user,development:true,actions:['rockdev.curate','rockdev.osm.review','rockdev.photo.add','rockdev.location.create','rockdev.topo.draw'],ingest:null}
const reviewer={...developer,ingest:{view:true,review:true,operate:false,configure:false}}
const viewer={user,development:false,actions:[],ingest:null}
const fieldId='7231a908-3576-4355-adc5-738e72b549ab'
const origin='https://master.apis.dev.openstreetmap.org'
const proposal={id:fieldId,origin,revision:1,state:'READY',issues:[],sections:[{segmentId:fieldId,revision:1}]}
let access=viewer, revision=1, paused=false
const editRequests=[]
const draw='/development/api/v6/rockdev/topo-problems/topo-one/'

async function historyCheck(page,open,label){
  const path='**/api/v1/explorer/detail?*'
  const historical={...route,details:{...route.details,routeHistory:{status:'DESTROYED',reason:'Fixture reason',guide:'Fixture guide'}}}
  const cliff={...route,kind:'CLIFF',id:'fixture-west',name:'Fixture wall',details:{historicalRoutes:[{id:route.id,name:route.name}]}}
  await page.route(path,r=>r.fulfill({json:new URL(r.request().url()).searchParams.get('id')===cliff.id?cliff:historical}))
  try{
    await open('?view=list&selected='+cliff.id)
    const group=page.locator('section').filter({has:page.getByRole('heading',{name:label('Historical routes','Vias históricas')})})
    await group.getByRole('button',{name:route.name,exact:true}).last().click()
    await page.getByText(label('Historical route · Destroyed','Via histórica · Destruída'),{exact:true}).first().waitFor()
    await page.getByText('Fixture reason · Fixture guide').first().waitFor()
    for(const name of [label('Log ascent','Registar ascensão'),label('Show on map','Ver no mapa')])
      assert.equal(await page.locator('article').getByRole('button',{name,exact:true}).count(),0)
  }finally{await page.unroute(path)}
}

async function segmentCheck(page,open,label){
  const detail='**/api/v1/explorer/detail?*',media='**/api/v1/explorer/media/**'
  const fixture={...route,view:{children:[],counts:{climbs:0},access:[],ancestors:[]}}
  const pitch=segmentItem(fixture,'3'.repeat(64)),line=segmentItem(fixture,'3'.repeat(64),'ROUTE')
  for(const item of [pitch,line]){
    const first=segmentItem(fixture,'2'.repeat(64),item.kind)
    item.media.unshift(first.media[0])
    item.details.segmentFrames.unshift({...first.details.segmentFrames[0],version:'first-photo'})
  }
  await page.route(detail,r=>r.fulfill({json:new URL(r.request().url()).searchParams.get('id')===pitch.id?pitch:line}))
  const bytes=PNG.sync.write(new PNG({width:1,height:1}))
  await page.route(media,r=>r.fulfill({body:bytes,contentType:'image/png'}))
  try{
    await open('?view=list&selected='+line.id)
    await page.locator('.rx-segments[data-version="first-photo"]').first().waitFor()
    await page.locator('.rx-gallery:visible').first().getByRole('button',{name:label('Next image','Imagem seguinte')}).click()
    await page.locator('.rx-segments[data-version="fixture-v2"]').first().waitFor()
    await page.locator('.rx-segments [data-binding=entry-pitch]').first().click()
    await page.locator('.rx-gallery [data-path=upper][data-selected=false]').first().waitFor()
    await checkSegmentGallery(page,label)
  }finally{await page.unroute(detail);await page.unroute(media)}
}

async function cliffPlateCheck(page,open,label){
  const detail='**/api/v1/explorer/detail?*',media='**/api/v1/explorer/media/**'
  const images=['7','8'].map(k=>({sha256:k.repeat(64),id:'guide-plate:'+k.repeat(64),kind:'PHOTO',status:'READY',provider:'CATALOG'}))
  const links=images.map((m,i)=>({...m,problemIds:i?['r']:['n','r']}))
  const view={ancestors:[],access:[],children:[],counts:{climbs:0},media:links}
  const cliff={...route,kind:'CLIFF',parentId:null,media:images,details:{},view:{...view,record:{}}}
  const child=(id,name,printedLabel)=>({...route,id,name,parentId:cliff.id,media:images,
    view:{...view,record:{printedLabel}},details:{gradeValue:'6b'}})
  const records={r:child('r','Unnamed climb · X10','X10'),n:child('n','Second','Y8')}
  await page.route(detail,r=>r.fulfill({json:records[new URL(r.request().url()).searchParams.get('id')]??cliff}))
  const bytes=PNG.sync.write(new PNG({width:30,height:20}))
  await page.route(media,r=>r.fulfill({body:bytes,contentType:'image/png'}))
  try{
    await open(selected)
    const gallery=page.locator('.rx-gallery:visible')
    const marks=gallery.locator('.rx-num')
    await gallery.locator('img[src$="'+images[0].sha256+'"]').waitFor()
    await marks.nth(1).waitFor()
    assert.deepEqual(await marks.allTextContents(),['Y8','X10'])
    await gallery.getByText(label('Unnamed route','Via sem nome'),{exact:true}).waitFor()
    await gallery.getByRole('button',{name:label('Next image','Imagem seguinte')}).click()
    await gallery.locator('img[src$="'+images[1].sha256+'"]').waitFor()
    await marks.first().waitFor()
    assert.deepEqual(await marks.allTextContents(),['X10'])
    assert.equal(await gallery.locator('.rx-guide-overlay').count(),0)
    await marks.first().click()
    const title=page.locator('.rx-detail:visible h2').first()
    await title.filter({hasText:'X10'}).waitFor()
    assert.equal((await title.innerText()).split('X10').length,2)
    await gallery.locator('img[src$="'+images[1].sha256+'"]').waitFor()
    const enlarge=gallery.getByRole('button',{name:label('Enlarge','Ampliar'),exact:true})
    const modal=page.getByRole('dialog')
    const heading=modal.locator('[data-ui=modal-title]')
    await enlarge.click()
    await heading.getByText('X10 · '+label('Unnamed route','Via sem nome'),{exact:true}).waitFor()
    await page.keyboard.press('Escape')
    await modal.waitFor({state:'hidden'})
    await open('?view=list&selected=n')
    const image=gallery.locator('img[src$="'+images[0].sha256+'"]')
    await image.evaluate(img=>img.decode())
    // Measure the contained artwork, excluding any letterboxing.
    const fit=img=>img.evaluate(async el=>{
      await el.decode()
      return Math.min(el.clientWidth,el.clientHeight*el.naturalWidth/el.naturalHeight)
    })
    const inline=await fit(image)
    const location=page.url()
    await enlarge.focus()
    await page.keyboard.press('Enter')
    const selectedMark=heading.getByText('Y8 · Second',{exact:true})
    await selectedMark.waitFor()
    assert.ok(await selectedMark.evaluate(el=>{
      const b=el.getBoundingClientRect()
      return b.left>=0 && b.right<=innerWidth && b.top>=0 && b.bottom<=innerHeight &&
        el.contains(document.elementFromPoint(b.left+b.width/2,b.top+b.height/2))
    }))
    assert.doesNotMatch(await heading.innerText(),/X10/)
    assert.match(await heading.innerText(),/6b/)
    const surface=modal.locator('.rx-lightbox')
    const enlarged=surface.locator('img[src$="'+images[0].sha256+'"]')
    const fitted=await fit(enlarged)
    assert.ok(fitted>inline,JSON.stringify({inline,fitted}))
    const width=page.viewportSize().width
    if(width<768)assert.ok(fitted>=width-2)
    assert.equal(await modal.locator('.rx-guide-overlay,[role=radio]').count(),0)
    await modal.getByRole('button',{name:label('Zoom','Ampliar'),exact:true}).click()
    assert.ok(await fit(enlarged)>fitted*1.5)
    await surface.focus()
    await page.keyboard.press('ArrowRight')
    await page.waitForFunction(()=>document.querySelector('.rx-lightbox')?.scrollLeft>0)
    await selectedMark.waitFor()
    await modal.getByRole('button',{name:label('Fit','Ajustar'),exact:true}).click()
    assert.equal(await fit(enlarged),fitted)
    await page.keyboard.press('Escape')
    await modal.waitFor({state:'hidden'})
    assert.equal(page.url(),location)
    assert.ok(await enlarge.evaluate(el=>document.activeElement===el))
    await gallery.locator('button[aria-current=true]').filter({hasText:'Second'}).waitFor()
    records.n.details.verification={unverified:[{field:'printedLabel'}]}
    await open('?view=list&selected=n')
    await enlarge.click()
    await heading.waitFor()
    assert.equal(await heading.innerText(),label('Marked illustration','Ilustração marcada'))
    await page.keyboard.press('Escape')
    await modal.waitFor({state:'hidden'})
    // A trace adds a digital version after publication. A click from the
    // original must still land on that original in the new route drawer.
    const printed=links[1], clean='9'.repeat(64)
    const frame={...images[1],id:'guide-frame:'+clean,sha256:clean,revisionId:'trace'}
    const trace={contract:'rockexplorer.trace.v2',version:'trace',origin:printed.id,original:printed.sha256,clean,
      size:[300,200],lines:[{climbId:'r',label:'X10',points:[{x:.5,y:.9},{x:.5,y:.2}]}]}
    for(const record of [cliff,records.r]){
      record.media=record.view.media=[printed,frame]
      record.details={ownerTraces:[trace],gradeValue:null}
    }
    await open(selected)
    const digital=gallery.locator('img[src$="'+clean+'"]')
    await digital.waitFor()
    await gallery.getByText('Original',{exact:true}).click()
    const original=gallery.locator('img[src$="'+printed.sha256+'"]')
    await original.waitFor()
    await marks.filter({hasText:'X10'}).click()
    await gallery.locator('button[aria-current=true] .rx-num').filter({hasText:'X10'}).waitFor()
    await original.waitFor()
    assert.equal(await gallery.locator('.rx-guide-overlay').count(),0)
    await gallery.getByText(label('Digital topo','Croqui digital'),{exact:true}).click()
    await digital.waitFor()
    console.log('Passed enlarged original, selected mark and keyboard',width,inline,fitted)
  }finally{await page.unroute(detail);await page.unroute(media)}
}

async function problemGradeCheck(page,open,label){
  const detail='**/api/v1/explorer/detail?*'
  const readings=[{text:'IV',kind:'TABLE',sourceDate:'2001'}]
  const record={...route,kind:'PROBLEM',details:{gradeValue:null,information:{gradeReadings:readings}}}
  await page.route(detail,r=>r.fulfill({json:record}))
  try{
    const panel=page.locator('.rx-detail:visible')
    const heading=panel.locator('h2 .rx-grade')
    const unknown=label('Source grades · unconfirmed','Graus na fonte · por confirmar')
    await open(selected)
    await panel.getByText(unknown,{exact:true}).waitFor()
    await panel.getByText(label('Canonical grade','Grau confirmado'),{exact:true}).waitFor()
    await panel.getByText(label('IV Table · 2001','IV Tabela · 2001'),{exact:true}).waitFor()
    assert.equal(await heading.count(),0)
    readings[0].text='6A seated'
    readings.push({text:'6B high start',kind:'SCHEMATIC',sourceDate:'2001'})
    readings.push({text:'5 standing',kind:'PHOTO_CAPTION',sourceDate:'2002'})
    record.details.gradeValue='6A'
    await open(selected)
    await heading.filter({hasText:/^6A$/}).waitFor()
    const section=panel.locator('section').filter({has:page.getByRole('heading',{name:label('Grades in sources','Graus nas fontes')})}).last()
    assert.deepEqual(await section.locator('p').allInnerTexts(),[
      label('6A seated Table · 2001','6A seated Tabela · 2001'),
      label('6B high start Schematic · 2001','6B high start Esquema · 2001'),
      label('5 standing Photo caption · 2002','5 standing Legenda da fotografia · 2002')])
    assert.equal(await panel.getByText(unknown,{exact:true}).count(),0)
  }finally{await page.unroute(detail)}
}

async function conditionalCheck(page,open,label){
  const detail='**/api/v1/explorer/detail?*'
  const routeContext={discipline:'DWS',classifications:['Traverse'],noUnconditionalGrade:true,options:[
    {condition:'Start A',system:'French',value:'6a',basis:'BASELINE'},
    {condition:'Start B',system:'French',value:'6c',basis:'EXACT'}]}
  const item={...route,details:{routeContext,gradeValue:null,information:{gradeReadings:[{kind:'TABLE',text:'Original notation'}]}}}
  await page.route(detail,r=>r.fulfill({json:item}))
  try{
    await open(selected)
    const panel=page.locator('.rx-detail:visible')
    const facts=panel.locator(':scope > div > .rx-route-facts')
    await facts.getByText(label('Deep-water solo','Psicobloc'),{exact:true}).waitFor()
    const text=await facts.innerText()
    for(const reading of ['Traverse','Start A · French 6a','Start B · French 6c'])assert.ok(text.includes(reading),text)
    assert.equal(await panel.locator('h2 .rx-grade').count(),0)
    const box=await facts.boundingBox()
    assert.ok(box && box.y>=0 && box.y+box.height<=page.viewportSize().height)
    assert.ok((await panel.innerText()).includes('Original notation'))
  }finally{await page.unroute(detail)}
}

async function pitchCheck(page,open,label){
  const detail='**/api/v1/explorer/detail?*'
  const children=[{id:'p1',kind:'PITCH',name:'Lower',grade:null,roped:{protectionStyle:'TRAD',lengthMetres:17}},
    {id:'p2',kind:'PITCH',name:'Upper',grade:'6a',roped:{protectionStyle:'SPORT',boltCount:0,lengthMetres:21}}]
  const record={...route,view:{ancestors:[],access:[],counts:{climbs:0},children},
    details:{pitchCount:1,information:{gradeReadings:[{text:'6a? / A0',kind:'TABLE'},{text:'V+',kind:'SCHEMATIC'}],classifications:[{text:'Sport'},{text:'Classical'}]}}}
  const styles=['Option A','Option B'].map((text,i)=>({id:String(i),text,sourceId:'g',kind:'STYLE',evidenceIds:['e']}))
  const sector={id:'s',kind:'SECTOR',name:'Test sector',view:{record:{visibility:'PUBLIC'}},details:{},description:'Access: Walk from gate'}
  const area={id:'a',kind:'AREA',name:'Test area',view:{record:{visibility:'PUBLIC'}},details:{}}
  const pitch={id:'p1',kind:'PITCH',view:{record:{printedLabel:'L1'}},details:{protectionStyle:'UNKNOWN',information:{classifications:styles}}}
  await page.route(detail,r=>r.fulfill({json:({s:sector,p1:pitch,a:area})[new URL(r.request().url()).searchParams.get('id')]??record}))
  try{
    await open(selected)
    const panel=page.locator('.rx-detail:visible')
    await panel.getByText(label('6a? / A0 Table','6a? / A0 Tabela'),{exact:true}).waitFor()
    await panel.getByText(label('V+ Schematic','V+ Esquema'),{exact:true}).waitFor()
    assert.ok((await panel.innerText()).includes(label('Canonical grade','Grau confirmado')))
    assert.equal(await panel.getByText(label('Pitches','Largos'),{exact:true}).count(),0)
    record.details.route={pitchIds:['p2','p1'],pitchSequenceComplete:true,statedPitchCount:2,descents:[],startDirections:''}
    await open(selected)
    const rows=panel.locator('ol > li')
    await rows.nth(1).waitFor()
    assert.match(await rows.nth(0).innerText(),/Upper.*6a.*21 m.*0/s)
    assert.match(await rows.nth(1).innerText(),/Lower.*17 m/s)
    assert.equal(await panel.getByText('Upper',{exact:true}).count(),1)
    Object.assign(children[0],{name:'Unnamed climb · L1',printedLabel:'L1',roped:{protectionStyle:'UNKNOWN',boltCount:5}})
    record.details.protectionStyle='UNKNOWN'
    record.details.information.classifications=styles
    record.view.ancestors=[{id:'s',kind:'SECTOR',name:sector.name}]
    await open(selected)
    await panel.getByText('Walk from gate').waitFor()
    await rows.nth(1).getByText('L1',{exact:true}).waitFor()
    await panel.locator('ol > li').filter({hasText:/Option A.*Option B/}).first().waitFor()
    assert.match(await rows.nth(1).innerText(),/Option A.*Option B.*5/s)
    assert.doesNotMatch(await panel.innerText(),/Unnamed climb|No parking or approach|Ainda sem estacionamento/)
    assert.equal((await panel.innerText()).split('Option A').length,3)
    record.description='Access: Use local path'
    await open(selected)
    await panel.getByText('Use local path').waitFor()
    assert.equal(await panel.getByText('Walk from gate').count(),0)
    record.description=''
    sector.description=''
    sector.parentId=area.id
    record.view.ancestors.unshift({id:area.id,name:area.name,kind:area.kind})
    const direction={id:'rockingest:directions',kind:'SITE_PRACTICE',text:'Area path'}
    const capacity={kind:'CAPACITY_LIMIT',text:'Group size',capacity:{maximum:7,unit:'CLIMBERS_PER_PLACE'}}
    area.details.information={accessRules:[direction,capacity]}
    sector.details.information={accessRules:[{...capacity,capacity:{maximum:2,unit:'CLIMBERS_PER_SECTOR'}}]}
    record.details.accessNotices=[{placeId:'a',placeName:area.name,text:capacity.text}]
    await open(selected)
    await panel.getByText('Area path').waitFor()
    await panel.getByText(label('7 climbers per place','7 escaladores por local'),{exact:false}).waitFor()
    await panel.getByText(label('2 climbers per sector','2 escaladores por setor'),{exact:false}).waitFor()
    assert.equal((await panel.innerText()).split('Group size').length,3)
    area.details.information.accessRules.push({kind:'CLOSURE',text:'Annual pause',recurrence:{start:'12-01',end:'02-28'}},
      {kind:'PERMISSION',text:'Ask first',mandatory:true,validUntil:'2030-01-15'})
    await open(selected)
    await panel.getByText(/12-01.*02-28/).waitFor()
    await panel.getByText(/2030-01-15/).waitFor()
    assert.equal(await panel.getByText('Area path').count(),0)
    area.details.information.accessRules=[direction]
    sector.details.information.accessRules=[{kind:'SITE_PRACTICE',id:'rockingest:withheld',text:'Check locally'}]
    await open(selected)
    await panel.getByText('Check locally',{exact:false}).waitFor()
    assert.equal(await panel.getByText('Area path').count(),0)
  }finally{await page.unroute(detail)}
}

async function originalTopoCheck(page,open,label){
  const root='/api/v2/catalog/source-evidence'
  const raster='8219b9c9-a516-5924-a3f6-a6b37713684d'
  const original={book:'sample',title:'Granite',page:1,raster}
  const detail='**/api/v1/explorer/detail?*'
  const evidence='**/api/v2/catalog/source-evidence**'
  const sheet={title:'North',number:1,terms:['Silver Fern'],caption:'',part:'Test',raster}
  const book={id:'sample',title:'Granite',web:false}
  const bytes=PNG.sync.write(new PNG({width:10,height:20}))
  const bare={kind:'PHOTO',id:'ref',sha256:'f'.repeat(64),status:'READY'}
  const media='**/api/v1/explorer/media/'+bare.sha256+'*'
  let record={...route,kind:'BOULDER',hasProblems:true,media:[bare],details:{originals:[original]}}
  let failed=false
  await page.route(media,r=>r.fulfill({body:bytes,contentType:'image/png'}))
  await page.route(detail,r=>r.fulfill({json:record}))
  await page.route(evidence,r=>{
    const url=new URL(r.request().url())
    assert.equal(url.searchParams.get('collection'),'original-topos')
    if(url.pathname===root)return r.fulfill({json:url.searchParams.has('book')?
      {...book,pages:[sheet,{...sheet,number:2}]}:[{...book,count:2}]})
    assert.equal(url.pathname,root+'/'+raster+'/raster')
    if(failed)return r.abort()
    return r.fulfill({body:bytes,contentType:'image/png'})
  })
  try{
    await open(selected)
    const preview=async()=>page.waitForFunction(()=>document.querySelector('.rx-original img')?.naturalWidth===10)
    await preview()
    const gallery=page.locator('.rx-gallery:visible')
    assert.ok(await gallery.evaluate(el=>el.scrollWidth<=el.clientWidth+2))
    await page.getByText(label('Photos (1)','Fotos (1)'),{exact:true}).click()
    await gallery.locator('img[src$="'+bare.sha256+'?tone=photo-v1"]').waitFor()
    await gallery.getByRole('button',{name:label('Original lighting','Luz original')}).click()
    await gallery.locator('img[src$="'+bare.sha256+'"]').waitFor()
    await gallery.getByRole('button',{name:label('Auto brightness','Brilho automático')}).click()
    await gallery.locator('img[src$="'+bare.sha256+'?tone=photo-v1"]').waitFor()
    await page.getByText(label('Guide','Guia'),{exact:true}).click()
    await preview()
    failed=true
    await open(selected)
    await gallery.locator('img[src$="'+bare.sha256+'?tone=photo-v1"]').waitFor()
    failed=false
    const maps=page.getByRole('button',{name:label('Original guide map','Mapa original do guia'),exact:true})
    const related=page.getByRole('button',{name:/Related guide pages|Páginas relacionadas do guia/})
    const full={...bare,id:'sheet',kind:'SOURCE_MAP',attribution:'Archive edition 2020 — Northern coast and remote islands · HISTORICAL',source:{mapId:'own',page:9,printedPage:17,role:'PAGE'}}
    const figure={...full,id:'crop',sha256:'e'.repeat(64),source:{...full.source,role:'FIGURE'}}
    const crop='**/api/v1/explorer/media/'+figure.sha256
    await page.route(crop,r=>r.fulfill({body:bytes,contentType:'image/png'}))
    try{
      const archived={...bare,id:'archived',kind:'SOURCE_MAP',attribution:'Archived source',
        source:{role:'WEB',mapId:'web',purpose:'HISTORICAL',web:{gallery:2,entry:5,variant:'original'}}}
      for(const role of [viewer,developer]){
        const previous=access
        access=role
        record={...route,kind:'AREA',details:{},media:[archived,{...figure,source:{...full.source,mapId:"other",order:1}}]}
        await open(selected)
        const caption=label('Historical reference','Referência histórica')
        const notice=label('Current access and safety are unverified','Acesso atual e segurança por verificar')
        const compact=page.locator('.rx-gallery:visible').first()
        await compact.getByText(caption,{exact:false}).first().waitFor()
        assert.ok((await compact.innerText()).includes(notice))
        assert.doesNotMatch(await compact.innerText(),/PDF|Page |Página /)
        await maps.click()
        const summary=page.locator('.rx-map-caption:visible')
        await summary.waitFor()
        assert.ok((await summary.innerText()).includes(archived.attribution))
        assert.ok((await summary.innerText()).includes(caption))
        assert.ok(await summary.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&el.getBoundingClientRect().right<=innerWidth))
        const frame=page.locator('.rx-lightbox:visible')
        await frame.locator('img[src$="'+archived.sha256+'"]').waitFor()
        const alt=await frame.locator('img').getAttribute('alt')
        assert.ok(alt.includes(caption)&&alt.includes(' 2')&&alt.includes(' 5')&&!alt.includes('PDF'))
        await page.getByRole('button',{name:label('Close','Fechar'),exact:true}).last().click()
        access=previous
        console.log('Passed web map',role.development,page.viewportSize().width)
      }
      const diagram={...figure,source:{...full.source,mapId:'lines',order:2,page:10,printedPage:19}}
      const pair=[full,diagram]
      const artworkPurposes=pair.map(({id,source,sha256},i)=>({
        mapId:source.mapId,id,hash:sha256,purpose:i?'ROUTE_DIAGRAM':'ACCESS_DRAWING'}))
      const names=[label('Access illustration','Ilustração de acesso'),label('Route diagram','Esquema de vias')]
      for(const role of [viewer,developer]){
        const previous=access
        access=role
        record={...route,kind:'SECTOR',media:pair,details:{artworkPurposes}}
        await open(selected)
        for(const [i,name] of names.entries()){
          const card=page.locator('.rx-gallery:visible').filter({has:page.getByText(name,{exact:true})})
          await card.locator('img[src$="'+pair[i].sha256+'"]').waitFor()
          if(i)assert.doesNotMatch(await card.innerText(),/Paths shown|caminhos assinalados|Guide map|Mapa do guia/)
        }
        await page.getByRole('button',{name:label('Original guide artwork','Ilustrações originais do guia'),exact:true}).click()
        const select=page.locator('.rx-map-select select:visible')
        for(const [i,name] of names.entries()){
          await select.selectOption(String(i))
          await page.locator('.rx-lightbox:visible img[src$="'+pair[i].sha256+'"]').waitFor()
          assert.ok((await page.locator('.rx-map-caption:visible').innerText()).includes(name))
        }
        await page.getByRole('button',{name:label('Close','Fechar'),exact:true}).last().click()
        access=previous
      }
      console.log('Passed independent artwork roles',page.viewportSize().width)
      const right={...full,id:'leaf',sha256:'2'.repeat(64),source:{...full.source,page:10,printedPage:18}}
      const stale={...bare,id:'derived',sha256:'3'.repeat(64)}
      const joined={...figure,attribution:figure.attribution+' · PDF p. 9–10',
        source:{...figure.source,joinedPages:[9,10]}}
      const rightUrl='**/api/v1/explorer/media/'+right.sha256
      await page.route(rightUrl,r=>r.fulfill({body:bytes,contentType:'image/png'}))
      try{
        const spread={kind:'spread',maps:['own','retired'],pages:[9,10],inputs:[full.sha256,right.sha256],sha:stale.sha256}
        record={...route,kind:'AREA',details:{guideVisuals:[spread]},media:[right,joined,full,stale]}
        await open(selected)
        const compact=page.locator('.rx-gallery:visible').first()
        await compact.locator('img[src$="'+joined.sha256+'"]').waitFor()
        assert.match(await compact.innerText(),/PDF 9–10/)
        await maps.click()
        const control=page.locator('.rx-map-select select:visible')
        assert.equal(await control.locator('option').count(),3)
        for(const [index,m] of [joined,full,right].entries()){
          await control.selectOption(String(index))
          await page.locator('.rx-lightbox:visible img[src$="'+m.sha256+'"]').waitFor()
          const caption=await page.locator('.rx-map-caption:visible').innerText()
          assert.ok(caption.includes('PDF '+m.source.page)&&caption.includes(String(m.source.printedPage)))
          assert.equal(caption.match(/PDF/g)?.length,1)
          assert.ok(caption.includes(full.attribution))
        }
        await page.getByRole('button',{name:label('Close','Fechar'),exact:true}).last().click()
        console.log('Passed signed spread and both leaves',page.viewportSize().width)
      }finally{await page.unroute(rightUrl)}
      record={...route,kind:'AREA',details:{originals:[original]},media:[full,figure]}
      await open(selected)
      await maps.click()
      const box=page.locator('.rx-lightbox:visible')
      await box.locator('img[src$="'+figure.sha256+'"]').waitFor()
      const choose=page.locator('.rx-ink-select select:visible')
      assert.match(await choose.innerText(),/PDF 9.*17/)
      const chosen=page.locator('.rx-map-caption:visible')
      for(const option of await choose.locator('option').allTextContents()){
        assert.ok(option.includes(full.attribution))
        assert.doesNotMatch(option,/Purpose not recorded|Finalidade por indicar/)
      }
      const checkSelection=async()=>{
        assert.equal(await chosen.innerText(),await choose.locator('option:checked').innerText())
        assert.ok(await chosen.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&el.getBoundingClientRect().right<=innerWidth))
        assert.ok(await choose.evaluate(el=>{
          const b=el.getBoundingClientRect()
          return document.elementFromPoint(b.left+b.width/2,b.top+b.height/2)===el
        }))
      }
      await checkSelection()
      await choose.selectOption('1')
      await checkSelection()
      await box.locator('img[src$="'+full.sha256+'"]').waitFor()
      await page.waitForFunction(()=>document.querySelector('.rx-lightbox img')?.naturalWidth===10)
      await page.getByRole('button',{name:label('Close','Fechar'),exact:true}).last().click()
      await related.click()
      await page.waitForFunction(()=>document.querySelector('.rt-pages img')?.naturalWidth===10)
      record={...record,kind:'REGION',media:[]}
      await open(selected)
      await related.waitFor()
      assert.equal(await maps.count(),0)
      await page.locator('.rx-detail:visible').getByText(/No map assigned|Sem mapa atribuído/).waitFor()
      await related.click()
      await page.locator('.rt-pages img').first().waitFor()
      console.log('Passed assigned map and related guide pages',page.viewportSize().width)
      const hashes=['4','5','6','7','8','9'].map(c=>c.repeat(64))
      const paths=hashes.map(hash=>'**/api/v1/explorer/media/'+hash)
      const previous=access
      try{
        for(const path of paths)await page.route(path,r=>r.fulfill({body:bytes,contentType:'image/png'}))
        for(const [fixture,check] of [[assignedMaps,checkMapGroups],[withCatalogueCrop,checkCatalogueCrop]]){
          record={...route,...fixture(hashes,route.id)}
          for(const role of [viewer,developer]){
            access=role
            await open(selected)
            await maps.click()
            await check(page,record)
            await page.getByRole('button',{name:label('Close','Fechar'),exact:true}).last().click()
          }
        }
      }finally{
        access=previous
        for(const path of paths)await page.unroute(path)
      }
    }finally{await page.unroute(crop)}
    record={...route,details:{...route.details,originals:[original]}}
    await open(selected)
    const link=page.getByRole('button',{name:label('Guide reference','Referência do guia'),exact:true})
    await link.waitFor()
    assert.equal(await page.locator('.rx-original').count(),0)
    await link.click()
    await page.waitForFunction(()=>document.querySelector('.rt-pages img')?.naturalWidth===10)
    await page.getByRole('button',{name:label('Two pages','Duas páginas')}).click()
    await page.locator('.rt-pages img').nth(1).waitFor()
    await page.locator('.rt-header input').fill('Silver')
    await page.locator('.rt-results button').last().click()
    await page.locator('.rt-pages img').first().waitFor()
    assert.equal(new URL(page.url()).searchParams.get('sheet'),'2')
    await page.getByRole('button',{name:label('All topos','Todos os croquis')}).click()
    await page.locator('.rt-shelf .rt-book').click()
    await page.locator('.rt-pages img').waitFor()
    assert.ok(await page.locator('.rt-reader').evaluate(el=>el.scrollWidth<=el.clientWidth+2))
    console.log('Passed original topo, source raster, spread, index and shelf')
  }finally{await page.unroute(detail);await page.unroute(evidence);await page.unroute(media)}
}

async function galleryCheck(page,open,action){
  const sheet=new PNG({width:400,height:400})
  sheet.data.fill(255)
  for(let y=5;y<395;y++) for(let x=5;x<395;x++){
    if(Math.abs(y-200)<4||Math.abs(x-200)<4)continue
    const i=4*(400*y+x)
    sheet.data.fill(x<200?(x+y)%2*90:170,i,i+3)
  }
  const bytes=PNG.sync.write(sheet)
  const raw='a'.repeat(64),output='b'.repeat(64),published='c'.repeat(64)
  const source={id:'raw',kind:'PHOTO',provider:'CATALOG',sha256:raw,status:'READY'}
  const preparation={owner:'ROCKINGEST',schemaVersion:1,recipe:'topo-cleanup-v1',verificationId:'checked',
    originalSha256:raw,outputSha256:output,outcome:'CLEANED'}
  const record={...route,details:{...route.details,originals:[{book:'sample',title:'Granite',page:1,raster:'unused'}]},media:[source,{...source,id:'clean',sha256:output,
    preparation},
    {...source,id:'render',kind:'TOPO',sha256:published,preparation,revisionId:'r',publication:{preparationEvidenceId:'checked',
      imageSha256:published,revisionId:'r',originalSha256:raw,photoSha256:output,
      routes:[{climbId:'other',number:1,start:[40,100]},{climbId:route.id,number:4,start:[40,300]},
        {climbId:'neighbour',number:7,start:[60,300]}]}},
    {...source,id:'map',kind:'SOURCE_MAP'}]}
  const detail='**/api/v1/explorer/detail?*',media='**/api/v1/explorer/media/*'
  const list='**/api/v1/explorer/items?parent=cliff*',editor='**/development/api/v1/rockdev/climbing/records/neighbour'
  const neighbour={...route,id:'neighbour',name:'',description:'Start seated.\nExit left.',grade:null,spatial:{point:null}}
  const updates=[]
  await page.route(detail,r=>r.fulfill({json:record}))
  await page.route(list,r=>r.fulfill({json:{...pageData,items:[neighbour,route],total:2}}))
  await page.route(editor,r=>{
    if(r.request().method()==='PATCH'){
      const change=r.request().postDataJSON()
      updates.push(change)
      Object.assign(neighbour,change.patch,{revision:2})
    }
    return r.fulfill({json:r.request().method()==='GET'?neighbour:{record:neighbour}})
  })
  await page.route(media,r=>r.fulfill({contentType:'image/png',body:bytes}))
  try{
    access={...developer,actions:[]}
    await open(selected)
    const gallery=page.locator('.rx-gallery:visible')
    const editDescription=gallery.getByRole('button',{name:/^Edit description · 7/})
    await gallery.getByText('Start seated. Exit left.').waitFor()
    assert.equal(await editDescription.count(),0)
    access=developer
    await open(selected)
    const frame=gallery.locator('.rx-frame')
    await frame.waitFor()
    assert.equal(await gallery.locator('.rx-num').allTextContents().then(x=>x.join(',')),'4,7')
    await gallery.getByText(route.description).waitFor()
    await gallery.getByText('Start seated. Exit left.').waitFor()
    assert.equal(await gallery.locator('.rx-description').last().textContent(),neighbour.description)
    assert.match(await gallery.innerText(),/1 \/ 2/)
    assert.equal(await frame.locator('img').evaluate(img=>parseFloat(img.style.top)<-100),true)
    await action('Enlarge').click()
    await page.locator('.rx-lightbox .rx-frame').waitFor()
    const header=page.getByRole('dialog').locator('[data-ui=modal-title]')
    await header.getByText('4 · Silver Fern',{exact:true}).waitFor()
    await page.getByRole('dialog').getByRole('button',{name:'Next image'}).click()
    await page.locator('.rx-lightbox img[src$="'+raw+'"]').waitFor()
    assert.equal(await header.innerText(),'Guide map')
    await page.getByRole('dialog').getByRole('button',{name:'Previous image'}).click()
    await header.getByText('4 · Silver Fern',{exact:true}).waitFor()
    await action('Zoom').click()
    await page.locator('.rx-lightbox[data-zoom=true] .rx-frame').waitFor()
    await page.getByRole('dialog').getByRole('button',{name:'Close',exact:true}).click()
    await gallery.getByRole('button',{name:'Next image'}).click()
    await gallery.getByText('Guide map').waitFor()
    assert.equal(await frame.count(),0)
    assert.equal(await gallery.locator('img').getAttribute('src'),'/api/v1/explorer/media/'+raw)
    await gallery.getByRole('button',{name:'Previous image'}).click()
    await editDescription.click()
    const description=page.getByRole('textbox',{name:'Description',exact:true})
    assert.equal(await description.inputValue(),neighbour.description)
    await description.fill('Start seated.\nExit right.')
    await action('Save').click()
    await page.getByText('Saved',{exact:true}).waitFor()
    assert.equal(updates.length,1)
    assert.equal(updates[0].expectedRevision,1)
    assert.deepEqual(updates[0].patch,{description:'Start seated.\nExit right.'})
    await page.goBack()
    await gallery.getByText('Start seated. Exit right.').waitFor()
    await page.reload()
    await gallery.getByText('Start seated. Exit right.').waitFor()
    // Two entries from a larger sheet share one view. Guide labels
    // replace both the visible ordinals and the legend together.
    record.details.guideLayers=[{revisionId:'r',imageSha256:published,photoSha256:output,lines:[
      {climbId:route.id,label:'5',points:[{x:.1,y:.75},{x:.1,y:.6}]},
      {climbId:'neighbour',label:'6',points:[{x:.15,y:.75},{x:.2,y:.6}]}]}]
    record.details.guidePanels=[{imageSha256:published,imageSize:[400,400],box:[0,200,200,400],
      links:[{id:route.id,number:4},{id:'neighbour',number:7}]}]
    await page.reload()
    await gallery.locator('.rx-guide-overlay').waitFor()
    assert.deepEqual(await gallery.locator('.rx-num').allTextContents(),['5','6'])
    assert.equal(await gallery.locator('g[data-selected=true]').count(),1)
    assert.equal(await gallery.getByText('Hide lines').count(),0)
    record.details.guideLayers[0].reviewed=[{box:[0,200,200,400],imageSize:[400,400],
      order:['neighbour',route.id],legacy:'unused',placements:{[route.id]:{x:.77,y:.24,point:0,via:[{x:.65,y:.45}]}}}]
    await page.reload()
    await gallery.locator('.rx-guide-overlay').waitFor()
    assert.deepEqual(await gallery.locator('.rx-num').allTextContents(),['6','5'])
    const badge='[data-label="5"] text'
    const labelPosition=target=>target.locator(badge).evaluate(el=>[+el.getAttribute('x'),+el.getAttribute('y')])
    assert.deepEqual(await labelPosition(gallery),[154,48])
    assert.equal(await gallery.locator('polyline[points="154,48 130,90 40,100"]').count(),2)
    assert.equal(await gallery.locator('g[data-selected=true]').count(),1)
    assert.equal(await gallery.getByText('Hide lines').count(),0)
    await action('Enlarge').click()
    const dialog=page.getByRole('dialog')
    await dialog.getByText('5 · Silver Fern').waitFor()
    assert.equal(await dialog.getByText('Hide lines').count(),0)
    await action('Zoom').click()
    await dialog.getByText('Original',{exact:true}).click()
    await dialog.locator('.rx-lightbox[data-zoom=true] img[src$="'+raw+'"]').waitFor()
    assert.equal(await dialog.locator('.rx-guide-overlay').count(),0)
    await header.getByText('5 · Silver Fern',{exact:true}).waitFor()
    await dialog.getByText('Digital topo',{exact:true}).click()
    await dialog.locator('.rx-lightbox[data-zoom=true] .rx-guide-overlay').waitFor()
    assert.deepEqual(await labelPosition(dialog),[154,48])
    await dialog.getByRole('button',{name:'Close',exact:true}).click()
    // A reviewed native-resolution frame replaces the small page crop, including its Original.
    const high='d'.repeat(64),ink='e'.repeat(64)
    const assets=[high,ink].map(sha256=>({...source,id:'guide-frame:'+sha256,sha256}))
    record.media.push(...assets,{...source,provider:'ROCKDEV',id:'legacy',sha256:'f'.repeat(64)})
    record.details.uploadedPhotos=[]
    const guideLayer=record.details.guideLayers[0]
    guideLayer.frames=[{clean:high,original:ink,size:[1600,1200],lines:[...guideLayer.lines].reverse()}]
    await page.reload()
    await gallery.locator('.rx-guide-overlay').waitFor()
    await gallery.locator('img[src$="'+high+'"]').waitFor()
    assert.deepEqual(await gallery.locator('.rx-num').allTextContents(),['6','5'])
    assert.match(await gallery.innerText(),/1 \/ 2/)
    await gallery.getByText('Original',{exact:true}).click()
    await gallery.locator('img[src*="'+ink+'"]').waitFor()
    assert.equal(await gallery.locator('.rx-guide-overlay').count(),0)
    // A guide reuses a photograph with different ink per printed problem.
    const extraInk='9'.repeat(64)
    record.media.push({...source,id:'guide-frame:'+extraInk,sha256:extraInk})
    guideLayer.frames[0].lines=guideLayer.frames[0].lines.map(l=>({...l,originalSha256:l.climbId===route.id?extraInk:ink}))
    await page.reload()
    await gallery.locator('.rx-guide-overlay').waitFor()
    await gallery.getByText('Original',{exact:true}).click()
    await gallery.locator('img[src*="'+extraInk+'"]').waitFor()
    assert.deepEqual(await gallery.locator('.rx-num').allTextContents(),['5'])
    assert.equal(await gallery.locator('.rx-ink-select').count(),0)
    {
      const holder={...record,id:'wall',kind:'BOULDER',media:record.media.filter(m=>m.id!=='map'),
        view:{children:[route,neighbour],ancestors:[],access:[],counts:{climbs:2},media:[],record:{}}}
      const path='**/api/v1/explorer/detail?id=wall'
      await page.route(path,r=>r.fulfill({json:holder}))
      await open('?view=list&selected=wall')
      await gallery.locator('.rx-guide-overlay').waitFor()
      assert.equal(await gallery.count(),1)
      await gallery.getByText('Original',{exact:true}).click()
      const choose=gallery.locator('.rx-ink-select select')
      assert.deepEqual(await choose.locator('option').allTextContents(),['6','5'])
      await choose.selectOption(extraInk)
      await gallery.locator('img[src*="'+extraInk+'"]').waitFor()
      assert.deepEqual(await gallery.locator('.rx-num').allTextContents(),['5'])
      await action('Enlarge').click()
      await dialog.locator('.rx-ink-select select').selectOption(ink)
      await dialog.locator('img[src*="'+ink+'"]').waitFor()
      await dialog.getByRole('button',{name:'Close',exact:true}).click()
      await gallery.getByText('Digital topo',{exact:true}).click()
      await gallery.locator('.rx-guide-overlay').waitFor()
      assert.deepEqual(await gallery.locator('.rx-num').allTextContents(),['6','5'])
      await page.unroute(path)
    }
    {
      const printed={...source,id:'guide-photo:'+raw,problemIds:[route.id,neighbour.id]}
      const background={...source,id:'guide-frame:'+high,sha256:high,revisionId:'trace'}
      const lines=[{climbId:route.id,label:'5',points:[{x:.1,y:.75},{x:.1,y:.6},{x:.1,y:.5},{x:.1,y:.2}],
        gaps:[1],placement:{x:.16,y:.8,point:0}},guideLayer.lines[1]]
      const trace={contract:'rockexplorer.trace.v2',version:'trace',origin:printed.id,original:raw,clean:high,size:[400,400],lines}
      // A differently encoded printing already has a legacy drawing.
      const prior='7'.repeat(64)
      const scan={...source,id:'prior',sha256:prior,imageView:{role:'ORIGINAL',originalSha256:prior,processing:'PENDING'}}
      const oldProof={...preparation,originalSha256:prior}
      const previous={...record.media[2],preparation:oldProof,publication:{...record.media[2].publication,
        originalSha256:prior,routes:record.media[2].publication.routes.slice(1)}}
      trace.equivalents=[{photo:prior,asset:scan.id,background:output,render:published,revision:'r'}]
      const holder={...record,id:'wall',kind:'BOULDER',media:[printed,background,scan,{...record.media[1],preparation:oldProof},previous],details:{ownerTraces:[trace]},
        view:{children:[route,neighbour],ancestors:[],access:[],counts:{climbs:2},media:[printed,background],record:{}}}
      const path='**/api/v1/explorer/detail?id=wall'
      await page.route(path,r=>r.fulfill({json:holder}))
      // Hold the real lazy image in the viewport. The legend and Original
      // remain usable, but neither a prior use of this digest nor switching
      // back from Original may unlock the SVG.
      const artwork='**/api/v1/explorer/media/'+high
      const digital=gallery.locator('.rx-frame img[src$="'+high+'"]')
      let release
      const held=new Promise(resolve=>{release=resolve})
      await page.route(artwork,async r=>{await held;await r.fulfill({contentType:'image/png',body:bytes})})
      try{
        await page.goto(site+'?view=list&selected=wall',{waitUntil:'domcontentloaded'})
        const pending=async()=>{
          await gallery.locator('.rx-frame').scrollIntoViewIfNeeded()
          assert.deepEqual(await digital.evaluate(i=>[i.loading,i.naturalWidth,i.naturalHeight]),['lazy',0,0])
          assert.equal(await gallery.locator('.rx-guide-overlay').count(),0)
          assert.deepEqual(await gallery.locator('.rx-num').allTextContents(),['5','6'])
          await gallery.getByText('Loading topo…',{exact:true}).waitFor()
        }
        await pending()
        await gallery.getByText('Original',{exact:true}).click()
        await gallery.locator('img[src$="'+raw+'"]').evaluate(i=>i.decode())
        assert.equal(await gallery.locator('.rx-guide-overlay').count(),0)
        await gallery.getByText('Digital topo',{exact:true}).click()
        await pending()
      }finally{
        release()
        await page.unroute(artwork)
      }
      await gallery.locator('.rx-guide-overlay').waitFor()
      assert.equal(await digital.evaluate(i=>i.complete && i.naturalWidth>0 && i.naturalHeight>0),true)
      assert.equal(await gallery.count(),1)
      assert.equal(await gallery.locator('g[data-selected] polyline').count(),6)
      assert.deepEqual(await gallery.locator('.rx-num').allTextContents(),['5','6'])
      await gallery.getByText('Original',{exact:true}).click()
      await gallery.locator('img[src$="'+raw+'"]').waitFor()
      assert.equal(await gallery.locator('.rx-guide-overlay').count(),0)
      // A matched panel on a larger sheet must work offline without
      // downloading that sheet or revealing its whole printed fallback.
      previous.publication.routes=record.media[2].publication.routes
      const unavailable='**/api/v1/explorer/media/'+published+'*'
      let downloads=0
      await page.route(unavailable,r=>{downloads++;return r.fulfill({status:404})})
      await page.reload()
      await gallery.locator('img[src$="'+high+'"]').waitFor()
      await gallery.locator('.rx-guide-overlay').waitFor()
      await gallery.getByText('Original',{exact:true}).click()
      await gallery.locator('img[src$="'+raw+'"]').waitFor()
      assert.equal(await gallery.count(),1)
      assert.equal(downloads,0)
      await page.unroute(unavailable)
      await page.route(artwork,r=>r.fulfill({contentType:'image/png',body:'invalid'}))
      await page.reload()
      await page.locator('.rx-missing').getByText('Retry',{exact:true}).waitFor()
      assert.equal(await gallery.locator('.rx-guide-overlay').count(),0)
      await page.unroute(artwork)
      await page.locator('.rx-missing').getByText('Retry',{exact:true}).click()
      await gallery.locator('.rx-guide-overlay').waitFor()
      await page.unroute(path)
      await open('?view=list&selected='+route.id)
    }
    record.media.splice(-4)
    delete guideLayer.frames
    delete record.details.uploadedPhotos
    // A cached native rendering of an older crop must fall back as one unit.
    const orphan={...record.media[2],preparation:undefined,publication:{...record.media[2].publication,
      originalSha256:raw,photoSha256:raw,preparationEvidenceId:null}}
    record.media=[{...source,provider:'ROCKDEV'},orphan]
    record.details.originals=[]
    await open(selected)
    await gallery.locator('img[src*="'+raw+'"]').first().waitFor()
    assert.equal(await gallery.locator('img[src*="'+published+'"],.rx-num').count(),0)
    assert.equal(await gallery.getByText('Hide lines').count(),0)
    // An uploaded original and its exact verified RockDev drawing never go
    // through guide page splitting, even when the pixels resemble a grid.
    const link={documentId:'camera-render',photoId:'camera',revisionId:'native',photoSha256:raw,imageSha256:published}
    const view={id:link.photoId,originalSha256:raw,processing:'READY'}
    const camera={...source,provider:'ROCKDEV',id:link.photoId,imageView:{...view,role:'ORIGINAL'}}
    record.media=[camera,{...camera,kind:'TOPO',id:link.documentId,revisionId:'native',sha256:published,
      imageView:{...view,role:'PROCESSED'},publication:{viewId:link.photoId,photoSha256:raw,originalSha256:raw,
        revisionId:'native',imageSha256:published,preparationEvidenceId:null,expectedClimbIds:[route.id],
        routes:[{climbId:route.id,number:1,labelDrawn:true,inkPixels:30,color:'#f0f'}]}}]
    record.details.originalPhotoTopos=[link]
    await page.reload()
    await gallery.locator('img[src*="'+published+'"]').waitFor()
    assert.deepEqual(await gallery.locator('.rx-num').allTextContents(),['1'])
    assert.equal(await gallery.locator('.rx-frame,.rx-guide-overlay').count(),0)
    await gallery.getByText('Original',{exact:true}).click()
    await gallery.locator('img[src*="'+raw+'"]').waitFor()
    await gallery.getByText('Digital topo',{exact:true}).click()
    await gallery.locator('img[src*="'+published+'"]').waitFor()
    // A reviewed frame on this upload has no prepared full-page publication.
    record.media.push(...assets)
    const line=guideLayer.lines.find(l=>l.climbId===route.id)
    record.details.guideLayers=[{direct:true,revisionId:'native',imageSha256:published,photoSha256:raw,
      lines:[line],frames:[{clean:high,original:ink,size:[1600,1200],lines:[line]}]}]
    await page.reload()
    await gallery.locator('.rx-guide-overlay').waitFor()
    await gallery.locator('img[src$="'+high+'"]').waitFor()
    assert.deepEqual(await gallery.locator('.rx-num').allTextContents(),['5'])
    await gallery.getByText('Original',{exact:true}).click()
    await gallery.locator('img[src$="'+ink+'"]').waitFor()
    assert.equal(await gallery.locator('.rx-guide-overlay').count(),0)
    record.details.guideLayers[0].revisionId='stale'
    await page.reload()
    await gallery.locator('img[src$="'+published+'"]').waitFor()
    assert.equal(await gallery.locator('.rx-guide-overlay').count(),0)
    // A provider can retain the legacy drawing for provenance without
    // publishing it as a camera upload. Both versions use one visible frame.
    record.media=[...assets,source]
    record.details.originalPhotoTopos=[]
    Object.assign(record.details.guideLayers[0],{revisionId:'native',selection:{
      basis:'7'.repeat(64),sheetId:link.documentId,holderId:route.parentId,
      members:[{id:route.id,pinned:1,head:1}]}})
    await page.reload()
    for(const [control,sha] of [[null,high],['Original',ink],['Digital topo',high]]){
      if(control)await gallery.getByText(control,{exact:true}).first().click()
      const photo=gallery.locator('.rx-frame img[src$="'+sha+'"]').first()
      await photo.waitFor()
      await photo.scrollIntoViewIfNeeded()
      if(sha===high)await gallery.locator('.rx-guide-overlay').waitFor()
      assert(await photo.evaluate(img=>{
        const f=img.closest('.rx-frame'),r=f.getBoundingClientRect()
        return r.width>0&&r.width<=innerWidth&&f.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))
      }))
      assert.equal(await gallery.locator('.rx-guide-overlay').count(),sha===ink?0:1)
    }
  }finally{
    access=developer
    await page.unroute(list)
    await page.unroute(editor)
    await page.unroute(detail)
    await page.unroute(media)
  }
}

async function serve(r){
  const u=new URL(r.request().url()),path=u.pathname
  if(u.origin+'/'!==site){issues.push('External request '+u.origin);return r.abort()}
  if(path==='/'||path.startsWith('/assets/')||path.startsWith('/map-assets/')){
    const contentType=path==='/'?'text/html':path.endsWith('.css')?'text/css':path.endsWith('.pbf')?'application/octet-stream':path.endsWith('.wasm')?'application/wasm':path.endsWith('.ttf')?'font/ttf':'application/javascript'
    return r.fulfill({contentType,body:await readFile(join('dist',path==='/'?'index.html':decodeURIComponent(path)))})
  }
  calls.push(path)
  if(path.startsWith('/platform-api/v1/rockdb/reader/')){
    const op=path.split('/').pop()
    if(op==='control'){
      assert.equal(r.request().headers()['x-topomare-csrf'],'fixture')
      assert.equal(access.ingest.configure,true)
      paused=r.request().postDataJSON().action==='pause'
    }
    if(op==='status'||op==='control')return r.fulfill({json:{paused,state:'working',at:10000}})
    if(op==='library')return r.fulfill({json:[{id:'a'.repeat(64),name:'Source.pdf',authorized:false,size:3040}]})
    if(op==='events'){
      const kind=u.searchParams.get('kind')
      const row=kind==='receipt'?{kind,detail:{delivery:'fixture-receipt',records:[{id:fieldId,revision:3,name:'Test climb'}]}}:
        {kind:'report',detail:'Comparing guide photographs'}
      return r.fulfill({json:{items:[{...row,id:1,at:10000}],before:null}})
    }
  }
  if(u.searchParams.get('q')==='@guide-map-v1')issues.push('Requested retired overlay')
  if(path.startsWith('/api/v1/explorer/tiles/'))return r.fulfill({status:204})
  if(r.request().method()!=='GET' && r.request().headers()['x-topomare-csrf']!=='fixture')issues.push('Missing CSRF token')
  if(path.startsWith('/api/v1/explorer/inspect/')){
    const request=r.request(), headers=await request.allHeaders()
    // Firefox sends Origin: null for same-origin POSTs under the page's no-referrer policy.
    if(request.method()!=='POST'||headers.origin!==u.origin||headers.referer!==site)
      issues.push('Missing origin or incorrect referrer for '+path)
    const {coordinate}=request.postDataJSON()
    const observedAt='2026-01-01T00:00:00Z'
    const land={schemaVersion:1,
      classification:{status:'READY',records:[],estimate:'UNCERTAIN',ruleVersion:1,message:null},
      ownership:{status:'READY',category:'UNKNOWN',evidence:[],message:null}}
    const replies={
      geology:{schemaVersion:5,contract:'topomare.rockdev.geology-context.v5',source:'LNEG OGC API',observedAt,
        samples:[{coordinate,status:'MAPPED',selectedScale:50000,maps:[],units:[
          {collectionId:'local',featureId:'1',scale:50000,name:'Test granite',lithology:null,age:null}]}]},
      icnf:{schemaVersion:1,status:'READY',releaseId:null,items:[],sources:[],expectedSources:0,nextCursor:null},
      classification:land,ownership:land,
      cadastral:{schemaVersion:1,status:'READY',observedAt,sourceUrl:site,viewerUrl:site,message:null,parcels:[]}
    }
    return r.fulfill({json:replies[path.split('/').pop()]})
  }
  if(path==='/development/api/v1/rockdev/climbing/records/route-one'){
    const record={...route,grade:null,spatial:{point:null},revision}
    if(r.request().method()==='GET')return r.fulfill({json:record})
    const update=r.request().postDataJSON()
    editRequests.push(update)
    if(revision++===1)return r.fulfill({status:409,json:{error:'changed'}})
    return r.fulfill({json:{record:{...record,...update.patch,revision}}})
  }
  const fixtures={
    '/development/api/v1/rockdev/work-feed':{items:[],limited:false},
    ['/development/api/v7/rockdev/places/'+fieldId+'/media']:{placeId:fieldId,scopeKind:'BOULDER',acceptsNewBoulderMedia:true,
      boulders:[{id:fieldId,name:'Ridge',photos:[]}],capabilities:{canAddPhoto:true,canDrawTopo:true}},
    ['/development/api/v4/rockdev/places/'+fieldId+'/field-projections']:{placeId:fieldId,projections:[
      {projectionId:fieldId,projectId:'Survey',attemptCount:1,status:'BLOCKED',blockedReason:'Needs confirmation',updatedAt:'2026-03-01T10:00:00Z'}]},
    '/development/api/v3/rockdev/osm/contributions':{items:[],limited:false},
    '/development/api/v1/rockdev/path-network':{sections:[{metadata:{segmentId:fieldId,revision:1,attributes:{realName:'Ridge'}},
      coordinates:[[-9,38],[-9.01,38.01]]}],nextCursor:null},
    '/development/api/v2/rockdev/osm/contributions':proposal,
    ['/development/api/v2/rockdev/osm/contributions/'+fieldId]:proposal,
    '/development/api/v1/rockdev/osm/capabilities':{canReview:true,canPublish:false,publishingEnabled:false,origin},
    '/development/api/v7/rockdev/places/route-one/media':{boulders:[{id:'cliff',name:'West Wall',photos:[{
      id:'image',drawing:{problems:[{id:'topo-one',presentationName:'Fern',archiveState:'ACTIVE',
        capabilities:{canOpenEditor:true}}],capabilities:{canAddProblem:false}}}]}]},
    '/development/api/v1/rockdev/problems/without-drawing':{problems:[]},
    [draw+'editor-launches']:{editorUrl:'https://drawing.invalid/session',launchId:'test-session',expiresAt:'2026-12-01T10:00:00Z'},
    [draw+'editor-done']:{ok:true},
    '/platform-api/v1/rockdb/capabilities':access,
    '/api/v1/explorer/items':pageData,'/api/v1/explorer/map':pageData,
    '/api/v1/explorer/detail':route,
    '/api/v2/explorer/tools':{schemaVersion:1,contract:'topomare.explorer-tools.v1',search:true,route:true,inspect:true},
    '/api/v1/explorer/trails':{schemaVersion:1,contract:'topomare.explorer-trails.v1',records:[],nextCursor:null},
    '/api/v1/explorer/map-appearance':{schemaVersion:1,revision:1,containerColors:{REGION:'#004444',AREA:'#227755',SECTOR:'#447755'},updatedAt:'2026-03-01T10:00:00Z',updatedBy:null},
    '/api/v2/explorer/maps':{sources:[{id:'vector',role:'VECTOR_BASEMAP',title:'Outdoors',revision:'1',kind:'vector',minzoom:0,maxzoom:17,tileSize:512,attribution:'test',vectorSchema:'PROTOMAPS'},
      {id:'dtm',title:'Relief',revision:'1',kind:'dem',role:'LIDAR_DEM',encoding:'terrarium',terrainPurpose:'BOTH',
        tileSize:256,minzoom:0,maxzoom:14,attribution:'test'}],geography:{initialCamera:{center:[-9,38],zoom:10}}},
    '/api/v1/logbook/entries':{entries:[]},
  }
  if(fixtures[path])return r.fulfill({json:fixtures[path]})
  return r.fulfill({status:404,json:{error:'No fixture'}})
}
// Keep the next viewport pending long enough to inspect both rendered layers.
// The sector has no outline of its own: its tint is worked out from its stones. One stands at the camera
// center, the others at the corners of the ground the sector covers, so it stays open on both sides of the zoom.
async function zoomContinuity(page,open,action,toggle,development) {
  const sector={...route,kind:'SECTOR',id:'sector',name:'Ridge',parentId:null,path:[],details:{},extent:null}
  const boulder={...route,kind:'BOULDER',lifecycle:'DEVELOPMENT_STARTED',hasProblems:true,id:'rock',name:'Stone',parentId:'sector',path:[],details:{}}
  const corners=[[-9.05,37.95],[-8.28,37.95],[-8.28,38.3],[-9.05,38.3]].map((coordinates,i)=>(
    {...boulder,id:'corner-'+i,name:'Corner '+i,geometry:{type:'Point',coordinates}}))
  const fixture={...pageData,items:[sector,boulder],total:2}
  const api=url=>url.pathname==='/api/v1/explorer/map'
  // The tint is made from everything the sector holds, which the map reads kind by kind.
  const inventory=url=>url.pathname==='/api/v1/explorer/items'&&url.searchParams.get('mode')==='FLAT'&&url.searchParams.has('kind')
  await page.route(inventory,r=>{
    const kind=new URL(r.request().url()).searchParams.get('kind')
    const items=kind==='SECTOR'?[sector]:kind==='BOULDER'?[boulder,...corners]:[]
    return r.fulfill({json:{...pageData,items,total:items.length}})
  })
  let hold=false
  const gate=Promise.withResolvers()
  await page.route(api,async r=>{
    if(hold)await gate.promise
    // A real empty response must still clear stale data.
    return r.fulfill({json:hold && development ? {...pageData,total:0,items:[]} : fixture})
  })
  const canvas=page.locator('.rx-map canvas.maplibregl-canvas')
  // What the map draws for the sector at one pixel of the row through the camera center, read through Explore's
  // own observer: the tint is a fill and nothing else, whatever the basemap under it looks like.
  const drawn=dx=>canvas.evaluate((node,dx)=>{
    const box=node.getBoundingClientRect(),detail={x:Math.round(box.left+box.width/2+dx),y:Math.round(box.top+box.height/2)}
    node.dispatchEvent(new CustomEvent('rockexplorer:boundaries',{detail}))
    const hits=(detail.result?.hits??[]).filter(hit=>hit.role==='climbing-footprint'&&!hit.nearby)
    return {error:detail.result?.error??null,tint:hits.some(hit=>hit.type==='fill'&&hit.layer.endsWith('-wash')),
      line:hits.some(hit=>hit.type!=='fill'),color:hits[0]?.color??null}
  },dx)
  const sample=async()=>{
    const {width,height,data}=PNG.sync.read(await canvas.screenshot({timeout:5000}))
    let marker=0
    for(let y=-22;y<22;y++)for(let x=-22;x<22;x++){
      const i=4*((Math.floor(height/2)+y)*width+Math.floor(width/2)+x)
      if(Math.min(data[i],data[i+1],data[i+2])<145)marker++
    }
    // The tint's west edge: the last pixel of the row, walking west from the stone, that is still tinted.
    let edgeX=null,border=0,line=false,color=null
    for(let dx=-30;dx>=-Math.floor(width/2)+4;dx-=6){
      const hit=await drawn(dx)
      if(hit.error==='obstructed')continue
      if(hit.error)return {marker,border:0,edgeX:null,line:false,color:null,error:hit.error}
      if(!hit.tint)break
      edgeX=dx;border++;line||=hit.line;color??=hit.color
    }
    return {marker,border,edgeX,line,color}
  }
  const visible=frame=>frame.marker>40 && frame.border>3
  const settle=async expected=>{
    const deadline=Date.now()+6000
    do{
      const frame=await sample()
      if(expected(frame))return frame
      await page.waitForTimeout(100)
    }while(Date.now()<deadline)
    assert.fail('Map did not render the expected zoom result')
  }
  try{
    await page.evaluate(()=>localStorage.setItem('rockdb-map-presentation-v1',JSON.stringify({hiddenStages:['DEVELOPMENT_STARTED']})))
    const request=page.waitForRequest(r=>api(new URL(r.url())))
    await open('?hideEmptyBoulders='+development)
    const query=new URL((await request).url()).searchParams
    assert.equal(query.get('hideEmptyBoulders'),String(!development))
    assert.ok(query.has('bounds'))
    assert.equal(await toggle.count(),0)
    assert.equal(await action('Add place').count(),development?1:0)
    await action('Fit results').waitFor()
    const before=await settle(visible)
    // A soft tint in the sector's shared colour, and no line of any kind around it.
    assert.equal(before.line,false,'The sector is drawn with a line')
    assert.equal(before.color,'#447755')
    await action('Map legend').click()
    const stages=page.locator('[data-legend-section=lifecycle]')
    const stageHeader=stages.getByRole('button',{name:'Marker badges & rings',exact:true})
    if(await stageHeader.getAttribute('aria-expanded')==='false')await stageHeader.click()
    await stages.getByText('Early',{exact:true}).waitFor()
    await stages.getByText('Advanced',{exact:true}).waitFor()
    assert.equal(await stages.getByRole('switch').count(),0)
    await action('Map legend').click()
    hold=true
    const next=page.waitForRequest(r=>api(new URL(r.url())),{timeout:8000})
    await action('Zoom in').click()
    await next
    await page.waitForTimeout(600)
    const during=await sample()
    assert.ok(visible(during),'Zoom dropped a marker or the sector tint while loading')
    assert.ok(during.edgeX<before.edgeX-60,"Sector tint did not follow the zoom")
    const response=page.waitForResponse(r=>api(new URL(r.url())))
    gate.resolve()
    await response
    const after=await settle(development ? frame=>!frame.marker && !frame.border : visible)
    console.log('Zoom layers',{development,before,during,after})
  }finally{
    gate.resolve()
    await page.unroute(api)
    await page.unroute(inventory)
  }
}

async function visibilityCheck(page,open,action) {
  const boulder={...route,kind:'BOULDER',parentId:'coast',details:{},path:[]}
  const named={...boulder,id:'forno',name:'Forno das Feiticeiras',lifecycle:'DEVELOPMENT_STARTED',hasProblems:true}
  const empty={...boulder,id:'seagle',name:'Parede do Seagle',lifecycle:'DEVELOPMENT_ADVANCED',hasProblems:false}
  const sector={...route,id:'coast',parentId:null,kind:'SECTOR',name:'Coast',path:[],details:{},
    view:{children:[named,empty].map(({id,kind,name})=>({id,kind,name})),access:[],ancestors:[],counts:{problems:1,routes:0,climbs:1},credits:[]}}
  const api=url=>url.pathname==='/api/v1/explorer/items'||url.pathname==='/api/v1/explorer/detail'
  await page.route(api,r=>{
    const u=new URL(r.request().url()),id=u.searchParams.get('id')
    if(id)return r.fulfill({json:id===sector.id?sector:empty})
    const items=u.searchParams.get('hideEmptyBoulders')==='true'?[named]:[named,empty]
    return r.fulfill({json:{...pageData,items,total:items.length}})
  })
  try{
    for(const grant of [developer,reviewer,viewer]){
      access=grant
      await open('?view=list&kind=BOULDER&hideEmptyBoulders='+grant.development)
      const list=page.locator('.rx-results')
      await list.getByText(named.name,{exact:true}).waitFor()
      assert.equal(await list.getByText(empty.name,{exact:true}).count(),Number(grant.development))
      await open('?view=list&selected=coast')
      const detail=page.locator('.rx-detail .rx-rock-head')
      await detail.getByText(named.name,{exact:true}).waitFor()
      assert.equal(await detail.getByText(empty.name,{exact:true}).count(),Number(grant.development))
    }
    await open('?view=list&selected=seagle&development=1&hideEmptyBoulders=false')
    await page.getByText('No problems recorded yet',{exact:true}).waitFor()
    await action('Filters').click()
    await page.locator('#rx-filters').waitFor()
    assert.equal(await page.getByText('Hide boulders without problems').count(),0)
    await action('Cancel').click()
    console.log('Passed grant-based boulder list, sector, old links and removed filter')
  }finally{
    await page.unroute(api)
    access=developer
  }
}

const selected='?view=list&q=Silver&selected=route-one'
let page
try {
  const primary=[[1440,'en','light'],[320,'pt-PT','dark'],[390,'en','dark'],[768,'pt-PT','light']]
  const matrix=process.env.WEB_MAP?[[320,'en','light'],[390,'pt-PT','dark'],[412,'pt-PT','light'],[1440,'en','dark']]:process.env.PANEL?[1440,412,320,390,768].map(width=>[width,'en','light']):process.env.MATRIX?[1440,320,390,768].flatMap(width=>['en','pt-PT'].flatMap(locale=>['light','dark'].map(theme=>[width,locale,theme]))):primary
  for(const [width,locale,theme] of matrix){
    const illustrate=primary.some(([w,l,t])=>w===width && l===locale && t===theme)
    const context=await browser.newContext({viewport:{width,height:820},hasTouch:width<768,locale,colorScheme:theme,serviceWorkers:'block'})
    await context.addCookies([{name:'topomare_csrf',value:'fixture',url:site}])
    // This online fixture intercepts every request. With no network interface,
    // Chromium would otherwise skip the mocked session and enter offline mode.
    await context.addInitScript(()=>Object.defineProperty(navigator,'onLine',{get:()=>true}))
    page=await context.newPage()
    page.setDefaultTimeout(5000)
    page.on('pageerror',err=>issues.push(err.message))
    if(process.env.DEBUG_BROWSER)page.on('console',msg=>{if(msg.type()==='error')console.error(msg.text().slice(0,320))})
    await page.route('**/*',serve)
    const open=async query=>{
      await page.goto(site+query)
      await page.locator('.rock-main').waitFor()
      await page.evaluate(()=>document.fonts.ready)
    }
    const label=(en,pt)=>locale==='en'?en:pt
    const action=name=>page.getByRole('button',{name,exact:true})
    if(process.env.WEB_MAP){
      await originalTopoCheck(page,open,label)
      // A failure in a supplementary layer must leave Retry reachable.
      const trails=url=>url.pathname==='/api/v1/explorer/trails'
      await page.route(trails,r=>r.fulfill({status:503,body:''}))
      await open('')
      const warning=page.locator('.rx-map .rockexplorer-map-message').filter({has:page.locator('button')}).first()
      const retry=warning.locator('button').first()
      await retry.waitFor({timeout:10000})
      assert(await retry.evaluate(b=>{
        const r=b.getBoundingClientRect()
        return [.25,.5,.75].every(x=>b.contains(document.elementFromPoint(r.left+x*r.width,r.top+r.height/2)))
      }),'Map controls cover Retry')
      await page.unroute(trails)
      await retry.click()
      await warning.waitFor({state:'hidden'})
      console.log('Passed trail retry',width)
      await context.close()
      continue
    }
    if(process.env.PANEL){
      await galleryCheck(page,open,action)
      access=viewer
      await sectorGuide(page,open,width)
      access=developer
      await context.close()
      console.log('Verified guide panel',width)
      continue
    }
    const roleColors=new Map()
    const assertRole=async (mode,workspace='climber')=>{
      assert.equal(await page.locator('.rock-shell.rock-role-'+workspace).count(),1)
      const tag=page.locator('[data-account-role]')
      await tag.waitFor()
      assert.equal(await tag.getAttribute('data-account-role'),mode)
      const names={climber:label('Climber','Escalador'),developer:label('Developer','Equipador'),reviewer:label('Reviewer','Revisor')}
      assert.equal(await tag.textContent(),names[mode])
      assert.equal(await tag.locator('svg').count(),1)
      const {color,fits}=await tag.evaluate(el=>{
        const text=el.lastElementChild
        const rect=el.getBoundingClientRect()
        const bar=el.closest('header').getBoundingClientRect()
        return {color:getComputedStyle(el).color,fits:text.scrollWidth<=text.clientWidth+1&&rect.left>=bar.left&&rect.right<=bar.right&&rect.height>0}
      })
      assert.ok(fits,'Role indicator clipped at '+width)
      roleColors.set(mode,color)
      assert.equal(new Set(roleColors.values()).size,roleColors.size)
    }
    const ascent=action(label('Log ascent','Registar ascensão'))
    const edit=action(label('Edit','Editar'))
    const toggle=page.getByRole('switch',{name:label('Development','Desenvolvimento')})
    const check=async()=>{
      const bad=await page.evaluate(()=>[...document.querySelectorAll('body,.rock-main,.rx,.rx-toolbar,.rx-pane,.rock-scroll')].filter(n=>n.clientWidth&&n.scrollWidth>n.clientWidth+2).map(n=>n.className))
      assert.deepEqual(bad,[],'Horizontal overflow '+JSON.stringify(bad))
      assert.deepEqual(issues,[])
    }
    access=viewer
    await open(selected+'&page=ingest&development=1')
    await ascent.waitFor()
    await assertRole('climber')
    assert.equal(await toggle.count(),0)
    assert.equal(await edit.count(),0)
    assert.equal(calls.some(p=>p.includes('/reader/')||p.startsWith('/development')),false)
    const shot=async()=>{await page.evaluate(async()=>{await document.fonts.ready; await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))) });return page.locator('.rock-main').screenshot({animations:'disabled',caret:'hide'})}
    const before=await shot();if(process.env.SHOTS&&illustrate)await page.screenshot({path:join(process.env.SHOTS,'normal-'+width+'.png')})
    await check()
    await open(selected+'&development=1')
    await ascent.waitFor()
    await assertRole('climber')
    const a=PNG.sync.read(before),b=PNG.sync.read(await shot())
    assert.deepEqual([a.width,a.height],[b.width,b.height])
    // Chromium can round a few antialiased shadow pixels differently when repainting.
    let different=0, peak=0
    for(let i=0;i<a.data.length;i+=4){
      const delta=Math.max(...[0,1,2,3].map(c=>Math.abs(a.data[i+c]-b.data[i+c])))
      if(delta)different++
      peak=Math.max(peak,delta)
    }
    console.log('Parity',width,{different,peak})
    assert.ok(different<=a.width*a.height*0.0003 && peak<=12,'Base view changed for developer at '+width)
    const links=page.getByRole('navigation',{name:label('Destinations','Destinos')}).getByRole('link')
    assert.equal(await links.count(),3)
    // Fieldwork alone qualifies as development even on Explore. Map review
    // also qualifies for the reviewer badge, independently of guide access.
    if(illustrate)await historyCheck(page,open,label)
    if(illustrate)await segmentCheck(page,open,label)
    if(illustrate)await cliffPlateCheck(page,open,label)
    if(illustrate)await problemGradeCheck(page,open,label)
    if(illustrate)await conditionalCheck(page,open,label)
    if(illustrate)await pitchCheck(page,open,label)
    if(illustrate)await originalTopoCheck(page,open,label)
    const fieldOnly={...developer,actions:developer.actions.filter(a=>a!=='rockdev.osm.review')}
    access=fieldOnly
    await open(selected)
    await edit.waitFor()
    await assertRole('developer')
    // Fieldwork is retired: a developer's destinations are a climber's, and Review appears only with its own grant.
    assert.equal(await links.count(),3)
    access=developer
    await open(selected)
    assert.equal(await toggle.count(),0)
    assert.equal(await links.count(),4)
    await edit.waitFor()
    await assertRole('reviewer')
    await check()
    assert.equal(new URL(page.url()).searchParams.get('selected'),route.id)
    assert.equal(new URL(page.url()).searchParams.get('q'),'Silver')
    if(process.env.SHOTS&&illustrate)await page.screenshot({path:join(process.env.SHOTS,'detail-'+width+'.png')})
    await page.reload()
    await edit.waitFor()
    await links.nth(1).click()
    await page.getByRole('link',{name:label('Statistics','Estatísticas')}).click()
    await page.getByText(label('Climbing days','Dias de escalada')).waitFor()
    await check()
    await links.nth(2).click()
    await action(label('Manage storage','Gerir armazenamento')).waitFor()
    await check()
    await assertRole('reviewer')
    await links.nth(3).click()
    await action(label('Map contributions','Contribuições para o mapa')).waitFor()
    await assertRole('reviewer','reviewer')
    await check()
    await links.first().click()
    await edit.waitFor()
    // What Fieldwork held is reached from Explore's own toolbar, and opens over the place that is selected.
    await action(label('More tools','Mais ferramentas')).click()
    await page.getByText(label('My work','O meu trabalho'),{exact:true}).last().click()
    await page.waitForFunction(()=>new URL(location.href).searchParams.get('page')==='mywork')
    assert.equal(new URL(page.url()).searchParams.get('selected'),route.id)
    await check()
    await page.goBack()
    await edit.waitFor()
    await assertRole('reviewer')
    await ascent.waitFor()
    await check()
    // A visible canvas can still be the MapLibre fallback inside a
    // zero-height host. Check the actual viewport and its data request.
    const viewportRequest=page.waitForRequest(request=>{
      const u=new URL(request.url())
      return u.pathname==='/api/v1/explorer/map' && u.searchParams.has('bounds')
    },{timeout:15000})
    await open('?guides=1')
    const request=await viewportRequest
    assert.equal(await page.locator('.rock-guide-pin').count(),0)
    assert.equal(new URL(request.url()).searchParams.get('limit'),'5000')
    const box=new URL(request.url()).searchParams.get('bounds').split(',').map(Number)
    assert.ok(box[0]<-9 && box[2]>-9 && box[1]<38 && box[3]>38,'Viewport includes the opening camera')
    const map=page.locator('.rx-map')
    const rect=await map.boundingBox()
    assert.ok(rect && rect.height>300 && rect.width>0)
    for(const selector of ['.rx-canvas','canvas.maplibregl-canvas']){
      const area=await map.locator(selector).boundingBox()
      assert.ok(area && Math.abs(area.height-rect.height)<=1 && Math.abs(area.width-rect.width)<=1,selector+' must fill the map')
    }
    await map.locator('.map-navigation [data-ui=button]').first().waitFor()
    if(width<=390){
      const layers=map.locator('button.rockdev-map-legend')
      await layers.click()
      const options=map.locator('.map-options')
      await options.waitFor()
      const frame=await options.boundingBox()
      assert.ok(frame && frame.y>=rect.y && frame.y+frame.height<=rect.y+rect.height)
      assert.equal(await map.locator('.workspace-location-button').isVisible(),false)
      await layers.click()
      await map.locator('.workspace-location-button').waitFor()
    }
    await check()
    if(width===1440&&illustrate){
      await visibilityCheck(page,open,action)
      await galleryCheck(page,open,action)
      await open(selected+'&page=edit')
      const name=page.getByRole('textbox',{name:'Name',exact:true})
      await name.fill('Silver Fern East')
      page.once('dialog',dialog=>dialog.dismiss())
      await links.nth(2).click()
      assert.equal(await name.inputValue(),'Silver Fern East')
      await action('Save').click()
      await action('Compare versions').click()
      await action('Keep my edits for review').click()
      await action('Save').click()
      await page.getByText('Saved',{exact:true}).waitFor()
      assert.deepEqual(editRequests.map(x=>x.expectedRevision),[1,2])
      assert.deepEqual(editRequests[1].patch,{name:'Silver Fern East'})
      assert.notEqual(editRequests[0].mutationId,editRequests[1].mutationId)
      await open(selected+'&page=draw')
      await action('Start drawing').click()
      const drawLink=page.getByRole('link',{name:'Open Drawpile'})
      await drawLink.waitFor()
      assert.equal(await drawLink.getAttribute('href'),'https://drawing.invalid/session')
      await action('Finish drawing').click()
      await action('Start drawing').waitFor()
      assert.ok(calls.includes(draw+'editor-done'))
      // An old Fieldwork link to a place's photographs opens the photo tool over that place in Explore.
      await open('?page=work&section=photos&selected='+fieldId)
      assert.equal(new URL(page.url()).searchParams.get('page'),'photos')
      await action('Add photo').click()
      await action('Upload photo').waitFor()
      await action('Field projects').click()
      await page.getByText('Survey · Blocked',{exact:true}).waitFor()
      await open('?page=osm')
      await assertRole('reviewer','reviewer')
      await action('Propose path').click()
      await page.getByText('Ridge',{exact:true}).click()
      await action('Create proposal').click()
      await page.getByText('Publishing is disabled.',{exact:true}).waitFor()
      assert.equal(await action('Publish to OpenStreetMap').count(),0)
      await open('')
      await page.locator('canvas.maplibregl-canvas').waitFor()
      for(const name of ['Zoom in','Zoom out','Reset bearing to north','Measure distance','Inspect a point','Map legend','Map settings']){
        assert.equal(await action(name).getAttribute('data-ui'),'button')
      }
      await action('Measure distance').click()
      await page.getByText('Click the map to start measuring.').waitFor()
      await map.locator('canvas.maplibregl-canvas').click({position:{x:420,y:215}})
      await action('Finish').click()
      await action('Clear').click()
      await action('Inspect a point').click()
      await map.locator('canvas.maplibregl-canvas').click({position:{x:420,y:215}})
      const details=page.locator('#workspace-context .explorer-detail-panel:visible')
      await details.getByText('Test granite').waitFor()
      await details.getByRole('button',{name:'Refresh',exact:true}).nth(4).waitFor()
      assert.equal(await details.getByRole('button',{name:'Retry'}).count(),0)
      await check()
      await action('Close selection').click()
      await action('Map legend').click()
      await map.locator('[data-ui=card] .map-key-content').waitFor()
      const key=page.locator('.map-key-content')
      const section=id=>key.locator('[data-legend-section="'+id+'"]')
      const expand=async id=>{
        const trigger=section(id).locator('[data-ui=collapse-header]')
        if(await trigger.getAttribute('aria-expanded')==='false')await trigger.click()
      }
      await expand('paths')
      const switches=section('paths').getByRole('switch')
      assert.equal(await switches.count(),5)
      const trails=section('paths').getByRole('switch',{name:'Show Trails · OpenStreetMap',exact:true})
      const author=section('paths').getByRole('switch',{name:'Show Trails · Rockdev',exact:true})
      const all=section('paths').getByRole('switch',{name:'Show Trails & paths',exact:true})
      await trails.uncheck()
      assert.equal(await author.isChecked(),true)
      await all.uncheck()
      assert.equal(await author.isChecked(),false)
      await all.check()
      assert.equal(await trails.isChecked(),false)
      assert.equal(await author.isChecked(),true)
      await trails.check()
      await expand('pois')
      const nature=section('pois').getByRole('switch',{name:'Show Nature',exact:true})
      await nature.uncheck()
      await action('Map settings').click()
      assert.equal(await page.locator('.map-legend-content').getByRole('switch',{name:/parking|trail|approach|road|nature|points of interest/i}).count(),0)
      await action('Map legend').click()
      assert.equal(await nature.isChecked(),false)
      await nature.check()
      await action('Map settings').click()
      await page.getByRole('switch',{name:'Show OSM labels'}).waitFor()
      await action('More map sources').click()
      await page.getByText('Relief',{exact:false}).first().click()
      await page.getByText('3D terrain',{exact:true}).click()
      await action('Apply').click()
      await action('Reset orientation').waitFor()
      await page.evaluate(()=>{window.original=document.querySelector('canvas.maplibregl-canvas')})
      // Resizing the shell preserves an active renderer. Leaving Explore
      // releases WebGL by design, so check the restored view after returning.
      await page.setViewportSize({width:840,height:820})
      await page.setViewportSize({width,height:820})
      assert.equal(await page.evaluate(()=>window.original===document.querySelector('canvas.maplibregl-canvas')),true)
      await links.nth(1).click()
      await links.first().click()
      await action('Add place').waitFor()
      await page.locator('canvas.maplibregl-canvas').waitFor()
      await action('Reset orientation').waitFor()
      await check()
    }
    if(width===1440&&illustrate){
      for(const development of [false,true]){
        access=development?developer:viewer
        await zoomContinuity(page,open,action,toggle,development)
      }
      await check()
    }
    access=reviewer
    await open('?page=review')
    await assertRole('reviewer','reviewer')
    await page.locator('button').filter({hasText:/^Ingest$|^Ingestão$/}).last().click()
    await page.getByText('Comparing guide photographs',{exact:true}).waitFor()
    const monitor=page.locator('.ri-monitor')
    assert.equal(await monitor.getByRole('button',{name:/Pause|Pausar/}).count(),0)
    await monitor.getByRole('button',{name:/Publications|Publicações/}).click()
    await monitor.getByRole('link',{name:/Test climb/}).waitFor()
    await monitor.getByRole('button',{name:/Library|Biblioteca/}).click()
    await monitor.getByText('Source.pdf').waitFor()
    if(illustrate){
      access={...reviewer,ingest:{...reviewer.ingest,configure:true}}
      await open('?page=ingest')
      await monitor.getByRole('button',{name:/Pause|Pausar/}).click()
      await monitor.getByRole('button',{name:/Resume|Retomar/}).click()
      await monitor.getByRole('button',{name:/Pause|Pausar/}).waitFor()
      access=reviewer
    }
    await open('?page=ingest')
    await page.getByText('Comparing guide photographs',{exact:true}).waitFor()
    await assertRole('reviewer','reviewer')
    if(process.env.SHOTS&&illustrate)await page.screenshot({path:join(process.env.SHOTS,'review-'+width+'.png')})
    await check()
    access=fieldOnly
    await page.evaluate(()=>window.dispatchEvent(new Event('rockdb:reauthorize')))
    await page.getByText('Comparing guide photographs',{exact:true}).waitFor({state:'detached'})
    assert.equal(new URL(page.url()).searchParams.has('page'),false)
    await assertRole('developer')
    access=viewer
    await page.evaluate(()=>window.dispatchEvent(new Event('rockdb:reauthorize')))
    await page.locator('[data-account-role=climber]').waitFor()
    await assertRole('climber')
    assert.equal(await links.count(),3)
    if(illustrate && locale==='en'){
      await sectorGuide(page,open,width)
      if(width===390)await followCheck(page,open)
      await check()
    }
    calls.length=0
    await context.close()
    console.log('Passed',width,locale,theme)
  }
  assert.deepEqual(issues,[])
} catch(error){
  if(page&&!page.isClosed()){
    console.error(page.url(),(await page.locator('body').innerText()).slice(0,600),issues.slice(0,6),calls.slice(-10))
    if(process.env.SHOTS)await page.screenshot({path:join(process.env.SHOTS,'failure.png')})
  }
  throw error
} finally { await closeBrowser(browser) }
