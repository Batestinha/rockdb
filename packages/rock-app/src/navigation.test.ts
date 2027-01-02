import test from 'node:test'
import assert from 'node:assert/strict'
import { accountRole, allowed, canEditOffline, primary, resolveRoute, routeTo, workspace } from './navigation.ts'
import type { Access, Page } from './contract'

const climber: Access = {
  user: { id: 'climber', displayName: 'Climber' }, development: false, actions: [], ingest: null
}
const developer: Access = { ...climber, development: true }
const editor: Access = {
  ...developer,
  ingest: { view: true, review: false, operate: false, configure: false },
  actions: ['rockdev.admin', 'rockdev.curate', 'rockdev.topo.draw', 'rockdev.location.create']
}

test('navigation follows independent grants and legacy links never opt into elevated features', () => {
  const links=(access:Access)=>primary.filter(id=>allowed(id,access))
  assert.deepEqual(links(climber),['explore','logbook','library'])
  // Fieldwork is retired: developing happens in Explore, so a developer's destinations are a climber's.
  assert.deepEqual(links(developer),links(climber))
  assert.deepEqual(links(editor),[...links(developer),'review'])
  const maps={...developer,actions:['rockdev.osm.review']}
  assert.equal(allowed('review',maps),true)
  assert.equal(allowed('ingest',maps),false)
  assert.equal(workspace('osm',maps),'review')
  assert.equal(workspace('osm',developer),'explore')
  assert.equal(workspace('guidebooks',editor),'library')
  assert.equal(workspace('statistics',editor),'logbook')
  for(const access of [climber,developer,editor]) {
    const route=resolveRoute('?development=1',access)
    assert.equal(route.development,access.development)
    assert.equal(route.params.size,0)
  }
})

test('switching workspaces preserves Explore state and clears private section state',()=>{
  const start=resolveRoute('?view=map&q=Serra&selected=ROUTE%3A1&grade=6a&lat=40&lon=-7&zoom=13',editor)
  const survey=routeTo(start,editor,'surveys',{survey:'draft'})
  // Earlier surveys are kept in Storage; the one asked for is still named there.
  assert.equal(survey.page,'offline');assert.equal(survey.params.get('survey'),'draft')
  const queue=routeTo(survey,editor,'review',{queue:'active'})
  assert.equal(queue.params.has('survey'),false)
  assert.equal(routeTo(queue,editor,'explore').params.toString(),start.params.toString())
})

test('specialist deep links and history re-check grants every time', () => {
  const special: Page[] = ['paths','admin','osm','ingest','review','add', 'draw', 'edit','photos','position','lead','area','ground','mywork']
  for (const page of special) {
    const deepLink = resolveRoute('?page=' + page + '&selected=area&stage=history&item=12&draft=3', editor)
    assert.equal(deepLink.page, page)
    assert.equal(deepLink.development, true)
    const afterRevocation = resolveRoute(deepLink.params, climber)
    assert.equal(afterRevocation.page, 'explore')
    assert.equal(afterRevocation.development, false)
    assert.equal(afterRevocation.params.toString(), 'selected=area')
  }
})

test('individual grants cannot be inferred from Development or from a URL', () => {
  for (const destination of ['ingest', 'admin', 'draw', 'edit', 'add']) {
    assert.equal(resolveRoute('?page=' + destination + '&development=1', developer).page, 'explore')
  }
  assert.equal(resolveRoute('?panel=imports', editor).page, 'ingest')
  assert.equal(resolveRoute('?panel=administration', editor).page, 'admin')
  assert.equal(resolveRoute('?panel=imports', developer).page, 'explore')
  assert.equal(resolveRoute('?page=ingest', { ...editor, development: false }).page, 'explore')
  assert.equal(resolveRoute('?page=__proto__', editor).page, 'explore')
})

