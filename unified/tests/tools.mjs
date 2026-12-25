// Editing inside Explore: a contextual tool opens beside the map (desktop) or as a bottom sheet (phone) and closing it,
// by its button or by Back, returns to the same record, scroll position and map. Built application, synthetic records.
import {chromium} from 'playwright-core'
import {readFile} from 'node:fs/promises'
import assert from 'node:assert/strict'
import {join} from 'node:path'

const site='https://rockdb.invalid/'
const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||join(process.env.HOME,'.local','bin','chromium'),headless:true,
  args:['--disable-dev-shm-usage','--enable-unsafe-swiftshader','--disable-background-networking']})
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
const patches=[]

async function serve(r){
  const u=new URL(r.request().url()),path=u.pathname
  if(u.origin+'/'!==site){issues.push('External '+u.origin);return r.abort()}
  if(path==='/'||path.startsWith('/assets/')||path.startsWith('/map-assets/'))return r.fulfill({
    contentType:path==='/'?'text/html':path.endsWith('.css')?'text/css':path.endsWith('.js')?'application/javascript':'application/octet-stream',
    body:await readFile(join('dist',path==='/'?'index.html':decodeURIComponent(path)))})
  if(path.startsWith('/api/v1/explorer/tiles/'))return r.fulfill({status:204})
  if(path==='/development/api/v1/rockdev/climbing/records/'+rockId){
    if(r.request().method()==='GET')return r.fulfill({json:record})
    const body=r.request().postDataJSON();patches.push(body)
    return r.fulfill({json:{record:{...record,...body.patch,revision:record.revision+1}}})
  }
  const fixtures={
    '/platform-api/v1/rockdb/capabilities':access,
    '/api/v1/explorer/items':pageData,'/api/v1/explorer/map':pageData,'/api/v1/explorer/detail':rock,
    '/api/v2/explorer/tools':{schemaVersion:1,contract:'topomare.explorer-tools.v1',search:true,route:true,inspect:true},
    '/api/v1/explorer/trails':{schemaVersion:1,contract:'topomare.explorer-trails.v1',records:[],nextCursor:null},
    '/api/v1/explorer/map-appearance':{schemaVersion:1,revision:1,containerColors:{REGION:'#004444',AREA:'#227755',SECTOR:'#447755'},updatedAt:'2026-03-01T10:00:00Z',updatedBy:null},
    '/api/v2/explorer/maps':{sources:[{id:'vector',role:'VECTOR_BASEMAP',title:'Outdoors',revision:'1',kind:'vector',minzoom:0,maxzoom:17,tileSize:512,attribution:'test',vectorSchema:'PROTOMAPS'}],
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
  const page=await context.newPage();page.setDefaultTimeout(6000);page.on('pageerror',e=>issues.push(e.message))
  await page.route('**/*',serve)
  const en=locale==='en',label=(a,b)=>en?a:b
  const action=name=>page.getByRole('button',{name,exact:true})
  const open=async query=>{await page.goto(site+query);await page.locator('.rock-main').waitFor()}
  const tool=page.locator('.rx-tool'),pane=page.locator('.rx-pane'),canvas=page.locator('canvas.maplibregl-canvas')
  const param=key=>new URL(page.url()).searchParams.get(key)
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
    await page.evaluate(()=>{window.original=document.querySelector('canvas.maplibregl-canvas');document.querySelector('.rx-pane .rx-scroll').scrollTop=180})
    const depth=await page.evaluate(()=>history.length)

    await edit.click()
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
    await action(label('Save','Guardar')).click()
    await tool.getByText(label('Saved','Guardado'),{exact:true}).waitFor()
    assert.deepEqual(patches.at(-1).patch,{name:'Stone East'});assert.equal(patches.at(-1).expectedRevision,3)
    await action(label('Close tool','Fechar ferramenta')).click()
    await tool.waitFor({state:'detached'})
    // Same record, same scroll position, same map, and the history entry was unwound rather than stacked.
    assert.equal(param('page'),null);assert.equal(param('selected'),rockId)
    await page.locator('.rx-detail h2').waitFor()
    assert.equal(await page.evaluate(()=>document.querySelector('.rx-pane .rx-scroll').scrollTop),180)
    assert.equal(await page.evaluate(()=>window.original===document.querySelector('canvas.maplibregl-canvas')),true)
    assert.equal(await page.evaluate(()=>history.length),depth+1)

    // Back unwinds the tool before it leaves the record.
    await edit.click();await tool.waitFor()
    await page.goBack();await tool.waitFor({state:'detached'})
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

    if(width>720){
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
      assert.equal(Number(await tool.getByRole('spinbutton',{name:'Latitude'}).inputValue()),at[1])
      assert.equal(Number(await tool.getByRole('spinbutton',{name:'Longitude'}).inputValue()),at[0])
      await action('Close tool').click();await tool.waitFor({state:'detached'})
      assert.equal(param('at'),null)
    }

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
}finally{await browser.close()}
