import {useEffect,useState} from 'react';
import {Alert,Button,Drawer,List,Space,Tag,Typography,message} from 'antd';
import {Eye,EyeOff,RefreshCw} from 'lucide-react';
import {t} from './i18n.js';
import {logbookApi,logbookErrorMessage,videoPosterUrl,videoStreamUrl,type CurationQueue} from './logbook-api.js';
import {CatalogRequestError} from './catalog-request.js';
import {formatDay,useReasonPrompt} from './LogbookCommon.js';

/** Curator status is presentation only: the queue answers 403 to everyone else. */
export function useCuratorAccess(offline:boolean){
  const [curator,setCurator]=useState(false);
  useEffect(()=>{if(offline){setCurator(false);return;}const controller=new AbortController();
    logbookApi.curation(controller.signal).then(()=>{if(!controller.signal.aborted)setCurator(true);})
      .catch(e=>{if(!controller.signal.aborted&&e instanceof CatalogRequestError&&[401,403].includes(e.status))setCurator(false);});
    return ()=>controller.abort();},[offline]);
  return curator;
}

export function Curation({open,onClose,onSelect}:{open:boolean;onClose:()=>void;onSelect:(climbId:string)=>void}){
  const [queue,setQueue]=useState<CurationQueue|null>(null),[error,setError]=useState(''),[tick,setTick]=useState(0);
  const {ask,modal}=useReasonPrompt();
  useEffect(()=>{if(!open)return;const controller=new AbortController();setError('');
    logbookApi.curation(controller.signal).then(q=>{if(!controller.signal.aborted)setQueue(q);}).catch(e=>{if(!controller.signal.aborted)setError(logbookErrorMessage(e));});
    return ()=>controller.abort();},[open,tick]);
  const openClimb=(id:string|null)=>{if(!id)return;onSelect(id);onClose();};
  const moderate=async(videoId:string,hidden:boolean)=>{
    const reason=await ask(hidden?t('Hide video'):t('Dismiss reports'),hidden?t('Hide video'):t('Dismiss reports'),hidden);if(!reason)return;
    try{await logbookApi.moderateVideo(videoId,hidden,reason);void message.success(t('Video moderation saved.'));setTick(n=>n+1);}catch(e){void message.error(logbookErrorMessage(e));}
  };
  return <Drawer title={t('Curation queue')} open={open} onClose={onClose} width={560} extra={<Button icon={<RefreshCw size={16}/>} aria-label={t('Refresh')} onClick={()=>setTick(n=>n+1)}/>}>
    {error?<Alert type="warning" message={error}/>:null}
    {queue?<Space direction="vertical" style={{width:'100%'}} size="large">
      <section aria-label={t('Reported videos')}><Typography.Title level={5}>{t('Reported videos')} ({queue.reports.length})</Typography.Title>
        <List dataSource={queue.reports} locale={{emptyText:t('No open reports.')}} renderItem={r=><List.Item key={r.videoId}>
          <Space direction="vertical" style={{width:'100%'}}>
            <Space wrap><Button type="link" style={{padding:0}} onClick={()=>openClimb(r.climbId)}>{r.climbName??t('Unknown climb')}</Button>
              <Tag color="red">{r.reports===1?t('1 report'):t('{count} reports',{count:r.reports})}</Tag>{r.firstAt?<Typography.Text type="secondary">{formatDay(r.firstAt)}</Typography.Text>:null}</Space>
            <video controls preload="metadata" playsInline poster={videoPosterUrl(r.videoId)} src={videoStreamUrl(r.videoId)} style={{width:'100%',maxHeight:240,background:'#000',borderRadius:6}} aria-label={`${t('Reported video')} · ${r.climbName??''}`}/>
            <ul style={{margin:0,paddingLeft:18}}>{r.reasons.map((reason,i)=><li key={i}>{reason}</li>)}</ul>
            <Space wrap><Button danger icon={<EyeOff size={14}/>} onClick={()=>void moderate(r.videoId,true)}>{t('Hide video')}</Button>
              <Button icon={<Eye size={14}/>} onClick={()=>void moderate(r.videoId,false)}>{t('Dismiss reports')}</Button></Space>
          </Space></List.Item>}/></section>
      <section aria-label={t('Official beta candidates')}><Typography.Title level={5}>{t('Official beta candidates')} ({queue.officialBeta.length})</Typography.Title>
        <List dataSource={queue.officialBeta} locale={{emptyText:t('No new featurable videos.')}} renderItem={c=><List.Item key={c.climbId} actions={[<Button key="open" size="small" onClick={()=>openClimb(c.climbId)}>{t('Open problem')}</Button>]}>
          <List.Item.Meta title={c.climbName??c.climbId} description={<Space wrap size={4}>{c.path?<span>{c.path}</span>:null}
            <Tag>{c.videos===1?t('1 video'):t('{count} videos',{count:c.videos})}</Tag>{c.hasOfficial?<Tag color="gold">{t('Has official beta')}</Tag>:<Tag>{t('No official beta yet')}</Tag>}
            {c.latestAt?<span>{t('Latest {date}',{date:formatDay(c.latestAt)})}</span>:null}</Space>}/></List.Item>}/></section>
      <section aria-label={t('Grade changes')}><Typography.Title level={5}>{t('Grade changes')} ({queue.grades.length})</Typography.Title>
        <List dataSource={queue.grades} locale={{emptyText:t('No grade changes to review.')}} renderItem={g=><List.Item key={g.climbId} actions={[<Button key="open" size="small" onClick={()=>openClimb(g.climbId)}>{t('Open problem')}</Button>]}>
          <List.Item.Meta title={g.climbName??g.climbId} description={<Space wrap size={4}><span>{t('Shown {grade}',{grade:g.displayed??'?'})}</span>
            {g.pending?<Tag color="orange">{t('May change to {grade}',{grade:g.pending})}{g.pendingSince?` · ${formatDay(g.pendingSince)}`:''}</Tag>:null}
            <Tag>{t('{count} votes',{count:g.voteCount})}</Tag></Space>}/></List.Item>}/></section>
    </Space>:!error?<Typography.Text type="secondary">{t('Loading…')}</Typography.Text>:null}
    {modal}
  </Drawer>;
}
