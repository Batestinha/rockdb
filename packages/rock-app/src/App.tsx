import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  AdwaitaBanner, AdwaitaHeaderBar, AdwaitaNavigation, AdwaitaPreferencesGroup, AdwaitaStatusPage, AdwaitaWindowTitle,
  AppearanceProvider, Button, ComboBox, Input, KeyboardShortcuts, MainMenu, OverlayHost,
  PreferenceField,  WorkspaceShell, useAppearance, useMediaQuery,
  type ThemeChoice, type WorkspaceDestination
} from '@topomare/ui'
import {
  ArrowLeft, BookOpen, BookOpenText, BriefcaseBusiness, Compass, FolderHeart, Layers, Map,
  Mountain, Route as RouteIcon, RefreshCw, Search, ShieldCheck, Telescope, WifiOff, type LucideIcon
} from 'lucide-react'
import Explorer from '@rock/explorer'
import { Topos, originalPreview } from './Topos'
import Community, { ProblemPanel } from './Community'
import { request, loadAccess, resumeOffline, signIn, signOut } from './api'
import { hasOfflineMap, hasSavedDetail, listOfflineAccounts, offlineUser, openOffline, prepareVisit } from './offline'
import { addContribution, contributionsAccount, useContributions, waitingContributions } from './contributions'
import { Activity } from './Activity'
import { aiTitle, aiView } from './ai-pages'
import { allowed, canReviewMaps, isSpecialist, legacyFieldwork, primary, resolveRoute, routeTo, workspace, type Route } from './navigation'
import { isExploreTool, type Access, type Context, type ExploreTool, type Library, type Page } from './contract'
import { findLibraryItem, removeLibraryItem, saveLibraryItem } from './library'
import {Sections,Review,ProjectTools} from './Sections'
import {Surveys} from './Surveys'
import './shell.css'
import { workspaceRole, AccountBadge } from './WorkspaceRole'

// Only fetch the specialist bundles after the route has passed its grant checks.
const Development = lazy(() => import('@rock/development'))
const Projects = lazy(() => import('./Projects'))
const Reader = lazy(() => import('@rock/reader'))
const AiRouting = lazy(() => import('./AiRouting'))

const destinations: Record<Page, [string, string, LucideIcon?]> = {
  library: ['Library', 'Biblioteca', FolderHeart],
  projects: ['Climbing projects','Projetos de escalada'],
  statistics: ['Statistics','Estatísticas'],
  surveys: ['Surveys','Levantamentos'],
  review: ['Review','Revisão',ShieldCheck],
  explore: ['Explore', 'Explorar', Compass],
  logbook: ['Logbook', 'Diário', BookOpen],
  collections: ['Collections', 'Coleções', FolderHeart],
  topos: ['Original topos','Croquis originais',BookOpenText],
  guidebooks: ['Guidebooks', 'Guias', BookOpenText],
  offline: ['Storage', 'Armazenamento', WifiOff],
  work: ['Fieldwork', 'Campo', BriefcaseBusiness],
  discovery: ['Discovery', 'Descoberta', Telescope],
  paths: ['Paths', 'Trilhos', RouteIcon],
  osm: ['OpenStreetMap', 'OpenStreetMap', Map],
  ingest: ['Ingest', 'Ingestão', Layers],
  'ai-routing': ['AI Routing', 'Encaminhamento de IA', RouteIcon],
  admin: ['Admin', 'Administração', ShieldCheck],
  log: ['Log a climb', 'Registar escalada'],
  edit: ['Edit', 'Editar'],
  add: ['Add', 'Adicionar'],
  draw: ['Draw topo', 'Desenhar croqui'],
  photos: ['Photos', 'Fotografias'],
  position: ['Position', 'Posição'],
  mywork: ['My work', 'O meu trabalho'],
  lead: ['Lead', 'Pista'],
  area: ['Search area', 'Área de pesquisa'],
  ground: ['Area', 'Área'],
  terrain: ['Terrain', 'Terreno'],
  activity: ['Activity', 'Atividade'],
  preferences: ['Preferences', 'Preferências']
}

type Language = Context['lang']
function preferredLanguage(): Language {
  try {
    const saved = localStorage.getItem('rockdb-language')
    if (saved === 'en' || saved === 'pt-PT') return saved
  } catch { /* Storage is optional. */ }
  return navigator.language.toLowerCase().startsWith('pt') ? 'pt-PT' : 'en'
}

