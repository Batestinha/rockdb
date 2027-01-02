import {test} from 'node:test'
import assert from 'node:assert/strict'
import {browseList,withinSaved,type SavedRow} from './offline-browse.ts'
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
test('flat browse finds saved child places by exact parent without expanding a whole branch',()=>{
  const area={id:'area',kind:'AREA',name:'Vale do Céu'}
  const child={...sector,parentId:area.id,path:[area,sector]}
  const rows:SavedRow[]=[area,child,{...made,parentId:area.id,path:[area,made]},climb('p','Eco','6B'),
    {...child,id:'missing',name:'Outra',path:[]},{...child,id:'other',name:'Outra',parentId:'elsewhere'}]
  const find=(q:string)=>browseList(rows,rows,new URLSearchParams(q)).items.map(i=>i.id)
  assert.deepEqual(find('mode=FLAT&browse=true&q=vale+do+ceu'),['area','s'])
  assert.deepEqual(find('browse=true&q=vale'),['area'])
  assert.deepEqual(find('browse=true&q=espinhaco'),['s'])
  assert.deepEqual(find('q=vale+do+ceu'),['area'])
})
test('ordinary saved search finds a standalone line without making it an arrival in the tree',()=>{
  const area={id:'area',kind:'AREA',name:'Saved area'}
  const line={type:'LineString',coordinates:[[0,0],[0.2,0.3],[1,0]]}
  const path={id:'segment',kind:'PATH_SEGMENT',name:'Hill track',parentId:area.id,path:[area],geometry:line,
    details:{accessNotices:[{placeId:area.id,text:'Notice'}]},view:{record:{line,parkingId:null,
      spatial:{horizontalUncertaintyMetres:15,evidenceIds:['access:WITHHELD']}}}}
  const rows=[area,path]
  const expected=structuredClone(path)
  const search=browseList(rows,rows,new URLSearchParams('mode=FLAT&q=hill+track'))
  assert.deepEqual(search.items,[expected])
  const tree=browseList(rows,rows,new URLSearchParams('mode=TREE&outline=true&parent=area'))
  assert.deepEqual(tree.items,[])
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
test('saved hierarchy counts climbs while keeping individual pitches searchable and selectable',()=>{
  const wall={id:'w',kind:'CLIFF',name:'Wall',parentId:sector.id,path:[sector]}
  const child={parentId:wall.id,path:[sector,wall]}
  const routes=['a','b'].map(id=>({...child,id,kind:'ROUTE',name:'Repeat'}))
  const pitches=['a','b','missing'].map(routeId=>({...child,id:'p-'+routeId,kind:'PITCH',
    name:'Unnamed climb · L1',details:{climb:{routeId,rockId:wall.id}}}))
  const rows:SavedRow[]=[sector,wall,...routes,...pitches]
  const read=(query:string)=>browseList(rows,rows,new URLSearchParams(query))
  for(const query of ['outline=true','outline=true&parent=s']){
    const page=read(query)
    assert.equal(page.matches,2)
    assert.equal(page.items[0]?.details?.matches,2)
  }
  const expanded=read('outline=true&parent=w')
  assert.equal(expanded.matches,2)
  assert.deepEqual(expanded.items.map(i=>i.id).sort(),['a','b','p-a','p-b','p-missing'])
  assert.equal(read('outline=true&q=L1').matches,3)
  assert.deepEqual(read('q=L1').items.map(i=>i.id),['p-a','p-b','p-missing'])
  const partial=[wall,...pitches]
  const saved=browseList(partial,partial,new URLSearchParams('outline=true'))
  assert.equal(saved.matches,0)
  assert.ok(saved.items.some(row=>row.id==='w' && 'hasChildren' in row && row.hasChildren))
})
test('historical records remain in the pack outside active lists and recommendations',()=>{
  const past={...all.at(-1)!,id:'past',details:{routeHistory:{status:'DESTROYED'}}}
  const rows=[...all,past]
  assert.deepEqual(browseList(rows,rows,new URLSearchParams('discipline=ROPED&sort=QUALITY')).items.map(r=>r.id),['r'])
  assert.equal(rows.at(-1),past)
})

test('saved district reads keep mixed coverage, unknown exceptions and canonical ancestry',()=>{
  const members=[{country:'country:FR',region:null},{country:'country:DE',region:'region:nuts:DE11'}]
  const root={id:'root',kind:'REGION',name:'Root',details:{administrative:{recordId:'root',request:'one',members}}}
  const area={id:'area',kind:'AREA',name:'Area',path:[root],parentId:'root',details:root.details}
  const exception={...area,id:'exception',details:{administrative:{recordId:'exception',request:'two',members:[]}}}
  const rows=[root,area,exception]
  for(const key of ['country:FR','country:DE','region:nuts:DE11']){
    assert.deepEqual(rows.filter(withinSaved(rows,key)),[root,area])
  }
  assert.deepEqual(rows.filter(withinSaved(rows,'root')),rows)
  const literal={...sector,id:'country:FR'}
  assert.deepEqual([...rows,literal].filter(withinSaved([...rows,literal],literal.id)),[literal])
  const outline=browseList<SavedRow>(rows,rows,new URLSearchParams('outline=true'))
  assert.equal(outline.items.length,1)
  assert.deepEqual((outline.items[0]!.details?.administrativeScopes as {recordId:string}[]).map(s=>s.recordId),['root','exception'])
})

test('saved conditional grades match only explicit options and never imply unknown protection',()=>{
  const row:SavedRow={id:'solo',kind:'ROUTE',name:'A',details:{gradeValue:'6a',routeContext:{discipline:'DWS',classifications:['Traverse'],
    noUnconditionalGrade:true,options:[{condition:'Start A',system:'French',value:'5c'},{condition:'Start B',system:'French',value:'6c'}]}}}
  const count=(query:string)=>browseList([row],[row],new URLSearchParams(query)).items.length
  assert.equal(count('discipline=DWS&minimumGrade=6c'),1)
  assert.equal(count('discipline=DWS&minimumGrade=6a&maximumGrade=6b'),0)
  assert.equal(count('q=traverse+5c'),1)
  assert.equal(count('discipline=ROPED'),0)
  assert.equal(count('protectionStyle=UNKNOWN'),0)
  const rows=[row,{id:'graded',kind:'ROUTE',name:'B',details:{gradeValue:'6b'}}]
  assert.deepEqual(browseList(rows,rows,new URLSearchParams('sort=GRADE')).items.map(r=>r.id),['graded','solo'])
})
