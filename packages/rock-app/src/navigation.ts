import { exploreTools, isExploreTool, type Access, type Context, type Page } from './contract.ts'

/**
 * Fieldwork, Discovery and Surveys are retired: their work happens in Explore, and earlier surveys are kept in
 * Storage. A build made with VITE_ROCKDB_LEGACY_FIELDWORK=true brings the previous navigation back unchanged, as
 * the way back while a release is being judged.
 */
export const legacyFieldwork = (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_ROCKDB_LEGACY_FIELDWORK === 'true'
export const primary: readonly Page[] = legacyFieldwork ? ['explore', 'logbook', 'library', 'work', 'review'] : ['explore', 'logbook', 'library', 'review']
const retired: readonly Page[] = legacyFieldwork ? [] : ['work', 'discovery', 'surveys']
const specialist: readonly Page[] = ['work','discovery','surveys','osm','review','ingest','ai-routing','admin','activity',...exploreTools]
const pages: readonly Page[] = [...primary, ...specialist, 'preferences','offline','collections','guidebooks','topos','log','projects','statistics']
const readerParams = ['stage', 'item', 'filter', 'offset']
const legacy = new Map<string, Page>([
  ['fieldwork','work'], ['saved','library'], ['guides','guidebooks'], ['storage','offline'], ['map', 'explore'], ['browse', 'explore'], ['places', 'explore'], ['my-work', legacyFieldwork ? 'work' : 'mywork'],
  ['discover', 'discovery'], ['openstreetmap', 'osm'], ['rockingest', 'ingest'],
  ['imports', 'ingest'], ['administration', 'admin'],
  ['drawing', 'draw'], ['settings', 'preferences']
])

export function isSpecialist(page: Page) {
  return specialist.includes(page)
}

export function canReviewMaps(access: Access) {
  return access.development && access.actions.some(a=>['rockdev.osm.review','rockdev.osm.publish'].includes(a))
}

// The badge follows effective grants even on a shared page. Reading source
// material alone does not grant review rights. Never authorize from this label.
export function accountRole(access: Access) {
  if (!access.development) return 'climber'
  return access.ingest?.review || canReviewMaps(access) ? 'reviewer' : 'developer'
}

export function allowed(page: Page, access: Access) {
  // Activity reports a person's own saved work, also after their development access was withdrawn.
  if (!isSpecialist(page) || page === 'activity') return true
  if (!access.development) return false
  if (page === 'review') return !!access.ingest?.view || canReviewMaps(access)
  if (page === 'ai-routing') return access.ingest?.configure === true
  if (page === 'ingest') return access.ingest?.view === true
  if (page === 'admin') return access.actions.includes('rockdev.admin')
  if (page === 'draw') return access.actions.includes('rockdev.topo.draw')
  if (page === 'edit') return access.actions.includes('rockdev.curate')
  // A search area opens for everyone who works in RockDev, like a lead; its tool offers only the steps a grant allows.
  if (page === 'add') return access.actions.includes('rockdev.location.create')
  if (page === 'position') return access.actions.some(a => a === 'rockdev.boulder.add' || a === 'rockdev.curate')
  if (page === 'photos') return access.actions.some(a => a === 'rockdev.photo.add' || a === 'rockdev.topo.draw' || a === 'rockdev.curate')
  return true
}

export function canEditOffline({ development, access }: Pick<Context, 'development' | 'access'>) {
  return development && allowed('edit', access)
}

export type Route = Pick<Context, 'page' | 'params' | 'development'>

// The URL describes the requested workspace. Only current server grants can open it.
// Every entry point (including browser history) goes through this conversion.
export function resolveRoute(search: string | URLSearchParams, access: Access): Route {
  const params = new URLSearchParams(search)
  const panel = params.get('panel')
  const name = params.get('page') ?? panel ?? 'explore'
  const named = pages.find(id => id === name) ?? legacy.get(name) ?? 'explore'
  const requested = retired.includes(named) ? rehome(named, params, access) : named
  const page = allowed(requested, access) ? requested : 'explore'
  const development = access.development
  const selected = params.get('selected') ?? params.get('problem') ?? params.get('place')
  if (selected) params.set('selected', selected)
  if (params.has('query') && !params.has('q')) params.set('q', params.get('query')!)
  if (params.get('view') === 'browse' || panel === 'browse') params.set('view', 'list')
  if (panel === 'map') params.set('view', 'map')
  for (const key of ['query', 'panel', 'place']) params.delete(key)
  if (page !== 'draw' && page !== 'edit') params.delete('problem')
  if (page !== 'ai-routing') { params.delete('aiView'); params.delete('aiAccount') }
  if (page !== 'log') params.delete('entry')
  if (!access.development) {
    for (const key of ['photo', 'draft', 'candidate']) params.delete(key)
  }
  if (page !== 'ingest') {
    if (requested === 'ingest' || params.has('stage') || params.has('item') || params.has('filter')) {
      for (const key of readerParams) params.delete(key)
    }
    const saved = params.get('exploreOffset')
    if (saved !== null && !params.has('offset')) params.set('offset', saved)
    params.delete('exploreOffset')
  }
  if (page === 'explore') params.delete('page')
  else params.set('page', page)
  params.delete('development')
  params.delete('hideEmptyBoulders')
  // A tool's map location and lead never outlive the tool.
  if (!isExploreTool(page)) for (const key of ['at', 'lead', 'draw', 'u']) params.delete(key)
  if (page !== 'review') params.delete('queue')
  if (page !== 'work') params.delete('section')
  // Administration's own place (dataset registration) never outlives it.
  if (page !== 'admin') for (const key of ['admin', 'region', 'registration', 'dataset']) params.delete(key)
  // An earlier survey is opened from Storage, where they are kept.
  if (page !== 'surveys' && page !== 'offline') params.delete('survey')
  if (page !== 'topos') for(const key of ['topo','sheet']) params.delete(key)
  return { page, params, development }
}

/**
 * Where a link to a retired page leads now. A record's fieldwork is its place in Explore (its photographs open the
 * photo tool); recent work is My work; a candidate is its lead; Discovery is the list of leads; Surveys are in Storage.
 */
function rehome(page: Page, params: URLSearchParams, access: Access): Page {
  if (page === 'surveys') return 'offline'
  if (page === 'discovery') {
    const candidate = params.get('candidate')
    params.delete('candidate')
    if (candidate && access.development) { params.set('lead', candidate); params.delete('selected'); return 'lead' }
    if (access.development) { params.set('view', 'list'); params.set('list', 'leads') }
    return 'explore'
  }
  const section = params.get('section'), selected = params.get('selected') ?? params.get('problem') ?? params.get('place')
  if (selected) return section === 'photos' && allowed('photos', access) ? 'photos' : 'explore'
  if (section === 'places') { params.set('view', 'list'); return 'explore' }
  return access.development ? 'mywork' : 'explore'
}

export function routeTo(current: Route, access: Access, page: Page, changes: Record<string, string | null> = {}): Route {
  const params = new URLSearchParams(current.params)
  // Reader and Explore paginate independently. Keep the previous Explore page on reload.
  if (current.page !== 'ingest' && page === 'ingest') {
    if (params.has('offset')) params.set('exploreOffset', params.get('offset')!)
    params.delete('offset')
  } else if (current.page === 'ingest' && page !== 'ingest') {
    for (const key of readerParams) params.delete(key)
    if (changes.offset === null) params.delete('exploreOffset')
  }
  params.set('page', page)
  if (changes.selected === null) params.delete('problem')
  for (const [key, value] of Object.entries(changes)) {
    if (value === null) params.delete(key)
    else params.set(key, value)
  }
  return resolveRoute(params, access)
}

export function workspace(page: Page, access: Access): Page | undefined {
  if (['log','projects','statistics'].includes(page)) return 'logbook'
  if (page === 'collections' || page === 'guidebooks' || page === 'topos') return 'library'
  // Approving map contributions is review work; proposing them is a tool over the map.
  if (page === 'ai-routing' || page === 'ingest' || (page === 'osm' && canReviewMaps(access))) return 'review'
  if (['admin','offline','preferences','activity'].includes(page)) return
  // Tools open over Explore; their geographical context is the workspace.
  if (isExploreTool(page)) return 'explore'
  return isSpecialist(page) && page !== 'review' ? (legacyFieldwork ? 'work' : 'explore') : page
}
