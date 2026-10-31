import {useEffect,useRef,useState} from 'react';
import {Alert,Button,Checkbox,Modal,Popconfirm,Progress,Select,Space,Tag,Typography,message} from 'antd';
import {Flag,EyeOff,Eye,Star,Trash2,Upload} from 'lucide-react';
import {LOGBOOK_VISIBILITIES,VIDEO_MAX_DURATION_SECONDS,type EntryVideoSummary,type LogbookEntry} from '@topomare/rockdb-contracts';
import {t} from './i18n.js';
import {logbookApi,logbookErrorMessage,videoPosterUrl,videoStreamUrl} from './logbook-api.js';
import {VIDEO_STATE_LABELS,VISIBILITY_LABELS,entrySummary,formatDay,visibilityRank} from './LogbookCommon.js';
import {VIDEOS_PER_ENTRY,probeVideoDuration,uploadVideo,videoFileProblem} from './video-upload.js';

const online=()=>typeof navigator==='undefined'||navigator.onLine!==false;
type Ask=(title:string,okText:string,danger?:boolean)=>Promise<string|null>;

/** Owners follow transcoding until the video is READY or FAILED. */
function useVideoProgress(video:EntryVideoSummary,mine:boolean,onChanged:()=>void){
  const [state,setState]=useState(video.state),[error,setError]=useState(video.error);
  useEffect(()=>{setState(video.state);setError(video.error);},[video.id,video.state,video.error]);
  useEffect(()=>{
    if(!mine||state==='READY'||state==='FAILED')return;
    let stopped=false;
    const timer=setInterval(()=>{if(!online())return;void logbookApi.getVideo(video.id).then(v=>{if(stopped)return;setState(v.state);setError(v.error);if(v.state==='READY'||v.state==='FAILED')onChanged();}).catch(()=>undefined);},10_000);
    return ()=>{stopped=true;clearInterval(timer);};
  },[video.id,mine,state]);
  return {state,error};
}

export function VideoCard({video,entry,climbId,canCurate,ask,onChanged,showClimber=true}:{video:EntryVideoSummary;entry:LogbookEntry;climbId:string;canCurate:boolean;ask:Ask;onChanged:()=>void;showClimber?:boolean}){
  const mine=entry.mine,{state,error}=useVideoProgress(video,mine,onChanged),[busy,setBusy]=useState(false);
  const run=async(work:()=>Promise<unknown>,done:string)=>{setBusy(true);try{await work();void message.success(done);onChanged();}catch(e){void message.error(logbookErrorMessage(e));}finally{setBusy(false);}};
  const eligible=state==='READY'&&!video.hidden&&video.featurable&&video.visibility!=='PRIVATE'&&!video.official;
  const title=`${entry.owner.displayName} · ${formatDay(entry.climbedOn)}`;
  return <article className="logbook-video-card" aria-label={`${t('Video')} · ${title}`}>
    {state==='READY'?<video controls preload="metadata" playsInline poster={videoPosterUrl(video.id)} src={videoStreamUrl(video.id)} aria-label={`${t('Video')} · ${title}`}/>:
      <div className="logbook-video-placeholder"><Typography.Text type={state==='FAILED'?'danger':'secondary'}>{t(VIDEO_STATE_LABELS[state])}{state==='FAILED'&&error?` · ${error}`:''}</Typography.Text></div>}
    {showClimber?<Typography.Text strong>{title}</Typography.Text>:null}
    <Typography.Text type="secondary">{entrySummary(entry)}</Typography.Text>
    <Space wrap size={4}>
      {video.official?<Tag color="gold">{t('RockDB beta')}</Tag>:null}
      {video.hidden?<Tag color="red">{t('Hidden by RockDB')}</Tag>:null}
      {mine?<Tag>{t(VISIBILITY_LABELS[video.visibility])}</Tag>:null}
      {mine&&state!=='READY'?<Tag color={state==='FAILED'?'red':'processing'}>{t(VIDEO_STATE_LABELS[state])}</Tag>:null}
    </Space>
    <Space wrap size={4}>
      {mine?<>
        <Checkbox checked={video.featurable} disabled={busy} onChange={e=>void run(()=>logbookApi.updateVideo(video.id,{featurable:e.target.checked}),t('Video updated.'))}>{t('Allow RockDB to feature this')}</Checkbox>
        <Popconfirm title={t('Delete this video?')} okText={t('Delete')} cancelText={t('Cancel')} onConfirm={()=>void run(()=>logbookApi.deleteVideo(video.id),t('Video deleted.'))}>
          <Button size="small" danger icon={<Trash2 size={14}/>} disabled={busy} aria-label={t('Delete video')}>{t('Delete')}</Button></Popconfirm>
      </>:<Button size="small" icon={<Flag size={14}/>} disabled={busy} aria-label={t('Report video')} onClick={async()=>{const reason=await ask(t('Report video'),t('Report'));if(reason)await run(()=>logbookApi.reportVideo(video.id,reason),t('Thank you. A RockDB curator will review this video.'));}}>{t('Report')}</Button>}
      {canCurate&&eligible?<Button size="small" icon={<Star size={14}/>} disabled={busy} onClick={async()=>{const reason=await ask(t('Make official beta'),t('Make official beta'));if(reason)await run(()=>logbookApi.selectOfficial(climbId,video.id,reason),t('Official beta updated.'));}}>{t('Make official beta')}</Button>:null}
      {canCurate?<Button size="small" danger={!video.hidden} icon={video.hidden?<Eye size={14}/>:<EyeOff size={14}/>} disabled={busy}
        onClick={async()=>{const reason=await ask(video.hidden?t('Show video again'):t('Hide video'),video.hidden?t('Show video again'):t('Hide video'),!video.hidden);if(reason)await run(()=>logbookApi.moderateVideo(video.id,!video.hidden,reason),t('Video moderation saved.'));}}>
        {video.hidden?t('Show video again'):t('Hide video')}</Button>:null}
    </Space>
  </article>;
}

