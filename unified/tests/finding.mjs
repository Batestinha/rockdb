// Finding a place: the opening list, sectors that match, and a sector with many climbs, on the built application with synthetic records.
import {chromium} from 'playwright-core'
import {readFile} from 'node:fs/promises'
import assert from 'node:assert/strict'
import {join} from 'node:path'

const site='https://rockdb.invalid/'
const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||join(process.env.HOME,'.local','bin','chromium'),headless:true,
  args:['--disable-dev-shm-usage','--enable-unsafe-swiftshader','--disable-background-networking']})
const row=(id,kind,name,path=[],details={},extra={})=>({id,kind,name,parentId:path.at(-1)?.id??null,revision:1,description:'',source:'ROCKEXPLORER',sourceId:id,subjectId:id,
  context:false,rootIds:[],provenance:{owner:'ROCKEXPLORER'},lifecycle:'DEVELOPMENT_ADVANCED',media:[],geometry:null,extent:null,path:[...path,{id,kind,name}],hasChildren:false,details,...extra})
const roca=row('roca','REGION','Cabo da Roca'),region={id:'roca',kind:'REGION',name:'Cabo da Roca'},ridge={id:'ridge',kind:'SECTOR',name:'Vale de Poios'}
const made=[{id:'r1',kind:'REGION',name:'Arca de Noé · sector · area · region'},{id:'a1',kind:'AREA',name:'Arca de Noé · sector · area'},{id:'s1',kind:'SECTOR',name:'Arca de Noé · sector'}]
const arca=row('arca','PROBLEM','Arca de Noé',made,{gradeValue:'6B'}),mar=row('mar','ROUTE','Mar',[region,ridge],{gradeValue:'6a'})
const lisboa={geometry:{type:'Point',coordinates:[-9.43,38.78]}}
const opening=[{...roca,...lisboa,hasChildren:true,details:{matches:1}},
  {...row('gym','CLIMBING_FACILITY','Altissimo'),...lisboa},{...row('hunt','SEARCH_AREA','Alto da Pena'),...lisboa},
  row('unknown','REGION','Sem coordenadas'),
  row('6bee6de9-a030-5c1f-a16e-474b209d7635','REGION','Algarve',[],{matches:2},{hasChildren:true}),
  row('es','REGION','Siurana',[],{matches:4},{geometry:{type:'Point',coordinates:[0.93,41.26]},hasChildren:true}),
  row('arrabida','REGION','Arrábida',[],{matches:3},{geometry:{type:'Point',coordinates:[-8.98,38.48]},hasChildren:true})]
const siurana={id:'es',kind:'REGION',name:'Siurana'},area={id:'area',kind:'AREA',name:'Falésia'}
const wall={id:'wall',kind:'SECTOR',name:'Norte'}
const locations=[...opening,row('area','AREA','Falésia',[region]),row('ridge','SECTOR','Vale de Poios',[region]),
  row('local','SECTOR','Norte',[region,area]),mar,row('wall','SECTOR','Norte',[siurana]),row('mix','ROUTE','Foreign match',[siurana,wall]),
  row('other','SECTOR','Sud',[siurana])]
