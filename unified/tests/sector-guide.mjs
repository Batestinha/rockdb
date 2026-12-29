import assert from 'node:assert/strict'
import {PNG} from 'pngjs'

export async function sectorGuide(page,open,width) {
  const img=new PNG({width:200,height:132})
  for(let i=0;i<img.data.length;i+=4)img.data.set([60,80,85,255],i)
  const bytes=PNG.sync.write(img)
  const picture=(id)=>({id,kind:'PHOTO',sha256:id.repeat(64),attribution:'Stone guide',status:'READY'})
  const raw=picture('a'),front=picture('b'),side=picture('c')
  raw.provider='CATALOG'
  raw.preparation={owner:'ROCKINGEST',schemaVersion:1,recipe:'topo-cleanup-v1',verificationId:'checked',
    outcome:'ALREADY_CLEAN',outputSha256:raw.sha256,originalSha256:raw.sha256}
  const topo={...front,kind:'TOPO',preparation:raw.preparation,revisionId:'r',publication:{preparationEvidenceId:'checked',imageSha256:front.sha256,revisionId:'r',originalSha256:raw.sha256,
    photoSha256:raw.sha256,routes:[{number:1,climbId:'one',color:'red'}]}}
  const base={geometry:{type:'Point',coordinates:[-9,38]},extent:null,path:[],details:{},source:'ROCKEXPLORER',description:'',media:[]}
  const view={record:{},ancestors:[],children:[],counts:{climbs:3,problems:3,routes:0},access:[],credits:[]}
  const problems=['one','two','three'].map((id,i)=>({...base,kind:'PROBLEM',name:['First light','Ridge','Sunset'][i],id,
    parentId:'rock0',details:{gradeValue:'6A'},description:'Start low'}))
  const rocks=Array.from({length:24},(_,i)=>({...base,id:'rock'+i,name:'Granite '+(i+1),kind:'BOULDER',
    parentId:'sector',hasProblems:true,media:i?[side]:[raw,topo,side],
    view:{...view,children:i?[]:problems,media:i?[]:[{...side,problemIds:['one','two']}]}}))
  // A printed guide with a confirmed unmarked duplicate and a separate angle.
  const printed={...picture('d'),provider:'CATALOG',id:'guide-photo:'+'d'.repeat(64)}
  const guide={...rocks[1],media:[raw,printed,side],
    details:{originals:[{panels:[printed.sha256],duplicates:[raw.sha256]}]},
    view:{...view,record:{printedLabel:'B′'},children:[{kind:'PROBLEM',id:'four',name:'Corner'}],media:[{...printed,problemIds:['four']}]}}
  const fourth={...problems[0],id:'four',name:'Corner',parentId:guide.id,
    view:{...view,record:{printedLabel:'4'},media:guide.view.media}}
  rocks[1]=guide
  const sector={...base,id:'sector',kind:'SECTOR',name:'West ridge',hasChildren:true,view:{...view,children:rocks.map((rock,i)=>i===1?{...rock,printedLabel:'B′'}:rock)}}
  const legacy={...guide,id:'legacy',media:[printed,{...raw,imageView:{role:'ORIGINAL',originalSha256:raw.sha256}}],
    details:{},view:{...guide.view,children:[{kind:'PROBLEM',id:'fifth',name:'Crack'}],media:[{...printed,problemIds:['fifth']}]}}
  const fifth={...fourth,id:'fifth',name:'Crack',parentId:legacy.id,view:{...fourth.view,media:legacy.view.media}}
  const rows=[...rocks,...problems,fourth]
  const records=new Map([sector,legacy,fifth,...rows].map(r=>[r.id,r]))
  const ids=new Set()
  let logged
  const fixture=u=>['/api/v1/explorer/map','/api/v1/explorer/items','/api/v1/explorer/detail','/api/v1/community/climb'].includes(u.pathname)||
    u.pathname.startsWith('/api/v1/logbook/entries')||u.pathname.startsWith('/api/v1/explorer/media/')
  await page.route(fixture,r=>{
    const url=new URL(r.request().url()),id=url.searchParams.get('id')
    if(url.pathname.endsWith('/map')){
      const marker={...rocks[0],view:undefined,lifecycle:'DEVELOPMENT_STARTED'}
      return r.fulfill({json:{items:[marker],total:1,offset:0,limit:5000,revision:'1'}})
    }
    if(url.pathname.endsWith('/detail')){ids.add(id);return r.fulfill({json:records.get(id)})}
    if(url.pathname.includes('/media/'))return r.fulfill({body:bytes,contentType:'image/png'})
    if(url.pathname.includes('/community/'))return r.fulfill({json:{climbId:id,ascents:[]}})
    if(url.pathname.includes('/logbook/')){
      if(r.request().method()==='PUT')logged=r.request().postDataJSON().entry
      return r.fulfill({json:{entries:[]}})
    }
    const offset=Number(url.searchParams.get('offset')||0)
    return r.fulfill({json:{items:rows.slice(offset,offset+15).map(({view,...row})=>row),offset,limit:15,total:rows.length,revision:'1'}})
  })
  try {
    await open('?view=map&selected=sector')
    const pane=page.locator('.rx-pane'),scroll=pane.locator('.rx-scroll'),rock=pane.locator('[data-rock=rock0]')
    const photos=rock.locator('.rx-gallery')
    await photos.first().getByText('First light',{exact:true}).waitFor()
    assert.equal(await pane.locator('[data-rock=rock1] .rx-rock-head .rx-guide-label').innerText(),'B′')
    assert.equal(await pane.locator('.rx-jump option[value=rock1]').innerText(),'B′ · Granite 2')
    assert.equal(await photos.count(),2)
    assert.equal(await photos.nth(1).locator('.rx-row').count(),2)
    assert.equal(await rock.getByText('Sunset',{exact:true}).count(),1)
    assert.equal(await pane.locator('[data-rock]').count(),24)
    assert.ok(!ids.has('rock23'),'A distant boulder should not load immediately')
    const first=photos.first()
    await first.getByText('Start low',{exact:true}).waitFor()
    assert.equal(await first.getByText('Hide lines').count(),0)
    assert.equal(await first.locator('img[src*="'+front.sha256+'"]').count(),1)
    if(process.env.SHOTS)await page.screenshot({path:process.env.SHOTS+'/sector-'+width+'.png'})
    await first.getByText('First light',{exact:true}).click()
    await first.getByText('Log climb',{exact:true}).waitFor()
    assert.equal(await first.getByText('Start low',{exact:true}).count(),1)
    await first.getByText('Log climb',{exact:true}).click()
    await first.getByText('Save entry',{exact:true}).click()
    await first.getByText('Entry saved',{exact:true}).waitFor()
    assert.equal(logged.climbId,'one')
    assert.equal(new URL(page.url()).searchParams.get('selected'),'sector')
    if(width<720){
      const grip=pane.locator('.rx-drawer-grip')
      const fraction=()=>pane.evaluate(p=>p.offsetHeight/p.parentElement.offsetHeight)
      assert.ok(Math.abs(await fraction()-.5)<.02)
      const before=await scroll.evaluate(el=>el.scrollTop)
      await grip.click()
      await page.locator('.rx-pane[data-stop=full]').waitFor()
      assert.ok(Math.abs(await fraction()-1)<.02)
      assert.ok(Math.abs(await scroll.evaluate(el=>el.scrollTop)-before)<5)
      assert.equal(await grip.evaluate(el=>el.parentElement.classList.contains('rx-meta')),true)
      await scroll.evaluate(el=>{el.scrollTop=500})
      const navigation=pane.getByRole('button',{name:'Show navigation'})
      await navigation.waitFor()
      assert.equal(await pane.locator('.rx-meta').evaluate(e=>e.offsetHeight<=54),true)
      assert.equal(await page.locator('.rx-toolbar:visible, [data-ui=adwaita-headerbar]:visible, nav[data-variant=bottom]:visible').count(),0)
      assert.equal(await rock.locator('.rx-rock-head').evaluate(el=>getComputedStyle(el).position),'static')
      assert.equal(await first.locator('.rx-group').evaluate(el=>getComputedStyle(el).boxShadow),'none')
      const offset=await scroll.evaluate(el=>el.scrollTop)
      await navigation.click()
      await page.locator('.rx-toolbar').waitFor()
      assert.ok(Math.abs(await scroll.evaluate(el=>el.scrollTop)-offset)<5)
      await pane.getByRole('button',{name:'Hide navigation'}).click()
      await navigation.waitFor()
      await scroll.evaluate(el=>{el.scrollTop=0})
      await page.locator('.rx-toolbar').waitFor()
      const box=await grip.boundingBox()
      await page.mouse.move(box.x+50,box.y+10)
      await page.mouse.down()
      await page.mouse.move(box.x+50,box.y+160,{steps:4})
      await page.mouse.up()
      await page.locator('.rx-pane[data-stop=half]').waitFor()
      assert.ok(Math.abs(await fraction()-.5)<.02)
    }else{
      const before=await pane.boundingBox()
      await pane.locator('.rx-resize').press('ArrowLeft')
      assert.ok((await pane.boundingBox()).width>before.width)
    }
    await pane.locator('.rx-jump select').selectOption('rock22')
    await pane.locator('[data-rock=rock22] img').waitFor()
    await page.waitForFunction(()=>{const el=document.querySelector('[data-rock=rock22]');return el.getBoundingClientRect().top<el.closest('.rx-scroll').getBoundingClientRect().bottom})
    assert.ok(await scroll.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    assert.equal(await page.locator('.rx-map-wrap').isVisible(),true)
    const canvas=page.locator('canvas.maplibregl-canvas')
    await canvas.click()
    await page.waitForFunction(()=>{
      const r=document.querySelector('[data-rock=rock0]')
      if(!r)return false
      const pane=r.closest('.rx-scroll').getBoundingClientRect()
      const box=r.getBoundingClientRect()
      return box.top>=pane.top-1 && box.top<pane.bottom
    })
    assert.equal(new URL(page.url()).searchParams.get('selected'),'sector')
    await open('?view=map&selected=rock1')
    const gallery=pane.locator('.rx-gallery')
    await gallery.first().getByText('Corner',{exact:true}).waitFor()
    assert.equal(await gallery.count(),2)
    assert.equal(await pane.locator('h2 .rx-guide-label').innerText(),'B′')
    assert.equal(await gallery.first().locator('.rx-num').innerText(),'4')
    assert.equal(await gallery.nth(1).locator('.rx-row').count(),0)
    assert.equal(await gallery.getByText('Hide lines').count(),0)
    assert.equal(await gallery.locator('img[src*="'+raw.sha256+'"]').count(),0)
    assert.equal(await pane.getByText('Corner',{exact:true}).count(),1)
    await open('?view=map&selected=legacy')
    await gallery.first().getByText('Crack',{exact:true}).waitFor()
    assert.equal(await gallery.getByText('Show original photo').count(),0)
    assert.equal(await gallery.count(),1)
  }finally{await page.unroute(fixture)}
}

export async function followCheck(page,open) {
  // Synthetic fixes only. The marker must continue updating with the camera detached.
  await page.addInitScript(()=>{
    const watchers=new Map()
    let seq=0
    Object.defineProperty(navigator,'geolocation',{value:{
      watchPosition(cb){watchers.set(++seq,cb);return seq},
      clearWatch(id){watchers.delete(id)}
    }})
    window.fix=longitude=>{
      for(const cb of watchers.values())cb({coords:{longitude,latitude:38,accuracy:4,heading:null},timestamp:Date.now()})
      return watchers.size
    }
  })
  await open('?view=map')
  await page.waitForFunction(()=>window.fix(-9)===1)
  const button=page.getByRole('button',{name:'Follow my location',exact:true})
  const stop=page.getByRole('button',{name:'Stop following my location',exact:true})
  await page.locator('[data-rockdev-location=true]').waitFor()
  await button.click()
  await stop.waitFor()
  const moved=page.waitForRequest(r=>{
    const u=new URL(r.url()),box=u.searchParams.get('bounds')?.split(',').map(Number)
    return u.pathname==='/api/v1/explorer/map' && box && Math.abs((box[0]+box[2])/2+9.1)<.001
  },{timeout:8000})
  assert.equal(await page.evaluate(()=>window.fix(-9.1)),1)
  await moved
  await stop.click()
  await button.waitFor()
  const marker=page.locator('[data-rockdev-location=true]')
  const initial=await marker.evaluate(el=>el.style.transform)
  assert.equal(await page.evaluate(()=>window.fix(-9.2)),1)
  await page.waitForFunction(before=>document.querySelector('[data-rockdev-location=true]').style.transform!==before,initial)
  await button.click()
  await stop.waitFor()
  await page.waitForTimeout(500)
  const rect=await page.locator('canvas.maplibregl-canvas').boundingBox()
  await page.mouse.move(rect.x+rect.width/2,rect.y+rect.height/2)
  await page.mouse.down()
  await page.mouse.move(rect.x+rect.width/2+74,rect.y+rect.height/2,{steps:5})
  await page.mouse.up()
  await button.waitFor()
  assert.equal(await page.evaluate(()=>window.fix(-9.3)),1)
  await page.getByRole('radio',{name:'List',exact:true}).click()
  await page.waitForFunction(()=>window.fix(-9.3)===0)
}