function useLanguage() {
  const [lang, setLang] = useState(preferredLanguage)
  const t = useCallback<Context['t']>((en, pt) => lang === 'en' ? en : pt, [lang])
  useLayoutEffect(() => { document.documentElement.lang = lang }, [lang])
  const picker = <ComboBox<Language> aria-label={t('Language', 'Idioma')} value={lang}
    options={[{ value: 'en', label: 'English' }, { value: 'pt-PT', label: 'Português (Portugal)' }]}
    onChange={next => {
      setLang(next)
      try { localStorage.setItem('rockdb-language', next) } catch { /* Keep the in-memory choice. */ }
    }} />
  return { lang, t, picker }
}
type LanguageProps = ReturnType<typeof useLanguage>

function Preferences({ t, picker }: LanguageProps) {
  const { theme, setAppearance } = useAppearance()
  return <section className="rock-page">
    <AdwaitaPreferencesGroup title={t('Appearance', 'Aparência')}>
      <PreferenceField kind="combo" label={t('Theme', 'Tema')}>
        <ComboBox<ThemeChoice> value={theme} aria-label={t('Theme', 'Tema')}
          onChange={theme => setAppearance({ theme })} options={[
            { value: 'system', label: t('System', 'Sistema') }, { value: 'light', label: t('Light', 'Claro') },
            { value: 'dark', label: t('Dark', 'Escuro') }
          ]} />
      </PreferenceField>
      <PreferenceField kind="combo" label={t('Language', 'Idioma')}>{picker}</PreferenceField>
    </AdwaitaPreferencesGroup>
  </section>
}

function href({ params }: Route) {
  const query = params.toString()
  return location.pathname + (query ? '?' + query : '') + location.hash
}

function useRoute(access: Access, t: Context['t']) {
  const [search, setSearch] = useState(location.search)

  const route = useMemo(() => resolveRoute(search, access), [search, access])
  const canLeave = useCallback((from: Route, to: Route) => {
    const identifiers = ['selected', 'item', 'candidate', 'stage', 'photo', 'problem', 'entry', 'survey', 'queue', 'section', 'aiView', 'aiAccount']
    if (from.page === to.page && identifiers.every(key => from.params.get(key) === to.params.get(key))) return true
    // Confirm before replacing an editor, including browser history transitions.
    // One editing interaction at a time: a tool inside Explore counts exactly like a specialist page.
    const unsaved = document.querySelector(isSpecialist(to.page)
      ? ':is(.rock-scroll,.rx-tool,.rx-inline) [data-unsaved=true]' : ':is(.rock-scroll:not([hidden]),.rx-tool,.rock-explore:not([hidden]) .rx-inline) [data-unsaved=true]')
    return !unsaved || window.confirm(t('Discard unsaved changes?', 'Descartar alterações por guardar?'))
  }, [t])
  useLayoutEffect(() => {
    const canonical = href(route)
    if (canonical !== location.pathname + location.search + location.hash || history.state?.rockdb == null) {
      history.replaceState({ ...history.state, rockdb: history.state?.rockdb ?? 0 }, '', canonical)
      setSearch(location.search)
    }
  }, [route])
  useEffect(() => {
    const depth = history.state?.rockdb ?? 0
    function restore() {
      if (search === location.search) return
      const target = resolveRoute(location.search, access)
      const delta = depth - (history.state?.rockdb ?? 0)
      if (delta && !canLeave(route, target)) {
        history.go(delta)
        return
      }
      setSearch(location.search)
    }
    function warn(event: BeforeUnloadEvent) {
      if (document.querySelector(':is(.rock-scroll,.rx-tool,.rx-inline) [data-unsaved=true]')) {
        event.preventDefault()
        event.returnValue = true
      }
    }
    window.addEventListener('popstate', restore)
    window.addEventListener('beforeunload', warn)
    return () => {
      window.removeEventListener('popstate', restore)
      window.removeEventListener('beforeunload', warn)
    }
  }, [access, canLeave, route, search])

  const commit = useCallback((target: Route, replace: boolean) => {
    if (href(target) === location.pathname + location.search + location.hash) return
    if (replace) history.replaceState(history.state, '', href(target))
    else history.pushState({ rockdb: (history.state?.rockdb ?? 0) + 1 }, '', href(target))
    setSearch(location.search)
  }, [])
  const navigate = useCallback<Context['navigate']>((page, changes, replace = false) => {
    const previous = resolveRoute(location.search, access)
    const target = routeTo(previous, access, page, changes)
    if (canLeave(previous, target)) commit(target, replace)
  }, [access, canLeave, commit])
  const back = useCallback(() => {
    if (history.state?.rockdb > 0) history.back()
    else if (route.page === 'ai-routing') {
      const view = aiView(route.params)
      if (view === 'models' && route.params.has('aiAccount')) navigate('ai-routing', { aiView: 'account' }, true)
      else navigate(view === 'home' ? 'review' : 'ai-routing', { aiView: null, aiAccount: null }, true)
    }
    else navigate('explore', { selected: null, search: null, problem: null }, true)
  }, [navigate, route])
  return { route, navigate, back }
}

