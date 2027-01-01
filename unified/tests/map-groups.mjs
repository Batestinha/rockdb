import assert from 'node:assert/strict'

export function assignedMaps([joined,shared,right,inset]){
  const ref=(id,assetId,sha256,mapId,page,extra={})=>({
    id,assetId,sha256,status:'READY',kind:'SOURCE_MAP',provider:'CATALOG',
    attribution:'Guide edition · Illustrated regional collection · HISTORICAL',
    source:{sourceId:'guide',sourceDocumentId:'chapter',mapId,page,order:0,role:'PAGE',crop:null,...extra}
  })
  const media=[
    ref('right','second',right,'wide',10,{printedPage:47}),
    ref('guide-leaf:small:wide','shared',shared,'wide',9),
    ref('spread','spread',joined,'wide',9,{role:'FIGURE',joinedPages:[9,10],printedPage:45}),
    ref('original','shared',shared,'small',9),
    ref('inset','inset',inset,'small',9,{role:'FIGURE',crop:[0,0,.4,.4]})
  ]
  return {kind:'SECTOR',lifecycle:'SCOUTED',parentId:null,path:[],details:{},media,
    view:{record:{visibility:'PUBLIC'},media,credits:[],ancestors:[],access:[],children:[],counts:{climbs:0}}}
}

export async function checkMapGroups(page,record){
  const picker=page.locator('.rx-map-select select:visible')
  const buttons=page.locator('.rx-map-group:visible > button')
  const caption=page.locator('.rx-map-caption:visible')
  const image=page.locator('.rx-lightbox:visible img')
  const [right,linked,spread,original,inset]=record.media
  await buttons.first().waitFor()
  assert.equal(await picker.locator('option').count(),5)
  async function check(m){
    const active=buttons.and(page.locator('[aria-pressed=true]'))
    assert.equal(await active.getAttribute('data-reference'),m.id)
    assert.equal(await active.getAttribute('data-asset'),m.assetId)
    assert.equal(await page.locator('.rx-map-group:visible').getAttribute('data-map-id'),m.source.mapId)
    assert.equal(await active.getAttribute('data-view'),String(1+Number(await picker.inputValue())))
    const label=await caption.innerText()
    assert.match(label,/Guide edition/)
    assert.equal(label,await picker.locator('option:checked').innerText())
    assert.ok(await caption.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&el.getBoundingClientRect().right<=innerWidth+1))
    const shortcut=await active.innerText()
    assert.ok(shortcut.includes('PDF '+(m.source.joinedPages?.join('–')??m.source.page)))
    if(m.source.printedPage)assert.ok(shortcut.endsWith(' '+m.source.printedPage)&&/Printed page|Página impressa/.test(shortcut))
    else assert.doesNotMatch(shortcut,/Printed page|Página impressa/)
    assert.ok(await buttons.evaluateAll(nodes=>nodes.every(el=>el.getBoundingClientRect().right<=innerWidth+1)))
    assert.equal(await image.getAttribute('src'),'/api/v1/explorer/media/'+m.sha256)
    await image.evaluate(img=>img.decode())
    return label
  }
  await check(spread)
  assert.equal(await buttons.count(),3)
  await buttons.nth(2).click()
  assert.match(await check(right),/PDF 10.*47/)
  await buttons.nth(1).click()
  const first=await check(linked)
  // Both originals have the same citation and bytes. Use the visible group,
  // even when a different media array order changes the numbered views.
  const other=picker.locator('option').filter({hasText:/Map(a)? 2 .*PDF 9/})
  assert.equal(await other.count(),2)
  const target=other.filter({hasText:/Full page|Página inteira/})
  if(await page.evaluate(()=>CSS.supports('appearance:base-select')&&CSS.supports('selector(select::picker(select))'))){
    // selectOption bypasses the popup. Check every row before switching maps.
    await picker.click()
    await target.waitFor({state:'visible'})
    assert.ok(await picker.evaluate(s=>[...s.options].every(o=>{
      const box=o.getBoundingClientRect()
      return box.width>0&&box.left>=0&&box.right<=innerWidth+1&&
        o.scrollWidth<=o.clientWidth+1&&o.scrollHeight<=o.clientHeight+1&&o.text.includes('HISTORICAL')
    })))
    assert.equal(await caption.innerText(),first)
    await page.keyboard.press('Escape')
    await target.waitFor({state:'hidden'})
    assert.ok(await picker.isVisible())
    assert.equal(await caption.innerText(),first)
    await picker.click()
    await target.click()
  }else await picker.selectOption(await target.getAttribute('value'))
  const second=await check(original)
  assert.match(first,/Map(a)? 1 /)
  assert.match(second,/Map(a)? 2 /)
  assert.equal(await buttons.count(),2)
  await buttons.first().click()
  await check(inset)
  await buttons.last().click()
  await check(original)
  await picker.selectOption('0')
  await check(spread)
  console.log('Passed both map assignments and shared page',page.viewportSize().width)
}