const matched=n=>row('ridge','SECTOR','Vale de Poios',[region],{matches:n})
const child=(id,kind,name,grade=null)=>({id,kind,name,grade})
const detail={
  arca:{...arca,view:{children:[],access:[],ancestors:made,counts:{climbs:0,problems:0,routes:0,pitches:0},credits:[]}},
  ridge:{...row('ridge','SECTOR','Vale de Poios',[region],{childFacts:{x1:{order:2,grade:30,quality:1},x2:{order:1,grade:40},x3:{grade:20,quality:3}}}),view:{
    children:[child('x3','ROUTE','Zebra','5c'),child('b','CLIFF','Parede Norte'),child('x1','ROUTE','Água','6b'),child('l','PLACE','Fonte'),child('x2','ROUTE','Bico','7a')],
    access:[],ancestors:[region],counts:{climbs:3,problems:0,routes:3,pitches:0},credits:[]}}
}
const access={user:{id:'72ce4bb0-6094-4e84-b0cd-b3b43e5d5562',displayName:'Alex'},development:true,actions:[],ingest:null}
const issues=[],failures=[]
async function journey(width,locale){
  const context=await browser.newContext({viewport:{width,height:900},locale,serviceWorkers:'block',colorScheme:width<500?'dark':'light'})
  const page=await context.newPage();page.setDefaultTimeout(6000);page.on('pageerror',e=>issues.push(e.message))
  const asked=[],en=locale==='en',list=page.locator('.rx-results')
  await page.route('**/*',async r=>{
    const u=new URL(r.request().url()),path=u.pathname,q=u.searchParams
    if(u.origin+'/'!==site){issues.push('External '+u.origin);return r.abort()}
    if(path==='/'||path.startsWith('/assets/')||path.startsWith('/map-assets/'))return r.fulfill({
      contentType:path==='/'?'text/html':path.endsWith('.css')?'text/css':path.endsWith('.js')?'application/javascript':'application/octet-stream',
      body:await readFile(join('dist',path==='/'?'index.html':decodeURIComponent(path)))})
    if(path==='/platform-api/v1/rockdb/capabilities')return r.fulfill({json:access})
    if(path==='/api/v1/explorer/detail'){const found=detail[q.get('id')];return r.fulfill(found?{json:found}:{status:404,json:{}})}
    if(path!=='/api/v1/explorer/items')return r.fulfill({status:404,json:{error:'No fixture'}})
    asked.push(Object.fromEntries(q))
    const reply=(items,more={})=>r.fulfill({json:{items,offset:0,limit:Number(q.get('limit')),total:items.length,unlocated:0,revision:'1',...more}})
    if(q.get('mode')==='FLAT'&&['REGION','AREA','SECTOR'].includes(q.get('kind')))return reply(locations.filter(row=>row.kind===q.get('kind')))
    if(q.get('mode')==='FLAT'&&q.get('limit')==='1000')return reply(locations)
    if(q.get('group')==='SECTOR')return q.get('protectionStyle')==='UNKNOWN'?reply([matched(9)],{matches:1577,unplaced:0}):reply([matched(12)],{matches:14,unplaced:2})
    if(q.get('placeUnknown'))return reply([arca],{total:67})
    if(q.get('outline')==='true'){
      if(q.get('parent')==='roca')return reply([{...matched(1),hasChildren:true}],{matches:1})
      if(q.get('parent')==='ridge')return reply([{...mar,details:{gradeValue:'6a',characteristics:[{key:'QUALITY',value:{stars:3,outOf:3}}]}}],{matches:1})
      if(q.get('quality'))return reply([opening[0]],{matches:1,unplaced:0})
    }
    if(q.get('mode')==='TREE')return reply(opening)
    return reply([mar])
  })
  const open=async query=>{asked.length=0;await page.goto(site+query);await page.locator(query.includes('selected=')?'.rx-detail h2':'.rx-results').waitFor()}
  const shot=name=>process.env.SHOTS&&page.screenshot({path:join(process.env.SHOTS,`finding-${name}-${width}-${locale}.png`)})
  const fits=async name=>assert.equal(await page.evaluate(()=>[...document.querySelectorAll('.rx-results,.rx-scroll,.rx-detail')].some(n=>n.scrollWidth>n.clientWidth+1)),false,'overflow on '+name)
  const order=(text,...parts)=>{let at=-1;for(const p of parts){const next=text.indexOf(p,at+1);assert.ok(next>at,`"${p}" missing or out of order in:\n${text}`);at=next}}
  const unknown=en?'Place not known yet':'Local ainda desconhecido'
  try{
    await open('?view=list');await list.getByText(unknown).waitFor();await shot('opening');await fits('opening')
    const country=list.locator('[data-level=country]').filter({hasText:'Portugal'})
    await country.waitFor()
    assert.equal(await country.locator('.rx-flag').textContent(),'🇵🇹')
    assert.deepEqual((await list.locator('.rx-flag').allTextContents()).sort(),['🇪🇸','🇵🇹'])
    await page.evaluate(()=>document.fonts.ready)
    assert.ok(await page.evaluate(()=>[...document.fonts].some(f=>f.family.includes('Twemoji Country Flags')&&f.status==='loaded')))
    await shot('flags')
    assert.equal(await list.getByText('Cabo da Roca',{exact:true}).count(),0)
    assert.equal(await country.locator('.rx-count').innerText(),en?'6 climbs':'6 escaladas')
    await country.click()
    const division=list.locator('[data-level=subdivision]').filter({hasText:'Grande Lisboa'})
    await list.getByText('Península de Setúbal').waitFor()
    assert.equal(await division.locator('.rx-count').innerText(),en?'1 climb':'1 escalada')
    const algarve=list.locator('[data-level=subdivision]').filter({hasText:'Algarve'})
    await algarve.click()
    const climbingRegion=list.locator('.rx-node:not(.rx-geography)').filter({hasText:'Algarve'})
    await climbingRegion.getByText('Algarve',{exact:true}).waitFor()
    assert.ok((await climbingRegion.innerText()).includes(en?'Climbing region':'Região de escalada'))
    assert.equal(await climbingRegion.locator('.rx-flag, [aria-label*="Show on map"], [aria-label*="Ver no mapa"]').count(),0)
    await algarve.click()
    await division.click()
    order(await list.innerText(),'Portugal','Grande Lisboa',en?'Places to climb':'Locais para escalar','Cabo da Roca',en?'Climbing region':'Região de escalada',en?'Climbing gyms':'Ginásios de escalada','Altissimo',en?'Search areas':'Zonas de pesquisa','Alto da Pena',unknown,'67')
    assert.equal(await list.getByText('Arrábida',{exact:true}).count(),0)
    assert.ok(asked.every(q=>!q.parent))
    assert.ok(asked.every(q=>q.browse==='true'));assert.equal(asked[0].mode,'TREE')
    assert.equal(asked[0].outline,'true')
    await list.locator('.rx-expand[aria-expanded=false]').first().click()
    await list.getByText('Vale de Poios').waitFor()
    await list.locator('.rx-expand[aria-expanded=false]').first().click()
    await list.getByText('Mar',{exact:true}).waitFor();await fits('expanded')
    assert.ok(asked.some(q=>q.parent==='ridge'&&q.mode==='TREE'))
    await list.getByRole('button',{name:en?'Collapse all':'Recolher tudo'}).click()
    assert.equal(await list.locator('.rx-branch').count(),0)
    await list.getByText(en?'Country unknown':'País desconhecido',{exact:true}).click()
    await list.getByText('Sem coordenadas',{exact:true}).waitFor()
    await list.getByRole('button',{name:new RegExp(unknown)}).click();await list.getByText('Arca de Noé').waitFor()
    let text=await list.innerText();assert.ok(text.includes(unknown));assert.equal(/· (sector|area|region)/.test(text),false)
    await list.getByRole('button',{name:/Arca de Noé/}).click();await page.locator('.rx-detail h2').waitFor()
    assert.equal(/· (sector|area|region)/.test(await page.locator('.rx-detail').innerText()),false)

    await open('?view=list')
    await page.getByRole('button',{name:en?'Filters':'Filtros',exact:true}).click()
    const form=page.locator('#rx-filters')
    const level=key=>form.locator('#rx-'+key)
    const toggle=key=>form.locator('[aria-controls=rx-'+key+']').click()
    await toggle('countries')
    await level('countries').getByText('Portugal',{exact:true}).click()
    await toggle('subdivisions')
    await level('subdivisions').getByText(/Grande Lisboa/).first().click()
    await toggle('regions')
    await level('regions').getByText(/Cabo da Roca/).first().click()
    await toggle('areas')
    await level('areas').getByRole('searchbox').fill('falesia')
    await level('areas').getByRole('checkbox').check()
    await toggle('sectors')
    const sector=level('sectors')
    await sector.getByRole('searchbox').fill('Norte')
    assert.equal(await sector.getByRole('checkbox').count(),2)
    await sector.getByRole('checkbox',{name:/Siurana/}).check()
    await sector.getByRole('checkbox',{name:/Falésia/}).check()
    await shot('locations')
    await page.getByRole('button',{name:en?'Apply':'Aplicar',exact:true}).click()
    await list.locator('[data-level=country]').filter({hasText:'Portugal'}).waitFor()
    await list.getByRole('radio',{name:en?'Flat list':'Lista simples'}).click()
    await list.getByText('Foreign match',{exact:true}).waitFor()
    assert.equal(await list.getByText('Mar',{exact:true}).count(),1)
    assert.equal(await list.getByText('Sud',{exact:true}).count(),0)
    assert.equal(await list.getByText('Sem coordenadas',{exact:true}).count(),0)
    assert.ok(asked.every(q=>!q.countries&&!q.subdivisions&&!q.regions&&!q.areas&&!q.sectors))
    await fits('location filters')
    await page.reload()
    await list.getByText('Foreign match',{exact:true}).waitFor()
    await page.getByRole('button',{name:en?'Filters':'Filtros',exact:true}).click()
    await form.getByRole('button',{name:/Norte.*Siurana/}).waitFor()
    await page.getByRole('button',{name:en?'Reset':'Repor',exact:true}).click()
    assert.equal(await form.locator('.rx-location-tags button').count(),0)
    await form.getByLabel(en?'Discipline':'Modalidade').selectOption('ROPED')
    await form.getByLabel(en?'Min grade':'Grau mínimo').selectOption('6a')
    await shot('filters')
    await form.getByRole('combobox',{name:en?'Quality':'Qualidade',exact:true}).selectOption('2')
    await form.getByRole('button',{name:en?'Roof':'Teto',exact:true}).click()
    await form.getByRole('button',{name:en?'Dynamic':'Dinâmico',exact:true}).click()
    await page.getByRole('button',{name:en?'Apply':'Aplicar',exact:true}).click()
    await list.getByText('Mar',{exact:true}).waitFor();await fits('matching tree');await shot('filtered-tree')
    assert.deepEqual(await list.locator('.rx-count').allTextContents(),Array(2).fill(en?'1 match':'1 resultado'))
    order(await list.innerText(),'Portugal','Grande Lisboa','Cabo da Roca','Vale de Poios','Mar')
    assert.ok(asked.some(q=>q.parent==='ridge'&&q.quality==='2'&&q.angle==='ROOF'&&q.movement==='DYNAMIC'&&q.minimumGrade==='6a'))
    assert.ok((await list.innerText()).includes('3/3'))
    await list.getByRole('radio',{name:en?'Climbs':'Escaladas'}).click()
    await list.getByText('Mar',{exact:true}).waitFor()
    assert.ok(asked.some(q=>q.mode==='FLAT'&&q.quality==='2'&&!q.group&&q.movement==='DYNAMIC'))

    await open('?view=list&show=sectors&discipline=ROPED&protectionStyle=TRAD&minimumGrade=6a&maximumGrade=6c&sort=GRADE')
    await list.getByText(en?/1,577/:/1[\s.]?577/).waitFor();await shot('sectors');await fits('sectors');text=await list.innerText()
    order(text,en?'Sectors':'Setores',en?'14 matching climbs':'14 escaladas correspondem',en?'no protection recorded':'não têm proteção registada','Vale de Poios',en?'12 matching climbs':'12 escaladas correspondem',unknown,'2')
    assert.ok(asked.some(q=>q.group==='SECTOR'&&q.protectionStyle==='TRAD'&&!q.sort))
    await list.getByRole('radio',{name:en?'Climbs':'Escaladas'}).click();await list.getByText('Mar').waitFor()
    assert.ok(asked.some(q=>!q.group&&q.sort==='GRADE'&&q.protectionStyle==='TRAD'))
    await open('?view=list&discipline=ROPED&selected=ridge')
    await page.locator('.rx-detail').getByRole('button',{name:en?'Show matching climbs here':'Mostrar escaladas correspondentes'}).click();await list.getByText('Mar').waitFor()
    assert.ok(asked.some(q=>q.within==='ridge'&&!q.group))

    await open('?view=list&q=poios');await list.getByText('Mar').waitFor()
    assert.ok(asked.some(q=>q.q==='poios'&&q.mode==='FLAT'&&!q.group))
    await open('?view=list&selected=ridge');const pane=page.locator('.rx-detail');await pane.getByText('Zebra').waitFor()
    await pane.locator('.rx-sort').scrollIntoViewIfNeeded();await shot('sector');await fits('sector')
    order(await pane.innerText(),en?'Boulders and cliffs':'Blocos e falésias','Parede Norte',en?'Climbs':'Escaladas','Bico','Água','Zebra',en?'Also here':'Também neste local','Fonte')
    const rows=()=>pane.locator('.rx-row strong:first-child').allInnerTexts().then(t=>t.filter(n=>['Água','Bico','Zebra'].includes(n)))
    for(const [value,expected] of [['NAME',['Água','Bico','Zebra']],['GRADE',['Zebra','Água','Bico']],['QUALITY',['Zebra','Água','Bico']],['ORDER',['Bico','Água','Zebra']]]){
      await pane.locator('.rx-sort select').selectOption(value);assert.deepEqual(await rows(),expected,value)}
    console.log('Passed finding journeys',width,locale)
  }catch(error){failures.push(`${width} ${locale}: ${error.message}`)}finally{await context.close()}
}
await Promise.all([journey(1440,'en'),journey(390,'pt-PT')])
await Promise.all([journey(320,'en'),journey(768,'pt-PT')])
await browser.close()
assert.deepEqual(failures,[]);assert.deepEqual(issues,[])
