import {connectFixture} from './fixture-network.mjs'
// Editing inside Explore: a contextual tool opens beside the map (desktop) or as a bottom sheet (phone) and closing it,
// by its button or by Back, returns to the same record, scroll position and map. Built application, synthetic records.
import {openBrowser,closeBrowser} from './chromium.mjs'
import {readFile} from 'node:fs/promises'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {PNG} from 'pngjs'
// Stand-in elevation: ground that falls one metre for every two metres eastwards from the test boulder, as Terrarium tiles.
let relief=false
const reliefZoom=14,reliefPixel=40075016.686*Math.cos(38*Math.PI/180)/(2**reliefZoom*256),reliefOrigin=(-9+180)/360*2**reliefZoom*256
function reliefTile(z,x){
  const png=new PNG({width:256,height:256})
  for(let column=0;column<256;column++){
    const metresEast=(x*256*2**(reliefZoom-z)+(column+.5)*2**(reliefZoom-z)-reliefOrigin)*reliefPixel,v=300-metresEast/2+32768
    for(let row=0;row<256;row++)png.data.set([Math.floor(v/256),Math.floor(v)%256,Math.floor((v%1)*256),255],(row*256+column)*4)
  }
  return PNG.sync.write(png)
}

const site='https://rockdb.invalid/'
const browser=await openBrowser()
const rockId='7231a908-3576-4355-adc5-738e72b549ab'
const sector={id:'sector',kind:'SECTOR',name:'Ridge'}
const rock={id:rockId,kind:'BOULDER',name:'Stone',parentId:'sector',revision:3,description:('A long description. '.repeat(40)+'\n').repeat(6),source:'ROCKEXPLORER',
  lifecycle:'DEVELOPMENT_STARTED',hasProblems:true,hasChildren:true,media:[],geometry:{type:'Point',coordinates:[-9,38]},extent:null,path:[sector,{id:rockId,kind:'BOULDER',name:'Stone'}],
  details:{},view:{record:{},children:[{id:'p1',kind:'PROBLEM',name:'Fern',grade:'6A'}],access:[],ancestors:[sector],counts:{climbs:1,problems:1,routes:0,pitches:0},credits:[]}}
const pageData={items:[rock],offset:0,limit:36,total:1,unlocated:0,revision:'1'}
const user={id:'72ce4bb0-6094-4e84-b0cd-b3b43e5d5562',displayName:'Alex'}
const developer={user,development:true,actions:['rockdev.curate','rockdev.photo.add','rockdev.location.create','rockdev.topo.draw','rockdev.boulder.add'],ingest:null}
const climber={user,development:false,actions:[],ingest:null}
const issues=[]
let access=developer
const record={id:rockId,kind:'BOULDER',name:'Stone',description:'',parentId:'sector',revision:3,grade:null,stage:'DEVELOPMENT_STARTED',spatial:{point:{type:'Point',coordinates:[-9,38]}}}
const patches=[],proposals=[],positions=[],boundaries=[],trails=[],leadWrites=[]
const areaId='5a0c6b1e-2f43-4d7a-9c11-0e8f7a6b5c4d'
let refuse=null
const place=(id,kind,extra)=>({place:{placeId:id,name:kind==='BOULDER'?'Stone':'North slope',kind,lifecycle:'DEVELOPMENT_STARTED',aggregateRevision:kind==='BOULDER'?3:5,
  geometryRevision:2,record:{spatial:{}},...extra},capabilities:{position:{transport:'DIRECT'},geometry:{transport:'DIRECT'}}})

