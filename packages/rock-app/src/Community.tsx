import {ObjectIcon} from '@topomare/rockexplorer/ObjectIcon'
import {browsePath} from '../explorer/visibility'
import {isMachinePlace} from '@topomare/rockexplorer/climbing/explorer-browse'
import {autoEnabled,prepareVisit,PackTooLarge} from './offline'
import { useDeviceList } from './device'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import {
  AdwaitaPreferencesGroup, AdwaitaStatusPage, Button, Checkbox, ComboBox, Input, SearchField,
  TextArea
} from '@topomare/ui'
import { BookOpen, Download, FolderHeart, Plus, RefreshCw, Trash2, WifiOff } from 'lucide-react'
import type { Context } from './contract'
import { canEditOffline, legacyFieldwork} from './navigation'
import {EarlierSurveys} from './EarlierSurveys'
import {
  discardFieldDraft, fieldDrafts, listPacks, needsPin, offlineUser, removePack, savePack, syncFieldDraft
} from './offline'
import { getQueue } from './queue'
import { removeLibraryItem } from './library'

type Translate = Context['t']
const encode = encodeURIComponent
const entries = '/v1/logbook/entries'
const collections = '/v1/collections'
const detail = (id: string) => '/v1/explorer/detail?id=' + encode(id)
const json = (method: string, value: unknown) => ({ method, body: JSON.stringify(value) })

function message(t: Translate, error: unknown) {
  if (error instanceof PackTooLarge) return t('This download is too large. Choose a smaller place, such as a sector or a single climb.',
    'A transferência é demasiado grande. Escolha um local mais pequeno, como um setor ou uma via.')
  const status = (error as { status?: number })?.status
  if (status === 409) return t('This item has changed. Refresh to see the latest version.',
    'Este item foi alterado. Atualize para ver a versão mais recente.')
  if (status === 400) return t('Check the values and try again.', 'Verifique os valores e tente novamente.')
  if (status === 403) return t('Access denied.', 'Acesso negado.')
  if (status === 404) return t('This item is unavailable.', 'Este item não está disponível.')
  return t('Could not complete the request. Please try again.', 'Não foi possível concluir o pedido. Tente novamente.')
}

function useData<T>({ request, t }: Context, path: string | null) {
  const [revision, setRevision] = useState(0)
  const [state, setState] = useState<{ path: string; data?: T; error?: unknown }>()
  const refresh = () => setRevision(n => n + 1)
  useEffect(() => {
    if (!path) return
    const controller = new AbortController()
    const { signal } = controller
    request<T>(path, { signal }).then(data => {
      if (!signal.aborted) setState({ path, data })
    }, error => {
      if (!signal.aborted) setState({ path, error })
    })
    return () => controller.abort()
  }, [path, request, revision])
  const current = state?.path === path ? state : undefined
  const status = !path || current?.data ? null : current?.error
    ? <div className="rock-actions"><span role="alert" className="rock-alert">{message(t, current.error)}</span>
      <Button onClick={refresh}>{t('Retry', 'Tentar novamente')}</Button></div>
    : <p role="status">{t('Loading…', 'A carregar…')}</p>
  return { data: current?.data, status, refresh }
}

function useAction(t: Translate) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  async function run(action: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError(null)
    try { await action() }
    catch (error) { setError(error) }
    finally { setBusy(false) }
  }
  return { busy, run, feedback: error ? <div role="alert" className="rock-alert">{message(t, error)}</div> : null }
}

function Choice({ label, value, options, onChange }: {
  label: string; value: string; options: [string, string][]; onChange: (value: string) => void
}) {
  const field = useRef<HTMLDivElement>(null)
  return <div className="rock-label" ref={field}>
    <span>{label}</span>
    <ComboBox<string> aria-label={label} value={value} onChange={next => {
      const form = field.current?.closest<HTMLFormElement>('form[data-track-edits]')
      if (form && next !== value) form.dataset.unsaved = 'true'
      onChange(next)
    }}
      options={options.map(([value, label]) => ({ value, label }))} />
  </div>
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="rock-label"><span>{label}</span>{children}</label>
}

function Refresh({ t, onClick }: { t: Translate; onClick: () => void }) {
  return <Button icon={<RefreshCw size={17} />} variant="text" aria-label={t('Refresh', 'Atualizar')} onClick={onClick} />
}

interface RecordItem {
  description?:string
  id: string
  name: string
  kind: string
  path?: { id: string; name: string; kind: string }[]
  details?: { routeHistory?:unknown; disciplineMix?: unknown; grade?: string; gradeValue?: string; route?: { pitchIds?: string[]; variantStatus?: string } }
}

function RecordName({ ctx, id, remove }: { ctx: Context; id: string; remove?: () => void }) {
  const { t } = ctx
  const { data, status } = useData<RecordItem>(ctx, detail(id))
  return <div className="rock-actions">
    {status}
    {data && <div>
      <strong><ObjectIcon kind={data.kind} mix={data.details?.disciplineMix} lang={ctx.lang}/> {data.name}</strong>
      {data.path?.length ? <p>{data.path.map(parent => parent.name).join(' › ')}</p> : null}
    </div>}
    {remove && <Button destructive variant="text" aria-label={t('Remove', 'Remover') + ' ' + (data?.name ?? '')}
      icon={<Trash2 size={16} />} onClick={remove} />}
  </div>
}

const places = ['REGION', 'AREA', 'SECTOR', 'BOULDER', 'CLIFF', 'ROUTE']
const climbs = ['PROBLEM', 'ROUTE', 'PITCH']

function RecordPicker({ ctx, kinds, choose }: { ctx: Context; kinds: string[]; choose: (id: string) => void }) {
  const { t } = ctx
  const [query, setQuery] = useState('')
  const [term, setTerm] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => setTerm(query.trim()), 300)
    return () => clearTimeout(timer)
  }, [query])
  const { data, status } = useData<{ items: RecordItem[] }>(ctx,
    term ? browsePath('items',new URLSearchParams({limit:'100',q:term}),ctx.access) : null)
  const matches = data?.items.filter(item => kinds.includes(item.kind)).slice(0, 12)
  const label = kinds.includes('PROBLEM') && kinds.includes('REGION') ? t('Find a place or climb','Procurar local ou escalada') : kinds === climbs ? t('Find a climb', 'Procurar uma via ou bloco') : t('Find a place', 'Procurar um local')
  return <div className="rock-stack">
    <SearchField type="search" aria-label={label} placeholder={label} maxLength={240}
      value={query} onChange={event => setQuery(event.target.value)} />
    {query.trim() === term && <>
      {status}
      {matches?.length === 0 && <p role="status">{t('No matching results.', 'Sem resultados.')}</p>}
      {matches?.map(item => <Button key={item.id} onClick={() => { choose(item.id); setQuery('') }}>
        <ObjectIcon kind={item.kind} mix={item.details?.disciplineMix} lang={ctx.lang}/> {[...(item.path ?? []).filter(parent => parent.id !== item.id && !isMachinePlace(parent)).map(parent => parent.name), item.name].join(' › ')}
      </Button>)}
    </>}
  </div>
}

interface Video { id: string; state: JobState | 'UPLOADING' | 'PROCESSING'; visibility: string; hidden: boolean }
interface Pitch { pitchId: string; completed: boolean; role: string; style: string | null }
interface Entry {
  id: string; version: number; climbId: string; climbName: string; climbPath: string[]; climbGrade: string | null
  climbListed: boolean; mine: boolean; kind: string; style: string | null; climbedOn: string; attempts: number | null
  stars: number | null; highPoint: string | null; suggestedGrade: string | null; gradeFeel: string | null
  tags: string[]; comment: string; visibility: string; countPrivateVote: boolean; role: string | null
  completion: string; pitches: Pitch[]; videos: Video[]
}

function kindLabels(t: Translate): [string, string][] {
  return [['ASCENT', t('Ascent', 'Ascensão')], ['ATTEMPT', t('Attempt', 'Tentativa')], ['BETA_DEMO', t('Beta demo', 'Demonstração')]]
}

function audiences(t: Translate): [string, string][] {
  return [['PRIVATE', t('Only me', 'Só eu')], ['MEMBERS', t('Members', 'Membros')], ['PUBLIC', t('Public', 'Público')]]
}

