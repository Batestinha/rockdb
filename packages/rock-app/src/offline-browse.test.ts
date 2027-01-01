import {test} from 'node:test'
import assert from 'node:assert/strict'
import {browseList,type SavedRow} from './offline-browse.ts'
const sector={id:'s',kind:'SECTOR',name:'Espinhaço'},made={id:'m',kind:'SECTOR',name:'Arca · sector'}
const climb=(id:string,name:string,gradeValue:string,above=sector,more={}):SavedRow=>({id,kind:'PROBLEM',name,parentId:above.id,path:[above],details:{gradeValue,...more}})
const all:SavedRow[]=[climb('a','3000 lagos','6B'),climb('b','Bloco','7A',sector,{characteristics:[{key:'QUALITY',value:{stars:3}}]}),climb('c','Arca','6B',made),
  {...sector,description:''},made,{id:'r',kind:'ROUTE',name:'Via',parentId:'x',path:[{id:'x',kind:'SECTOR',name:'Longe'}],details:{gradeValue:'6a'}}]
all[0]!.description='No Espinhaço'
const ids=(q:string)=>browseList(all,all,new URLSearchParams(q)).items.map(i=>i.id)
test('a saved segment can be found explicitly without becoming an independent arrival',()=>{
  const trace={id:'trace',kind:'PATH_SEGMENT',name:'Old track',parentId:sector.id,path:[sector],
    geometry:{type:'LineString',coordinates:[[0,1],[2,3]]},details:{certainty:'UNKNOWN'}}
  const arrival={...trace,id:'arrival',name:'Arrival',details:{arrivalEvidence:true}}
  const rows=[trace,arrival]
  const read=(query:string)=>browseList(rows,[sector,...rows],new URLSearchParams(query)).items
  assert.deepEqual(read(''),[arrival])
  assert.deepEqual(read('q=old+track'),[trace])
  assert.deepEqual(read('outline=true&q=old+track&parent=s').map(r=>r.id),['trace'])
  assert.deepEqual(read('outline=true&kind=PATH_SEGMENT&parent=s').map(r=>r.id),['arrival','trace'])
  assert.deepEqual(read('outline=true&parent=s').map(r=>r.id),['arrival'])
})
test('a saved area searches as the server does',()=>{
  assert.deepEqual(ids('q=espinhaco'),['s','a']);assert.deepEqual(ids('q=ESPINHA%C3%87O'),['s','a'])
  assert.deepEqual(ids('q=bloco+espinhaco'),['b']);assert.deepEqual(ids('q=nada'),[])
  assert.ok(ids('').includes('m'));assert.ok(!ids('browse=true').includes('m'));assert.deepEqual(ids('placeUnknown=true'),['c'])
})
test('a saved area filters, sorts and counts by sector',()=>{
  assert.deepEqual(ids('discipline=BOULDERING&minimumGrade=6A&maximumGrade=6C'),['a','c'])
  assert.deepEqual(ids('discipline=BOULDERING&sort=QUALITY'),['b','a','c'])
  assert.deepEqual(ids('discipline=ROPED&protectionStyle=UNKNOWN'),['r']);assert.deepEqual(ids('discipline=ROPED&protectionStyle=TRAD'),[])
  const page=browseList(all,all,new URLSearchParams('discipline=BOULDERING&group=SECTOR'))
  assert.deepEqual(page.items.map(i=>[i.id,i.details?.matches]),[['s',2]]);assert.deepEqual([page.matches,page.unplaced],[3,1])
  // The sector above this route was not saved.
  assert.equal(browseList(all,all,new URLSearchParams('discipline=ROPED&group=SECTOR')).unplaced,1)
})
test('saved branches combine grade, quality and characteristics before counting',()=>{
  const rich=climb('rich','Ridge','6B',sector,{characteristics:[{key:'QUALITY',value:{stars:4,outOf:5}},
    {key:'WALL_ANGLE',value:{observations:[{types:['ROOF']}]}}]})
  const rows=[...all,rich]
  const read=(more='')=>browseList(rows,rows,new URLSearchParams('mode=TREE&outline=true&browse=true&discipline=BOULDERING&maximumGrade=6C&quality=2&angle=SLAB,ROOF'+more))
  assert.equal(read().matches,1)
  assert.deepEqual(read().items.map(i=>i.id),['s'])
  assert.deepEqual(read('&parent=s').items.map(i=>i.id),['rich'])
  assert.equal(read('&landing=2').items.length,0)
})
test('historical records remain in the pack outside active lists and recommendations',()=>{
  const past={...all.at(-1)!,id:'past',details:{routeHistory:{status:'DESTROYED'}}}
  const rows=[...all,past]
  assert.deepEqual(browseList(rows,rows,new URLSearchParams('discipline=ROPED&sort=QUALITY')).items.map(r=>r.id),['r'])
  assert.equal(rows.at(-1),past)
})