test('old links normalize once and modern fields win', () => {
  const old = resolveRoute('?panel=places&place=4&problem=5&view=browse&query=São+João', editor)
  assert.equal(old.page, 'explore')
  assert.equal(old.params.get('view'), 'list')
  assert.equal(old.params.get('q'), 'São João')
  assert.equal(old.params.get('selected'), '5')
  assert.equal(resolveRoute(old.params, editor).params.toString(), old.params.toString())
  const modern = resolveRoute('?panel=imports&page=logbook&place=X&selected=Y&q=A&query=B', editor)
  assert.equal(modern.page, 'logbook')
  assert.equal(modern.params.get('selected'), 'Y')
  assert.equal(modern.params.get('q'), 'A')
  const draw = resolveRoute('?panel=drawing&problem=123', editor)
  assert.equal(routeTo(draw, editor, 'explore', { selected: null }).params.has('selected'), false)
})

test('Reader pagination, private search and source identifiers never cross into other destinations', () => {
  const start = resolveRoute('?selected=area&q=Serra&view=list&offset=60&minimumGrade=6A', editor)
  const reader = routeTo(start, editor, 'ingest')
  assert.equal(reader.params.has('offset'), false)
  const deep = routeTo(reader, editor, 'ingest', { offset: '20', stage: 'drafts', item: 'source', filter: 'private' })
  const reloaded = resolveRoute(deep.params.toString(), editor)
  assert.equal(reloaded.params.get('offset'), '20')
  for (const route of [
    routeTo(reloaded, editor, 'explore'), routeTo(reloaded, editor, 'work'),
    routeTo(reloaded,editor,'library'),
    resolveRoute(deep.params, developer), resolveRoute(deep.params, climber)
  ]) {
    for (const key of ['stage', 'item', 'filter', 'exploreOffset']) assert.equal(route.params.has(key), false)
    for (const [key, value] of start.params) assert.equal(route.params.get(key), value)
  }
  assert.equal(routeTo(reader, editor, 'explore', { offset: null }).params.has('offset'), false)
})

test('old or denied Reader URLs cannot set Explorer pagination', () => {
  for (const prefix of ['panel=imports', 'page=ingest', 'page=explore']) {
    const route = resolveRoute(prefix + '&stage=history&item=12&filter=private&offset=30&view=map', developer)
    assert.equal(route.params.toString(), 'view=map')
  }
})

test('offline editing requires contributor access and the effective curation grant', () => {
  const grant = { ...developer, actions: ['rockdev.curate'] }
  const route = resolveRoute('?page=offline&development=1', grant)
  assert.equal(canEditOffline({ ...route, access: grant }), true)
  assert.equal(canEditOffline({ ...route, access: developer }), false)
  assert.equal(canEditOffline({ ...route, access: { ...grant, development: false } }), false)
  assert.equal(canEditOffline({ ...route, access: { ...editor, actions: ['rockdev.admin'] } }), false)
})

test('obsolete boulder filter cannot override a grant or persist into a shared link',()=>{
  for(const access of [climber,developer,editor])for(const old of ['true','false']){
    const route=resolveRoute('?within=coast&hideEmptyBoulders='+old,access)
    assert.equal(route.params.has('hideEmptyBoulders'),false)
    assert.equal(route.params.get('within'),'coast')
  }
})

test('account badges distinguish view access from review authority and follow revocation',()=>{
  assert.equal(accountRole(climber),'climber')
  assert.equal(accountRole(developer),'developer')
  assert.equal(accountRole(editor),'developer')
  assert.equal(accountRole({...editor,ingest:{...editor.ingest!,review:true}}),'reviewer')
  for(const action of ['rockdev.osm.review','rockdev.osm.publish']){
    const maps={...developer,actions:[action]}
    assert.equal(accountRole(maps),'reviewer')
    assert.equal(allowed('ingest',maps),false)
    assert.equal(accountRole({...maps,development:false}),'climber')
  }
})