function styleLabels(t: Translate): [string, string][] {
  return [
    ['SEND', 'Send'], ['FLASH', 'Flash'], ['ONSIGHT', t('Onsight', 'À vista')], ['REDPOINT', 'Redpoint'],
    ['PINKPOINT', 'Pinkpoint'], ['REPEAT', t('Repeat', 'Repetição')], ['TOPROPE', 'Top rope']
  ]
}

function labelFor(value: string, options: [string, string][]) {
  return options.find(([key]) => key === value)?.[1] ?? value
}

function localDate(lang: Context['lang'], date: string) {
  return new Date(date.length === 10 ? date + 'T12:00:00' : date).toLocaleDateString(lang,
    { day: 'numeric', month: 'short', year: 'numeric' })
}

function QueuePanel({ ctx, refresh }: { ctx: Context; refresh: () => void }) {
  const { access, t } = ctx
  const action = useAction(t)
  const queue = getQueue(access.user.id)
  useEffect(()=>queue.subscribe(refresh),[queue,refresh])
  const pending = queue.list()
  if (!pending.length) return null
  return <AdwaitaPreferencesGroup title={t('Waiting to sync', 'Por sincronizar')}>
    {pending.map(item => <div key={item.id} className="rock-row">
      <div>
        <strong><ObjectIcon kind="CLIMB" context="type"/> {item.climbName}</strong> · {item.op === 'DELETE' ? t('Delete', 'Eliminar') : t('Save', 'Guardar')}
        {item.error && <p>{item.error}</p>}
      </div>
      <div className="rock-actions">
        {item.op === 'PUT' && item.conflict && <Button disabled={action.busy} onClick={() => action.run(async () => {
          await queue.keepMine(item.id)
          refresh()
        })}>{t('Keep mine', 'Manter a minha versão')}</Button>}
        <Button destructive disabled={action.busy} onClick={() => {
          if (confirm(t('Discard this local change?', 'Descartar esta alteração local?'))) {
            void action.run(async () => { await queue.discard(item.id); refresh() })
          }
        }}>{t('Discard', 'Descartar')}</Button>
      </div>
    </div>)}
    <div className="rock-row">
      {action.feedback}
      <Button busy={action.busy} onClick={() => action.run(async () => {
        await queue.flush()
        refresh()
      })}>{t('Sync now', 'Sincronizar agora')}</Button>
    </div>
  </AdwaitaPreferencesGroup>
}

function Videos({ ctx, entry, refresh }: { ctx: Context; entry: Entry; refresh: () => void }) {
  const { t, request } = ctx
  const action = useAction(t)
  const [progress, setProgress] = useState(0)
  const [file, setFile] = useState<File>()
  const picker = useRef<HTMLInputElement>(null)
  const [feature, setFeature] = useState(false)
  const controller = useRef<AbortController | null>(null)
  useEffect(() => () => controller.current?.abort(), [])
  const root = '/v1/logbook/videos/'
  async function upload() {
    if (!file) return
    const id = crypto.randomUUID()
    controller.current = new AbortController()
    const { signal } = controller.current
    setProgress(0)
    await request(entries + '/' + entry.id + '/videos', {
      ...json('POST', { id, byteSize: file.size, mimeType: file.type, visibility: entry.visibility, featurable: feature }),
      signal
    })
    try {
      const size = 8 * 1024 * 1024
      for (let i = 0; i * size < file.size; i++) {
        const body = file.slice(i * size, (i + 1) * size)
        await request(root + id + '/chunks/' + i, {
          method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body, signal
        })
        setProgress(Math.min((i + 1) * size / file.size, 1))
      }
      await request(root + id + '/complete', { method: 'POST', signal })
      if (picker.current) picker.current.value = ''
      setFile(undefined)
    } finally { refresh() }
  }
  const audience = labelFor(entry.visibility, audiences(t))
  return <details>
    <summary>{t('Beta videos', 'Vídeos de escalada')} · {entry.videos.length}</summary>
    <div className="rock-stack">
      {entry.videos.map(video => {
        const path = root + video.id
        return <div key={video.id} className="rock-stack">
          {video.state === 'READY' && !video.hidden && <video controls preload="none"
            src={'/api' + path + '/stream'} poster={'/api' + path + '/poster'} />}
          <div className="rock-actions">
            <small>{video.hidden ? t('Hidden', 'Oculto') : stateName(video.state, t)} · {labelFor(video.visibility, audiences(t))}</small>
            <Button destructive disabled={action.busy} onClick={() => {
              if (confirm(t('Delete this video?', 'Eliminar este vídeo?'))) {
                void action.run(async () => { await request(path, { method: 'DELETE' }); refresh() })
              }
            }}>{t('Delete video', 'Eliminar vídeo')}</Button>
          </div>
        </div>
      })}
      <Field label={t('Video up to 3 min · ', 'Vídeo até 3 min · ') + audience}>
        <input ref={picker} type="file" accept="video/*" disabled={action.busy} onChange={event => setFile(event.target.files?.[0])} />
      </Field>
      <Checkbox checked={feature} onChange={event => setFeature(event.target.checked)}>
        {t('Allow this video to be featured', 'Permitir o destaque deste vídeo')}
      </Checkbox>
      {action.busy && <progress aria-label={t('Upload', 'Envio')} value={progress} />}
      {action.feedback}
      <Button disabled={!file} busy={action.busy} onClick={() => action.run(upload)}>{t('Upload video', 'Enviar vídeo')}</Button>
    </div>
  </details>
}

