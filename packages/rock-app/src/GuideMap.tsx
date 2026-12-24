import {useCallback, useContext, useEffect, useRef, useState, type ComponentProps} from 'react'
import {BookOpen, ChevronDown, ChevronUp, X, ZoomIn} from 'lucide-react'
import {Button} from '@topomare/ui'
import {LngLatBounds, Marker, type Map as LibreMap} from 'maplibre-gl'
import {z} from 'zod'
import {ExplorerMap as Catalog} from '../map/ExplorerMap'
import {GuideContext} from './GuideContext'
import type {Context} from './contract'
import './guide-map.css'

export * from '../map/ExplorerMap'

const label = z.string().min(1).max(240)
const pin = z.object({
  id:z.string().regex(/^[a-z0-9-]{1,60}$/), title:label, source:label, cite:label,
  lat:z.number().min(-85).max(85), lon:z.number().min(-180).max(180),
  kind:z.enum(['rock','crag','parking','overview','sector']), count:z.number().int().positive()
}).strict()
type Pin = z.infer<typeof pin>
const response = z.object({guideMap:z.object({version:z.literal(1), pins:z.array(pin).max(2000)})})

function fit(map:LibreMap, pins:Pin[]){
  const box = new LngLatBounds()
  for (const p of pins) box.extend([p.lon,p.lat])
  map.fitBounds(box,{padding:Math.min(76,map.getContainer().clientWidth/5,map.getContainer().clientHeight/5),
    duration:0,maxZoom:17})
}

// Screen-space groups keep coincident locations selectable at every zoom level.
function markers(map:LibreMap,pins:Pin[],choose:(pins:Pin[])=>void,t:Context['t']){
  const groups:{x:number;y:number;entries:Pin[]}[]=[]
  const canvas=map.getContainer()
  for(const p of pins){
    const {x,y}=map.project([p.lon,p.lat])
    if(x < -18 || y < -18 || x > canvas.clientWidth+18 || y > canvas.clientHeight+18)continue
    const group=groups.find(g=>Math.hypot(g.x-x,g.y-y)<40)
    if(group) group.entries.push(p)
    else groups.push({x,y,entries:[p]})
  }
  const labels:{x:number;y:number}[]=[]
  return groups.map(({x,y,entries})=>{
    const first=entries[0]
    const button=document.createElement('button')
    button.type='button'
    button.className='rock-guide-pin'
    button.title=entries.length>1 ? t('Guide locations','Locais dos guias')+' · '+entries.length
      : first.source+' · '+first.title
    button.setAttribute('aria-label',button.title)
    const count=document.createElement('span')
    count.textContent=entries.length>1 ? String(entries.length) : ''
    button.append(count)
    if(entries.length===1 && map.getZoom()>=14 &&
        !labels.some(l=>Math.abs(l.x-x)<172 && Math.abs(l.y-y)<26) &&
        !groups.some(g=>Math.abs(g.x-x)<104 && Math.abs(g.y-y-32)<27)){
      labels.push({x,y})
      const name=document.createElement('span')
      name.className='rock-guide-label'
      name.textContent=first.title
      button.append(name)
    }
    button.onclick=e=>{e.stopPropagation();choose(entries)}
    return new Marker({element:button}).setLngLat([first.lon,first.lat]).addTo(map)
  })
}

const pageResponse=z.object({
  total:z.number().int().nonnegative(),
  items:z.array(z.object({id:z.string(), title:z.string(), grades:z.array(z.string()).optional()})).max(8)
})

function Entries({ctx,location}:{ctx:Context;location:Pin}){
  const {request,t,navigate}=ctx
  const [page,setPage]=useState<z.infer<typeof pageResponse>>()
  const [failed,fail]=useState(false)
  const filter='@pin/'+location.id
  useEffect(()=>{
    const abort=new AbortController()
    const params=new URLSearchParams({stage:'sources',q:filter,limit:'8',offset:'0'})
    void request<unknown>('/ingest/v1/items?'+params,{cache:'no-store',signal:abort.signal})
      .then(data=>{if(!abort.signal.aborted)setPage(pageResponse.parse(data))})
      .catch(()=>{if(!abort.signal.aborted)fail(true)})
    return ()=>abort.abort()
  },[filter,request])
  const open=(item:string|null)=>navigate('ingest',{stage:'drafts',filter,item,offset:null})
  return <>
    {failed?<small>{t('Preview unavailable','Pré-visualização indisponível')}</small>:
      !page?<small>{t('Loading…','A carregar…')}</small>:page.items.map(row=>
        <button key={row.id} type="button" className="rock-guide-entry" onClick={()=>open(row.id)}>
          <span>{row.title}</span><strong>{row.grades?.join(' · ')}</strong>
        </button>)}
    <Button variant="tonal" onClick={()=>open(null)}>
      {t('Open entries','Abrir registos')} · {page?.total??location.count}</Button>
  </>
}

