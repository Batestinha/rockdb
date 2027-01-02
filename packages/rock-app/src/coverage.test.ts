import {test} from 'node:test'
import assert from 'node:assert/strict'
import {coverage,currentFormation,savedMaps} from './coverage.ts'

const source={id:'base',revision:'v1',kind:'vector',role:'VECTOR_BASEMAP',minzoom:0,maxzoom:18,offlineAllowed:true}
const item={id:'cliff',geometry:{coordinates:[-9,38]}}
test('a saved line covers its interior bend and both ends independently of the parent',()=>{
  const coordinates=[[-9,38],[-9.00390625,38.0078125],[-9.0078125,38]]
  const path={id:'path',parentId:'region',geometry:{coordinates}}
  const plan=coverage([path,{id:'region',geometry:{coordinates:[10,20]}}],{sources:[source]})
  for(const point of coordinates)for(const url of coverage([{id:'probe',geometry:{coordinates:point}}],{sources:[source]}).urls)
    assert.ok(plan.urls.has(url))
  assert.deepEqual(plan.maps.geography?.initialCamera.center,[-9.00390625,38.00390625])
})
for(const kind of ['BOULDER','CLIFF'])test(kind+' withdrawal survives overlapping saves and late detail responses',()=>{
  type Formation={id:string;kind:string;revision?:number;geometry?:{coordinates:number[]};extent?:{coordinates:number[][]}}
  const old:Formation={...item,kind,revision:2,extent:{coordinates:[[-9,38],[-8,39]]}}
  const unknown:Formation={id:old.id,kind,revision:3}
  const placed:Formation={...unknown,revision:4,geometry:{coordinates:[10,20]}}
  for(const pair of [[old,unknown],[unknown,old],[{...old,revision:undefined},unknown]] as const){
    const selected=currentFormation(pair[0],pair[1])
    assert.equal(selected,unknown)
    assert.equal(coverage([selected],{sources:[source]}).urls.size,0)
  }
  const maps={sources:[source],geography:{initialCamera:{center:[-9,38],zoom:14},id:'profile'}}
  const current=new Map([[unknown.id,unknown]])
  assert.deepEqual(savedMaps([old],current,maps).geography,{id:'profile'})
  const sibling={...placed,id:'sibling'}
  assert.deepEqual(savedMaps([old,sibling],current,maps).geography?.initialCamera,{center:[10,20],zoom:14})
  assert.equal(savedMaps([sibling],current,maps),maps)
  assert.deepEqual(maps.geography.initialCamera.center,[-9,38])
  assert.equal(currentFormation(unknown,placed),placed)
  assert.equal(currentFormation(placed,unknown),placed)
  assert.equal(currentFormation(old,{...unknown,id:'sibling'}),old)
  assert.equal(currentFormation(old,{...unknown,revision:NaN}),old)
  assert.equal(currentFormation(unknown,{...unknown}),unknown)
})
test('a saved point has bounded coverage and uses only explicitly allowed sources',()=>{
  const plan=coverage([item],{sources:[{...source,id:'other',offlineAllowed:false},source]})
  assert.deepEqual(plan.maps.geography?.initialCamera.center,[-9,38])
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
test('a standalone line contributes every bend to both direct and area downloads under the same tile cap',()=>{
  const region={id:'region',extent:{coordinates:[[-120,25],[45,60]]}}
  const area={id:'area',parentId:region.id}
  const points=[[-9,38],[-9.012,38.012],[-9.005,38.002]]
  const path={id:'path',parentId:area.id,geometry:{type:'LineString',coordinates:points}}
  const maps={sources:[source]}
  const direct=coverage([path,area,region],maps)
  const enclosing=coverage([area,region,path],maps)
  assert.deepEqual(enclosing.urls,direct.urls)
  for(const coordinates of points){
    for(const url of coverage([{id:'pin',geometry:{coordinates}}],maps).urls)assert.ok(direct.urls.has(url))
  }
  const distant={id:'far',geometry:{coordinates:[12,43]}}
  assert.throws(()=>coverage([area,path,distant],maps),/smaller area/)
  assert.throws(()=>coverage([path,area],{sources:[{...source,offlineAllowed:false}]}),/unavailable/)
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
test('a saved guide includes original pages and drawings independently of photos',()=>{
  const ready={status:'READY',kind:'SOURCE_MAP',sha256:'b'.repeat(64)}
  const drawing={...ready,kind:'GUIDE_DRAWING',sha256:'c'.repeat(64)}
  const plan=coverage([{...item,media:[ready,drawing,ready,
    {...ready,status:'PENDING',sha256:'d'.repeat(64)},{...drawing,sha256:'malformed'}]}],{sources:[source]})
  assert.deepEqual([...plan.urls].filter(u=>u.includes('/media/')),
    [ready,drawing].map(m=>'/api/v1/explorer/media/'+m.sha256))
})

test('an unlocated guide saves its media without borrowing ancestor tiles or a camera',()=>{
  const media={status:'READY',kind:'SOURCE_MAP',sha256:'c'.repeat(64)}
  const plan=coverage([{id:'child',parentId:item.id,media:[media]},item],
    {sources:[source],geography:{initialCamera:{center:[1,2]}}})
  assert.deepEqual([...plan.urls],['/api/v1/explorer/media/'+media.sha256])
  assert.deepEqual(plan.maps.sources,[])
  assert.equal(plan.maps.geography,undefined)
  const many=Array.from({length:801},(_,i)=>({...media,sha256:i.toString(16).padStart(64,'0')}))
  assert.throws(()=>coverage([{id:'child',media:many}],{sources:[source]}),/smaller area/)
})