type Bookmark = import('./contract').LibraryItem & {reads?:string[]}
type CommunityProps=Context & {bookmark?:string;onSaved:()=>void}
function Saved(ctx:CommunityProps){
  const {t,access,navigate,params}=ctx
  const owner=access.user.id
  const {items,error,update,retry}=useDeviceList<Bookmark>(owner,'bookmarks:v1')
  const selected=params.get('selected')
  const current=useData<RecordItem>(ctx,selected?detail(selected):null)
  const [picked,pick]=useState<string>()
  const record=useData<RecordItem>(ctx,picked?detail(picked):null)
  const action=useAction(t)
  const [packs,show]=useState<Awaited<ReturnType<typeof listPacks>>>([])
  useEffect(()=>{
    const refresh=()=>{void listPacks(owner).then(show).catch(()=>{})}
    refresh()
    window.addEventListener('rockdb:packs',refresh)
    return ()=>window.removeEventListener('rockdb:packs',refresh)
  },[owner])
  const add=useCallback(async(item:RecordItem)=>{
    const ok=await update(list=>list.some(row=>row.id===item.id)?list:
      [{id:item.id,name:item.name,kind:item.kind,disciplineMix:item.details?.disciplineMix},...list])
    if(ok&&!offlineUser())void prepareVisit(owner,item.id).catch(()=>{})
  },[update,owner])
  // A lead saved from Explore arrives here through the same list.
  useEffect(()=>{
    window.addEventListener('rockdb:library',retry)
    return ()=>window.removeEventListener('rockdb:library',retry)
  },[retry])
  const handled=useRef(false)
  useEffect(()=>{
    if(!handled.current&&ctx.bookmark&&current.data?.id===ctx.bookmark){
      handled.current=true
      ctx.onSaved()
      void add(current.data)
    }
  },[current.data,ctx.bookmark,ctx.onSaved,add])
  useEffect(()=>{
    if(record.data&&picked===record.data.id){pick(undefined);void add(record.data)}
  },[record.data,picked,add])
  return <>
    <AdwaitaPreferencesGroup title={t('Save a place or climb','Guardar um local ou escalada')}>
      <div className="rock-form">
        {error&&<div role="alert">{t('Unlock device storage or try again.','Desbloqueie o armazenamento ou tente novamente.')} <Button onClick={retry}>{t('Retry','Tentar novamente')}</Button></div>}
        {selected&&current.data&&!items?.some(item=>item.id===selected)&&<Button icon={<Plus/>} onClick={()=>void add(current.data!)}>{current.data.name}</Button>}
        <RecordPicker ctx={ctx} kinds={[...places,...climbs,'CLIMBING_FACILITY']} choose={pick}/>
        {current.status}
        {record.status}
        {action.feedback}
      </div>
    </AdwaitaPreferencesGroup>
    {items&&items.length>0&&<AdwaitaPreferencesGroup title={t('Saved on this device','Guardados neste dispositivo')}>
      {items.map(item=>{
        const pinned=packs.some(pack=>pack.place===item.id&&!pack.automatic)
        // A lead is not a catalogue record: it opens in its own tool, and what was kept with it was kept when it was saved.
        if(item.kind==='LEAD')return <article className="rock-form" key={item.id} data-saved-lead={item.id}>
          <div className="rock-actions">
            <Button variant="text" onClick={()=>navigate('lead',{lead:item.id,selected:null})}><ObjectIcon kind={item.kind} target={item.target} areaType={item.areaType} mix={item.disciplineMix} lang={ctx.lang}/> {item.name}</Button>
            <Button variant="text" icon={<Trash2/>} aria-label={t('Unsave','Deixar de guardar')+' '+item.name}
              onClick={()=>void removeLibraryItem(owner,item.id).catch(()=>{})}/>
          </div>
          <small>{t('Lead','Pista')}{item.offline?' · '+t('Evidence kept on this device','Indícios guardados neste dispositivo'):''}
            {item.savedAt?' · '+new Date(item.savedAt).toLocaleDateString(ctx.lang):''}</small>
        </article>
        return <article className="rock-form" key={item.id}>
          <div className="rock-actions">
            <Button variant="text" onClick={()=>navigate('explore',{selected:item.id})}><ObjectIcon kind={item.kind} target={item.target} areaType={item.areaType} mix={item.disciplineMix} lang={ctx.lang}/> {item.name}</Button>
            <Button variant="text" icon={<Trash2/>} aria-label={t('Unsave','Deixar de guardar')+' '+item.name}
              onClick={()=>void update(list=>list.filter(row=>row.id!==item.id))}/>
          </div>
          <div className="rock-actions">
            <Button icon={<Download/>} busy={action.busy} onClick={()=>{
              if(pinned||offlineUser())return navigate('offline',{selected:item.id})
              void action.run(()=>savePack(owner,item.id,item.name))
            }}>{pinned?t('Kept offline','Disponível sem ligação'):t('Keep offline','Manter sem ligação')}</Button>
            {places.includes(item.kind)&&<Button onClick={()=>navigate('collections',{selected:item.id})}>
              {t('Collections','Coleções')}</Button>}
            {access.development&&legacyFieldwork&&<Button onClick={()=>navigate('work',{selected:item.id,section:'overview'})}>{t('Fieldwork','Campo')}</Button>}
          </div>
        </article>
      })}
    </AdwaitaPreferencesGroup>}
    <Button onClick={()=>navigate('offline')}>{t('Manage storage','Gerir armazenamento')}</Button>
  </>
}

function Summary(ctx:Context){
  const {t,request,navigate,page}=ctx
  const [rows,set]=useState<Entry[]>([])
  const [state,status]=useState<'loading'|'ready'|'partial'|'error'>('loading')
  const [version,retry]=useState(0)
  useEffect(()=>{
    const controller=new AbortController()
    const {signal}=controller
    status('loading')
    async function read(){
      const entriesById=new Map<string,Entry>()
      const cursors=new Set<string>()
      let after:string|undefined
      do{
        const data:{entries:Entry[];nextCursor?:string}=await request(entries+'?limit=30'+(after?'&after='+encode(after):''),{signal})
        if(signal.aborted)return
        for(const row of data.entries)entriesById.set(row.id,row)
        after=data.nextCursor
        if(after&&cursors.has(after))break
        if(after)cursors.add(after)
      }while(after&&cursors.size<30)
      set([...entriesById.values()])
      status(after?'partial':'ready')
    }
    void read().catch(()=>{if(!signal.aborted)status('error')})
    return ()=>controller.abort()
  },[request,version])
  if(state==='loading')return <p role="status">{t('Loading…','A carregar…')}</p>
  if(state==='error')return <Button onClick={()=>retry(n=>n+1)}>{t('Retry','Tentar novamente')}</Button>
  const sends=rows.filter(e=>e.kind==='ASCENT'&&e.completion!=='PARTIAL')
  const done=new Set(sends.map(e=>e.climbId))
  const projects=new Map<string,Entry>()
  for(const entry of rows){
    if(!done.has(entry.climbId)&&!projects.has(entry.climbId)&&(entry.kind==='ATTEMPT'||entry.completion==='PARTIAL'))projects.set(entry.climbId,entry)
  }
  return <>
    {(state==='partial'||offlineUser())&&<small>{t('Based on available entries only.','Só com os registos disponíveis.')}</small>}
    {page==='projects'?projects.size?<AdwaitaPreferencesGroup title={t('Climbing projects','Projetos de escalada')}>
      {[...projects.values()].map(e=><div key={e.id} className="rock-row"><div><strong><ObjectIcon kind="CLIMB" context="type"/> {e.climbName} {e.climbGrade}</strong>
        <small> · {localDate(ctx.lang,e.climbedOn)}</small></div>
        {e.climbListed&&<Button onClick={()=>navigate('explore',{selected:e.climbId})}>{t('Open climb','Abrir escalada')}</Button>}</div>)}
    </AdwaitaPreferencesGroup>:<AdwaitaStatusPage icon={<BookOpen/>} title={t('No open projects','Sem projetos em curso')}
      description={t('Attempts and partial climbs appear here until you complete the climb.','As tentativas e escaladas parciais aparecem aqui até concluir a escalada.')}/>:
    <AdwaitaPreferencesGroup title={t('Climbing statistics','Estatísticas de escalada')}>
      {[[t('Climbing days','Dias de escalada'),new Set(rows.filter(e=>e.kind!=='BETA_DEMO').map(e=>e.climbedOn)).size],
        [t('Ascents','Ascensões'),sends.length],[t('Distinct climbs completed','Escaladas distintas concluídas'),done.size],
        [t('Open projects','Projetos em curso'),projects.size],
        [t('Flashes','Flashes'),sends.filter(e=>e.style==='FLASH').length],
        [t('Onsights','À vista'),sends.filter(e=>e.style==='ONSIGHT').length]
      ].map(([label,count])=><div key={label} className="rock-row"><span>{label}</span><strong>{count}</strong></div>)}
    </AdwaitaPreferencesGroup>}
  </>
}

function Logbook(ctx: Context) {
  const { t, params, navigate, request, lang } = ctx
  const action = useAction(t)
  const cursor = params.get('after')
  const { data, status, refresh } = useData<{ entries: Entry[]; nextCursor?: string }>(
    ctx, entries + '?limit=30' + (cursor ? '&after=' + encode(cursor) : ''))
  const add = <Button variant="primary" icon={<Plus size={16} />} onClick={() =>
    navigate('log', { entry: null, selected: null })}>{t('Log a climb', 'Registar escalada')}</Button>
  return <>
    <QueuePanel ctx={ctx} refresh={refresh} />
    {status}
    {action.feedback}
    {data && (data.entries.length === 0 && !cursor
      ? <AdwaitaStatusPage icon={<BookOpen />} title={t('No climbs yet', 'Ainda não há escaladas')}
          description={t('Record your ascents, attempts and videos here.', 'Registe aqui as suas ascensões, tentativas e vídeos.')}
          action={add} />
      : <>
        <div className="rock-actions">{add}<Refresh t={t} onClick={refresh} /></div>
        <AdwaitaPreferencesGroup>
          {data.entries.map((entry,index) => <article key={entry.id} className="rock-form">
            {data.entries[index-1]?.climbedOn!==entry.climbedOn&&<h3>{localDate(lang,entry.climbedOn)}</h3>}
            <div className="rock-actions">
              <strong><ObjectIcon kind="CLIMB" context="type"/> {entry.climbName} {entry.climbGrade}</strong>

            </div>
            {entry.climbPath.length > 0 && <p>{entry.climbPath.join(' › ')}</p>}
            <p>{[labelFor(entry.kind, kindLabels(t)), entry.style && labelFor(entry.style, styleLabels(t)), labelFor(entry.visibility, audiences(t)),
              '★'.repeat(entry.stars ?? 0)].filter(Boolean).join(' · ')}</p>
            {entry.comment && <p className="rock-notes">{entry.comment}</p>}
            <Videos ctx={ctx} entry={entry} refresh={refresh} />
            <div className="rock-actions">
              {entry.climbListed && <>
                <Button onClick={() => navigate('explore', { selected: entry.climbId })}>{t('Open climb', 'Abrir escalada')}</Button>
                <Button onClick={() => navigate('log', { selected: entry.climbId, entry: entry.id })}>{t('Edit', 'Editar')}</Button>
              </>}
              <Button variant="text" destructive disabled={action.busy} onClick={() => {
                if (confirm(t('Delete this entry?', 'Eliminar este registo?'))) {
                  void action.run(async () => { await request(entries + '/' + entry.id, { method: 'DELETE' }); refresh() })
                }
              }}>{t('Delete', 'Eliminar')}</Button>
            </div>
          </article>)}
        </AdwaitaPreferencesGroup>
        <div className="rock-actions">
          {cursor && <Button onClick={() => navigate('logbook', { after: null })}>{t('Latest', 'Mais recentes')}</Button>}
          {data.nextCursor && <Button onClick={() => navigate('logbook', { after: data.nextCursor! })}>{t('Older entries', 'Registos anteriores')}</Button>}
        </div>
      </>)}
  </>
}

