import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  AdwaitaBanner, AdwaitaHeaderBar, AdwaitaNavigation, AdwaitaPreferencesGroup, AdwaitaStatusPage, AdwaitaWindowTitle,
  AppearanceProvider, Button, ComboBox, DrawerPanel, Input, KeyboardShortcuts, MainMenu, OverlayHost,
  PreferenceField, Switch, WorkspaceMobileBar, WorkspaceShell, useAppearance, useMediaQuery,
  type ThemeChoice, type WorkspaceDestination
} from '@topomare/ui'
import {
  ArrowLeft, BookOpen, BookOpenText, BriefcaseBusiness, Compass, FolderHeart, Layers, Map,
  Mountain, Route as RouteIcon, Search, ShieldCheck, Telescope, WifiOff, type LucideIcon
} from 'lucide-react'
import Explorer from '@rock/explorer'
import Community from './Community'
import { request, loadAccess, signIn, signOut } from './api'
import { listOfflineAccounts, listPacks, offlineUser, openOffline } from './offline'
import { allowed, isSpecialist, primary, resolveRoute, routeTo, toggleDevelopment, tools, type Route } from './navigation'
import type { Access, Context, Page } from './contract'
import './shell.css'
import { workspaceRole, WorkspaceRole } from './WorkspaceRole'

// Only fetch the specialist bundles after the route has passed its grant checks.
const Development = lazy(() => import('@rock/development'))
const Reader = lazy(() => import('@rock/reader'))