test('original topo navigation is independent from queued collection editions',()=>{
  const selected=resolveRoute('?page=guidebooks&collection=c&edition=e',climber)
  const reader=routeTo(selected,climber,'topos',{topo:'sintra',sheet:'24'})
  assert.equal(workspace(reader.page,climber),'library')
  assert.equal(reader.params.get('topo'),'sintra')
  assert.equal(reader.params.get('sheet'),'24')
  const back=routeTo(reader,climber,'guidebooks')
  assert.equal(back.params.get('edition'),'e')
  assert.equal(back.params.has('topo'),false)
  assert.equal(back.params.has('sheet'),false)
})

test('editing tools open inside Explore and keep its geographical context',()=>{
  const start=resolveRoute('?view=map&q=Serra&selected=boulder&grade=6a&bounds=1,2,3,4',editor)
  for(const tool of ['edit','add','draw','photos','position','paths','lead','area','ground','mywork'] as Page[]){
    const open=routeTo(start,editor,tool)
    assert.equal(open.page,tool)
    assert.equal(workspace(open.page,editor),'explore')
    for(const [key,value] of start.params)assert.equal(open.params.get(key),value)
    const closed=routeTo(open,editor,'explore')
    assert.equal(closed.params.toString(),start.params.toString())
  }
})

test('a tool location, lead and drawing mode never outlive the tool',()=>{
  const start=resolveRoute('?selected=sector',editor)
  const add=routeTo(start,editor,'add',{at:'-8.5,39.25',selected:null})
  assert.equal(add.params.get('at'),'-8.5,39.25')
  const boundary=routeTo(start,editor,'edit',{draw:'boundary'})
  assert.equal(boundary.params.get('draw'),'boundary')
  const lead=routeTo(start,editor,'lead',{lead:'L1'})
  for(const route of [add,boundary,lead]){
    const closed=routeTo(route,editor,'explore')
    for(const key of ['at','draw','lead'])assert.equal(closed.params.has(key),false)
    const library=routeTo(route,editor,'library')
    for(const key of ['at','draw','lead'])assert.equal(library.params.has(key),false)
  }
  // A climber following a shared tool link lands on the record, without the tool's private state.
  const shared=resolveRoute('?page=lead&lead=L1&at=1,2&selected=sector',climber)
  assert.equal(shared.page,'explore')
  assert.equal(shared.params.toString(),'selected=sector')
})

test('tool grants are checked one by one',()=>{
  const drawOnly={...developer,actions:['rockdev.topo.draw']}
  assert.equal(allowed('photos',drawOnly),true)
  assert.equal(allowed('photos',developer),false)
  assert.equal(allowed('add',drawOnly),false)
  assert.equal(allowed('area',drawOnly),true)
  assert.equal(allowed('area',{...developer,development:false}),false)
  assert.equal(allowed('lead',developer),true)
  // Moving a boulder needs the boulder grant or curation, not the general editing grant.
  assert.equal(allowed('position',{...developer,actions:['rockdev.boulder.add']}),true)
  assert.equal(allowed('position',{...developer,actions:['rockdev.curate']}),true)
  assert.equal(allowed('position',drawOnly),false)
  assert.equal(allowed('mywork',climber),false)
})

test('Activity stays open when development access is withdrawn, so refused work can still be seen', () => {
  assert.equal(allowed('activity', climber), true)
  assert.equal(resolveRoute('?page=activity', climber).page, 'activity')
  assert.equal(workspace('activity', climber), undefined)
})

