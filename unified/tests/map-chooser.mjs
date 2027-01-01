import assert from 'node:assert/strict'

// Two independent branches. Selecting a point-only area keeps its own pin
// alongside the sector. The second pair starts less than one icon apart.
export function chooserPlaces(){
  return [['Shared',-9.08,0],['Nearby',-9.16,0.00032]].flatMap(([label,x,delta])=>{
    const path=[]
    return ['AREA','SECTOR'].map((kind,i)=>{
      const id=label.toLowerCase()+'-'+kind,name=label+' hill'
      const row={id,name,kind,source:'ROCKEXPLORER',revision:1,parentId:path.at(-1)?.id??null,
        geometry:{type:'Point',coordinates:[x+i*delta,38.02]},extent:null,
        lifecycle:'DEVELOPMENT_STARTED',description:'',media:[],
        // An estimated sector stays at its anchor instead of being nudged by the layout.
        details:{approximate:true,certainty:i&&delta?'ESTIMATED':'APPROXIMATE',horizontalUncertaintyMetres:i?70:240}}
      path.push({id,name,kind})
      return {...row,path:[...path]}
    })
  })
}

export async function checkMapChooser(page,site,touch=false){
  const chooser=page.locator('.map-hit-chooser')
  const zoom=chooser.getByRole('button',{name:/^(Zoom to separate|Aproximar para separar)$/})
  const panel=page.locator('.explorer-detail-panel').filter({has:chooser})
  const detail=page.locator('.rx-detail')
  const markers=page.locator('.rx-map [data-map-markers]')
  for(const key of ['shared','nearby']){
    const area=key+'-AREA',sector=key+'-SECTOR'
    const choice=id=>chooser.locator('.map-hit-choice[data-object-id="'+id+'"]')
    await page.goto(site+'?view=map&selected='+area)
    await detail.getByText(/(Horizontal uncertainty|Incerteza horizontal) · 240 m/).waitFor()
    await page.waitForFunction(()=>Number(document.querySelector('.rx-map [data-map-markers]')?.dataset.zoom)>=15)
    const pin=id=>markers.locator('[data-place-id="'+id+'"]')
    await pin(sector).waitFor({state:'attached'})
    const center=id=>pin(id).evaluate(node=>{
      const matrix=node.getScreenCTM()
      const {x,y}=new DOMPoint(20,20).matrixTransform(matrix)
      return {x,y,radius:20*Math.hypot(matrix.a,matrix.b)}
    })
    const open=async()=>{
      const a=await center(area),b=await center(sector)
      const x=(a.x+b.x)/2,y=(a.y+b.y)/2
      if(touch)await page.touchscreen.tap(x,y)
      else await page.mouse.click(x,y)
      await choice(area).waitFor()
      await choice(sector).waitFor()
      assert.equal(await chooser.locator('.map-hit-choice').count(),2)
    }
    await open()
    if(key==='shared'){
      const a=await center(area),b=await center(sector)
      assert.ok(Math.hypot(a.x-b.x,a.y-b.y)<0.01)
      assert.equal(await zoom.count(),0)
      const close=panel.getByRole('button',{name:/^(Close selection|Fechar seleção)$/})
      if(touch)await close.tap()
      else await close.click()
      await chooser.waitFor({state:'detached'})
      assert.equal(new URL(page.url()).searchParams.get('selected'),area)
      // Reopening at the same pixel inside MapLibre's double-tap window zooms instead.
      if(touch)await page.waitForTimeout(350)
      await open()
      assert.equal(await zoom.count(),0)
    }else{
      const a=await center(area),b=await center(sector)
      assert.ok(b.x>a.x&&b.x-a.x<a.radius+b.radius)
      await zoom.click()
      await page.waitForFunction(()=>Number(document.querySelector('.rx-map [data-map-markers]')?.dataset.zoom)>=17)
      const {x,radius}=await center(area),other=await center(sector)
      assert.ok(other.x-x>radius+other.radius)
      await page.locator('.rx-map canvas.maplibregl-canvas').press('ArrowRight')
      await page.waitForFunction(({area,x})=>{
        const node=document.querySelector('[data-map-markers] [data-place-id="'+area+'"]')
        return node&&new DOMPoint(20,20).matrixTransform(node.getScreenCTM()).x<x-10
      },{area,x})
    }
    await choice(sector).click()
    await chooser.waitFor({state:'detached'})
    await page.waitForURL(url=>url.searchParams.get('selected')===sector)
    await detail.getByText(/(Horizontal uncertainty|Incerteza horizontal) · 70 m/).waitFor()
  }
  console.log('Passed coincident and distinct marker choices',page.viewportSize().width)
}
