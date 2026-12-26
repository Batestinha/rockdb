// Earlier surveys, in Storage. Surveys are retired; what was recorded stays private on the device it was made on.
// Here it can be read, taken out as files, and brought back from an export. Nothing is uploaded from here.
import {useEffect,useRef,useState} from 'react'
import {AdwaitaPreferencesGroup as Group,Button} from '@topomare/ui'
import {ArrowLeft,Download,Upload} from 'lucide-react'
import type {Context} from './contract'
import {deviceVault,readValue,useDeviceList,writeValue} from './device'
import {SURVEYS_KEY,mergeSurveys,photoKey,readSurveyExport,surveyExportParts,surveyGeoJson,surveyGpx,type Survey} from './surveys'

function download(name:string,parts:BlobPart[],type:string){
  const link=document.createElement('a')
  link.download=name
  link.href=URL.createObjectURL(new Blob(parts,{type}))
  link.click()
  setTimeout(()=>URL.revokeObjectURL(link.href),10000)
}
const fileName=(name:string)=>name.replace(/[\\/:*?"<>|\u0000-\u001f]+/gu,' ').trim().slice(0,80)||'survey'

function Photo({owner,id}:{owner:string;id:string}){
  const [url,set]=useState<string>()
  useEffect(()=>{
    let active=true
    deviceVault(owner).then(v=>readValue<string>(v,photoKey(id))).then(src=>{if(active)set(src)}).catch(()=>{})
    return ()=>{active=false}
  },[owner,id])
  return url?<img src={url} alt="" style={{maxWidth:'100%',maxHeight:280}}/>:null
}

export function EarlierSurveys({access,params,t,lang,navigate}:Context){
  const owner=access.user.id
  const {items,error,update,retry}=useDeviceList<Survey>(owner,SURVEYS_KEY)
  const [busy,work]=useState(false)
  const [message,say]=useState('')
  const file=useRef<HTMLInputElement>(null)
  const open=items?.find(survey=>survey.id===params.get('survey'))
  // Someone who never recorded a survey, and could not have, sees nothing of this.
  if(!error&&!items?.length&&!access.development)return null
  const kinds:Record<string,string>={note:t('Note','Nota'),boulder:t('Boulder','Bloco'),cliff:t('Cliff','Falésia'),parking:t('Parking','Estacionamento')}
  async function exportAll(){
    if(!items?.length||busy)return
    work(true);say('')
    try{
      const vault=await deviceVault(owner),photos=new Map<string,string>()
      for(const survey of items)for(const observation of survey.observations)if(observation.photo){
        const image=await readValue<string>(vault,photoKey(observation.id))
        if(image)photos.set(observation.id,image)
      }
      const at=new Date()
      download('rockdb-surveys-'+at.toISOString().slice(0,10)+'.json',surveyExportParts(items,photos,at.toISOString()),'application/json')
      say(t('Exported to a file on this device. Keep it somewhere safe: it holds your notes, positions and photographs unencrypted.',
        'Exportado para um ficheiro neste dispositivo. Guarde-o em local seguro: contém as suas notas, posições e fotografias sem encriptação.'))
    }catch{say(t('Could not export. Unlock the device storage and try again.','Não foi possível exportar. Desbloqueie o armazenamento do dispositivo e tente novamente.'))}
    finally{work(false)}
  }
  async function recover(chosen:File){
    if(busy)return
    work(true);say('')
    try{
      // 5,000 photographs of 12 MB would not fit a browser anyway; a file beyond 1 GB is not read.
      if(chosen.size>1_073_741_824)throw Error('not-an-export')
      const recovered=readSurveyExport(await chosen.text()),vault=await deviceVault(owner)
      const added=mergeSurveys(await readValue<Survey[]>(vault,SURVEYS_KEY)??[],recovered.surveys).added
      // Photographs first: a survey is listed only once everything it names is on the device.
      for(const survey of added)for(const observation of survey.observations){
        const image=observation.photo?recovered.photos.get(observation.id):undefined
        if(image)await writeValue(vault,photoKey(observation.id),image)
      }
      let kept=0
      const ok=await update(list=>{const merged=mergeSurveys(list,recovered.surveys);kept=merged.kept;return merged.surveys})
      if(!ok)throw Error('storage')
      say(t(`${recovered.surveys.length-kept} recovered onto this device. ${kept} were already here and were left as they are.`,
        `${recovered.surveys.length-kept} recuperados para este dispositivo. ${kept} já cá estavam e ficaram como estão.`))
    }catch(error){
      say(error instanceof Error&&error.message==='not-an-export'?t('That file is not a survey export.','Esse ficheiro não é uma exportação de levantamentos.')
        :t('Could not recover. Unlock the device storage and check its free space.','Não foi possível recuperar. Desbloqueie o armazenamento do dispositivo e verifique o espaço livre.'))
    }finally{work(false);if(file.current)file.current.value=''}
  }
  const counts=(survey:Survey)=>[new Date(survey.started).toLocaleDateString(lang),
    survey.points.length+' '+t('track points','pontos de percurso'),survey.observations.length+' '+t('observations','observações'),
    ...(survey.observations.some(o=>o.photo)?[survey.observations.filter(o=>o.photo).length+' '+t('photographs','fotografias')]:[])].join(' · ')
  return <Group title={t('Earlier surveys','Levantamentos anteriores')}
    description={t('Recorded before surveys were retired. They are private on this device and are never sent anywhere. New observations and photographs are recorded directly on a place or on the map.',
      'Registados antes de os levantamentos serem descontinuados. São privados neste dispositivo e nunca são enviados. As novas observações e fotografias registam-se diretamente num local ou no mapa.')}>
    <div className="rock-form" data-earlier-surveys={items?.length??''}>
      {error&&<div role="alert">{t('Device locked or storage unavailable.','Dispositivo bloqueado ou sem espaço.')} <Button onClick={retry}>{t('Retry','Tentar novamente')}</Button></div>}
      {message&&<p role="status">{message}</p>}
      {open?<div className="rock-stack" data-survey={open.id}>
        <div className="rock-actions"><Button icon={<ArrowLeft/>} onClick={()=>navigate('offline',{survey:null})}>{t('All surveys','Todos os levantamentos')}</Button></div>
        <strong>{open.name}</strong><small>{counts(open)}</small>
        <div className="rock-actions">
          <Button icon={<Download/>} onClick={()=>download(fileName(open.name)+'.geojson',[JSON.stringify(surveyGeoJson(open))],'application/geo+json')}>GeoJSON</Button>
          {open.points.length>1&&<Button icon={<Download/>} onClick={()=>download(fileName(open.name)+'.gpx',[surveyGpx(open)],'application/gpx+xml')}>{t('Track as GPX','Percurso em GPX')}</Button>}
        </div>
        {open.points.length>1&&<small>{t('The path tool in Explore imports the GPX, to draw an approach from the part of the track you choose.',
          'A ferramenta de caminhos em Explorar importa o GPX, para desenhar um acesso a partir da parte do percurso que escolher.')}</small>}
        {open.observations.map(o=><div key={o.id} className="rock-stack" data-observation={o.id}>
          <strong>{kinds[o.kind]??o.kind}</strong>{o.note&&<p>{o.note}</p>}
          {o.point&&<small>{o.point.latitude.toFixed(5)}, {o.point.longitude.toFixed(5)}</small>}
          {o.photo&&<Photo owner={owner} id={o.id}/>}
        </div>)}
      </div>:<>
        {items?.map(survey=><div key={survey.id} className="rock-row">
          <Button variant="text" onClick={()=>navigate('offline',{survey:survey.id})}>{survey.name}</Button>
          <small>{counts(survey)}</small>
        </div>)}
        {items&&!items.length&&<small>{t('No surveys on this device.','Sem levantamentos neste dispositivo.')}</small>}
        <div className="rock-actions">
          {!!items?.length&&<Button icon={<Download/>} busy={busy} onClick={()=>void exportAll()}>{t('Export all with photographs','Exportar tudo com fotografias')}</Button>}
          <Button icon={<Upload/>} disabled={busy||!items} onClick={()=>file.current?.click()}>{t('Recover from an export file','Recuperar de um ficheiro de exportação')}</Button>
          <input ref={file} type="file" accept="application/json,.json" hidden aria-label={t('Survey export file','Ficheiro de exportação de levantamentos')}
            onChange={event=>{const chosen=event.target.files?.[0];if(chosen)void recover(chosen)}}/>
        </div>
      </>}
    </div>
  </Group>
}