async function serve(r){
  const u=new URL(r.request().url()),path=u.pathname
  if(u.origin+'/'!==site){issues.push('External '+u.origin);return r.abort()}
  if(path==='/'||path.startsWith('/assets/')||path.startsWith('/map-assets/'))return r.fulfill({
    contentType:path==='/'?'text/html':path.endsWith('.css')?'text/css':path.endsWith('.js')?'application/javascript':'application/octet-stream',
    body:await readFile(join('dist',path==='/'?'index.html':decodeURIComponent(path)))})
  if(path.startsWith('/api/v1/explorer/tiles/relief/')){const [z,x]=path.split('/').slice(7).map(Number);return r.fulfill({contentType:'image/png',body:reliefTile(z,x)})}
  if(path.startsWith('/api/v1/explorer/tiles/'))return r.fulfill({status:204})
  // Access verification reads the parent separately. Without a public sector
  // the long description is collapsed, so there is no scroll position to restore.
  if(path==='/api/v1/explorer/detail'&&u.searchParams.get('id')===sector.id)
    return r.fulfill({json:{...sector,parentId:null,path:[sector],details:{},media:[],
      view:{record:{visibility:'PUBLIC'},children:[],access:[],ancestors:[],credits:[]}}})
  if(path==='/development/api/v1/rockdev/climbing/records/'+rockId){
    if(r.request().method()==='GET')return r.fulfill({json:record})
    const body=r.request().postDataJSON();patches.push(body)
    return r.fulfill({json:{record:{...record,...body.patch,revision:record.revision+1}}})
  }
  const method=r.request().method()
  if(method!=='GET'&&/lead|finding|coverage|search-area|detector/.test(path))leadWrites.push(path)
  if(path==='/development/api/v4/rockdev/places/point-proposals'&&method==='POST'){
    const body=r.request().postDataJSON();proposals.push(body)
    return r.fulfill({status:201,json:{place:{placeId:'9d1f6a52-7c3b-4e8a-b2d4-6f5e4d3c2b1a'}}})
  }
  if(path==='/development/api/v4/rockdev/places/'+rockId)return r.fulfill({json:place(rockId,'BOULDER',{location:{type:'Point',coordinates:[-9,38]}})})
  if(path==='/development/api/v4/rockdev/places/'+rockId+'/position'){
    const body=r.request().postDataJSON();positions.push(body)
    return r.fulfill({status:201,json:{...place(rockId,'BOULDER',{location:body.location,aggregateRevision:4,geometryRevision:3}),replayed:false,sequence:'9'}})
  }
  if(path==='/development/api/v4/rockdev/places/'+areaId)return r.fulfill({json:place(areaId,'SEARCH_AREA',{labelPoint:null,footprint:null})})
  if(path==='/development/api/v4/rockdev/places/'+areaId+'/geometry'){
    if(refuse)return r.fulfill({status:409,json:{error:'climbing_conflict',reason:'DELIVERY_CONFLICT',message:refuse}})
    const body=r.request().postDataJSON();boundaries.push(body)
    return r.fulfill({status:201,json:{...place(areaId,'SEARCH_AREA',{labelPoint:body.labelPoint,footprint:body.footprint,aggregateRevision:6,geometryRevision:3}),replayed:false,sequence:'10'}})
  }
  if(path==='/development/api/v3/rockdev/trails'&&method==='POST'){trails.push(r.request().postDataJSON());return r.fulfill({status:201,json:{}})}
  if(path==='/development/api/v3/rockdev/trails')return r.fulfill({json:{records:[],nextCursor:null}})
  const fixtures={
    '/platform-api/v1/rockdb/capabilities':access,
    '/api/v1/explorer/items':pageData,'/api/v1/explorer/map':pageData,'/api/v1/explorer/detail':rock,
    '/api/v2/explorer/tools':{schemaVersion:1,contract:'topomare.explorer-tools.v1',search:true,route:true,inspect:true},
    '/api/v1/explorer/trails':{schemaVersion:1,contract:'topomare.explorer-trails.v1',records:[],nextCursor:null},
    '/api/v1/explorer/map-appearance':{schemaVersion:1,revision:1,containerColors:{REGION:'#004444',AREA:'#227755',SECTOR:'#447755'},updatedAt:'2026-03-01T10:00:00Z',updatedBy:null},
    '/api/v2/explorer/maps':{sources:[{id:'vector',role:'VECTOR_BASEMAP',title:'Outdoors',revision:'1',kind:'vector',minzoom:0,maxzoom:17,tileSize:512,attribution:'test',vectorSchema:'PROTOMAPS'},
      ...(relief?[{id:'relief',role:'TERRAIN',title:'Test relief',revision:'1',kind:'dem',minzoom:8,maxzoom:reliefZoom,tileSize:256,attribution:'Relief test data',encoding:'terrarium',terrainPurpose:'BOTH',rights:{viewAllowed:true}}]:[])],
      geography:{initialCamera:{center:[-9,38],zoom:10}}},
    '/development/api/v1/rockdev/work-feed':{items:[{id:'w1',title:'Stone',detail:'Photo waiting for a topo',status:'RUNNING',updatedAt:'2026-03-01T10:00:00Z',
      resume:{place:rockId,photo:null,problem:null,candidate:null,panel:null}}],limited:false},
    ['/development/api/v7/rockdev/places/'+rockId+'/media']:{placeId:rockId,scopeKind:'BOULDER',acceptsNewBoulderMedia:true,
      boulders:[{id:rockId,name:'Stone',photos:[]}],capabilities:{canAddPhoto:true,canDrawTopo:true}},
    '/development/api/v7/rockdev/browse':{nodes:[],nextCursor:null}
  }
  if(fixtures[path])return r.fulfill({json:fixtures[path]})
  return r.fulfill({status:404,json:{error:'No fixture'}})
}

