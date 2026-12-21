import { Alert, BodyText, Button, DrawerPanel, Heading, ListRow, ListRowContent, RecordList, Space, Tag, toast as message } from "@topomare/ui";
import {useEffect,useState} from 'react';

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
  return <DrawerPanel title={t('Curation queue')} open={open} onDismiss={onClose} width={560} headerActions={<Button icon={<RefreshCw size={16}/>} aria-label={t('Refresh')} onClick={()=>setTick(n=>n+1)} />}>
    {error?<Alert tone="warning" title={error} />:null}
    {queue?<Space direction="vertical" style={{width:'100%'}} size="large">
      <section aria-label={t('Reported videos')}><Heading level={5}>{t('Reported videos')} ({queue.reports.length})</Heading>
        <RecordList records={queue.reports} emptyMessage={t('No open reports.')} renderRow={r=><ListRow key={r.videoId}>
          <Space direction="vertical" style={{width:'100%'}}>
            <Space wrap><Button variant="link" style={{padding:0}} onClick={()=>openClimb(r.climbId)}>{r.climbName??t('Unknown climb')}</Button>
              <Tag color="red">{r.reports===1?t('1 report'):t('{count} reports',{count:r.reports})}</Tag>{r.firstAt?<BodyText type="secondary">{formatDay(r.firstAt)}</BodyText>:null}</Space>
            <video controls preload="metadata" playsInline poster={videoPosterUrl(r.videoId)} src={videoStreamUrl(r.videoId)} style={{width:'100%',maxHeight:240,background:'#000',borderRadius:6}} aria-label={`${t('Reported video')} · ${r.climbName??''}`}/>
            <ul style={{margin:0,paddingLeft:18}}>{r.reasons.map((reason,i)=><li key={i}>{reason}</li>)}</ul>
            <Space wrap><Button destructive icon={<EyeOff size={14}/>} onClick={()=>void moderate(r.videoId,true)}>{t('Hide video')}</Button>
              <Button icon={<Eye size={14}/>} onClick={()=>void moderate(r.videoId,false)}>{t('Dismiss reports')}</Button></Space>
          </Space></ListRow>} /></section>
      <section aria-label={t('Official beta candidates')}><Heading level={5}>{t('Official beta candidates')} ({queue.officialBeta.length})</Heading>
        <RecordList records={queue.officialBeta} emptyMessage={t('No new featurable videos.')} renderRow={c=><ListRow key={c.climbId} actions={[<Button key="open" size="small" onClick={()=>openClimb(c.climbId)}>{t('Open problem')}</Button>]}>
          <ListRowContent title={c.climbName??c.climbId} description={<Space wrap size={4}>{c.path?<span>{c.path}</span>:null}
            <Tag>{c.videos===1?t('1 video'):t('{count} videos',{count:c.videos})}</Tag>{c.hasOfficial?<Tag color="gold">{t('Has official beta')}</Tag>:<Tag>{t('No official beta yet')}</Tag>}
            {c.latestAt?<span>{t('Latest {date}',{date:formatDay(c.latestAt)})}</span>:null}</Space>} /></ListRow>} /></section>
      <section aria-label={t('Grade changes')}><Heading level={5}>{t('Grade changes')} ({queue.grades.length})</Heading>
        <RecordList records={queue.grades} emptyMessage={t('No grade changes to review.')} renderRow={g=><ListRow key={g.climbId} actions={[<Button key="open" size="small" onClick={()=>openClimb(g.climbId)}>{t('Open problem')}</Button>]}>
          <ListRowContent title={g.climbName??g.climbId} description={<Space wrap size={4}><span>{t('Shown {grade}',{grade:g.displayed??'?'})}</span>
            {g.pending?<Tag color="orange">{t('May change to {grade}',{grade:g.pending})}{g.pendingSince?` · ${formatDay(g.pendingSince)}`:''}</Tag>:null}
            <Tag>{t('{count} votes',{count:g.voteCount})}</Tag></Space>} /></ListRow>} /></section>
    </Space>:!error?<BodyText type="secondary">{t('Loading…')}</BodyText>:null}
    {modal}
  </DrawerPanel>;
}