function Workspace({ access, disconnected, onSignOut, ...language }: LanguageProps & {
  access: Access; disconnected: boolean; onSignOut: () => void
}) {
  const { lang, t, picker } = language
  const { route, navigate, back } = useRoute(access, t)
  const { page, params, development } = route
  const mobile = useMediaQuery('(max-width: 899px)')
  // Map contributions open over the map for the people who propose them, and in Review for the people who approve them.
  const tool = isExploreTool(page) && !(page === 'osm' && (legacyFieldwork || canReviewMaps(access))) ? page : null
  const exploring = page === 'explore' || !!tool
  const [explored, setExplored] = useState(exploring)

  const specialist = isSpecialist(page) && !tool
  const title = (id: Page) => t(destinations[id][0], destinations[id][1])
  const root = workspace(page,access)
  const routing = page === 'ai-routing'
  const currentTitle = routing ? aiTitle(aiView(params), t) : title(root ?? page)
  useLayoutEffect(() => { document.title = currentTitle + ' · RockDB' }, [currentTitle])
  useEffect(() => {
    if (exploring) setExplored(true)
  }, [exploring])

  const destination = (id: Page): WorkspaceDestination => {
    const Icon = destinations[id][2]!
    const changes=id==='work'&&page!=='work'?{section:params.has('selected')?'overview':null}:undefined
    return {
      id, label: title(id), icon: <Icon size={20} />,
      active: root === id || (id === 'logbook' && page === 'log'),
      href: href(routeTo(route, access, id, changes)),
      onClick: event => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        navigate(id,changes)
      }
    }
  }
  const mainLinks = primary.filter(id=>allowed(id,access)).map(destination)
  const [menuVersion,closeMenu] = useState(0)
  const settings = <div className="rock-actions">{picker}
    {(['activity','offline','admin'] as const).filter(id=>allowed(id,access)).map(id=>
      <Button key={id} onClick={()=>{closeMenu(n=>n+1);navigate(id)}}>{title(id)}</Button>)}
  </div>
  const navLabel = t('Destinations', 'Destinos')
  const search = t('Search', 'Pesquisar')
  const showBack = page !== 'explore' || params.has('selected') || params.has('search') || history.state?.rockdb > 0
  const owner = access.user.id
  const library = useMemo<Library>(() => ({
    find: id => findLibraryItem(owner, id), save: (item, reads) => saveLibraryItem(owner, item, reads), remove: id => removeLibraryItem(owner, id)
  }), [owner])
  const context: Context = { ...route, lang, t, access, navigate, request, back, contribute: addContribution, library, waiting: waitingContributions,
    ...(disconnected ? {hasSavedDetail:(id:string,kind:string)=>hasSavedDetail(owner,id,kind)} : {}) }
  // Saved work belongs to the signed-in account; it is sent only from a live session.
  useEffect(() => { contributionsAccount(access.user.id, !disconnected) }, [access.user.id, disconnected])
  useEffect(() => () => contributionsAccount(), [])
  const saved = useContributions().counts
  const mode = workspaceRole(context)
  const roleTag = <AccountBadge access={access} t={t} />
  const [bookmark,saveBookmark]=useState<string>()
  const exploreNavigate = useCallback<Context['navigate']>((next,changes,replace)=>{
    if(next==='collections' && changes?.selected){
      saveBookmark(changes.selected)
      navigate('library',changes,replace)
    }
    else navigate(next,changes,replace)
  },[navigate])
  const visit=exploring&&!disconnected?params.get('selected'):null
  useEffect(()=>{
    if(!visit)return
    const handle=setTimeout(()=>void prepareVisit(access.user.id,visit).catch(()=>{}),2500)
    return ()=>clearTimeout(handle)
  },[visit,access.user.id])
  const explorerParams = useMemo(() => {
    const source=page==='ingest'?routeTo(route,access,'explore').params:params
    if(!disconnected||hasOfflineMap())return source
    const list=new URLSearchParams(source)
    list.set('view','list')
    list.delete('offset')
    return list
  }, [page, route, access, params, disconnected])
  const activeTool = specialist ? route : null
  // A tool keeps Explore mounted and visible: the map camera, selection, filters, list and gallery stay where they were.
  const closeTool = useCallback(() => {
    if (history.state?.rockdb > 0) history.back()
    // A search area is explored in its tool only: Explore has no record of its own to show for it.
    else navigate('explore', tool === 'area' ? { selected: null, draw: null } : {}, true)
  }, [navigate, tool])
  const exploreTool: ExploreTool | undefined = tool ? {
    page: tool, title: title(tool), close: closeTool,
    node: <Suspense fallback={<p role="status" aria-live="polite">{t('Loading…', 'A carregar…')}</p>}>
      <Development key={JSON.stringify([access.actions, access.ingest])} {...context} development />
    </Suspense>
  } : undefined
  const Tool = page==='work'?Projects:page==='ingest'?Reader:page==='ai-routing'?AiRouting:Development
  const toolScroll = useRef<HTMLDivElement>(null)
  // Reset scroll when opening another record or stage.
  const toolPage = activeTool?.page
  const toolRecord = activeTool?.params.get(toolPage === 'ingest' ? 'item' : 'selected')
  const toolStage = activeTool?.params.get('stage')
  useLayoutEffect(() => {
    if (toolScroll.current) toolScroll.current.scrollTop = 0
  }, [toolPage, toolRecord, toolStage])

  return <>
    <WorkspaceShell className={'rock-shell rock-role-' + mode} mobile={mobile}
      chromePanel={<>
        {disconnected && <AdwaitaBanner>{t('Offline · Showing saved data','Sem ligação · Dados guardados')}</AdwaitaBanner>}
        {page !== 'activity' && (saved.attention > 0 || saved.waiting > 0) && <button type="button" className="rock-saved" data-attention={saved.attention > 0}
          onClick={() => navigate('activity')}>
          {saved.attention > 0
            ? (saved.attention === 1 ? t('1 saved change needs your attention', '1 alteração guardada requer a sua atenção')
              : saved.attention + ' ' + t('saved changes need your attention', 'alterações guardadas requerem a sua atenção'))
            : (saved.waiting === 1 ? t('1 change saved on this device, waiting to be sent', '1 alteração guardada neste dispositivo, a aguardar envio')
              : saved.waiting + ' ' + t('changes saved on this device, waiting to be sent', 'alterações guardadas neste dispositivo, a aguardar envio'))}
        </button>}
        {!mobile && !root && <div className="rock-sections"><AdwaitaWindowTitle title={currentTitle}/></div>}
        <Sections {...context}/>
      </>}
      adwaita={{
      sidebar:null,
      header: <AdwaitaHeaderBar title={routing ? <AdwaitaWindowTitle title={currentTitle} /> : mobile ? <><AdwaitaWindowTitle title={currentTitle} />{roleTag}</> :
        <AdwaitaNavigation label={navLabel} variant="inline" destinations={mainLinks}/>}
        start={showBack ? <Button data-keyboard-back aria-label={t('Back', 'Voltar')}
          variant="text" icon={<ArrowLeft size={20} />} onClick={back} /> : <div className="rock-brand"><Mountain size={21}/>{!mobile&&"RockDB"}</div>}
        end={<>
          {routing && <Button type="submit" form="ai-refresh" variant="text" icon={<RefreshCw size={18}/>}
            title={t('Refresh','Atualizar')} aria-label={t('Refresh','Atualizar')} />}
          {!mobile && roleTag}
          <Button data-keyboard-search-trigger aria-label={search} aria-keyshortcuts="Control+k /"
            variant="text" icon={<Search size={20} />} onClick={() => {
              navigate('explore', { search: '1', selected: null })
              requestAnimationFrame(() => {
                const input = document.querySelector<HTMLInputElement>('.rock-explore input[type="search"]')
                input?.focus()
                input?.select()
              })
            }} />
          <MainMenu key={menuVersion} app="RockDB" language={lang === 'en' ? 'en' : 'pt'} languagePicker={settings}
            description={t('Explore climbing areas, record your climbs and prepare guidebooks.',
              'Explore zonas de escalada, registe as suas escaladas e prepare guias.')}
            account={<div className="rock-actions">
              <strong>{access.user.displayName}</strong>
              <Button onClick={onSignOut}>{t('Sign out', 'Terminar sessão')}</Button>
            </div>} />
        </>} />,
      bottom: <AdwaitaNavigation variant="bottom" label={navLabel} destinations={mainLinks}/>
    }}>
      <main className="rock-main" aria-label={currentTitle}>
        {(explored || exploring) &&
          <div className="rock-explore" hidden={!exploring}><Explorer {...context} visible={exploring} renderProblem={(id,description)=><ProblemPanel ctx={context} key={owner+id} id={id} visibleDescription={description}/>} page="explore" tool={exploreTool} originalPreview={disconnected?undefined:originalPreview} openOriginal={disconnected?undefined:(edition,sheet)=>navigate('topos',{topo:edition,sheet:String(sheet)})} navigate={exploreNavigate} params={explorerParams} /></div>}
        {activeTool && <div className="rock-scroll" ref={toolScroll} hidden={!specialist}>
          {page==='paths' && <ProjectTools {...context}/>}
          {page==='review' ? <Review {...context}/> : page==='activity' ? <Activity {...context}/> : page==='surveys'?<Surveys key={params.get("survey")} {...context}/> :
          <Suspense fallback={<div role="status" aria-live="polite">
            <AdwaitaStatusPage icon={<Mountain />} title={t('Loading…', 'A carregar…')} />
          </div>}>
            <Tool key={JSON.stringify([access.actions, access.ingest])} {...context} {...activeTool} development={specialist} />
          </Suspense>}
        </div>}
        {!specialist && !exploring && <div className="rock-scroll" key={page}>
          {page === 'topos' ? <Topos {...context}/> : page === 'preferences' ? <Preferences {...language} /> : <Community {...context} bookmark={bookmark} onSaved={()=>saveBookmark(undefined)} />}
        </div>}
      </main>
    </WorkspaceShell>
    <KeyboardShortcuts language={lang === 'en' ? 'en' : 'pt'} />
  </>
}