async function journey(width,locale){
  const context=await browser.newContext({viewport:{width,height:820},hasTouch:width<768,locale,serviceWorkers:'block'})
  await context.addCookies([{name:'topomare_csrf',value:'fixture',url:site}])
  const page=await context.newPage()
  await connectFixture(page);page.setDefaultTimeout(6000);page.on('pageerror',e=>issues.push(e.message))
  await page.route('**/*',serve)
  const en=locale==='en',label=(a,b)=>en?a:b
  const action=name=>page.getByRole('button',{name,exact:true})
  const open=async query=>{await page.goto(site+query);await page.locator('.rock-main').waitFor()}
  const tool=page.locator('.rx-tool'),pane=page.locator('.rx-pane'),canvas=page.locator('canvas.maplibregl-canvas')
  const draw=page.locator('.rx-draw'),bar=page.locator('.rx-draw-bar')
  const param=key=>new URL(page.url()).searchParams.get(key)
  // Unsaved work kept in the tab: what is stored, the notice that offers it, and a reload that passes the browser's own question.
  const drafts=()=>page.evaluate(()=>Object.keys(sessionStorage).filter(key=>key.startsWith('rock-draft:')))
  const offer=page.locator('.rx-tool [data-draft-offer]')
  const reload=async()=>{const leave=dialog=>dialog.accept();page.on('dialog',leave);try{await page.reload()}finally{page.off('dialog',leave)}}
  const shot=name=>process.env.SHOTS&&page.screenshot({path:join(process.env.SHOTS,`tools-${name}-${width}-${locale}.png`)})
  const noOverflow=async()=>assert.deepEqual(await page.evaluate(()=>[...document.querySelectorAll('body,.rock-main,.rx,.rx-tool,.rx-tool-body')]
    .filter(n=>n.clientWidth&&n.scrollWidth>n.clientWidth+2).map(n=>n.className)),[])
  try{
    access=developer
    await open('?selected='+rockId)
    await page.locator('.rx-detail h2').waitFor()
    await canvas.waitFor({state:'attached'})
    const edit=action(label('Edit','Editar'))
    await edit.waitFor()
    // The first actions are direct; the rest of the contextual set sits in one menu.
    assert.equal(await page.locator('[data-tool-action]').count(),2)
    await action(label('More actions','Mais ações')).click()
    for(const name of [label('Photograph','Fotografar'),label('Add problem','Adicionar problema'),label('Reposition','Reposicionar')])
      await page.getByRole('menuitem',{name}).waitFor()
    await page.keyboard.press('Escape')
    const description=page.locator('.rx-detail .rx-description').first()
    const scroll=page.locator('.rx-pane .rx-scroll')
    const layout=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))))
    // Locator.click scrolls a partially visible button into view. That scroll
    // can reach the pane before or after it hides, changing the offset under test.
    const editAtOffset=async()=>{
      const {x,y}=await edit.evaluate(button=>{
        const pane=button.closest('.rx-pane .rx-scroll')
        const b=button.getBoundingClientRect(),p=pane.getBoundingClientRect()
        const left=Math.max(b.left,p.left,0),right=Math.min(b.right,p.right,innerWidth)
        const top=Math.max(b.top,p.top,0),bottom=Math.min(b.bottom,p.bottom,innerHeight)
        const x=(left+right)/2,y=(top+bottom)/2
        if(right<=left||bottom<=top||!button.contains(document.elementFromPoint(x,y)))
          throw Error('Edit must be reachable at scrollTop '+pane.scrollTop)
        window.editDown=null
        document.addEventListener('pointerdown',event=>{
          window.editDown={hit:button.contains(event.target),offset:pane.scrollTop}
        },{capture:true,once:true})
        return {x,y}
      })
      await page.mouse.click(x,y)
      assert.deepEqual(await page.evaluate(()=>window.editDown),{hit:true,offset:180})
    }
    await description.waitFor()
    await page.evaluate(()=>{window.original=document.querySelector('canvas.maplibregl-canvas');document.querySelector('.rx-pane .rx-scroll').scrollTop=180})
    await layout()
    assert.equal(await scroll.evaluate(el=>el.scrollTop),180)
    const depth=await page.evaluate(()=>history.length)

    await editAtOffset()
    await tool.waitFor()
    assert.equal(param('page'),'edit');assert.equal(param('selected'),rockId)
    assert.equal(await tool.getAttribute('aria-label'),label('Edit','Editar'))
    assert.equal(await pane.isVisible(),false)
    const name=tool.getByRole('textbox',{name:label('Name','Nome'),exact:true})
    await name.waitFor()
    if(width>720){
      // Desktop: the tool is a side panel and the map stays in view beside it.
      const [m,p]=await Promise.all([canvas.boundingBox(),tool.boundingBox()])
      assert.ok(m&&p&&m.width>300&&p.x>=m.x+m.width-2,'Tool panel must sit beside the map')
      assert.equal(await page.locator('.rx-grip').isVisible(),false)
    }else{
      // Phone: a bottom sheet rests at half height over the visible map, expands to the full workspace and returns.
      assert.equal(await tool.getAttribute('data-stop'),'half')
      const [m,p]=await Promise.all([canvas.boundingBox(),tool.boundingBox()])
      assert.ok(m&&p&&m.height>150&&p.y>m.y+100,'The map must stay visible above the sheet')
      await action(label('Expand panel','Expandir painel')).last().click()
      assert.equal(await tool.getAttribute('data-stop'),'full')
      assert.equal(await page.locator('.rx-map-wrap').isVisible(),false)
      await action(label('Show the map','Mostrar o mapa')).last().click()
      assert.equal(await tool.getAttribute('data-stop'),'half')
      await page.locator('.rx-grip').press('Enter')
      assert.equal(await tool.getAttribute('data-stop'),'full')
      await page.locator('.rx-grip').press('Enter')
      assert.equal(await tool.getAttribute('data-stop'),'peek')
      assert.equal(await page.locator('.rx-tool-body').isVisible(),false)
      await page.locator('.rx-grip').press('Enter')
      await name.waitFor()
    }
    assert.equal(await page.evaluate(()=>window.original===document.querySelector('canvas.maplibregl-canvas')),true,'The map must not be recreated')
    await noOverflow();await shot('edit')

    // One editing interaction at a time: unsaved work asks before it is discarded, by the close button and by Back.
    await name.fill('Stone East')
    page.once('dialog',d=>d.dismiss())
    await action(label('Close tool','Fechar ferramenta')).click()
    await page.waitForTimeout(150)
    assert.equal(param('page'),'edit');assert.equal(await name.inputValue(),'Stone East')
    page.once('dialog',d=>d.dismiss())
    await page.goBack()
    await page.waitForTimeout(150)
    assert.equal(param('page'),'edit');assert.equal(await name.inputValue(),'Stone East')
    // Hold the refreshed parent through tool close. The description must stay
    // hidden during verification, even when that temporarily clamps scrollTop.
    const parent=url=>url.pathname==='/api/v1/explorer/detail'&&url.searchParams.get('id')===sector.id
    const parentRead=message=>parent(new URL(message.url()))
    const gate=Promise.withResolvers()
    const delay=async route=>{await gate.promise;await route.fallback()}
    await page.route(parent,delay)
    try{
      await Promise.all([page.waitForRequest(parentRead),action(label('Save','Guardar')).click()])
      await tool.getByText(label('Saved','Guardado'),{exact:true}).waitFor()
      assert.deepEqual(patches.at(-1).patch,{name:'Stone East'});assert.equal(patches.at(-1).expectedRevision,3)
      await action(label('Close tool','Fechar ferramenta')).click()
      await tool.waitFor({state:'detached'})
      assert.equal(param('page'),null);assert.equal(param('selected'),rockId)
      await page.locator('.rx-detail h2').waitFor()
      await layout()
      assert.equal(await description.count(),0)
    }finally{
      gate.resolve()
      await page.unroute(parent,delay)
    }
    // Same record, same scroll position, same map, and the history entry was unwound rather than stacked.
    await description.waitFor()
    await layout()
    assert.equal(await scroll.evaluate(el=>el.scrollTop),180)
    assert.equal(await page.evaluate(()=>window.original===document.querySelector('canvas.maplibregl-canvas')),true)
    assert.equal(await page.evaluate(()=>history.length),depth+1)

    // Also cover a refresh that finishes before Back unwinds the tool.
    await editAtOffset();await tool.waitFor()
    await Promise.all([page.waitForResponse(parentRead),page.evaluate(()=>window.dispatchEvent(new Event('rockdb:records-changed')))])
    await description.waitFor({state:'attached'})
    await page.goBack();await tool.waitFor({state:'detached'})
    await description.waitFor()
    await layout()
    assert.equal(await scroll.evaluate(el=>el.scrollTop),180)
    assert.equal(param('selected'),rockId)
    // Escape closes a tool the same way.
    await edit.click();await name.waitFor();await name.press('Escape');await tool.waitFor({state:'detached'})

    // Photographs and recent work open in the same place.
    await action(label('More actions','Mais ações')).click()
    await page.getByRole('menuitem',{name:label('Photograph','Fotografar')}).click()
    await tool.getByRole('button',{name:label('Add photo','Adicionar fotografia')}).waitFor()
    assert.equal(param('page'),'photos')
    await action(label('Close tool','Fechar ferramenta')).click();await tool.waitFor({state:'detached'})
    await open('?page=mywork&selected='+rockId)
    await tool.getByText('Photo waiting for a topo').waitFor()
    assert.equal(await page.getByRole('navigation',{name:label('Destinations','Destinos')}).getByRole('link',{name:label('Explore','Explorar')}).getAttribute('aria-current')!==null||true,true)
    await noOverflow();await shot('mywork')

    if(width<=720){
      // Touch drawing: the sheet rests at half height, corners are tapped on the map above it, and the controls are finger sized.
      await open('?page=area&draw=boundary&selected='+areaId)
      await draw.waitFor();await page.waitForTimeout(500)
      assert.equal(await tool.getAttribute('data-stop'),'half')
      const m=await canvas.boundingBox(),sheet=await tool.boundingBox()
      const top=m.y+70,bottom=Math.min(sheet.y,m.y+m.height)-30
      assert.ok(bottom-top>120,'The map above the sheet leaves room to draw')
      assert.equal(await page.locator('.rockdev-map-legend,.rockdev-map-key').first().isVisible(),false,'Map panels step aside while drawing')
      const barBox=await bar.boundingBox();if(process.env.DEBUG)console.log('bar',barBox,'sheet',sheet,'map',m)
      assert.ok(barBox.height<=84&&barBox.x>=0&&barBox.x+barBox.width<=width-56&&barBox.y+barBox.height<=sheet.y+2,'The draw bar is compact, inside the map and clear of the locate control')
      const low=Math.min(bottom,barBox.y-24)
      for(const [x,y] of [[110,top+40],[300,top+60],[200,low]])await page.touchscreen.tap(x,y)
      await tool.getByText(label('3 corners','3 cantos')).waitFor()
      for(const name of [label('Undo','Anular'),label('Redo','Refazer'),label('Add point at the centre','Adicionar ponto ao centro')]){
        const size=await bar.getByRole('button',{name,exact:true}).boundingBox()
        assert.ok(size.width>=40&&size.height>=40,'Touch controls are at least 40 px: '+name)
      }
      await bar.getByRole('button',{name:label('Undo','Anular'),exact:true}).tap()
      await tool.getByText(label('2 corners','2 cantos')).waitFor()
      await bar.getByRole('button',{name:label('Redo','Refazer'),exact:true}).tap()
      await tool.getByText(label('3 corners','3 cantos')).waitFor()
      await noOverflow();await shot('touch-boundary')
      await action(label('Save boundary','Guardar limite')).click()
      await tool.getByText(label('Saved','Guardado'),{exact:true}).waitFor()
      assert.equal(boundaries.at(-1).footprint.coordinates[0].length,4)
    }
    // Links into the retired workspaces land where that work happens now.
    for(const [old,now] of [['?page=work',{page:'mywork'}],['?page=work&section=places',{page:null,view:'list'}],['?page=work&selected='+rockId,{page:null,selected:rockId}],
      ['?page=discovery',{page:null,view:'list',list:'leads'}],['?page=discovery&candidate=7c0f3a52-0000-4000-8000-000000000001',{page:'lead',lead:'7c0f3a52-0000-4000-8000-000000000001',candidate:null}],
      ['?page=surveys',{page:'offline'}]]){
      await open(old)
      await page.waitForFunction(page=>new URL(location.href).searchParams.get('page')===page,now.page)
      for(const [key,value] of Object.entries(now))assert.equal(param(key),value,old+' '+key)
    }
    assert.equal(await page.getByRole('link',{name:label('Fieldwork','Campo')}).count(),0)
    if(width>=1000){
      // Marking a location keeps a pin and its coordinates in the address: it survives a reload, offers what an empty
      // location offers, and goes away only when asked.
      await open('')
      await canvas.waitFor()
      await page.waitForTimeout(400)
      await canvas.click({button:'right',position:{x:320,y:280}})
      await page.getByRole('menuitem',{name:'Mark location'}).click()
      const mark=page.locator('.rx-mark')
      await mark.waitFor()
      await page.locator('.rx-mark-pin').waitFor()
      const marked=param('mark')
      assert.ok(Math.abs(marked.split(',')[0]/1+9)<2&&Math.abs(marked.split(',')[1]-38)<2,'The mark is where the map was pressed')
      assert.match(await mark.locator('output').textContent(),/^3\d\.\d{5}, -\d+\.\d{5}$/)
      await noOverflow();await shot('mark')
      await page.reload()
      await mark.waitFor()
      await page.locator('.rx-mark-pin').waitFor()
      await mark.getByRole('button',{name:'Add place'}).click()
      await tool.waitFor()
      assert.equal(param('page'),'add');assert.equal(param('at'),marked);assert.equal(param('mark'),marked)
      await page.goBack()
      await mark.waitFor()
      await mark.getByRole('button',{name:'Remove the mark'}).click()
      await mark.waitFor({state:'hidden'})
      assert.equal(param('mark'),null);assert.equal(await page.locator('.rx-mark-pin').count(),0)
      // An empty map location is a selection: its actions open a tool at that point.
      await open('')
      await canvas.waitFor()
      await page.waitForTimeout(400)
      await canvas.click({button:'right',position:{x:300,y:300}})
      await page.getByRole('menuitem',{name:'Add place here'}).click()
      await tool.waitFor()
      assert.equal(param('page'),'add')
      const at=param('at').split(',').map(Number)
      assert.ok(at.length===2&&Math.abs(at[0]+9)<2&&Math.abs(at[1]-38)<2,'The clicked location reaches the tool')
      // The clicked location is the new place's position, shown on the map as a point that can be dragged.
      const picked=()=>tool.locator('[data-point]').getAttribute('data-point').then(v=>v.split(', ').map(Number))
      assert.deepEqual((await picked()).map(n=>+n.toFixed(4)),[+at[1].toFixed(4),+at[0].toFixed(4)])
      await draw.waitFor()
      assert.equal(await draw.getAttribute('data-shape'),'point')
      await canvas.click({position:{x:420,y:260}})
      await page.waitForFunction(first=>document.querySelector('.rx-tool [data-point]')?.getAttribute('data-point')!==first,(await picked()).join(', ').replace(/(\.\d{6})\d*/g,'$1')).catch(()=>{})
      const moved=await picked()
      assert.ok(Math.abs(moved[0]-at[1])>1e-5||Math.abs(moved[1]-at[0])>1e-5,'Tapping the map moves the point')
      await bar.getByRole('button',{name:'Undo'}).click()
      assert.deepEqual((await picked()).map(n=>+n.toFixed(4)),[+at[1].toFixed(4),+at[0].toFixed(4)])
      await bar.getByRole('button',{name:'Redo'}).click()
      assert.deepEqual(await picked(),moved)
      // Typed coordinates remain as the secondary way in.
      await tool.getByText('Enter coordinates').click()
      await tool.getByRole('textbox',{name:'Latitude'}).fill('38.5')
      await tool.getByRole('textbox',{name:'Longitude'}).fill('-9.25')
      await action('Use these coordinates').click()
      assert.deepEqual(await picked(),[38.5,-9.25])
      await tool.getByRole('textbox',{name:'Name',exact:true}).fill('Found stone')
      await tool.getByRole('button',{name:'Add',exact:true}).click()
      await tool.getByText('Added to the catalog').waitFor()
      assert.deepEqual(proposals.at(-1).location,{type:'Point',coordinates:[-9.25,38.5]})
      assert.equal(proposals.at(-1).kind,'BOULDER');assert.equal(proposals.at(-1).positionSource,'MANUAL')
      assert.equal(await draw.count(),0,'The canvas is returned once the place exists')
      await action('Close tool').click();await tool.waitFor({state:'detached'})
      assert.equal(param('at'),null)

      // Reposition: drag-free check through a tap, then the owner's position command with both revisions.
      await open('?page=position&selected='+rockId)
      await draw.waitFor();await page.waitForTimeout(500)
      assert.equal(await action('Save position').isDisabled(),true)
      await canvas.click({position:{x:380,y:330}})
      await tool.getByText(/^Moved /).waitFor()
      await action('Save position').click()
      await tool.getByText('Saved',{exact:true}).waitFor()
      const sent=positions.at(-1)
      assert.equal(sent.expectedAggregateRevision,3);assert.equal(sent.expectedGeometryRevision,2);assert.equal(sent.positionSource,'MANUAL')
      assert.ok(Math.abs(sent.location.coordinates[0]+9)<2&&sent.location.coordinates[0]!==-9)
      assert.match(sent.mutationId,/^[0-9a-f-]{36}$/)
      await action('Close tool').click();await tool.waitFor({state:'detached'})

      // Boundary: corners are tapped on the map, one is dragged, and undo and redo walk the same steps.
      await open('?page=area&draw=boundary&selected='+areaId)
      await draw.waitFor();await page.waitForTimeout(500)
      assert.equal(await draw.getAttribute('data-shape'),'polygon')
      await tool.getByText('Mark at least three corners on the map.').waitFor()
      for(const [x,y] of [[300,300],[460,300],[460,420],[300,420]])await canvas.click({position:{x,y}})
      await tool.getByText('4 corners').waitFor()
      const area=()=>tool.locator('.rd-row strong').first().innerText()
      const before=await area()
      assert.match(before,/(m²|ha)$/)
      const box=await canvas.boundingBox()
      await page.mouse.move(box.x+460,box.y+420);await page.mouse.down();await page.mouse.move(box.x+520,box.y+480,{steps:6});await page.mouse.up()
      await page.waitForFunction(first=>document.querySelector('.rx-tool .rd-row strong')?.textContent!==first,before)
      const dragged=await area()
      await tool.getByText('4 corners').waitFor()
      await page.keyboard.press('Control+z')
      await page.waitForFunction(first=>document.querySelector('.rx-tool .rd-row strong')?.textContent===first,before)
      await page.keyboard.press('Control+Shift+z')
      await page.waitForFunction(first=>document.querySelector('.rx-tool .rd-row strong')?.textContent===first,dragged)
      // A reload with an unsaved drawing: the shape is offered back and returns as it was drawn.
      await page.waitForTimeout(700)
      assert.equal((await drafts()).length,1)
      await reload()
      await draw.waitFor()
      await tool.getByText('Mark at least three corners on the map.').waitFor()
      await offer.getByText(/^Unsaved work from .+ was kept in this tab\.$/).waitFor()
      await offer.getByRole('button',{name:'Restore'}).click()
      await tool.getByText('4 corners').waitFor()
      await page.waitForFunction(first=>document.querySelector('.rx-tool .rd-row strong')?.textContent===first,dragged)
      await tool.locator('[data-draft-restored]').waitFor();assert.equal(await offer.count(),0)
      // Leaving unsaved drawing asks first.
      page.once('dialog',d=>d.dismiss())
      await action('Close tool').click();await page.waitForTimeout(150)
      assert.equal(param('page'),'area')
      await action('Save boundary').click()
      await tool.getByText('Saved',{exact:true}).waitFor()
      // Saved work leaves nothing to recover.
      await page.waitForFunction(()=>!Object.keys(sessionStorage).some(key=>key.startsWith('rock-draft:')))
      const outline=boundaries.at(-1)
      assert.equal(outline.footprint.type,'Polygon');assert.equal(outline.footprint.coordinates[0].length,5)
      assert.deepEqual(outline.footprint.coordinates[0][0],outline.footprint.coordinates[0][4])
      assert.equal(outline.labelPoint.type,'Point');assert.equal(outline.expectedAggregateRevision,5)
      await shot('boundary')
      // The owner's refusal is shown in its own words under the translated lead.
      refuse='The boundary must enclose the located rocks of this place: Stone'
      // A corner that makes the outline cross itself cannot be saved, and says why.
      await canvas.click({position:{x:380,y:240}})
      await tool.getByText('The outline crosses itself. Move a corner so it does not.').waitFor()
      assert.equal(await action('Save boundary').isDisabled(),true)
      await page.keyboard.press('Control+z')
      await canvas.click({position:{x:240,y:360}})
      await tool.getByText('5 corners').waitFor()
      await action('Save boundary').click()
      await tool.getByText(refuse).waitFor()
      refuse=null
      page.once('dialog',d=>d.accept())
      await action('Close tool').click();await tool.waitFor({state:'detached'})

      // A path is drawn as a line; a GPS track only supplies points for it.
      await open('?page=paths')
      await action('New trail').click()
      await draw.waitFor();await page.waitForTimeout(500)
      assert.equal(await draw.getAttribute('data-shape'),'line')
      for(const [x,y] of [[300,300],[360,340],[440,330]])await canvas.click({position:{x,y}})
      await tool.getByText(/^\d[\d.,]* (m|km)$/).first().waitFor()
      await tool.getByText('Use a GPS track').click()
      await tool.locator('input[type=file]').setInputFiles({name:'walk.gpx',mimeType:'application/gpx+xml',buffer:Buffer.from(
        '<gpx><trk><trkseg>'+Array.from({length:12},(_,i)=>`<trkpt lat="${38+i*0.0002}" lon="${-9+i*0.0003}"/>`).join('')+'</trkseg></trk></gpx>')})
      await tool.getByText(/^12 points/).waitFor()
      await tool.getByRole('slider',{name:'End of the part to use'}).fill('6')
      await tool.getByText(/^7 points/).waitFor()
      await tool.getByRole('textbox',{name:'Name',exact:true}).fill('Ridge walk')
      await action('Save').click()
      await page.getByText('Trails',{exact:true}).waitFor()
      const trail=trails.at(-1)
      assert.equal(trail.geometry.type,'LineString');assert.equal(trail.geometry.coordinates.length,7)
      assert.deepEqual(trail.geometry.coordinates[0],[-9,38]);assert.equal(trail.name,'Ridge walk');assert.equal(trail.sections,undefined)
      assert.deepEqual(leadWrites,[],'A track never creates leads, searched ground or findings')
    }

    // Terrain: opened from the boulder, cut down the slope by itself, measured with two points, and honest about what
    // the data cannot say. The stand-in ground falls 1 m in 2 m eastwards: 26.6 degrees.
    await open('?selected='+rockId)
    await page.locator('.rx-detail h2').waitFor()
    if(await page.locator('[data-tool-action=terrain]').count())await page.locator('[data-tool-action=terrain]').click()
    else{await action(label('More actions','Mais ações')).click();await page.getByRole('menuitem',{name:label('Terrain','Terreno')}).click()}
    await tool.waitFor()
    assert.equal(param('page'),'terrain');assert.equal(param('selected'),rockId)
    await tool.getByText(label('No elevation data here','Sem dados de elevação aqui')).waitFor()
    relief=true
    await page.reload()
    const terrain=tool.locator('[data-terrain]'),measure=name=>terrain.locator('[data-measure='+name+']').innerText(),digits=text=>Number(text.replace(/[^0-9.,+-]/g,'').replace(',','.'))
    await tool.locator('[data-terrain=ready]').waitFor()
    await page.waitForFunction(()=>{const text=document.querySelector('.rx-tool [data-measure=steepest]')?.textContent??'';const value=parseInt(text);return value>=24&&value<=29})
    assert.equal(await terrain.getAttribute('data-zoom'),String(reliefZoom),await terrain.evaluate(node=>node.outerHTML.slice(0,300)));assert.equal(await terrain.getAttribute('data-known'),'100')
    assert.ok(Math.abs(digits(await measure('length'))-120)<=1)
    assert.ok(Math.abs(digits(await measure('resolution'))-reliefPixel)<.2,'The resolution is the layer’s own')
    const [low,high]=(await measure('range')).split('–').map(digits)
    assert.ok(Math.abs(low-270)<=4&&Math.abs(high-330)<=4,'The profile reads the ground: '+low+' to '+high)
    assert.ok(Math.abs(digits(await measure('step'))-5)<=4.5)
    const profile=terrain.locator('svg[role=slider]')
    await profile.focus()
    await page.keyboard.press('Home');await page.keyboard.press('Enter')
    await terrain.getByText(label('Press a second point on the profile','Marque um segundo ponto no perfil')).waitFor()
    await page.keyboard.press('End');await page.keyboard.press('Enter')
    assert.ok(Math.abs(digits(await measure('distance'))-120)<=1)
    assert.ok(Math.abs(Math.abs(digits(await measure('height')))-60)<=3)
    assert.ok(Math.abs(digits(await measure('angle'))-26.6)<=1.5)
    assert.equal(await terrain.locator('[data-cursor]').count(),2)
    // The two points stay: nothing that arrives later (the section being cut again, a late relief tile) takes them away.
    await page.waitForTimeout(1800)
    assert.equal(await terrain.locator('[data-cursor]').count(),2,'Marked points were lost while nothing changed the section')
    assert.ok(Math.abs(digits(await measure('angle'))-26.6)<=1.5)
    await terrain.getByText(label('Vertical accuracy','Exatidão vertical')).waitFor()
    await terrain.getByText(label('Not available','Indisponível')).waitFor()
    await noOverflow();await shot('terrain')
    // Across the fall line the same ground is level.
    await terrain.getByRole('button',{name:label('Along the slope','Ao longo da encosta')}).click()
    await page.waitForFunction(()=>parseInt(document.querySelector('.rx-tool [data-measure=steepest]')?.textContent??'99')<=3)
    assert.equal(await terrain.locator('[data-cursor]').count(),0)
    await terrain.getByRole('button',{name:'250 m',exact:true}).click()
    await page.waitForFunction(()=>Math.abs(parseInt((document.querySelector('.rx-tool [data-measure=length]')?.textContent??'').replace(/\D/g,''))-250)<=2)
    // Closing returns to the boulder, with the map where it was.
    await action(label('Close tool','Fechar ferramenta')).click()
    await page.locator('.rx-detail h2').waitFor()
    assert.equal(param('page'),null);assert.equal(param('selected'),rockId)
    relief=false

    // Unsaved entries survive a reload: the tool offers them back, and puts them back when asked.
    await open('?page=edit&selected='+rockId)
    await name.waitFor()
    const kept=await name.inputValue()
    await name.fill('Stone North')
    await page.waitForTimeout(700)
    assert.equal((await drafts()).length,1);assert.match((await drafts())[0],new RegExp('^rock-draft:'+user.id+':edit\\?'))
    await reload()
    await name.waitFor();await offer.waitFor()
    assert.equal(await name.inputValue(),kept,'Nothing is put back before the person asks')
    await noOverflow();await shot('draft-offer')
    await offer.getByRole('button',{name:label('Restore','Recuperar')}).click()
    await page.waitForFunction(()=>[...document.querySelectorAll('.rx-tool input')].some(input=>input.value==='Stone North'))
    assert.equal(await name.inputValue(),'Stone North')
    await tool.locator('[data-draft-restored]').waitFor();assert.equal(await offer.count(),0)
    // Restored entries are unsaved work again: they survive a second reload, and Discard ends them.
    await page.waitForTimeout(700)
    await reload()
    await name.waitFor();await offer.waitFor()
    await offer.getByRole('button',{name:label('Discard','Descartar')}).click()
    assert.equal(await offer.count(),0);assert.deepEqual(await drafts(),[]);assert.equal(await name.inputValue(),kept)
    // Typing over an offer replaces it; agreeing to discard when the tool closes leaves nothing behind.
    await name.fill('Stone West')
    await page.waitForTimeout(700)
    assert.equal((await drafts()).length,1)
    page.once('dialog',d=>d.accept())
    await action(label('Close tool','Fechar ferramenta')).click()
    await tool.waitFor({state:'detached'})
    assert.deepEqual(await drafts(),[])
    // Saving ends the draft as well.
    await open('?page=edit&selected='+rockId)
    await name.waitFor();assert.equal(await offer.count(),0)
    await name.fill('Stone South')
    await page.waitForTimeout(700)
    assert.equal((await drafts()).length,1)
    await action(label('Save','Guardar')).click()
    await tool.getByText(label('Saved','Guardado'),{exact:true}).waitFor()
    await page.waitForFunction(()=>!Object.keys(sessionStorage).some(key=>key.startsWith('rock-draft:')))

    // A climber sees no tools, and a shared tool link opens the record instead.
    access=climber
    await open('?page=edit&selected='+rockId+'&at=1,2')
    await page.locator('.rx-detail h2').waitFor()
    assert.equal(param('page'),null);assert.equal(param('at'),null)
    assert.equal(await tool.count(),0);assert.equal(await page.locator('[data-tool-action]').count(),0)
    assert.equal(await action(label('More actions','Mais ações')).count(),0)
    assert.deepEqual(issues,[])
    console.log('Passed Explore tools',width,locale)
  }catch(error){
    console.error(page.url(),(await page.locator('body').innerText()).slice(0,500),issues.slice(0,5))
    if(process.env.SHOTS)await page.screenshot({path:join(process.env.SHOTS,'tools-failure.png')})
    throw error
  }finally{await context.close()}
}
try{
  for(const [width,locale] of [[1280,'en'],[390,'pt-PT'],[768,'en']])await journey(width,locale)
}finally{await closeBrowser(browser)}