/** Load personal and community data only when a reader expands a problem. */
export function ProblemPanel({ctx,id,visibleDescription}:{ctx:Context;id:string;visibleDescription:string|undefined}) {
  const {t}=ctx
  const [logging,setLogging]=useState(false)
  const [saved,setSaved]=useState<string>()
  const climb=useData<RecordItem>(ctx,detail(id))
  const history=useData<{entries:Entry[]}>(ctx,entries+'?'+new URLSearchParams({climbId:id}))
  const community=useData<{climbId:string;officialBeta?:{videoId:string};ascents:Entry[]}>(ctx,
    '/v1/community/climb?'+new URLSearchParams({id}))
  const beta=community.data?.climbId===id ? community.data : undefined
  const videos=new Set(beta?.ascents.flatMap(e=>e.videos.filter(v=>v.state==='READY'&&!v.hidden).map(v=>v.id)))
  if(beta?.officialBeta)videos.add(beta.officialBeta.videoId)
  if(!climb.data || climb.data.id!==id || climb.data.kind!=='PROBLEM')return climb.status
  if(logging)return <LogForm ctx={{...ctx,back:()=>setLogging(false)}} climb={climb.data} done={queued=>{
    setLogging(false)
    setSaved(queued?t('Saved on this device','Guardado neste dispositivo'):t('Entry saved','Registo guardado'))
    if(!queued)history.refresh()
  }}/>
  return <div className="rock-form">
    {climb.data.description&&climb.data.description!==visibleDescription&&<p className="rx-description">{climb.data.description}</p>}
    <div className="rock-actions">
      <Button variant="primary" onClick={()=>setLogging(true)}>{t('Log climb','Registar escalada')}</Button>
      <Button onClick={()=>ctx.navigate('explore',{selected:id})}>{t('Details','Detalhes')}</Button>
    </div>
    {saved&&<small role="status">{saved}</small>}
    {history.data?.entries.filter(e=>e.mine&&e.climbId===id).map(e=><small key={e.id}>
      {e.climbedOn} · {kindLabels(t).find(([key])=>key===e.kind)?.[1]} {e.comment}
    </small>)}
    {history.status}
    {community.status}
    {community.data && videos.size>0 && <strong>{t('Beta videos','Vídeos de beta')}</strong>}
    {[...videos].map(video=><video key={video} controls playsInline preload="none" aria-label={t('Beta video','Vídeo de beta')}
      src={'/api/v1/logbook/videos/'+encode(video)+'/stream'}/>)}
  </div>
}

function LogForm({ ctx, climb, previous, done }: { done?:(queued:boolean)=>void; ctx: Context; climb: RecordItem; previous?: Entry | undefined }) {
  const { t, request, navigate } = ctx
  const [id] = useState(() => previous?.id ?? crypto.randomUUID())
  const project = climb.kind==='ROUTE' && climb.details?.route?.variantStatus==='PROJECT'
  const [kind, setKind] = useState(previous?.kind ?? (project?'ATTEMPT':'ASCENT'))
  const [style, setStyle] = useState(previous?.style ?? (climb.kind === 'PROBLEM' ? 'SEND' : 'REDPOINT'))
  const [visibility, setVisibility] = useState(previous?.visibility ?? 'PRIVATE')
  const [role, setRole] = useState(previous?.role ?? '')
  const [completion, setCompletion] = useState(previous?.completion ?? (project?'PARTIAL':'COMPLETE'))
  const [gradeFeel, setGradeFeel] = useState(previous?.gradeFeel ?? '')
  const [stars, setStars] = useState(previous?.stars?.toString() ?? '')
  const [countPrivateVote, setCountPrivateVote] = useState(previous?.countPrivateVote ?? false)
  const [tags, setTags] = useState(previous?.tags ?? [])
  const [pitches, setPitches] = useState(previous?.pitches ?? [])
  const action = useAction(t)
  const now = new Date()
  const today = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10)
  const vote = kind === 'ASCENT' && completion === 'COMPLETE'
  const noVote = t('No rating', 'Sem classificação')
  const pitchIds = climb.details?.route?.pitchIds
  const labels: [string, string][] = [
    ['HEIGHT_DEPENDENT', t('Height dependent', 'Depende da altura')],
    ['REACHY', t('Long reaches', 'Movimentos longos')],
    ['CONDITION_DEPENDENT', t('Condition dependent', 'Depende das condições')],
    ['BETA_DEPENDENT', t('Sequence dependent', 'Depende da sequência')]
  ]
  function updatePitch(pitch: Pitch) {
    setPitches(previous => previous.map(item => item.pitchId === pitch.pitchId ? pitch : item))
  }
  return <AdwaitaPreferencesGroup title={climb.name}>
    <form className="rock-form" data-track-edits onChange={event => { event.currentTarget.dataset.unsaved = 'true' }}
      onSubmit={event => {
      event.preventDefault()
      const form = event.currentTarget
      const fields = new FormData(form)
      const entry = {
        climbId: climb.id, climbedOn: fields.get('date'), kind, visibility, comment: fields.get('comment'), tags,
        style: kind === 'ASCENT' ? style : null, completion, role: role || null, pitches,
        attempts: fields.get('attempts') ? Number(fields.get('attempts')) : null,
        highPoint: fields.get('highPoint') || null, suggestedGrade: fields.get('suggestedGrade') || null,
        gradeFeel: vote && gradeFeel || null, stars: vote && stars ? Number(stars) : null,
        countPrivateVote: vote && visibility === 'PRIVATE' && countPrivateVote
      }
      void action.run(async () => {
        const result=await request<{queued?:boolean}>(entries + '/' + id, json('PUT', { entry, version: previous?.version ?? 0 }))
        if (!form.isConnected) return
        delete form.dataset.unsaved
        if(done)done(!!result?.queued)
        else navigate('logbook', { entry: null, after: null }, true)
      })
    }}>
      <div className="rock-grid">
        <Choice label={t('Entry type', 'Tipo de registo')} value={kind} options={kindLabels(t)} onChange={setKind} />
        <Field label={t('Date', 'Data')}>
          <Input name="date" type="date" required max={today} defaultValue={previous?.climbedOn ?? today} />
        </Field>
        {kind === 'ASCENT' && <Choice label={t('Style', 'Estilo')} value={style} onChange={setStyle} options={styleLabels(t)} />}
        <Field label={t('Attempts', 'Tentativas')}>
          <Input name="attempts" type="number" min={1} max={999} defaultValue={previous?.attempts ?? ''} />
        </Field>
        {kind === 'ATTEMPT' && <Field label={t('High point', 'Ponto mais alto')}>
          <Input name="highPoint" maxLength={200} defaultValue={previous?.highPoint ?? ''} />
        </Field>}
        {climb.kind !== 'PROBLEM' && <>
          <Choice label={t('Completion', 'Conclusão')} value={completion} onChange={setCompletion}
            options={[['COMPLETE', t('Complete', 'Completa')], ['PARTIAL', t('Partial', 'Parcial')]]} />
          <Choice label={t('Role', 'Posição')} value={role} onChange={setRole} options={[
            ['', '—'], ['LEAD', t('Lead', 'Primeiro')], ['FOLLOW', t('Follow', 'Segundo')],
            ['ALTERNATING', t('Alternating', 'Alternada')]
          ]} />
        </>}
      </div>
      {pitchIds?.length ? <details>
        <summary>{t('Pitches', 'Largos')} · {pitches.length}</summary>
        {pitchIds.map((pitchId, index) => {
          const pitch = pitches.find(item => item.pitchId === pitchId)
          return <div key={pitchId} className="rock-row">
            <Checkbox checked={!!pitch} onChange={event => setPitches(event.target.checked
              ? [...pitches, { pitchId, completed: true, role: 'LEAD', style: null }]
              : pitches.filter(item => item.pitchId !== pitchId))}>
              {t('Pitch', 'Largo')} {index + 1}
            </Checkbox>
            {pitch && <>
              <Checkbox checked={pitch.completed} onChange={event => updatePitch({ ...pitch, completed: event.target.checked })}>
                {t('Completed', 'Concluído')}
              </Checkbox>
              <Choice label={t('Role', 'Posição')} value={pitch.role} onChange={role => updatePitch({ ...pitch, role })}
                options={[['LEAD', t('Lead', 'Primeiro')], ['FOLLOW', t('Follow', 'Segundo')]]} />
            </>}
          </div>
        })}
      </details> : null}
      <details open={!!previous}><summary>{t('Notes, ratings and visibility','Notas, avaliações e visibilidade')} · {labelFor(visibility,audiences(t))}</summary>
      {vote && <div className="rock-grid">
        <Field label={t('Suggested grade', 'Grau sugerido')}>
          <Input name="suggestedGrade" maxLength={20} defaultValue={previous?.suggestedGrade ?? ''}
            placeholder={climb.details?.gradeValue ?? climb.details?.grade ?? ''} />
        </Field>
        <Choice label={t('Difficulty', 'Dificuldade')} value={gradeFeel} onChange={setGradeFeel}
          options={[['', noVote], ['SOFT', t('Soft', 'Fácil')], ['FAIR', t('Fair', 'Justo')], ['HARD', t('Hard', 'Difícil')]]} />
        <Choice label={t('Stars', 'Estrelas')} value={stars} onChange={setStars}
          options={[['', noVote], ['0', '0'], ['1', '★'], ['2', '★★'], ['3', '★★★']]} />
      </div>}
      <Field label={t('Notes', 'Notas')}>
        <TextArea rows={4} maxLength={2000} name="comment" defaultValue={previous?.comment ?? ''} />
      </Field>
      <div className="rock-grid">
        {labels.map(([key, label]) => <Checkbox key={key} checked={tags.includes(key)}
          onChange={event => setTags(event.target.checked ? [...tags, key] : tags.filter(item => item !== key))}>
          {label}
        </Checkbox>)}
      </div>
      <Choice label={t('Visible to', 'Visível para')} value={visibility} onChange={setVisibility} options={audiences(t)} />
      {visibility === 'PRIVATE' && vote && <Checkbox checked={countPrivateVote} onChange={event => setCountPrivateVote(event.target.checked)}>
        {t('Include my anonymous grade vote', 'Incluir o meu voto anónimo no grau')}
      </Checkbox>}
      </details>
      {action.feedback}
      <div className="rock-actions">
        <Button onClick={ctx.back}>{t('Cancel', 'Cancelar')}</Button>
        <Button type="submit" variant="primary" busy={action.busy}>{t('Save entry', 'Guardar registo')}</Button>
      </div>
    </form>
  </AdwaitaPreferencesGroup>
}