function GuideCard({ctx,location,kind,expanded}:{ctx:Context;location:Pin;kind:string;expanded:boolean}){
  const [open,show]=useState(expanded)
  const p=location
  return <article>
    <button className="rock-guide-entry" type="button" aria-expanded={open} onClick={()=>show(!open)}>
      <strong>{p.title}</strong>
      <span>{p.count}{open?<ChevronUp/>:<ChevronDown/>}</span>
    </button>
    {p.source!==p.title&&<span>{p.source}</span>}
    <span>{kind} · {p.cite}</span>
    {open&&<Entries ctx={ctx} location={p}/>}
  </article>
}

function Guides({ctx,map,close}:{ctx:Context;map:LibreMap;close:()=>void}){
  const {request,t}=ctx
  const focus=ctx.params.get('guides')
  const [pins,setPins]=useState<Pin[]>()
  const [group,select]=useState<Pin[]>()
  const [failed,fail]=useState(false)
  const panel=useRef<HTMLElement>(null)
  useEffect(()=>{
    const abort=new AbortController()
    void request<unknown>('/ingest/v1/items?stage=sources&q=%40guide-map-v1&limit=1&offset=0',
      {cache:'no-store',signal:abort.signal}).then(data=>{
      if(abort.signal.aborted)return
      const entries=response.parse(data).guideMap.pins
      if(!entries.length)throw Error('Empty guide map')
      setPins(entries)
      // Normal visits retain the user's viewport. Only explicit guide links reframe it.
      if(focus){
        const target=focus==='1'?entries:entries.filter(p=>
          (p.source+' '+p.title).toLowerCase().includes(focus.toLowerCase()))
        if(target.length)fit(map,target)
      }
    }).catch(()=>{if(!abort.signal.aborted)fail(true)})
    return ()=>abort.abort()
  },[map,request,focus])
  useEffect(()=>{
    if(!pins)return
    let current:Marker[]=[]
    function draw(){
      current.forEach(m=>m.remove())
      current=markers(map,pins!,select,t)
    }
    draw()
    map.on('moveend',draw)
    return ()=>{map.off('moveend',draw);current.forEach(m=>m.remove())}
  },[map,pins,t])
  useEffect(()=>{
    if(group&&panel.current){panel.current.scrollTop=0;panel.current.focus({preventScroll:true})}
  },[group])
  const kinds={
    rock:t('Rock GPS','GPS da rocha'), crag:t('Crag GPS','GPS da falésia'),
    parking:t('Parking','Estacionamento'), overview:t('Area overview','Vista da zona'),
    sector:t('Sector view','Vista do setor')
  }
  if(pins&&!group)return null
  return <section ref={panel} tabIndex={-1} aria-label={t('Private guides','Guias privados')}
    className="rock-guide-list" onKeyDown={e=>{if(e.key==='Escape'){e.stopPropagation();group?select(undefined):close()}}}>
    <header><strong>{failed?t('Guides unavailable','Guias indisponíveis'):group?
      t('Private guides','Guias privados'):t('Loading guides…','A carregar guias…')}</strong>
      {group&&group.length>1&&<Button aria-label={t('Zoom to group','Ampliar grupo')} icon={<ZoomIn/>}
        onClick={()=>{fit(map,group);select(undefined)}}/>}
      <Button aria-label={t('Close','Fechar')} icon={<X/>} onClick={()=>group?select(undefined):close()}/>
    </header>
    {group&&<small>{t('Markers locate guide references. Individual climbs may be elsewhere.',
      'Os pontos indicam referências dos guias. As vias podem ficar noutro local.')}</small>}
    {group?.map(p=><GuideCard key={p.id} ctx={ctx} location={p} kind={kinds[p.kind]} expanded={group.length===1}/>)}
  </section>
}

export function ExplorerMap(props:ComponentProps<typeof Catalog>){
  const ctx=useContext(GuideContext)
  const [map,ready]=useState<LibreMap>()
  const {onReady}=props
  const attach=useCallback((m:LibreMap)=>{ready(m);onReady?.(m)},[onReady])
  if(!ctx || props.offline || !props.active)return <Catalog {...props} onReady={attach}/>
  const enabled=ctx.params.get('guides')!=='0'
  const toggle=()=>ctx.navigate('explore',{guides:enabled?'0':null,view:'map'},true)
  const title=ctx.t('Guide locations','Locais dos guias')
  return <>
    <Catalog {...props} onReady={attach} toolbarExtension={<>{props.toolbarExtension}
      <Button aria-label={title} title={title} icon={<BookOpen size={18}/>} aria-pressed={enabled}
        variant={enabled?'tonal':'text'} onClick={toggle}/>
    </>}/>
    {enabled&&map&&<Guides ctx={ctx} map={map} close={toggle}/>}
  </>
}
