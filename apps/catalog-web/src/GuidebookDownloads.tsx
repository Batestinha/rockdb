import {useEffect,useState} from 'react';
import {Alert,Button,List,Popconfirm,Progress,Select,Space,Typography} from 'antd';
import type {CollectionEdition,GuidebookJob,GuidebookMapStyle} from '@topomare/rockdb-contracts';
import {catalogRequest} from './catalog-request.js';
import {getPreferences} from './workspace-preferences.js';
import {t} from './i18n.js';
export function GuidebookDownloads({edition}:{edition:CollectionEdition}){
 const [format,setFormat]=useState<'A4'|'A5'|'BOTH'>('A5'),[mapStyle,setMapStyle]=useState<GuidebookMapStyle>('VECTOR'),[jobs,setJobs]=useState<GuidebookJob[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const reload=async()=>setJobs(await catalogRequest(`/v1/collection-editions/${edition.id}/guidebooks`) as GuidebookJob[]);
 useEffect(()=>{let active=true;const read=()=>reload().catch(e=>{if(active)setError(e.message);});void read();const timer=setInterval(()=>void read(),4000);return()=>{active=false;clearInterval(timer);};},[edition.id]);
 const action=async(path:string,method:string,body?:unknown)=>{setBusy(true);setError('');try{await catalogRequest(path,{method,...(body?{headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{})});await reload();}catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}};
 return <Space direction="vertical" style={{width:'100%'}}><Typography.Title level={5}>{t('Printable guidebook')}</Typography.Title><Typography.Paragraph>{t('Portrait field guide with verified topos, maps, access details and indexes. A4 and A5 use the same frozen edition.')}</Typography.Paragraph>
  {error?<Alert type="error" message={error}/>:null}<Space wrap><Select aria-label={t('Paper size')} value={format} onChange={setFormat} options={[{value:'A5',label:'A5'},{value:'A4',label:'A4'},{value:'BOTH',label:t('A5 and A4')}]}/><Select aria-label={t('Map style')} value={mapStyle} onChange={setMapStyle} options={[{value:'VECTOR',label:t('Vector maps')},{value:'IMAGERY',label:t('Orthophoto maps')}]}/><Button loading={busy} onClick={()=>void action(`/v1/collection-editions/${edition.id}/guidebooks`,'POST',{format,mapStyle,language:getPreferences().language})}>{t('Generate PDF')}</Button></Space>
  <List dataSource={jobs} renderItem={job=><List.Item><Space direction="vertical" style={{width:'100%'}}><Typography.Text>{job.format} · {t(job.mapStyle==='IMAGERY'?'Orthophoto maps':'Vector maps')} · {new Date(job.createdAt).toLocaleString()} · {t(job.state)}</Typography.Text>
   {['QUEUED','BUILDING'].includes(job.state)?<><Progress percent={job.progress}/><Button onClick={()=>void action(`/v1/guidebooks/${job.id}/cancel`,'POST')}>{t('Cancel PDF')}</Button></>:null}
   {job.error?<Alert type="warning" message={job.error}/>:null}
   {job.state==='READY'?<Space wrap>{(job.format==='BOTH'?['A5','A4']:[job.format]).map(f=><Button key={f} href={`/api/v1/guidebooks/${job.id}/files/${f}`} download>{t('Download PDF')} · {f}</Button>)}</Space>:null}
   <Popconfirm title={t('Delete this guidebook edition?')} onConfirm={()=>action(`/v1/guidebooks/${job.id}`,'DELETE')}><Button size="small" danger>{t('Delete PDF')}</Button></Popconfirm>
  </Space></List.Item>}/>
 </Space>;
}