const destinations: Record<Page, [string, string, LucideIcon?]> = {
  explore: ['Explore', 'Explorar', Compass],
  logbook: ['Logbook', 'Diário', BookOpen],
  collections: ['Collections', 'Coleções', FolderHeart],
  guidebooks: ['Guidebooks', 'Guias', BookOpenText],
  offline: ['Offline', 'Sem ligação', WifiOff],
  work: ['My Work', 'O meu trabalho', BriefcaseBusiness],
  discovery: ['Discovery', 'Descoberta', Telescope],
  paths: ['Paths', 'Trilhos', RouteIcon],
  osm: ['OpenStreetMap', 'OpenStreetMap', Map],
  ingest: ['Rockingest', 'Rockingest', Layers],
  admin: ['Admin', 'Administração', ShieldCheck],
  log: ['Log a climb', 'Registar escalada'],
  edit: ['Edit', 'Editar'],
  add: ['Add', 'Adicionar'],
  draw: ['Draw topo', 'Desenhar croqui'],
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
  const [more, setMore] = useState(false)
  const route = useMemo(() => resolveRoute(search, access), [search, access])
  const canLeave = useCallback((from: Route, to: Route) => {
    const identifiers = ['selected', 'item', 'candidate', 'stage', 'photo', 'problem', 'entry']
    if (from.page === to.page && identifiers.every(key => from.params.get(key) === to.params.get(key))) return true
    // A suspended editor survives ordinary navigation, but choosing a different tool replaces it.
    const unsaved = document.querySelector(isSpecialist(to.page)
      ? '.rock-scroll [data-unsaved=true]' : '.rock-scroll:not([hidden]) [data-unsaved=true]')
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
      setMore(false)
      setSearch(location.search)
    }
    function warn(event: BeforeUnloadEvent) {
      if (document.querySelector('.rock-scroll [data-unsaved=true]')) {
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
    setMore(false)
    const previous = resolveRoute(location.search, access)
    const target = routeTo(previous, access, page, changes)
    if (canLeave(previous, target)) commit(target, replace)
  }, [access, canLeave, commit])
  const back = useCallback(() => {
    if (history.state?.rockdb > 0) history.back()
    else navigate('explore', { selected: null, search: null, problem: null }, true)
  }, [navigate])
  return { route, navigate, back, more, setMore, commit }
}

function Workspace({ access, disconnected, onSignOut, ...language }: LanguageProps & {
  access: Access; disconnected: boolean; onSignOut: () => void
}) {
  const { lang, t, picker } = language
  const { route, navigate, back, more, setMore, commit } = useRoute(access, t)
  const { page, params, development } = route
  const mobile = useMediaQuery('(max-width: 767px)')
  const [explored, setExplored] = useState(page === 'explore')
  const [canUnlock, setCanUnlock] = useState(false)
  const [suspended, setSuspended] = useState<{ route: Route; origin: string } | null>(null)
  const specialist = isSpecialist(page)
  const title = (id: Page) => t(destinations[id][0], destinations[id][1])
  const currentTitle = title(page)
  useLayoutEffect(() => { document.title = currentTitle + ' · RockDB' }, [currentTitle])
  useEffect(() => { if (!mobile) setMore(false) }, [mobile, setMore])
  useEffect(() => {
    let active = true
    setCanUnlock(false)
    if (disconnected && !offlineUser()) {
      listOfflineAccounts().then(accounts => {
        if (active) setCanUnlock(accounts.length > 0)
      }).catch(() => { /* Display only the connection status if device storage is blocked. */ })
    }
    return () => { active = false }
  }, [disconnected])
  useEffect(() => {
    if (page === 'explore') setExplored(true)
    if (specialist || (suspended && !allowed(suspended.route.page, access))) setSuspended(null)
  }, [page, specialist, suspended, access])

  const destination = (id: Page): WorkspaceDestination => {
    const Icon = destinations[id][2]!
    return {
      id, label: title(id), icon: <Icon size={20} />,
      active: page === id || (id === 'logbook' && page === 'log'),
      href: href(routeTo(route, access, id)),
      onClick: event => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        navigate(id)
      }
    }
  }
  const mainLinks = primary.map(destination)
  const toolLinks = development ? tools.filter(id => allowed(id, access)).map(destination) : []
  const devLabel = t('Development', 'Desenvolvimento')
  const devNavigation = access.development && <section className="rock-development">
    <div className="rock-switch">
      <span>{devLabel}</span>
      <Switch aria-label={devLabel} checked={development} onChange={on => {
        const target = toggleDevelopment(route, access, on)
        if (!on && specialist) setSuspended({ route, origin: href(target) })
        if (on && suspended?.origin === href(route) && allowed(suspended.route.page, access)) {
          commit(suspended.route, true)
        } else commit(target, true)
      }} />
    </div>
    <AdwaitaNavigation label={devLabel} destinations={toolLinks} />
  </section>
  const moreLabel = t('More', 'Mais')
  const navLabel = t('Destinations', 'Destinos')
  const search = t('Search', 'Pesquisar')
  const showBack = page !== 'explore' || params.has('selected') || params.has('search') || history.state?.rockdb > 0
  const context: Context = { ...route, lang, t, access, navigate, request, back }
  const mode = workspaceRole(context)
  const roleTag = <WorkspaceRole mode={mode} t={t} />
  const explorerParams = useMemo(() => page === 'ingest' ? routeTo(route, access, 'explore').params : params,
    [page, route, access, params])
  const activeTool = specialist ? route : suspended && allowed(suspended.route.page, access) ? suspended.route : null
  const Tool = activeTool?.page === 'ingest' ? Reader : Development
  const toolScroll = useRef<HTMLDivElement>(null)
  // Keep the draft and scroll position when a tool is suspended, reset on a new record or stage.
  const toolPage = activeTool?.page
  const toolRecord = activeTool?.params.get(toolPage === 'ingest' ? 'item' : 'selected')
  const toolStage = activeTool?.params.get('stage')
  useLayoutEffect(() => {
    if (toolScroll.current) toolScroll.current.scrollTop = 0
  }, [toolPage, toolRecord, toolStage])

  return <>
    <WorkspaceShell className={'rock-shell rock-role-' + mode} mobile={mobile}
      chromePanel={disconnected && <AdwaitaBanner action={canUnlock && !offlineUser() &&
        <Button onClick={() => {
          if (!navigator.onLine && (document.querySelector('[data-unsaved=true]') ||
            window.confirm(t('Close this workspace to choose a saved account?', 'Fechar esta área de trabalho para escolher uma conta guardada?')))) {
            onSignOut()
          }
        }}>
          {t('Unlock saved places', 'Desbloquear locais guardados')}
        </Button>}>{t('Offline', 'Sem ligação')}</AdwaitaBanner>}
      adwaita={{
      sidebar: <>
        <AdwaitaHeaderBar title={<div className="rock-brand"><Mountain aria-hidden size={24} />RockDB</div>} />
        <AdwaitaNavigation label={navLabel} destinations={mainLinks} />
        {devNavigation}
      </>,
      header: <AdwaitaHeaderBar title={<><AdwaitaWindowTitle title={currentTitle} />{mobile && roleTag}</>}
        start={showBack && <Button data-keyboard-back aria-label={t('Back', 'Voltar')}
          variant="text" icon={<ArrowLeft size={20} />} onClick={back} />}
        end={<>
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
          <MainMenu app="RockDB" language={lang === 'en' ? 'en' : 'pt'} languagePicker={picker}
            description={t('Explore climbing areas, record your climbs and prepare guidebooks.',
              'Explore zonas de escalada, registe as suas escaladas e prepare guias.')}
            account={<div className="rock-actions">
              <strong>{access.user.displayName}</strong>
              <Button onClick={onSignOut}>{t('Sign out', 'Terminar sessão')}</Button>
            </div>} />
        </>} />,
      bottom: <WorkspaceMobileBar label={navLabel} destinations={[...mainLinks, ...toolLinks]}
        allowMore moreLabel={moreLabel} moreOpen={more} onMore={() => setMore(true)} />
    }}>
      <main className="rock-main" aria-label={currentTitle}>
        {(explored || page === 'explore') &&
          <div className="rock-explore" hidden={page !== 'explore'}><Explorer {...context} params={explorerParams} /></div>}
        {activeTool && <div className="rock-scroll" ref={toolScroll} hidden={!specialist}>
          <Suspense fallback={<div role="status" aria-live="polite">
            <AdwaitaStatusPage icon={<Mountain />} title={t('Loading…', 'A carregar…')} />
          </div>}>
            <Tool key={JSON.stringify([access.actions, access.ingest])} {...context} {...activeTool} development={specialist} />
          </Suspense>
        </div>}
        {!specialist && page !== 'explore' && <div className="rock-scroll" key={page}>
          {page === 'preferences' ? <Preferences {...language} /> : <Community {...context} />}
        </div>}
      </main>
    </WorkspaceShell>
    {mobile && <DrawerPanel open={more} onDismiss={() => setMore(false)} side="bottom"
      className="rock-more" title={moreLabel} height="auto" unmountOnClose>
      <AdwaitaNavigation label={navLabel} destinations={mainLinks.slice(4)} />
      {devNavigation}
    </DrawerPanel>}
    <KeyboardShortcuts language={lang === 'en' ? 'en' : 'pt'} />
  </>
}