function OfflineUnlock({ t, onOpen }: { t: Context['t']; onOpen: (access: Access) => void }) {
  const [accounts, setAccounts] = useState<Awaited<ReturnType<typeof listOfflineAccounts>>>([])
  const [id, setId] = useState('')

  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let active = true
    listOfflineAccounts().then(data => { if (active) setAccounts(data) }).catch(() => setFailed(true))
    return () => { active = false }
  }, [])
  const account = accounts.find(item => item.id === id) ?? accounts[0]
  if (!account) return null
  const label = t('Offline account', 'Conta sem ligação')

  return <form className="rock-form" onSubmit={event => {
    event.preventDefault()
    if (busy || navigator.onLine) return
    setBusy(true)
    setFailed(false)
    const pin = new FormData(event.currentTarget).get('pin')
    openOffline(account.id, typeof pin === 'string' ? pin : undefined).then(access => {
      if (navigator.onLine) {
        window.dispatchEvent(new Event('rockdb:reauthorize'))
        return
      }
      onOpen(access)
    }).catch(() => {
      setBusy(false)
      setFailed(true)
    })
  }}>
    <div>
      <div className="rock-stack">
        <strong>{label}</strong>
        <ComboBox<string> aria-label={label} disabled={busy} value={account.id} onChange={setId}
          options={accounts.map(item => ({ value: item.id, label: item.displayName }))} />
        {account.pin && <Input key={account.id} name="pin" type="password" inputMode="numeric"
          aria-label="PIN" placeholder="PIN" autoComplete="off" disabled={busy} required />}
      </div>
    </div>
    {failed && <div role="alert" className="rock-alert">
      {t('Could not unlock this account.', 'Não foi possível desbloquear esta conta.')}
    </div>}
    <Button variant="primary" type="submit" busy={busy}>{t('Open offline', 'Abrir sem ligação')}</Button>
  </form>
}

