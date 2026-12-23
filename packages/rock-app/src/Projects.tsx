import {useState} from 'react'
import {AdwaitaPreferencesGroup as Group, Button, AdwaitaStatusPage} from '@topomare/ui'
import {ArrowLeft, Plus, Search, Pencil, Camera, Footprints, Map, Mountain, BookOpen, Check} from 'lucide-react'
import type {Context} from './contract'
import {allowed} from './navigation'
import {offlineUser} from './offline'
// These are the existing pinned RockDev feature components in the assembled app.
import {Read,Row,Browse,kindName} from '../development/common'
import {RecordLoader} from '../development/editor'
import Fieldwork from '../development/fieldwork'
import '../development/development.css'

type Recent={
  id:string;title:string;detail:string;status:string;updatedAt:string
  resume:{place:string|null;photo:string|null;problem:string|null;candidate:string|null;panel:string|null}
}

function Activity({ctx}:{ctx:Context}){
  const {t,navigate,lang,access}=ctx
  function open({place,photo,problem,candidate,panel}:Recent['resume']){
    if(panel==='paths'||panel==='osm'||panel==='offline')return navigate(panel)
    if(candidate||panel==='discovery')return navigate('discovery',{candidate})
    if(place&&photo&&allowed('draw',access))return navigate('draw',{selected:place,photo,problem})
    if(place||problem)navigate('work',{selected:problem??place,section:'overview'})
    else navigate('work',{section:'places',selected:null})
  }
  return <Read<{items:Recent[];limited:boolean}> ctx={ctx} path="/v1/rockdev/work-feed">
    {({items,limited})=><>
      {!items.length&&<AdwaitaStatusPage icon={<Check/>} title={t('No recent work','Sem trabalho recente')}
        description={t('Choose a place to start a project.','Escolha um local para iniciar um projeto.')}/>}
      {['NEEDS_ATTENTION','RUNNING','RECENT'].map(status=>{
        const rows=items.filter(item=>item.status===status)
        return rows.length?<Group key={status} title={kindName(status,t)}>{rows.map(item=>
          <Row key={item.id} title={item.title} subtitle={item.detail}
            end={<small>{new Date(item.updatedAt).toLocaleDateString(lang)}</small>} open={()=>open(item.resume)}/>
        )}</Group>:null
      })}
      {limited&&<small>{t('Showing the latest entries','A mostrar os registos mais recentes')}</small>}
    </>}
  </Read>
}

export default function Projects(ctx:Context){
  const {t,navigate,params,access}=ctx
  const id=params.get('selected')
  const section=params.get('section')??(id?'photos':'recent')
  const offline=!!offlineUser()
  const [kind,pick]=useState('')
  if(!access.development)return null
  return <div className="rd">
    <div className="rd-actions">
      {(id||section!=='recent')&&<Button icon={<ArrowLeft/>} onClick={()=>navigate('work',{selected:null,section:null})}>{t('Recent','Recentes')}</Button>}
      {!offline&&section!=='places'&&<Button icon={<Search/>} onClick={()=>navigate('work',{section:'places',selected:null})}>{t('Choose a place','Escolher local')}</Button>}
      {allowed('add',access)&&<Button variant="primary" icon={<Plus/>} onClick={()=>navigate('add',{selected:id})}>{t('Add','Adicionar')}</Button>}
      {id&&allowed('edit',access)&&<Button icon={<Pencil/>} onClick={()=>navigate('edit')}>{t('Edit','Editar')}</Button>}
    </div>
    {id&&<div className="rd-actions">
      <Button icon={<BookOpen/>} aria-pressed={section==='overview'} onClick={()=>navigate('work',{section:'overview'})}>{t('Overview','Resumo')}</Button>
      {!offline&&<Button icon={<Camera/>} aria-pressed={section==='photos'} onClick={()=>navigate('work',{section:'photos'})}>{t('Photos and topos','Fotos e croquis')}</Button>}
      <Button icon={<Mountain/>} onClick={()=>navigate('explore',{within:id,selected:null,view:'list',offset:null})}>{t('Climbs','Escaladas')}</Button>
    </div>}
    {section==='places'&&!offline?<><div className="rd-actions">
      {['','SECTOR','BOULDER','CLIFF','ROUTE'].map(key=><Button key={key} aria-pressed={kind===key} onClick={()=>pick(key)}>{key?kindName(key,t):t('All','Todos')}</Button>)}
    </div>
      <Browse key={kind} ctx={ctx} title={t('Development projects','Projetos de desenvolvimento')} kinds={kind?[kind]:[]}
        pick={node=>navigate('work',{selected:node.problemId??node.placeId,section:'overview'})}/>
    </>:id?section==='photos'&&!offline?<Fieldwork key={id} {...ctx}/>:<RecordLoader id={id} ctx={ctx}>{record=>
      <Group title={record.name}>
        <Row title={kindName(record.kind,t)} subtitle={record.stage&&kindName(record.stage,t)}/>
        {record.description&&<p className="rd-pad">{record.description}</p>}
        <div className="rd-actions rd-pad">
          <Button onClick={()=>navigate('explore',{view:'map'})}>{t('Show on map','Mostrar no mapa')}</Button>
          <Button onClick={()=>navigate('offline')}>{t('Keep for fieldwork','Guardar para trabalho de campo')}</Button>
        </div>
      </Group>
    }</RecordLoader>:offline?<Button onClick={()=>navigate('offline')}>{t('Saved places','Locais guardados')}</Button>:<Activity ctx={ctx}/>}
    {!offline&&<Group title={t('Access','Acessos')}>
      <Row icon={<Footprints/>} title={t('Approach trails','Trilhos de acesso')} open={()=>navigate('paths')}/>
      <Row icon={<Map/>} title="OpenStreetMap" open={()=>navigate('osm')}/>
    </Group>}
  </div>
}
