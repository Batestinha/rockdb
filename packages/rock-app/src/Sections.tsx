import {AdwaitaNavigation, AdwaitaPreferencesGroup, Button, type WorkspaceDestination} from '@topomare/ui'
import {Map, Files} from 'lucide-react'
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

export function Review(ctx:Context){
  const {access,navigate,t}=ctx
  const maps=canReviewMaps(access)
  return <div className="rock-page">
    {access.ingest?.view && <AdwaitaPreferencesGroup title="Rockingest">
      <div className="rock-row"><Button variant="text" icon={<Files/>}
        onClick={()=>navigate('ingest')}>{t('Ingest','Ingestão')}</Button></div>
      {access.ingest.configure && <div className="rock-row"><Button variant="text" onClick={()=>navigate('ai-routing')}>{t('AI Routing','Encaminhamento de IA')}</Button></div>}
    </AdwaitaPreferencesGroup>}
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