function Log(ctx: Context) {
  const { params, t } = ctx
  const id = params.get('entry')
  const previous = useData<Entry>(ctx, id ? entries + '/' + encode(id) : null)
  const climbId = id ? previous.data?.climbId : params.get('selected')
  const climb = useData<RecordItem>(ctx, climbId ? detail(climbId) : null)
  if (previous.status || climb.status) return previous.status ?? climb.status
  if (previous.data && !previous.data.mine) return <p role="alert">{t('Access denied.', 'Acesso negado.')}</p>
  if (!climb.data || !climbs.includes(climb.data.kind)) return <RecordPicker ctx={ctx} kinds={climbs}
    choose={selected => ctx.navigate('log', { selected, entry: null }, true)} />
  if (climb.data.details?.routeHistory) return <p role="alert">{t('Historical route. Logging is closed.', 'Via histórica. Registo encerrado.')}</p>
  return <LogForm ctx={ctx} key={id ?? climbId} climb={climb.data} previous={previous.data} />
}

interface Collection {
  id: string
  version: number
  definition: { name: string; places: string[]; filter: unknown }
}

function CollectionForm({ ctx, record, done }: {
  ctx: Context; record: Collection | null; done: (saved?: Collection) => void
}) {
  const { t, params, request } = ctx
  const action = useAction(t)
  const [ids, setIds] = useState(record?.definition.places ?? [])
  const editor = useRef<HTMLFormElement>(null)
  const [offset, setOffset] = useState(0)
  const count = 10
  const first = Math.min(offset, Math.max(0, Math.ceil(ids.length / count) - 1) * count)
  const [kind, setKind] = useState('')
  const [filter, setFilter] = useState(record ? 'keep' : 'all')
  const selected = params.get('selected')
  const current = useData<RecordItem>(ctx, selected && !ids.includes(selected) ? detail(selected) : null)
  const markEdited = () => { if (editor.current) editor.current.dataset.unsaved = 'true' }
  const add = (id: string) => {
    markEdited()
    setIds(ids => ids.includes(id) ? ids : [...ids, id])
  }
  const title = record ? t('Edit collection', 'Editar coleção') : t('New collection', 'Nova coleção')
  return <AdwaitaPreferencesGroup title={title}>
    <form className="rock-form" ref={editor} data-track-edits onChange={markEdited} onSubmit={event => {
      event.preventDefault()
      const fields = new FormData(event.currentTarget)
      const children = []
      const text = fields.get('text')
      if (text) children.push({ type: 'TEXT', value: text })
      if (kind) children.push({ type: 'CLIMB_KIND', values: [kind] })
      const minimum = fields.get('min')
      const maximum = fields.get('max')
      if (minimum || maximum) children.push({
        type: 'GRADE', scale: kind === 'PROBLEM' ? 'FONT' : 'FRENCH',
        minimum: minimum ? { value: minimum, inclusive: true } : undefined,
        maximum: maximum ? { value: maximum, inclusive: true } : undefined
      })
      const definition = {
        schemaVersion: 1, contract: 'rockdb.collection.v1', name: fields.get('name'), places: ids,
        filter: filter === 'keep' ? record?.definition.filter : { type: 'ALL', children }
      }
      void action.run(async () => {
        const saved = record
          ? await request<Collection>(collections + '/' + record.id, json('PUT', { version: record.version, definition }))
          : await request<Collection>(collections, json('POST', definition))
        done(saved)
      })
    }}>
      <Field label={t('Collection name', 'Nome da coleção')}>
        <Input autoFocus required maxLength={160} name="name" defaultValue={record?.definition.name ?? ''} />
      </Field>
      {ids.slice(first, first + count).map(id => <RecordName key={id} ctx={ctx} id={id}
        remove={() => { markEdited(); setIds(ids.filter(item => item !== id)) }} />)}
      {ids.length > count && <div className="rock-actions">
        <Button disabled={!first} onClick={() => setOffset(first - count)}>{t('Previous', 'Anteriores')}</Button>
        <small>{first + 1}–{Math.min(first + count, ids.length)} / {ids.length}</small>
        <Button disabled={first + count >= ids.length} onClick={() => setOffset(first + count)}>{t('Next', 'Seguintes')}</Button>
      </div>}
      {current.data && places.includes(current.data.kind) && <Button icon={<Plus size={16} />}
        onClick={() => add(current.data!.id)}>{current.data.name}</Button>}
      <RecordPicker ctx={ctx} kinds={places} choose={add} />
      {record && <Choice label={t('Filters', 'Filtros')} value={filter} onChange={setFilter}
        options={[['keep', t('Keep existing filters', 'Manter filtros atuais')], ['all', t('Replace filters', 'Substituir filtros')]]} />}
      {filter === 'all' && <>
        <div className="rock-grid">
          <Choice label={t('Climbs', 'Escaladas')} value={kind} onChange={setKind} options={[
            ['', t('All climbs', 'Todas as escaladas')], ['PROBLEM', t('Boulders', 'Blocos')],
            ['ROUTE', t('Routes', 'Vias')], ['PITCH', t('Pitches', 'Largos')]
          ]} />
          <Field label={t('Contains text', 'Contém texto')}><Input name="text" maxLength={240} /></Field>
        </div>
        {kind && <div className="rock-grid" key={kind}>
          <Field label={t('Minimum grade', 'Grau mínimo')}><Input maxLength={30} name="min" /></Field>
          <Field label={t('Maximum grade', 'Grau máximo')}><Input maxLength={30} name="max" /></Field>
        </div>}
      </>}
      {action.feedback}
      <div className="rock-actions">
        <Button onClick={() => {
          if (!editor.current?.dataset.unsaved || confirm(t('Discard unsaved changes?', 'Descartar alterações por guardar?'))) done()
        }}>{t('Cancel', 'Cancelar')}</Button>
        <Button type="submit" variant="primary" busy={action.busy} disabled={!ids.length}>
          {t('Save collection', 'Guardar coleção')}
        </Button>
      </div>
    </form>
  </AdwaitaPreferencesGroup>
}

