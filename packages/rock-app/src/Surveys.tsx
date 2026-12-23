import {useEffect,useRef,useState} from 'react'
import {AdwaitaPreferencesGroup as Group,Button,Input,TextArea} from '@topomare/ui'
import {LocateFixed,Plus,Download,Camera} from 'lucide-react'
import type {Context} from './contract'
import {useDeviceList,deviceVault,readValue,writeValue} from './device'

type Fix={longitude:number;latitude:number;accuracy:number;at:number}
type Observation={id:string;kind:string;note:string;point?:Fix;photo?:boolean}
type Survey={id:string;name:string;started:number;finished?:number;points:Fix[];observations:Observation[]}
const fix=({coords,timestamp}:GeolocationPosition):Fix=>({longitude:coords.longitude,latitude:coords.latitude,accuracy:coords.accuracy,at:timestamp})
function exportSurvey(survey:Survey){
  const coordinates=(p:Fix)=>[p.longitude,p.latitude]
  const line=survey.points.length<2?[]:[{type:'Feature',properties:{name:survey.name},geometry:{type:'LineString',coordinates:survey.points.map(coordinates)}}]
  const marks=survey.observations.map(({point,...properties})=>({type:'Feature',properties,geometry:point?{type:'Point',coordinates:coordinates(point)}:null}))
  const link=document.createElement('a')
  link.download=survey.name+'.geojson'
  link.href=URL.createObjectURL(new Blob([JSON.stringify({type:'FeatureCollection',features:[...line,...marks]})],{type:'application/geo+json'}))
  link.click()
  setTimeout(()=>URL.revokeObjectURL(link.href),10000)
}

function FieldPhoto({owner,id}:{owner:string;id:string}){
  const [url,set]=useState<string>()
  useEffect(()=>{
    let active=true
    deviceVault(owner).then(v=>readValue<string>(v,'survey-photo:'+id)).then(src=>{if(active)set(src)}).catch(()=>{})
    return ()=>{active=false}
  },[owner,id])
  return url?<img src={url} alt="" style={{maxWidth:'100%',maxHeight:280}}/>:null
}