function OfflineUnlock({ t, onOpen }: { t: Context['t']; onOpen: (access: Access) => void }) {
  const [accounts, setAccounts] = useState<Awaited<ReturnType<typeof listOfflineAccounts>>>([])
  const [id, setId] = useState('')
  const [choices, setChoices] = useState<{ value: string; label: string }[]>([])
  const [packId, setPackId] = useState('')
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
  const placeLabel = t('Saved place', 'Local guardado')
  return <form className="rock-form" onSubmit={event => {
    event.preventDefault()
    if (busy || navigator.onLine) return
    setBusy(true)
    setFailed(false)
    const pin = new FormData(event.currentTarget).get('pin')
    openOffline(account.id, typeof pin === 'string' ? pin : undefined, packId || undefined).then(async access => {
      if (navigator.onLine) {
        window.dispatchEvent(new Event('rockdb:reauthorize'))
        return
      }
      if (!packId) {
        const available = (await listPacks(account.userId)).filter(pack => pack.deviceId === account.id)
        if (available.length > 1) {
          setChoices(available.map(pack => ({ value: pack.id, label: pack.name })))
          setPackId(available[0]!.id)
          setBusy(false)
          return
        }
      }
      onOpen(access)
    }).catch(() => {
      setBusy(false)
      setFailed(true)
    })
  }}>
    <div hidden={choices.length > 0}>
      <div className="rock-stack">
        <strong>{label}</strong>
        <ComboBox<string> aria-label={label} disabled={busy} value={account.id} onChange={setId}
          options={accounts.map(item => ({ value: item.id, label: item.displayName }))} />
        {account.pin && <Input key={account.id} name="pin" type="password" inputMode="numeric"
          aria-label="PIN" placeholder="PIN" autoComplete="off" disabled={busy} required />}
      </div>
    </div>
    {choices.length > 0 && <>
      <strong>{placeLabel}</strong>
      <ComboBox<string> aria-label={placeLabel} disabled={busy} value={packId} onChange={setPackId} options={choices} />
    </>}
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
      setSession(current => current === 'loading' ? null : current)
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
    function connection() { setDisconnected(!navigator.onLine || !!offlineUser()) }
    function fieldExpired() {
      const updated = offlineUser()
      if (!updated || updated.development) return
      setSession(current => current && typeof current === 'object' && current.user.id === updated.user.id
        ? { ...updated } : current)
    }
    refresh()
    window.addEventListener('rockdb:field-expired', fieldExpired)
    window.addEventListener('offline', connection)
    window.addEventListener('online', connection)
    window.addEventListener('rockdb:reauthorize', refresh)
    window.addEventListener('focus', visible)
    window.addEventListener('pageshow', restored)
    document.addEventListener('visibilitychange', visible)
    return () => {
      generation.current++
      window.removeEventListener('rockdb:field-expired', fieldExpired)
      window.removeEventListener('offline', connection)
      window.removeEventListener('online', connection)
      window.removeEventListener('rockdb:reauthorize', refresh)
      window.removeEventListener('focus', visible)
      window.removeEventListener('pageshow', restored)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [refresh])

  function exit() {
    if (document.querySelector('[data-unsaved=true]') &&
        !window.confirm(t('Discard unsaved changes?', 'Descartar alterações por guardar?'))) return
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
