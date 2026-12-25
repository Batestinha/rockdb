import {useEffect,useState} from 'react'
import type {Page as EvidencePage,Stage} from '../reader/contracts'
import {AdwaitaNavigation, AdwaitaPreferencesGroup, Button, type WorkspaceDestination} from '@topomare/ui'
import {Map, NotebookPen, ShieldCheck, FolderSearch, Files, Layers, History} from 'lucide-react'
import type {Context,Page} from './contract'
import {canReviewMaps,routeTo,workspace, legacyFieldwork} from './navigation'

type Link = [Page,string,string,Record<string,string|null>?]
export function Sections(ctx:Context){
  const {t,page,access,params,navigate}=ctx
  const root=workspace(page,access)
  const links: Link[] = root==='library' ? [
    ['library','Saved','Guardados'],['collections','Collections','Coleções'],['guidebooks','Guides','Guias'],['topos','Topos','Croquis']
  ] : root==='logbook' && page!=='log' ? [
    ['logbook','History','Histórico'],['projects','Projects','Projetos'],['statistics','Statistics','Estatísticas']
  ] : page==='review' ? [
    ['review','Needs review','A rever',{queue:null}],['review','In progress','Em curso',{queue:'active'}],['review','History','Histórico',{queue:'history'}]
  ] : ['work','discovery','surveys'].includes(page) ? [
    ['work','Projects','Projetos'],['discovery','Discovery','Descoberta'],['surveys','Surveys','Levantamentos']
  ] : []
  if(!links.length)return null
  const destinations=links.map(([target,en,pt,change]):WorkspaceDestination=>({
    label:t(en,pt),id:en,href:'?'+routeTo(ctx,access,target,change).params,
    active:target===page && (!change || change.queue===params.get('queue')),
    onClick:event=>{event.preventDefault();navigate(target,change)}
  }))
  return <div className="rock-sections"><AdwaitaNavigation label={t('Views','Vistas')} variant="inline" destinations={destinations}/></div>
}

function Evidence({ctx,stage}:{ctx:Context;stage:Stage}){
  const {request,t,navigate,lang}=ctx
  const [page,set]=useState<EvidencePage>()
  const [failed,fail]=useState(false)
  useEffect(()=>{
    const controller=new AbortController()
    const {signal}=controller
    void request<EvidencePage>('/ingest/v1/items?stage='+stage+'&q=&offset=0&limit=3',{signal}).then(result=>{
      if(!signal.aborted)set(result)
    },()=>{if(!signal.aborted)fail(true)})
    return ()=>controller.abort()
  },[request,stage])
  if(failed)return <small>{t('Preview unavailable. Open the list to retry.','Pré-visualização indisponível. Abra a lista para tentar de novo.')}</small>
  if(!page)return <small role="status">{t('Loading…','A carregar…')}</small>
  if(!page.total)return <small>{t('No entries','Sem registos')}</small>
  return <AdwaitaPreferencesGroup title={page.total.toLocaleString(lang)+t(' entries',' registos')}>
    {page.items.map(item=><div key={item.id} className="rock-row">
      <div><Button variant="text" onClick={()=>navigate('ingest',{stage,item:item.id})}>{item.title}</Button>
        <p>{item.subtitle}</p></div><small>{item.status}</small>
    </div>)}
  </AdwaitaPreferencesGroup>
}

export function Review(ctx:Context){
  const {access,params,navigate,t}=ctx
  const queue=params.get('queue')
  const sources=queue==='history' ? [['history','Revision history','Histórico de revisões',History]] as const
    :queue==='active' ? [['reconstruction','Reconstruction','Reconstrução',Layers],['sources','Original sources','Fontes originais',Files]] as const
    : [['drafts','Check extracted climbs','Verificar escaladas extraídas',NotebookPen],
       ['reconciliation','Compare readings','Comparar leituras',FolderSearch],
       ['publication','Publication decisions','Decisões de publicação',ShieldCheck]] as const
  const maps=canReviewMaps(access)
  return <div className="rock-page">
    {access.ingest?.view && <AdwaitaPreferencesGroup title={t('Guide sources','Fontes dos guias')}>
      {sources.map(([stage,en,pt,Icon])=><div key={stage} className="rock-row"><Button variant="text" icon={<Icon/>}
        onClick={()=>navigate('ingest',{stage})}>{t(en,pt)}</Button></div>)}
    </AdwaitaPreferencesGroup>}
    {access.ingest?.view&&<Evidence key={sources[0][0]} ctx={ctx} stage={sources[0][0]}/>}
    {maps && <AdwaitaPreferencesGroup title="OpenStreetMap">
      <div className="rock-row"><Button icon={<Map/>} onClick={()=>navigate('osm')}>{t('Map contributions','Contribuições para o mapa')}</Button></div>
    </AdwaitaPreferencesGroup>}
  </div>
}

export function ProjectTools({navigate,t}:Context){
  return <div className="rock-actions rock-project-tools">
    {legacyFieldwork&&<Button onClick={()=>navigate('work',{section:'overview'})}>{t('Projects','Projetos')}</Button>}
    <Button icon={<Map/>} onClick={()=>navigate('osm')}>OpenStreetMap</Button>
  </div>
}
