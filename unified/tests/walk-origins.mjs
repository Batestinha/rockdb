import assert from 'node:assert/strict'

// The same parking is listed for three sectors. Only one walk starts there.
export function walkOrigins(snapshot){
  const area={kind:'AREA',id:'origins',name:'Origins'}
  const cases=[
    {name:'Independent',lot:true,parkingId:null,start:'TRAILHEAD'},
    {name:'Connected',lot:true,parkingId:'origin-lot',start:'PARKING'},
    {name:'Unlisted',lot:false,parkingId:null,start:'GAP'},
    {name:'Unavailable',lot:false,parkingId:'missing-lot',start:'PARKING'},
    {name:'Fragment',lot:true,parkingId:null,start:'GAP'}
  ]
  const sectors=cases.map(({name})=>({
    kind:'SECTOR',id:'origin-'+name,name
  }))
  const lot={kind:'PARKING',id:'origin-lot',name:'Separate marker',sectorIds:sectors.filter((_,i)=>cases[i].lot).map(s=>s.id)}
  const walks=sectors.map(({id,name},i)=>({
    kind:'APPROACH',id:'walk-'+name,name:name+' path',sectorId:id,
    parkingId:cases[i].parkingId,segmentIds:['segment'],
    spatial:{horizontalUncertaintyMetres:15,evidenceIds:['rockingest:walk:v1','scope:PARTIAL',
      'start:'+cases[i].start,'end:GAP','access:WITHHELD']}
  }))
  const wide=snapshot(area,[],{accessPlaces:sectors})
  wide.view.access=[lot,...walks]
  const cards=sectors.map((sector,i)=>{
    const item=snapshot(sector,[area],{})
    item.view.access=lot.sectorIds.includes(sector.id)?[lot,walks[i]]:[walks[i]]
    return item
  })
  const detail=snapshot(walks[0],[area],{accessPlaces:[sectors[0]]})
  detail.view.record={...walks[0],visibility:'PUBLIC'}
  detail.view.access=[lot]
  const parking=snapshot(lot,[],{accessPlaces:sectors.filter(s=>lot.sectorIds.includes(s.id))})
  parking.view.record={...lot,visibility:'PUBLIC'}
  parking.view.access=walks.filter(w=>lot.sectorIds.includes(w.sectorId))
  return [wide,...cards,detail,parking]
}

export async function checkWalkOrigins(detail,open,en){
  const separate=en?'No car park linked to this approach':'Sem estacionamento associado a esta aproximação'
  const none=en?'No parking listed for this sector':'Sem estacionamento indicado para este setor'
  const absent=en?'Linked parking details unavailable':'Dados do estacionamento associado indisponíveis'
  const start=en?'Starts at a trailhead':'Partida no início do trilho'
  const gap=en?'Gap before destination':'Falta o troço final'
  const both=en?'Gaps at both ends':'Faltam os troços inicial e final'
  const held=en?'Directions withheld':'Indicações omitidas'
  const independent=async (card,fragment=false)=>{
    const groups=card.locator('.rx-parking')
    assert.equal(await groups.count(),2)
    assert.match(await groups.first().innerText(),/Separate marker[\s\S]*(no linked approach from here|sem aproximação associada a partir daqui)/)
    assert.equal(await groups.first().locator('.rx-walk-row').count(),0)
    const walk=await groups.last().innerText()
    for(const text of [separate,fragment?'Fragment path':'Independent path',fragment?both:gap,held,'±15 m'])assert(walk.includes(text),walk)
    assert.equal(walk.includes(start),!fragment,walk)
    assert(!walk.includes(none),walk)
  }
  await open('origins')
  const sections=detail.locator('.rx-access')
  const section=name=>sections.filter({has:detail.page().locator('h4',{hasText:name})})
  await independent(section('Independent'))
  await independent(section('Fragment'),true)
  const linked=section('Connected').locator('.rx-parking')
  assert.equal(await linked.count(),1)
  assert.match(await linked.innerText(),/Separate marker[\s\S]*Connected path/)
  assert((await linked.innerText()).includes(held))
  assert.equal(await linked.locator('.rx-unknown').count(),0)
  const unlisted=await section('Unlisted').innerText()
  assert(unlisted.includes(none)&&unlisted.includes(separate)&&!unlisted.includes(start),unlisted)
  assert(unlisted.includes(both),unlisted)
  const missing=await section('Unavailable').innerText()
  assert(missing.includes(absent)&&!missing.includes(none)&&!missing.includes(separate),missing)
  assert.doesNotMatch(await detail.innerText(),/Parking not known|Estacionamento desconhecido|Turn-by-turn|passo a passo/)
  await open('origin-Independent')
  await independent(detail)
  await open('origin-Fragment')
  await independent(detail,true)
  await open('origin-lot')
  const parking=await detail.innerText()
  assert(parking.includes(en?'Related climbing':'Locais de escalada relacionados'),parking)
  for(const name of ['Independent','Fragment']){
    const association=detail.locator('.rx-parking').filter({hasText:name})
    assert((await association.innerText()).includes(en?'No approach recorded from here':'Sem aproximação registada a partir daqui'),parking)
    assert.equal(await association.locator('.rx-walk-row').count(),0)
  }
  assert.doesNotMatch(parking,/Independent path|Fragment path|Where you can go|Turn-by-turn|passo a passo/)
  await open('walk-Independent')
  const walk=await detail.innerText()
  for(const text of [separate,start,gap,held])assert(walk.includes(text),walk)
  assert(!walk.includes('Separate marker')&&!walk.includes(none),walk)
}