function CollectionPlaces({ctx,record}:{ctx:Context;record:Collection}){
  const {t,navigate,access,request}=ctx
  const [open,show]=useState(false)
  const [count,more]=useState(10)
  const [progress,set]=useState(0)
  const action=useAction(t)
  const ids=record.definition.places
  const selected=ctx.params.get('selected')
  const current=useData<RecordItem>(ctx,open&&selected&&!ids.includes(selected)?detail(selected):null)
  const pin=async()=>{
    set(0)
    for(const [index,id] of ids.entries()){
      const item=await request<RecordItem>(detail(id))
      await savePack(access.user.id,id,item.name)
      set(index+1)
    }
  }
  return <details onToggle={e=>show(e.currentTarget.open)}>
    <summary>{t('Places','Locais')} · {ids.length}</summary>
    {open&&<div className="rock-stack">
      {ids.slice(0,count).map(id=><div key={id} className="rock-actions">
        <RecordName ctx={ctx} id={id}/>
        <Button onClick={()=>navigate('explore',{selected:id,view:'map'})}>{t('Show on map','Mostrar no mapa')}</Button>
      </div>)}
      {ids.length>count&&<Button onClick={()=>more(n=>n+10)}>{t('Show more','Mostrar mais')}</Button>}
      {current.data&&places.includes(current.data.kind)&&<small>{t('Use Edit to include','Use Editar para incluir')} {current.data.name}</small>}
      <Button busy={action.busy} icon={<Download/>} onClick={()=>action.run(pin)}>{t('Keep all places offline','Manter todos os locais sem ligação')}</Button>
      {(progress>0||action.busy)&&<small role="status">{progress} / {ids.length}</small>}
      {action.feedback}
    </div>}
  </details>
}

function Collections(ctx: Context) {
  const { t, navigate, request } = ctx
  const { data, status, refresh } = useData<Collection[]>(ctx, collections)
  const [edit, setEdit] = useState<Collection | null | undefined>()
  const action = useAction(t)
  if (edit !== undefined) return <CollectionForm ctx={ctx} record={edit}
    done={saved => { setEdit(undefined); if (saved) refresh() }} />
  const add = <Button variant="primary" icon={<Plus size={16} />} onClick={() => setEdit(null)}>
    {t('New collection', 'Nova coleção')}
  </Button>
  return <>
    {status}
    {action.feedback}
    {data && (data.length
      ? <>
        <div className="rock-actions">{add}<Refresh t={t} onClick={refresh} /></div>
        <AdwaitaPreferencesGroup>
          {data.map(record => <article key={record.id} className="rock-form">
            <div className="rock-actions">
              <strong>{record.definition.name}</strong>
              </div>
            <CollectionPlaces ctx={ctx} record={record}/>
            <div className="rock-actions">
              <Button onClick={() => navigate('guidebooks', { collection: record.id, edition: null })}>
                {t('Guidebooks', 'Guias')}
              </Button>
              <Button onClick={() => setEdit(record)}>{t('Edit', 'Editar')}</Button>
              <Button variant="text" destructive disabled={action.busy} onClick={() => {
                if (confirm(t('Delete this collection, all editions and guidebooks?',
                  'Eliminar esta coleção, todas as edições e guias?'))) {
                  void action.run(async () => { await request(collections + '/' + record.id, { method: 'DELETE' }); refresh() })
                }
              }}>{t('Delete', 'Eliminar')}</Button>
            </div>
          </article>)}
        </AdwaitaPreferencesGroup>
      </>
      : <AdwaitaStatusPage icon={<FolderHeart />} title={t('No collections yet', 'Ainda não há coleções')}
          description={t('Group places and filter climbs to build a guidebook.', 'Agrupe locais e filtre escaladas para criar um guia.')}
          action={add} />)}
  </>
}

type JobState = 'QUEUED' | 'BUILDING' | 'READY' | 'FAILED' | 'CANCELLED'
interface Job { id: string; state: JobState; createdAt: string; progress: number; error: string | null }
interface Guidebook extends Job { format: 'A4' | 'A5' | 'BOTH'; language: 'en' | 'pt'; mapStyle: string }
interface Edition extends Job { manifest: { problemCount: number } | null }
const editions = '/v1/collection-editions/'

function stateName(state: JobState | Video['state'], t: Translate) {
  return {
    QUEUED: t('Queued', 'Em fila'), BUILDING: t('Building', 'Em preparação'),
    READY: t('Ready', 'Pronto'), FAILED: t('Failed', 'Falhou'), CANCELLED: t('Cancelled', 'Cancelado'),
    UPLOADING: t('Uploading', 'A enviar'), PROCESSING: t('Processing', 'A processar')
  }[state]
}

function JobActions({ ctx, job, path, refresh }: { ctx: Context; job: Job; path: string; refresh: () => void }) {
  const { request, t } = ctx
  const action = useAction(t)
  const pending = job.state === 'BUILDING' || job.state === 'QUEUED'
  return <>
    {job.error && <p>{job.error}</p>}
    {action.feedback}
    <Button destructive variant="text" busy={action.busy} onClick={() => {
      const question = pending ? t('Cancel this job?', 'Cancelar esta tarefa?') : t('Delete this item?', 'Eliminar este item?')
      if (confirm(question)) void action.run(async () => {
        await request(path + (pending ? '/cancel' : ''), { method: pending ? 'POST' : 'DELETE' })
        refresh()
      })
    }}>{pending ? t('Cancel', 'Cancelar') : t('Delete', 'Eliminar')}</Button>
  </>
}

function useJobRefresh(jobs:Job[]|undefined,refresh:()=>void){
  const pending=jobs?.some(j=>j.state==='QUEUED'||j.state==='BUILDING')
  useEffect(()=>{
    if(!pending)return
    const handle=setTimeout(()=>{if(!document.hidden)refresh()},10000)
    const resume=()=>{if(!document.hidden)refresh()}
    document.addEventListener('visibilitychange',resume)
    return ()=>{clearTimeout(handle);document.removeEventListener('visibilitychange',resume)}
  },[jobs,pending,refresh])
}

