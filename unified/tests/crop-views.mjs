import assert from 'node:assert/strict'

// Six distinct images, five owner references and two explicit map groups.
export function withCatalogueCrop([figure,page,alternate,joined,left,right],recordId){
  const ref=(id,sha256,number,order,extra={})=>({
    id,assetId:id,sha256,status:'READY',kind:'SOURCE_MAP',provider:'CATALOG',revisionId:null,attribution:'Guide edition',
    source:{sourceId:'guide',sourceDocumentId:'chapter',mapId:order?'spread':'single',page:number,order,role:'PAGE',crop:null,...extra}
  })
  const media=[
    ref('page',page,8,0),
    ref('figure',figure,8,0,{role:'FIGURE',printedPage:41,crop:[0,.51,1,.49]}),
    ref('right',right,10,1),
    ref('joined',joined,9,1,{role:'FIGURE',joinedPages:[9,10]}),
    ref('left',left,9,1)
  ]
  const crop=ref('alternate',alternate,8,0,{role:'FIGURE',crop:[0,.52,1,.48]})
  const references=media.slice(0,2).map(({id,assetId,sha256:hash,source})=>({id,assetId,hash,source,revision:1}))
  for(const m of media)m.revision=1
  media[1].attribution='Guide edition, figure credit'
  const display={preferredFigure:'figure',folios:[{pageId:'page',printedPage:41}],
    rendition:{pageId:'page',assetId:crop.id,hash:crop.sha256,crop:crop.source.crop}}
  const details={mapPresentations:[{recordId,revision:1,mapId:'single',finding:'f'.repeat(64),references,display}]}
  return {kind:'AREA',lifecycle:'SCOUTED',parentId:null,path:[],details,media:[...media,crop],
    view:{record:{visibility:'PUBLIC'},media,credits:[],ancestors:[],access:[],children:[],counts:{climbs:0}}}
}

export async function checkCatalogueCrop(page,record){
  const picker=page.locator('.rx-map-select select:visible')
  const buttons=page.locator('.rx-map-group:visible > button')
  const toggle=page.getByRole('button',{name:/^(Catalogue crop|Recorte do catálogo)$/})
  const [sheet,figure,right,joined,left,alternate]=record.media
  await toggle.waitFor()
  assert.equal(await picker.locator('option').count(),5)
  async function check(n,image){
    const ref=image===alternate?figure:image
    assert.equal(await picker.inputValue(),String(n-1))
    assert.deepEqual(await buttons.evaluateAll(bs=>bs.map(b=>Number(b.dataset.view))),ref.source.order?[2,4,5]:[1,3])
    const active=buttons.and(page.locator('[aria-pressed=true]'))
    assert.equal(await active.getAttribute('data-reference'),ref.id)
    assert.equal(await active.getAttribute('data-asset'),ref.assetId)
    assert.equal(await page.locator('.rx-map-group:visible').getAttribute('data-map-id'),ref.source.mapId)
    const caption=await page.locator('.rx-map-caption:visible').innerText()
    assert.match(caption,/Guide edition/)
    if(image===alternate)assert.match(caption,/Catalogue crop|Recorte do catálogo/)
    else assert.equal(caption,await picker.locator('option:checked').innerText())
    if(image===figure)assert.match(caption,/figure credit/)
    else assert.doesNotMatch(caption,/figure credit/)
    if(image===alternate)assert.match(caption,/Same figure|Mesma figura/)
    if(!ref.source.order)assert.match(caption,/PDF 8.*41/)
    else assert.doesNotMatch(caption,/41/)
    assert.equal(await toggle.count(),n===1?1:0)
    if(n===1)assert.equal(await toggle.getAttribute('aria-pressed'),String(image===alternate))
    const img=page.locator('.rx-lightbox[data-zoom=false]:visible img')
    assert.equal(await img.getAttribute('src'),'/api/v1/explorer/media/'+image.sha256)
    assert.equal(await img.getAttribute('data-map-finding'),ref.source.order?null:'f'.repeat(64))
    assert.equal(await img.getAttribute('data-map-rendition'),image===alternate?'true':null)
    await img.evaluate(el=>el.decode())
  }
  await check(1,figure)
  await toggle.click()
  await check(1,alternate)
  await toggle.click()
  await check(1,figure)
  await toggle.click()
  await buttons.last().click()
  await check(3,sheet)
  await buttons.first().click()
  await check(1,figure)
  await picker.selectOption('1')
  await check(2,joined)
  await buttons.nth(1).click()
  await check(4,left)
  await buttons.last().click()
  await check(5,right)
  console.log('Passed grouped crop, authored default, joined figure and all full sheets',page.viewportSize().width)
}