test('Administration keeps its own place in the address and takes it along when left', () => {
  const administrator: Access = { ...developer, actions: ['rockdev.view', 'rockdev.admin'] }
  const start = resolveRoute('?view=map&q=Serra&lat=40&lon=-7&zoom=13', administrator)
  const datasets = routeTo(start, administrator, 'admin', { admin: 'datasets', region: 'portugal', registration: 'new' })
  assert.equal(datasets.page, 'admin')
  assert.deepEqual(['admin', 'region', 'registration'].map(key => datasets.params.get(key)), ['datasets', 'portugal', 'new'])
  // The registration takes its identifier without losing where Administration is.
  const registered = routeTo(datasets, administrator, 'admin', { registration: '147134b4-9b46-4e94-9898-27d2a88b96bf' })
  assert.equal(registered.params.get('region'), 'portugal')
  const explore = routeTo(registered, administrator, 'explore')
  assert.equal(explore.params.toString(), start.params.toString())
  // Someone without the grant is not shown Administration, whatever the address says.
  assert.equal(resolveRoute('?page=admin&admin=datasets&region=portugal', developer).page, 'explore')
})

test('links to retired Fieldwork, Discovery and Surveys land where that work happens now', () => {
  const photographer: Access = { ...developer, actions: ['rockdev.photo.add'] }
  const land = (search: string, access: Access) => { const route = resolveRoute(search, access); return route.page + '?' + route.params.toString() }
  // Recent work is My work, a tool over Explore. A climber never had it.
  for (const name of ['work', 'fieldwork', 'my-work']) assert.equal(land('?page=' + name, developer), 'mywork?page=mywork')
  assert.equal(land('?page=work', climber), 'explore?')
  // A record's fieldwork is its place in Explore; its photographs open the photo tool for those who may use it.
  assert.equal(land('?page=work&selected=BOULDER%3A7&section=overview', developer), 'explore?selected=BOULDER%3A7')
  assert.equal(land('?page=work&selected=BOULDER%3A7&section=photos', photographer), 'photos?page=photos&selected=BOULDER%3A7')
  assert.equal(land('?page=work&selected=BOULDER%3A7&section=photos', developer), 'explore?selected=BOULDER%3A7')
  assert.equal(land('?page=work&section=places', developer), 'explore?view=list')
  // A candidate link opens its lead; Discovery itself is the list of leads. Neither exists for a climber.
  assert.equal(land('?page=discovery&candidate=0b0f', developer), 'lead?page=lead&lead=0b0f')
  assert.equal(land('?page=discover', developer), 'explore?view=list&list=leads')
  assert.equal(land('?page=discovery&candidate=0b0f', climber), 'explore?')
  // Surveys are kept in Storage, for whoever recorded them.
  assert.equal(land('?page=surveys&survey=5d1c', climber), 'offline?page=offline&survey=5d1c')
  assert.equal(routeTo(resolveRoute('?view=map', developer), developer, 'work').page, 'mywork')
  assert.equal(primary.includes('work'), false)
})

test('AI routing requires the Ingest configuration permission even for administrators',()=>{
  const config={...editor,ingest:{...editor.ingest!,configure:true}}
  assert.equal(allowed('ai-routing',editor),false)
  assert.equal(allowed('ai-routing',config),true)
  assert.equal(workspace('ai-routing',config),'review')
  assert.notEqual(resolveRoute(new URLSearchParams('page=ai-routing'),editor).page,'ai-routing')
  assert.equal(resolveRoute(new URLSearchParams('page=ai-routing'),config).page,'ai-routing')
})

test('AI account details require configuration access and stay inside AI Routing', () => {
  const admin: Access = { ...editor, ingest: { ...editor.ingest!, configure: true } }
  const link = '?page=ai-routing&aiView=account&aiAccount=example'
  const detail = resolveRoute(link, admin)
  assert.equal(detail.page, 'ai-routing')
  assert.equal(detail.params.get('aiAccount'), 'example')
  for (const other of [resolveRoute(link, editor), resolveRoute(link, climber), routeTo(detail, admin, 'review')]) {
    assert.notEqual(other.page, 'ai-routing')
    assert.equal(other.params.has('aiAccount'), false)
    assert.equal(other.params.has('aiView'), false)
  }
})