type Session = 'loading' | 'error' | 'logout-error' | Access | null

function SessionGate() {
  const language = useLanguage()
  const { t } = language
  const [session, setSession] = useState<Session>('loading')
  const [disconnected, setDisconnected] = useState(!navigator.onLine)
  const generation = useRef(0)
  const refresh = useCallback(() => {
    if (!navigator.onLine) {
      const ticket = ++generation.current
      void resumeOffline().catch(()=>null).then(saved=>{
        if(ticket!==generation.current)return
        setDisconnected(true)
        setSession(current=>saved??(current&&typeof current==='object'?
          {user:current.user,development:false,actions:[],ingest:null}:null))
        if(saved)window.dispatchEvent(new Event('rockdb:records-changed'))
      })
      return
    }
    const ticket = ++generation.current
    loadAccess().then(next => {
      if (ticket !== generation.current) return
      setDisconnected(!navigator.onLine || !!offlineUser())
      setSession(current => JSON.stringify(current) === JSON.stringify(next) ? current : next)
    }).catch(() => {
      if (ticket === generation.current) setSession('error')
    })
  }, [])
  useEffect(() => {
    function visible() { if (document.visibilityState === 'visible' && navigator.onLine) refresh() }
    function restored(event: PageTransitionEvent) { if (event.persisted) refresh() }
    function connection() { if (!navigator.onLine) refresh() }
    function fieldExpired() {
      const updated = offlineUser()
      if (!updated) return
      setSession(current => current && typeof current === 'object' && current.user.id === updated.user.id
        ? { ...updated } : current)
    }
    refresh()
    window.addEventListener('rockdb:field-expired', fieldExpired)
    window.addEventListener('offline', connection)

    window.addEventListener('rockdb:reauthorize', refresh)
    window.addEventListener('focus', visible)
    window.addEventListener('pageshow', restored)
    document.addEventListener('visibilitychange', visible)
    return () => {
      generation.current++
      window.removeEventListener('rockdb:field-expired', fieldExpired)
      window.removeEventListener('offline', connection)

      window.removeEventListener('rockdb:reauthorize', refresh)
      window.removeEventListener('focus', visible)
      window.removeEventListener('pageshow', restored)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [refresh])

  function exit() {
    if (document.querySelector('[data-unsaved=true]') &&
        !window.confirm(t('Discard unsaved changes?', 'Descartar alterações por guardar?'))) return
    // Unsaved work a tool kept in this tab for a reload belongs to the account that is leaving.
    try { for (const key of Object.keys(sessionStorage)) if (key.startsWith('rock-draft:')) sessionStorage.removeItem(key) } catch { /* Nothing was kept. */ }
    const ticket = ++generation.current
    setSession('loading')
    history.replaceState({ rockdb: 0 }, '', location.pathname)
    signOut().then(() => {
      if (ticket === generation.current) setSession(null)
    }).catch(() => {
      if (ticket === generation.current) setSession('logout-error')
    })
  }
  if (session && typeof session === 'object') {
    return <Workspace key={session.user.id} {...language} access={session} disconnected={disconnected} onSignOut={exit} />
  }
  if (session === 'logout-error') return <AdwaitaStatusPage icon={<Mountain />} title="RockDB"
    description={t('Sign out failed. Your session may still be active.', 'Não foi possível terminar a sessão. A sessão poderá continuar ativa.')}
    action={<Button onClick={exit}>{t('Retry sign out', 'Voltar a terminar sessão')}</Button>} />
  return <main className="rock-entry" role="status">
    <AdwaitaStatusPage icon={<Mountain />} title="RockDB"
      description={session === 'loading' ? t('Loading…', 'A carregar…') : session === 'error'
        ? t('Could not check access.', 'Não foi possível verificar o acesso.')
        : t('Sign in to explore climbing areas.', 'Inicie sessão para explorar zonas de escalada.')}
      action={session === 'loading' ? null : session === 'error'
        ? <Button onClick={() => { setSession('loading'); refresh() }}>{t('Retry', 'Tentar novamente')}</Button>
        : <Button variant="primary" onClick={signIn}>{t('Sign in', 'Iniciar sessão')}</Button>} />
    {session !== 'loading' && disconnected && <OfflineUnlock t={t} onOpen={access => {
      if (!navigator.onLine) setSession(access)
    }} />}
  </main>
}

export default function App() {
  return <AppearanceProvider app="rockdb" fallback={{ theme: 'system' }}>
    <SessionGate />
    <OverlayHost />
  </AppearanceProvider>
}