export function Surveys({access,params,t,navigate,lang}:Context){
  const owner=access.user.id
  const {items,error,update,retry}=useDeviceList<Survey>(owner,'surveys:v1')
  const id=params.get('survey'),survey=items?.find(s=>s.id===id)
  const [point,locate]=useState<Fix>()
  const [tracking,track]=useState(false)
  const [message,setMessage]=useState('')
  const [busy,saving]=useState(false)
  const file=useRef<HTMLInputElement>(null)
  const kinds=[['note',t('Note','Nota')],['boulder',t('Boulder','Bloco')],['cliff',t('Cliff','Falésia')],['parking',t('Parking','Estacionamento')]]
  const patch=(change:(s:Survey)=>Survey)=>update(list=>list.map(s=>s.id===id&&!s.finished?change(s):s))
  useEffect(()=>{
    if(!tracking||!id)return
    const handle=navigator.geolocation.watchPosition(position=>{
      const next=fix(position)
      locate(next)
      void patch(s=>({...s,points:[...s.points,next]})).then(ok=>{if(!ok)track(false)})
    },()=>{track(false);setMessage(t('Location unavailable','Localização indisponível'))},
    {enableHighAccuracy:true,maximumAge:5000,timeout:30000})
    return ()=>navigator.geolocation.clearWatch(handle)
  },[tracking,id,owner])
  async function add(form:HTMLFormElement){
    const data=new FormData(form),photo=file.current?.files?.[0]
    const note=String(data.get('note')).trim()
    if(!note&&!point&&!photo)return
    saving(true);setMessage('')
    const key=crypto.randomUUID()
    try{
      if(photo){
        if(!/^image\/(jpeg|png|webp)$/.test(photo.type)||photo.size>12*1024*1024)throw Error()
        const image=await new Promise<string>((resolve,reject)=>{
          const reader=new FileReader()
          reader.onload=()=>resolve(String(reader.result))
          reader.onerror=reject
          reader.readAsDataURL(photo)
        })
        await writeValue(await deviceVault(owner),'survey-photo:'+key,image)
      }
      const entry={id:key,kind:String(data.get('kind')),note,point,photo:!!photo}
      if(await patch(s=>({...s,observations:[entry,...s.observations]}))){
        form.reset();delete form.dataset.unsaved
      }
    }catch{setMessage(t('Could not save photo. Use JPEG, PNG or WebP up to 12 MB.','Não foi possível guardar a foto. Use JPEG, PNG ou WebP até 12 MB.'))}
    finally{saving(false)}
  }
  return <div className="rock-page">
    <small>{t('Private on this device. Export the track and observations as GeoJSON. Photos stay here.','Privado neste dispositivo. Exporte o percurso e as observações em GeoJSON. As fotos ficam aqui.')}</small>
    {error&&<div role="alert">{t('Device locked or storage unavailable.','Dispositivo bloqueado ou sem espaço.')} <Button onClick={retry}>{t('Retry','Tentar novamente')}</Button></div>}
    {message&&<p role="status">{message}</p>}
    {items&&!survey&&<>
      <form className="rock-stack" onInput={e=>e.currentTarget.dataset.unsaved='true'} onSubmit={async e=>{
        e.preventDefault()
        const form=e.currentTarget,name=String(new FormData(form).get('name')).trim()
        if(!name||busy)return
        const survey=crypto.randomUUID()
        saving(true)
        const ok=await update(list=>[{id:survey,name,started:Date.now(),observations:[],points:[]},...list])
        saving(false)
        if(ok){delete form.dataset.unsaved;navigate('surveys',{survey})}
      }}>
        <Input required maxLength={120} name="name" aria-label={t('Survey name','Nome do levantamento')} placeholder={t('Survey name','Nome do levantamento')}/>
        <Button type="submit" variant="primary" icon={<Plus/>} busy={busy}>{t('Start survey','Iniciar levantamento')}</Button>
      </form>
      {items.length>0&&<Group title={t('On this device','Neste dispositivo')}>{items.map(s=><div key={s.id} className="rock-row">
        <Button onClick={()=>navigate('surveys',{survey:s.id})}>{s.name}</Button>
        <small>{new Date(s.started).toLocaleDateString(lang)} · {s.finished?t('Finished','Concluído'):t('In progress','Em curso')}</small>
      </div>)}</Group>}
    </>}
    {survey&&<>
      <div className="rock-actions"><strong>{survey.name}</strong><Button icon={<Download/>} onClick={()=>exportSurvey(survey)}>GeoJSON</Button></div>
      <small>{survey.points.length} {t('track points','pontos de percurso')} · {survey.observations.length} {t('observations','observações')}</small>
      {!survey.finished&&<>
        {navigator.geolocation&&<div className="rock-actions">
          <Button icon={<LocateFixed/>} onClick={()=>track(!tracking)}>{tracking?t('Stop tracking','Parar percurso'):t('Record GPS track','Gravar percurso GPS')}</Button>
          {point&&<small>{point.latitude.toFixed(5)}, {point.longitude.toFixed(5)} ±{Math.ceil(point.accuracy)} m</small>}
        </div>}
        {tracking&&<small>{t('Keep Surveys open while recording.','Mantenha os levantamentos abertos durante a gravação.')}</small>}
        <form className="rock-stack" onInput={e=>e.currentTarget.dataset.unsaved='true'} onSubmit={e=>{e.preventDefault();void add(e.currentTarget)}}>
          <select name="kind" aria-label={t('Observation','Observação')}>{kinds.map(([key,label])=><option key={key} value={key}>{label}</option>)}</select>
          <TextArea name="note" maxLength={5000} aria-label={t('Notes','Notas')} placeholder={t('Notes','Notas')}/>
          <label><Camera size={18}/> <input ref={file} type="file" accept="image/jpeg,image/png,image/webp" capture="environment"/></label>
          <Button type="submit" variant="primary" busy={busy}>{t('Save observation','Guardar observação')}</Button>
        </form>
        <Button disabled={busy} onClick={()=>{
          if(document.querySelector('.rock-page [data-unsaved=true]')&&!confirm(t('Discard unsaved observation?','Descartar observação por guardar?')))return
          track(false);void patch(s=>({...s,finished:Date.now()}))
        }}>{t('Finish survey','Concluir levantamento')}</Button>
      </>}
      {survey.observations.map(o=><div key={o.id} className="rock-stack">
        <strong>{kinds.find(([kind])=>kind===o.kind)?.[1]}</strong><p>{o.note}</p>
        {o.point&&<small>{o.point.latitude.toFixed(5)}, {o.point.longitude.toFixed(5)}</small>}
        {o.photo&&<FieldPhoto owner={owner} id={o.id}/>}
      </div>)}
    </>}
  </div>
}
