import {test} from 'node:test'
import assert from 'node:assert/strict'
import {coverage} from './coverage.ts'

const source={id:'base',revision:'v1',kind:'vector',role:'VECTOR_BASEMAP',minzoom:0,maxzoom:18,offlineAllowed:true}
const item={id:'cliff',geometry:{coordinates:[-9,38]}}
test('a saved point has bounded coverage and uses only explicitly allowed sources',()=>{
  const plan=coverage([item],{sources:[{...source,id:'other',offlineAllowed:false},source]})
  assert.deepEqual(plan.maps.geography.initialCamera.center,[-9,38])
  assert.ok(plan.urls.size>1&&plan.urls.size<200)
  assert.ok([...plan.urls].every(path=>path.startsWith('/api/v1/explorer/tiles/base/v1/')))
  assert.throws(()=>coverage([item],{sources:[{...source,offlineAllowed:false}]}))
})
test('unpublished topos and unsupported media do not enter a pack',()=>{
  const hidden={status:'READY',kind:'TOPO',sha256:'a'.repeat(64),revisionId:'current'}
  const plan=coverage([{...item,media:[hidden,{...hidden,kind:'VIDEO'},
    {...hidden,publication:{imageSha256:hidden.sha256,revisionId:'old'}}]}],{sources:[source]})
  assert.equal([...plan.urls].some(url=>url.includes('/media/')),false)
})
test('ancestor extents do not inflate coverage and excessive selections fail before download',()=>{
  const country={id:'country',extent:{coordinates:[[-120,25],[45,60]]}}
  assert.throws(()=>coverage([country],{sources:[source]}),/smaller area/)
  assert.doesNotThrow(()=>coverage([{...item,parentId:country.id},country],{sources:[source]}))
})

test('recent views retain the opening zoom and at most four local tile grids',()=>{
  const large={id:'area',extent:{coordinates:[[-120,25],[45,60]]}}
  const plan=coverage([large],{sources:[source]},true)
  const levels=new Set([...plan.urls].map(url=>url.split('/').at(-3)))
  assert.equal(levels.size,4)
  assert.ok(levels.has('14'))
  assert.ok(plan.urls.size<=36)
})
test('a saved partial outline and its separately located label both receive tiles',()=>{
  const area={id:'a',extent:{coordinates:[[[10,20],[10.001,20],[10.001,20.001],[10,20]]]}}
  const label={id:'a',geometry:{coordinates:[10.014,20]}}
  const saved=coverage([{...area,...label}],{sources:[source]})
  for(const record of [area,label])for(const url of coverage([record],{sources:[source]}).urls)
    assert(saved.urls.has(url))
})