let activeUploads=0;
/** Videos are online-only; a synced entry receives up to six of them. */
export function VideoUploadButton({entry,pending,onUploaded}:{entry:LogbookEntry;pending:boolean;onUploaded:()=>void}){
  const [open,setOpen]=useState(false);
  const full=entry.videos.length>=VIDEOS_PER_ENTRY;
  return <>
    <Button size="small" icon={<Upload size={14}/>} disabled={pending||full} title={pending?t('Waiting to sync'):full?t('An entry holds at most six videos'):undefined}
      aria-label={t('Add video')} onClick={()=>setOpen(true)}>{t('Add video')}</Button>
    {open?<VideoUploadModal entry={entry} onClose={()=>setOpen(false)} onUploaded={()=>{setOpen(false);onUploaded();}}/>:null}
  </>;
}
function VideoUploadModal({entry,onClose,onUploaded}:{entry:LogbookEntry;onClose:()=>void;onUploaded:()=>void}){
  const [file,setFile]=useState<File|null>(null),[problem,setProblem]=useState(''),[visibility,setVisibility]=useState(entry.visibility),[featurable,setFeaturable]=useState(false),
    [progress,setProgress]=useState<number|null>(null),[status,setStatus]=useState(''),[busy,setBusy]=useState(false),[preview,setPreview]=useState('');
  const videoId=useRef(crypto.randomUUID()),controller=useRef<AbortController|null>(null);
  useEffect(()=>()=>{controller.current?.abort();},[]);
  useEffect(()=>{if(!file){setPreview('');return;}const url=URL.createObjectURL(file);setPreview(url);return ()=>URL.revokeObjectURL(url);},[file]);
  const choose=async(next:File|null)=>{
    setFile(null);setProblem('');setProgress(null);videoId.current=crypto.randomUUID();if(!next)return;
    const basic=videoFileProblem(next,null);if(basic){setProblem(t(basic));return;}
    const duration=await probeVideoDuration(next);const issue=videoFileProblem(next,duration);
    if(issue){setProblem(t(issue));return;}
    setFile(next);
  };
  const start=async()=>{
    if(!file)return;
    if(!online()){setProblem(t('Videos need a connection. Connect and try again.'));return;}
    if(activeUploads>=2){setProblem(t('Finish your current uploads first'));return;}
    activeUploads++;setBusy(true);setProblem('');setStatus(t('Uploading…'));controller.current=new AbortController();
    try{
      const view=await uploadVideo(logbookApi,{videoId:videoId.current,entryId:entry.id,file,visibility,featurable},
        {signal:controller.current.signal,onProgress:setProgress,retry:{onRetry:()=>setStatus(t('Connection interrupted. Retrying…'))}});
      void message.success(view.state==='READY'?t('Video ready.'):t('Upload complete. RockDB is preparing the video; this can take a few minutes.'));
      onUploaded();
    }catch(e){if(!controller.current?.signal.aborted)setProblem(logbookErrorMessage(e));setStatus('');}
    finally{activeUploads--;setBusy(false);}
  };
  const cancel=()=>{controller.current?.abort();onClose();};
  return <Modal open title={`${t('Add video')} · ${entry.climbName}`} onCancel={cancel} maskClosable={!busy} cancelText={busy?t('Cancel upload'):t('Cancel')}
    okText={problem&&progress!==null?t('Resume upload'):t('Upload')} onOk={()=>void start()} okButtonProps={{disabled:!file||busy}} confirmLoading={busy}>
    <Space direction="vertical" style={{width:'100%'}}>
      {!online()?<Alert type="warning" showIcon message={t('Videos need a connection. Connect and try again.')}/>:null}
      <label className="logbook-field"><span>{t('Video file')}</span>
        <input type="file" accept="video/*" aria-label={t('Video file')} disabled={busy} onChange={e=>void choose(e.target.files?.[0]??null)}/></label>
      <Typography.Text type="secondary">{t('Up to {minutes} minutes and 1 GB.',{minutes:VIDEO_MAX_DURATION_SECONDS/60})}</Typography.Text>
      {preview?<video className="logbook-preview" src={preview} controls muted playsInline preload="metadata" style={{width:'100%',maxHeight:240}} aria-label={t('Preview')}/>:null}
      <label className="logbook-field"><span>{t('Who can see this video')}</span>
        <Select aria-label={t('Who can see this video')} value={visibility} disabled={busy} onChange={setVisibility}
          options={LOGBOOK_VISIBILITIES.filter(v=>visibilityRank(v)<=visibilityRank(entry.visibility)).map(value=>({value,label:t(VISIBILITY_LABELS[value])}))}/></label>
      <Typography.Text type="secondary">{t('A video cannot be more visible than its logbook entry.')}</Typography.Text>
      <Checkbox checked={featurable} disabled={busy} onChange={e=>setFeaturable(e.target.checked)}>{t('Allow RockDB to feature this as official beta')}</Checkbox>
      {progress!==null?<Progress percent={Math.round(progress*100)} status={problem?'exception':busy?'active':'normal'} aria-label={t('Upload progress')}/>:null}
      {status&&busy?<Typography.Text type="secondary">{status}</Typography.Text>:null}
      {problem?<Alert type="error" showIcon message={problem}/>:null}
    </Space>
  </Modal>;
}
