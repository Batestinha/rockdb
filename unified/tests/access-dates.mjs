import assert from 'node:assert/strict'

// Use the same notices for a loaded parent and a partial save without that parent.
const origin={sourceId:'fixture',mandatory:true}
export const dateRules=[
  {...origin,id:'start',kind:'PERMISSION',text:'Start fixture',validFrom:'2028-03-12',sourceDate:'2028-03-11'},
  {...origin,id:'interval',kind:'SITE_PRACTICE',text:'Interval fixture',validFrom:'2028-04-04',validUntil:'2028-05-01',
    sourceDate:'2028-04-02',observedAt:'2028-04-03T23:59:00Z'},
  {...origin,id:'observed',kind:'SITE_PRACTICE',text:'Observation fixture',mandatory:false,
    observedAt:'2028-02-29T23:59:59Z',validUntil:'2028-03-01'},
  {...origin,id:'legacy',kind:'PERMISSION',text:'Edition fixture',sourceDate:'Edition 2'},
  {...origin,id:'undated',kind:'SITE_PRACTICE',text:'Undated fixture',mandatory:false}
]

export async function checkAccessDates(detail,en,owner,guide){
  const expected=en?{
    start:'Permission · Mandatory · From 2028-03-12 · Source date 2028-03-11',
    interval:'Site practice · Mandatory · From 2028-04-04 · Until 2028-05-01 · Source date 2028-04-02',
    observed:'Site practice · Advisory · Until 2028-03-01 · Observed on 2028-02-29',
    legacy:'Permission · Mandatory · Source date Edition 2',
    undated:'Site practice · Advisory'
  }:{
    start:'Permissão · Obrigatório · Desde 2028-03-12 · Data da fonte 2028-03-11',
    interval:'Prática local · Obrigatório · Desde 2028-04-04 · Até 2028-05-01 · Data da fonte 2028-04-02',
    observed:'Prática local · Recomendação · Até 2028-03-01 · Observado em 2028-02-29',
    legacy:'Permissão · Obrigatório · Data da fonte Edition 2',
    undated:'Prática local · Recomendação'
  }
  for(const {id,text} of dateRules){
    const row=detail.locator('[data-ui=alert] p').filter({hasText:text})
    await row.waitFor()
    assert.equal(await row.locator('strong').innerText(),[en?'Area':'Zona',owner,expected[id]].join(' · '))
    assert.equal(await row.locator('small').innerText(),[en?'Catalogue reference':'Referência do catálogo',guide].join(' · '))
    assert(await row.evaluate(p=>p.scrollWidth<=p.clientWidth+1),id+' notice overflows')
  }
}
