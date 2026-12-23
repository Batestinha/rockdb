import test from 'node:test'
import assert from 'node:assert/strict'
import { allowed, canEditOffline, primary, resolveRoute, routeTo, toggleDevelopment, tools } from './navigation.ts'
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

test('fresh visits begin in Explore without Development for every role', () => {
  for (const access of [climber, developer, editor]) {
    const current = resolveRoute('', access)
    assert.equal(current.page, 'explore')
    assert.equal(current.development, false)
    assert.equal(current.params.size, 0)
  }
  assert.deepEqual(primary, ['explore', 'logbook', 'collections', 'guidebooks', 'offline'])
  assert.deepEqual(tools.filter(page => allowed(page, developer)), ['work', 'discovery', 'paths', 'osm'])
})

test('mode changes preserve map, search, filters, selected record and unrelated query state', () => {
  const start = resolveRoute('?view=map&q=Serra+da+Estrela&selected=ROUTE%3A1&search=1&grade=6a&lat=40&lon=-7&zoom=13', editor)
  const on = toggleDevelopment(start, editor, true)
  assert.equal(on.params.get('development'), '1')
  const log = routeTo(on, editor, 'log')
  const reloaded = resolveRoute(log.params.toString(), editor)
  assert.equal(reloaded.development, true)
  assert.equal(reloaded.page, 'log')
  const off = toggleDevelopment(reloaded, editor, false)
  assert.equal(off.page, 'log')
  assert.equal(off.development, false)
  assert.equal(routeTo(off, editor, 'explore').params.toString(), start.params.toString())
  assert.equal(start.params.has('development'), false)
})

test('specialist deep links and history re-check grants every time', () => {
  const special: Page[] = [...tools, 'add', 'draw', 'edit']
  for (const page of special) {
    const deepLink = resolveRoute('?page=' + page + '&selected=area&stage=history&item=12&draft=3', editor)
    assert.equal(deepLink.page, page)
    assert.equal(deepLink.development, true)
    const afterRevocation = resolveRoute(deepLink.params, climber)
    assert.equal(afterRevocation.page, 'explore')
    assert.equal(afterRevocation.development, false)
    assert.equal(afterRevocation.params.toString(), 'selected=area')
    const disabled = toggleDevelopment(deepLink, editor, false)
    assert.equal(disabled.page, 'explore')
    assert.equal(disabled.development, false)
  }
})

test('individual grants cannot be inferred from Development or from a URL', () => {
  for (const destination of ['ingest', 'admin', 'draw', 'edit', 'add']) {
    assert.equal(resolveRoute('?page=' + destination + '&development=1', developer).page, 'explore')
  }
  assert.equal(resolveRoute('?panel=imports', editor).page, 'ingest')
  assert.equal(resolveRoute('?panel=administration', editor).page, 'admin')
  assert.equal(resolveRoute('?panel=imports', developer).development, false)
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
    toggleDevelopment(reloaded, editor, false),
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

test('offline editing requires both Development mode and the effective curation grant', () => {
  const grant = { ...developer, actions: ['rockdev.curate'] }
  const route = resolveRoute('?page=offline&development=1', grant)
  assert.equal(canEditOffline({ ...route, access: grant }), true)
  assert.equal(canEditOffline({ ...toggleDevelopment(route, grant, false), access: grant }), false)
  assert.equal(canEditOffline({ ...route, access: developer }), false)
  assert.equal(canEditOffline({ ...route, access: { ...grant, development: false } }), false)
  assert.equal(canEditOffline({ ...route, access: { ...editor, actions: ['rockdev.admin'] } }), false)
})