type GuideOptions={format:string; mapStyle:string; language:string}
function GuideJobs({ctx,edition,create}:{ctx:Context;edition?:Edition;create:(options:GuideOptions)=>Promise<void>}){
  const { t, request, lang } = ctx
  const path = edition?editions + edition.id + '/guidebooks':null
  const { data, status, refresh } = useData<Guidebook[]>(ctx, path)
  useJobRefresh(data,refresh)
  const action = useAction(t)
  const [format, setFormat] = useState('A5')
  const [mapStyle, setMapStyle] = useState('VECTOR')
  const [language, setLanguage] = useState(lang === 'en' ? 'en' : 'pt')
  const styleLabels: [string, string][] = [['VECTOR', t('Vector', 'Vetorial')], ['IMAGERY', t('Imagery', 'Imagem aérea')]]
  return <AdwaitaPreferencesGroup title={t('Guidebooks', 'Guias')}>
    <div className="rock-form">
      <div className="rock-grid">
        <Choice label={t('Format', 'Formato')} value={format} onChange={setFormat}
          options={[['A4', 'A4'], ['A5', 'A5'], ['BOTH', 'A4 + A5']]} />
        <Choice label={t('Map style', 'Estilo do mapa')} value={mapStyle} onChange={setMapStyle} options={styleLabels} />
        <Choice label={t('Language', 'Idioma')} value={language} onChange={setLanguage}
          options={[['en', 'English'], ['pt', 'Português']]} />
      </div>
      {action.feedback}
      <div className="rock-actions">
        <Button variant="primary" busy={action.busy} onClick={() => action.run(async () => {
          const options={format,mapStyle,language}
          if(!edition)return create(options)
          await request(editions+edition.id+'/guidebooks',json('POST',options))
          refresh()
        })}>{t('Create guidebook', 'Criar guia')}</Button>
        <Refresh t={t} onClick={refresh} />
      </div>
      {status}
    </div>
    {data?.map(job => {
      const url = '/v1/guidebooks/' + job.id
      return <div key={job.id} className="rock-row">
        <div>
          <strong>{stateName(job.state, t)} · {job.format === 'BOTH' ? 'A4 + A5' : job.format}</strong>
          <p>{[localDate(lang, job.createdAt), labelFor(job.mapStyle, styleLabels), job.language.toUpperCase()].join(' · ')}</p>
        </div>
        {job.state === 'READY' && (job.format === 'BOTH' ? ['A4', 'A5'] : [job.format]).map(format =>
          <Button key={format} href={'/api' + url + '/files/' + format} icon={<Download size={16} />}>{format} PDF</Button>)}
        <JobActions ctx={ctx} job={job} path={url} refresh={refresh} />
      </div>
    })}
  </AdwaitaPreferencesGroup>
}

function Guidebooks(ctx: Context) {
  const { t, params, navigate, request, lang } = ctx
  const all = useData<Collection[]>(ctx, collections)
  const selected = all.data?.find(item => item.id === params.get('collection')) ?? all.data?.[0]
  const path = selected ? collections + '/' + selected.id + '/editions' : null
  const { data, status, refresh } = useData<Edition[]>(ctx, path)
  useJobRefresh(data,refresh)
  const edition = data?.find(item => item.id === params.get('edition')) ?? data?.[0]
  const action = useAction(t)
  const pending=useRef<{edition:string;collection:string;options:GuideOptions}|undefined>(undefined)
  const [submitted,setSubmitted]=useState(0)
  async function create(options:GuideOptions){
    if(!selected||!path)return
    const created=await request<Edition>(path,{method:'POST'})
    pending.current={edition:created.id,collection:selected.id,options}
    navigate('guidebooks',{collection:selected.id,edition:created.id},true)
    refresh()
  }
  useEffect(()=>{
    const job=pending.current
    if(!job)return
    if(job.collection!==selected?.id||params.get('edition')!==job.edition){pending.current=undefined;return}
    if(!edition||edition.id!==job.edition||['QUEUED','BUILDING'].includes(edition.state))return
    pending.current=undefined
    if(edition.state==='READY')void action.run(async()=>{
      await request(editions+job.edition+'/guidebooks',json('POST',job.options))
      setSubmitted(n=>n+1)
    })
  },[edition,selected,params,request])
  if (!all.data) return all.status
  if (!selected) return <AdwaitaStatusPage icon={<FolderHeart />} title={t('Choose places first', 'Escolha primeiro os locais')}
    description={t('Guidebooks are made from a saved edition of a collection.', 'Os guias são criados a partir de uma edição guardada de uma coleção.')}
    action={<Button variant="primary" onClick={() => navigate('collections')}>{t('Collections', 'Coleções')}</Button>} />
  return <>
    <AdwaitaPreferencesGroup title={t('Collection', 'Coleção')}
      description={t('Each edition keeps the climbs as they were when saved.', 'Cada edição guarda as escaladas tal como estavam nessa data.')}>
      <div className="rock-form">
        <Choice label={t('Collection', 'Coleção')} value={selected.id} options={all.data.map(item => [item.id, item.definition.name])}
          onChange={collection => navigate('guidebooks', { collection, edition: null })} />
        <div className="rock-actions">
          <Button busy={action.busy} onClick={() => action.run(async () => {
            const created = await request<Edition>(path!, { method: 'POST' })
            navigate('guidebooks', { collection: selected.id, edition: created.id }, true)
            refresh()
          })}>{t('Save new edition', 'Guardar nova edição')}</Button>
          <Refresh t={t} onClick={refresh} />
        </div>
        {action.feedback}
        {status}
        {edition && data && <>
          <Choice label={t('Edition', 'Edição')} value={edition.id} options={data.map(item =>
            [item.id, new Date(item.createdAt).toLocaleString(lang) + ' · ' + stateName(item.state, t)])}
            onChange={edition => navigate('guidebooks', { collection: selected.id, edition })} />
          <div className="rock-actions">
            {edition.manifest && <p>{t('Climbs', 'Escaladas')} · {edition.manifest.problemCount}</p>}
            <JobActions ctx={ctx} job={edition} path={editions + edition.id} refresh={refresh} />
          </div>
        </>}
      </div>
    </AdwaitaPreferencesGroup>
    {data&&(!edition||edition.state==='READY')&&<GuideJobs key={selected.id+submitted} ctx={ctx} edition={edition} create={create}/>}
  </>
}

type Correction = Awaited<ReturnType<typeof fieldDrafts>>[number]

