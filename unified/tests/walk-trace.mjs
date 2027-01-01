import assert from 'node:assert/strict'
import {PNG} from 'pngjs'

// Two documented legs meet at the centre, with no onward links. Keep the
// individual access decisions separate from the journey's direction policy.
export function traceFixture(snapshot) {
  const points=[[-9.492,38.77],[-9.49,38.77],[-9.488,38.77]]
  const record=(id,kind,coordinates,tags,fields={})=>{
    const row=snapshot({id,kind,source:'ROCKEXPLORER',sourceId:id,rootIds:[],provenance:{owner:'ROCKEXPLORER'},name:'Walking evidence '+id.slice(-1),geometry:{type:'LineString',coordinates}},[],{})
    row.view.record={...row.view.record,id,kind,name:row.name,characteristics:[],...fields,
      spatial:{evidenceIds:['rockingest:walk:v1','basis:documented',...tags]}}
    return row
  }
  const legs=[0,1].map(n=>record('88990000-0000-4000-8000-00000000000'+n,'PATH_SEGMENT',points.slice(n,n+2),['access:UNKNOWN']))
  const walk=record('trace-map','APPROACH',points,['scope:PARTIAL','start:GAP','end:GAP','access:WITHHELD'],
    {parkingId:null,segmentIds:legs.map(leg=>leg.id)})
  walk.details.journey={reviewed:true,scope:'PARTIAL',start:'GAP',end:'GAP',status:'WITHHELD',blocked:true,navigation:false}
  walk.details.accessNotices=[{placeId:walk.id,placeName:walk.name,placeKind:walk.kind,
    text:'PARTIAL · GAP → GAP · WITHHELD · Directions withheld'}]
  // An old saved leg must never supply turns for a reference-only walk.
  walk.view.walks={[walk.id]:{legs:[{instruction:'LEFT',metres:117}]}}
  return [walk,...legs]
}

// Check the rendered frame, including the shared vertex.
// A solid stroke underneath the dashes must also fail.
export async function checkTrace(page) {
  const key=page.locator('.rx-walk-key'),canvas=page.locator('.rx-map canvas.maplibregl-canvas')
  await key.waitFor()
  assert.match(await key.innerText(),/Documented line · Gaps at both ends · Directions withheld/)
  assert(await key.evaluate(e=>e.scrollWidth<=e.clientWidth && e.getBoundingClientRect().bottom<=innerHeight+1))
  // Pointer-transparent keys still hide pixels. Check the actual rectangles
  // even when a horizontal test line would miss the overlapping label.
  await canvas.waitFor()
  const mapBox=await canvas.boundingBox()
  for(const label of await page.locator('.rx-unknown-key,.rx-inventory,.rx-waiting-key').all()){
    const box=await label.boundingBox()
    assert(box && box.y>=mapBox.y+mapBox.height-1 && box.y+box.height<=page.viewportSize().height+1,
      JSON.stringify({label:await label.innerText(),box,mapBox}))
  }
  const detail=page.locator('.rx-detail')
  await detail.getByText('Directions withheld',{exact:false}).first().waitFor()
  assert.doesNotMatch(await detail.innerText(),/Turn-by-turn|Mapped approach|PARTIAL|WITHHELD|GAP|Turn left/)
  await page.mouse.move(1,1)
  let last
  for(let n=0;n<20;n++){
    await page.waitForTimeout(300)
    const {width:w,height:h,data}=PNG.sync.read(await canvas.screenshot())
    const ink=(x,y)=>{const i=4*(y*w+x);return Math.abs(data[i]-173)<12&&Math.abs(data[i+1]-67)<12&&Math.abs(data[i+2]-23)<12}
    const rings=[]
    for(let y=9;y<h-9;y++)for(let x=9;x<w-9;x++){
      if(data[4*(y*w+x)+1]>245&&ink(x-7,y)&&ink(x+7,y)&&ink(x,y-7)&&ink(x,y+7)&&
        !rings.some(r=>Math.abs(x-r.x)<5))rings.push({x,y})
    }
    rings.sort((a,b)=>a.x-b.x)
    last={width:w,height:h,rings}
    if(rings.length!==2)continue
    const [left,right]=rings
    if(right.x-left.x<110)continue
    // A visible centre alone does not establish that the ring and adjacent
    // stroke clear the phone's zoom stack, legend and other controls.
    const controls=await traceControls(canvas)
    const overlaps=controls.filter(c=>c.x<right.x+9 && c.x+c.width>left.x-9 &&
      c.y<left.y+9 && c.y+c.height>left.y-9)
    if(overlaps.length){last.overlaps=overlaps;continue}
    let strokes=0,underlay=0
    for(let x=left.x+10;x<right.x-10;x++){
      const i=4*(left.y*w+x)
      if(ink(x,left.y)&&!ink(x-1,left.y))strokes++
      if(data[i]>95&&data[i]<150&&data[i+1]<90&&data[i+2]>200)underlay++
    }
    assert.ok(strokes>=4&&underlay===0,JSON.stringify({strokes,underlay,rings}))
    return
  }
  throw Error('Expected two unobscured outer gap rings on the joined trace '+JSON.stringify({
    ...last,controls:await traceControls(canvas)
  }))
}

function traceControls(canvas) {
  return canvas.evaluate(el=>{
    const origin=el.getBoundingClientRect()
    return [...el.closest('.rx-map').querySelectorAll(
      '.map-navigation,.rockexplorer-tool-buttons,.rockexplorer-panel-switches > button,.workspace-location-control,.rx-area,.rockexplorer-map-message'
    )].flatMap(node=>{
      const {x,y,width,height}=node.getBoundingClientRect()
      return width&&height&&getComputedStyle(node).visibility!=='hidden'?
        [{control:node.getAttribute('aria-label')||node.className,x:x-origin.x,y:y-origin.y,width,height}]:[]
    })
  })
}
