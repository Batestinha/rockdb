import assert from 'node:assert/strict'

// Both photos use the same literal mark twice. Grade readings must not
// select a finish, even if a canonical route grade happens to agree.
export function segmentItem(item,sha256,kind='PITCH'){
  const assetId='asset-'+sha256
  const origin='guide-photo:'+sha256
  const media=[{id:origin,sha256,assetId,kind:'PHOTO',status:'READY',provider:'CATALOG',problemIds:['entry-route']}]
  const pin={id:'entry-pitch',routeId:'entry-route',name:'Lower section'}
  const hub={x:.5,y:.5}
  const unbound='Association unresolved'
  function line(id,mark,x,side,bindings){
    const end={x,y:side==='ENTRY'?.86:.14}
    return {id,side,mark,bindings,optional:x>.5,uncertainty:bindings.length?null:unbound,
      points:side==='ENTRY'?[end,hub]:[hub,end],placement:end,readings:[]}
  }
  const segments=[line('lower','K',.25,'ENTRY',[pin]),line('start','K.1',.74,'ENTRY',[]),
    line('upper','K',.2,'EXIT',[{...pin,id:pin.routeId,name:'Test line'}]),
    line('alt','Q',.5,'EXIT',[]),line('open','K.2',.8,'EXIT',[])]
  const plate='f'.repeat(64)
  segments[2].readings=[{source:sha256,mark:'K',grade:'IV'},{source:plate,mark:'K',grade:'V'}]
  const frame={version:'fixture-v2',origin,assetId,source:sha256,size:[1,1],routes:[pin.routeId],
    sources:[{sha256,gallery:1,entry:2,variant:"image"},{sha256:plate,gallery:2,entry:1,variant:"original"}],
    segments,stance:{...hub,id:'hub'},connections:[{entry:'start',exit:'alt',uncertainty:'Possible'}]}
  return {...item,id:kind==='PITCH'?pin.id:pin.routeId,kind,name:kind==='PITCH'?pin.name:'Test line',media,
    view:{...item.view,record:{printedLabel:'old-alias'},media},details:{segmentFrames:[frame],gradeValue:'V'}}
}

export async function checkSegmentGallery(page,label){
  const fig=page.locator('.rx-gallery:visible').first()
  const key=fig.locator('.rx-segments[data-version="fixture-v2"]')
  await key.waitFor()
  await fig.locator('[data-path=lower][data-selected=true]').waitFor()
  assert.deepEqual(await key.locator('.rx-num').allTextContents(),['K','K.1','K','Q','K.2'])
  assert.deepEqual(await fig.locator('[data-path][data-selected=true]').evaluateAll(nodes=>nodes.map(n=>n.dataset.path)),['lower'])
  assert.equal(await fig.locator('[data-label="K"]').count(),2)
  assert.equal(await fig.locator('[data-stance="hub"]').count(),1)
  assert.equal(await key.locator('[data-segment=open] [data-binding]').count(),0)
  assert.match(await key.innerText(),/Association unresolved/)
  assert.match(await key.innerText(),/IV[\s\S]*V/)
  assert.doesNotMatch(await fig.innerText(),/old-alias/)
  assert.equal(await key.locator('[data-exit=alt]').count(),1)
  await key.locator('[data-segment=open] button').click()
  assert.equal(await fig.locator('[data-path=open][data-selected=true]').count(),1)
  await fig.getByText('Original',{exact:true}).click()
  await fig.locator('[data-path]').first().waitFor({state:'detached'})
  assert.equal(await key.locator('[data-segment]').count(),5)
  await fig.getByText(label('Digital topo','Croqui digital'),{exact:true}).click()
  await fig.locator('[data-path=open][data-selected=true]').waitFor()
  await fig.getByRole('button',{name:label('Enlarge','Ampliar'),exact:true}).click()
  const modal=page.getByRole('dialog')
  await modal.locator('[data-path=open][data-selected=true]').waitFor()
  assert.match(await modal.innerText(),/K\.2/)
  await modal.getByRole('button',{name:label('Close','Fechar'),exact:true}).click()
  await modal.waitFor({state:'hidden'})
}