function CorrectionQueue({ owner, t, pinRequired, refreshDevice }: {
  owner: string; t: Translate; pinRequired: boolean; refreshDevice: () => Promise<void>
}) {
  const [rows, setRows] = useState<Correction[]>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  const [online, setOnline] = useState(navigator.onLine)
  const active = useRef(false)
  useLayoutEffect(() => {
    active.current = true
    const changed = () => setOnline(navigator.onLine)
    window.addEventListener('online', changed)
    window.addEventListener('offline', changed)
    return () => {
      active.current = false
      window.removeEventListener('online', changed)
      window.removeEventListener('offline', changed)
    }
  }, [])

  const read = useCallback(async (pin?: string) => {
    if (!active.current) return
    setBusy(true)
    setError(null)
    try {
      const current = await fieldDrafts(owner, pin)
      if (!active.current) return
      setRows(current)
      if (pinRequired) await refreshDevice()
    } catch (error) {
      setRows(undefined)
      setError(error)
    } finally { setBusy(false) }
  }, [owner, pinRequired, refreshDevice])
  useEffect(() => { if (!pinRequired) void read() }, [read, pinRequired])

  async function apply(draft: Correction, operation: 'sync' | 'discard') {
    const sync = operation === 'sync'
    if (busy || (sync && (!navigator.onLine || offlineUser()))) return
    const question = sync
      ? t('Upload the saved correction for', 'Enviar a correção guardada para')
      : t('Permanently discard the local correction for', 'Descartar definitivamente a correção local para')
    if (!window.confirm(question + ' “' + draft.name + '”?') || !active.current) return
    if (sync && (!navigator.onLine || offlineUser())) return
    setBusy(true)
    setError(null)
    try {
      if (sync) await syncFieldDraft(owner, draft.id)
      else await discardFieldDraft(owner, draft.id)
      await read()
    } catch (error) {
      setError(error)
    } finally { setBusy(false) }
  }

  const conflict = (error as { status?: number })?.status === 409
  const canSync = online && !offlineUser()
  // New edits are sent by themselves and reported in Activity. Only corrections saved before that remain here.
  if (rows && !rows.length && !error) return null
  return <AdwaitaPreferencesGroup title={t('Earlier corrections', 'Correções anteriores')}
    description={t('These corrections were saved on this device before changes were sent automatically. Each one is uploaded only when you choose it.',
      'Estas correções foram guardadas neste dispositivo antes de as alterações serem enviadas automaticamente. Cada uma só é enviada quando a escolher.')}>
    {pinRequired && !rows ? <form className="rock-form" onSubmit={event => {
      event.preventDefault()
      if (busy) return
      const form = event.currentTarget
      const pin = new FormData(form).get('pin')
      form.reset()
      if (typeof pin === 'string' && pin) void read(pin)
    }}>
      <Field label={t('PIN for corrections', 'PIN das correções')}>
        <Input type="password" required name="pin" inputMode="numeric" autoComplete="off" disabled={busy} />
      </Field>
      <Button type="submit" busy={busy}>{t('Unlock corrections', 'Desbloquear correções')}</Button>
    </form> : <div className="rock-row">
      <p role="status">{busy ? t('Updating…', 'A atualizar…') : rows?.length
        ? t('Pending', 'Pendentes') + ' · ' + rows.length
        : rows ? t('No pending corrections', 'Sem correções pendentes') : null}</p>
      <Button aria-label={t('Refresh corrections', 'Atualizar correções')} icon={<RefreshCw size={17} />}
        variant="text" disabled={busy} onClick={() => void read()} />
    </div>}
    {error ? <div role="alert" className="rock-row rock-alert">{conflict
      ? t('Revision conflict. The record changed on the server. Your correction is still saved here.',
        'Conflito de versões. O registo mudou no servidor. A sua correção continua guardada neste dispositivo.')
      : pinRequired && !rows ? t('Could not unlock corrections. Check the PIN and try again.',
        'Não foi possível desbloquear as correções. Verifique o PIN e tente novamente.') : message(t, error)}</div> : null}
    {!!rows?.length && !canSync && <p className="rock-row">{t('Reconnect to sync corrections.', 'Restabeleça a ligação para sincronizar correções.')}</p>}
    {rows?.map(draft => <article key={draft.id} className="rock-row">
      <div>
        <strong>{draft.name}</strong>
        <p>{t('Revision', 'Versão')} {draft.revision}</p>
      </div>
      <div className="rock-actions">
        <Button disabled={busy || !canSync} onClick={() => void apply(draft, 'sync')}>{t('Sync', 'Sincronizar')}</Button>
        <Button destructive variant="text" disabled={busy} onClick={() => void apply(draft, 'discard')}>
          {t('Discard', 'Descartar')}
        </Button>
      </div>
    </article>)}
  </AdwaitaPreferencesGroup>
}

function Offline(ctx: Context) {
  const { t, params, access } = ctx
  const owner = access.user.id
  const canEdit = canEditOffline(ctx)
  const [automatic,toggle]=useState(()=>autoEnabled(owner))
  const [packs, setPacks] = useState<Awaited<ReturnType<typeof listPacks>>>()
  const [selected, setSelected] = useState(params.get('selected'))
  const [pinRequired, setPinRequired] = useState<boolean>()
  const [error, setError] = useState<unknown>()
  const action = useAction(t)
  const refresh = useCallback(async () => {
    try {
      const [saved, pin] = await Promise.all([listPacks(owner), needsPin(owner)])
      setPacks(saved)
      setPinRequired(pin)
      setError(null)
    }
    catch (error) { setError(error) }
  }, [owner])
  useEffect(() => {
    void refresh()
    window.addEventListener('rockdb:packs',refresh)
    return ()=>window.removeEventListener('rockdb:packs',refresh)
  }, [refresh])
  const { data, status } = useData<RecordItem>(ctx, selected ? detail(selected) : null)
  return <>
    <AdwaitaPreferencesGroup title={t('Automatic storage','Armazenamento automático')}>
      <div className="rock-form">
        <Checkbox checked={automatic} onChange={event=>{
          const enabled=event.target.checked
          try{localStorage.setItem('rockdb-auto:'+owner,enabled?'on':'off');toggle(enabled)}catch(err){setError(err)}
        }}>{t('Keep recently visited places','Guardar locais recentes')}</Checkbox>
        <small>{t('Recent maps and photos use up to 128 MB. Pinned places are kept separately.',
          'Mapas e fotos recentes ocupam até 128 MB. Os locais fixados são guardados separadamente.')}</small>
      </div>
    </AdwaitaPreferencesGroup>
    <AdwaitaPreferencesGroup title={t('Keep offline', 'Manter sem ligação')}>
      <div className="rock-form">
        {selected ? <form className="rock-stack" onSubmit={event => {
          event.preventDefault()
          if (!data || pinRequired === undefined || action.busy) return
          const form = event.currentTarget
          const fields = new FormData(form)
          const pin = fields.get('pin')
          const fieldEditing = canEdit && fields.has('fieldEditing')
          form.reset()
          void action.run(async () => {
            await savePack(owner, selected, data.name, typeof pin === 'string' ? pin : undefined, fieldEditing)
            setSelected(null)
            await refresh()
          })
        }}>
          {status}
          {data && <strong><ObjectIcon kind={data.kind} mix={data.details?.disciplineMix} lang={ctx.lang}/> {data.name}</strong>}
          {data && pinRequired && <Field label={t('Device PIN', 'PIN do dispositivo')}>
            <Input required type="password" autoComplete="off" disabled={action.busy} inputMode="numeric" name="pin" />
          </Field>}
          {data && canEdit && <Checkbox key={selected} name="fieldEditing" defaultChecked={false} disabled={action.busy}>
            {t('Allow field corrections here offline', 'Permitir correções de campo sem ligação neste local')}
          </Checkbox>}
          <div className="rock-actions">
            <Button disabled={action.busy} onClick={() => setSelected(null)}>{t('Change place', 'Mudar local')}</Button>
            {data && <Button variant="primary" type="submit" disabled={pinRequired === undefined}
              busy={action.busy} icon={<Download size={16} />}>{t('Save offline', 'Guardar sem ligação')}</Button>}
          </div>
        </form> : <RecordPicker ctx={ctx} kinds={places} choose={setSelected} />}
        {action.feedback}
      </div>
    </AdwaitaPreferencesGroup>
    {!legacyFieldwork && <EarlierSurveys {...ctx} />}
    {canEdit && pinRequired !== undefined && <CorrectionQueue key={owner + ':' + pinRequired}
      owner={owner} t={t} pinRequired={pinRequired} refreshDevice={refresh} />}
    <div className="rock-actions">
      <h2>{t('On this device', 'Neste dispositivo')}</h2><Refresh t={t} onClick={refresh} />
    </div>
    {error ? <div role="alert" className="rock-alert">{message(t, error)}</div> : null}
    {packs && (packs.length ? <AdwaitaPreferencesGroup>
      {packs.map(pack => <div key={pack.id} className="rock-row">
        <div><strong>{pack.name}</strong>
          <small> · {(pack.bytes/1048576).toFixed(1)} MB · {pack.automatic?t('Recent','Recente'):t('Kept offline','Mantido sem ligação')}
            {pack.withoutBasemap&&t(' · No offline basemap',' · Sem mapa base offline')}</small></div>
        <Button destructive variant="text" disabled={action.busy} onClick={() => {
          if (confirm(t('Remove the saved copy from this device?', 'Remover a cópia guardada neste dispositivo?'))) {
            void action.run(async () => { await removePack(owner, pack.id); await refresh() })
          }
        }}>{t('Remove', 'Remover')}</Button>
      </div>)}
    </AdwaitaPreferencesGroup> : <AdwaitaStatusPage icon={<WifiOff />} title={t('No saved places', 'Sem locais guardados')} />)}
  </>
}

export default function Community(ctx: CommunityProps) {
  return <div className="rock-page">
    {ctx.page === 'log' && <Log {...ctx} />}
    {ctx.page === 'library' && <Saved {...ctx}/>}
    {(ctx.page === 'projects'||ctx.page === 'statistics') && <Summary {...ctx}/>}
    {ctx.page === 'logbook' && <Logbook {...ctx} />}
    {ctx.page === 'collections' && <Collections {...ctx} />}
    {ctx.page === 'guidebooks' && <Guidebooks {...ctx} />}
    {ctx.page === 'offline' && <Offline {...ctx} />}
  </div>
}
