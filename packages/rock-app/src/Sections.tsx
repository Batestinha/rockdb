import {AdwaitaNavigation, AdwaitaPreferencesGroup, Button, type WorkspaceDestination} from '@topomare/ui'
import {BookOpen, Footprints, Map, NotebookPen, ShieldCheck, FolderSearch, Files, Layers, History} from 'lucide-react'
import type {Context,Page} from './contract'
import {allowed,routeTo,workspace} from './navigation'

type Link = [Page,string,string,Record<string,string|null>?]
export function Sections(ctx:Context){
  const {t,page,access,params,navigate}=ctx
  const root=workspace(page,access)
  const links: Link[] = root==='library' ? [
    ['library','Saved','Guardados'],['collections','Collections','Coleções'],['guidebooks','Guides','Guias']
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

export function Review({access,params,navigate,t}:Context){
  const queue=params.get('queue')
  const sources=queue==='history' ? [['history','Revision history','Histórico de revisões',History]] as const
    :queue==='active' ? [['reconstruction','Reconstruction','Reconstrução',Layers],['sources','Original sources','Fontes originais',Files]] as const
    : [['drafts','Check extracted climbs','Verificar escaladas extraídas',NotebookPen],
       ['reconciliation','Compare readings','Comparar leituras',FolderSearch],
       ['publication','Publication decisions','Decisões de publicação',ShieldCheck]] as const
  const maps=access.actions.some(a=>['rockdev.osm.review','rockdev.osm.publish'].includes(a))
  return <div className="rock-page">
    {access.ingest?.view && <AdwaitaPreferencesGroup title={t('Guide sources','Fontes dos guias')}>
      {sources.map(([stage,en,pt,Icon])=><div key={stage} className="rock-row"><Button variant="text" icon={<Icon/>}
        onClick={()=>navigate('ingest',{stage})}>{t(en,pt)}</Button></div>)}
    </AdwaitaPreferencesGroup>}
    {maps && <AdwaitaPreferencesGroup title="OpenStreetMap">
      <div className="rock-row"><Button icon={<Map/>} onClick={()=>navigate('osm')}>{t('Map contributions','Contribuições para o mapa')}</Button></div>
    </AdwaitaPreferencesGroup>}
  </div>
}

export function ProjectTools({navigate,t,params,access,page}:Context){
  const id=params.get('selected')
  return <div className="rock-actions rock-project-tools">
    {id && page==='work' && <Button icon={<BookOpen/>} onClick={()=>navigate('explore')}>{t('Overview','Resumo')}</Button>}
    {id && page==='work' && allowed('edit',access) && <Button icon={<NotebookPen/>} onClick={()=>navigate('edit')}>{t('Edit place','Editar local')}</Button>}
    {page==='work' && <Button icon={<Footprints/>} onClick={()=>navigate('paths')}>{t('Access and trails','Acessos e trilhos')}</Button>}
    <Button icon={<Map/>} onClick={()=>navigate('osm')}>OpenStreetMap</Button>
  </div>
}
